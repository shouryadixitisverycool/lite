// Whether a workout shows in Zen, and how Zen behaves. On this phone only.
import type { Uuid } from "@lite/core";
import Storage from "expo-sqlite/kv-store";
import { useEffect, useSyncExternalStore } from "react";
import { quietSupported, setQuiet } from "@/ui/rest-notification";
import { inOrder } from "./saved-rest";

interface Zen {
  /** For all of Zen, apart from the rest timer's setting of the same name. */
  keepScreenOn: boolean;
  /** Do Not Disturb for other apps while Zen shows. Android only, and only once the user allowed it. */
  quiet: boolean;
  /** Workouts open in Zen. */
  every: boolean;
  /** The first Start Zen is over, so the button skips the sheet. */
  started: boolean;
  /** The sheet showed with "Quiet other apps" in it. Up to 1.4.1 it had no such row. */
  quietSeen: boolean;
  /** You turned Zen on or off in this workout, which wins over `every`. */
  picked: { workoutId: Uuid; on: boolean } | null;
}

const KEY = "zen";
const DEFAULTS: Zen = {
  keepScreenOn: true,
  quiet: true,
  every: false,
  started: false,
  quietSeen: false,
  picked: null,
};

let zen = DEFAULTS;
const listeners = new Set<() => void>();
const show = (next: Zen) => {
  zen = next;
  for (const listener of listeners) listener();
};

/** Call before the workout shows, so it opens in the right view on the first frame. */
export const loadZen = (): Promise<void> =>
  inOrder(async () => {
    // Left on if Android ended the app in Zen. If Zen opens again, so does the quiet.
    setQuiet(false);
    const saved = await Storage.getItem(KEY)
      .then((json) => JSON.parse(json ?? "{}"))
      .catch(() => ({}));
    show({ ...DEFAULTS, ...saved });
  });

export function setZen(change: Partial<Zen>): void {
  const next = { ...zen, ...change };
  show(next);
  inOrder(() => Storage.setItem(KEY, JSON.stringify(next))).catch(
    (e: unknown) => console.warn("Couldn't save the Zen settings", e),
  );
}

const subscribe = (onChange: () => void) => {
  listeners.add(onChange);
  return () => listeners.delete(onChange);
};

export const useZen = (): Zen => useSyncExternalStore(subscribe, () => zen);

/** Whether the sheet still has "Quiet other apps" to show. Never where the phone can't do it. */
export const useQuietIsNew = (): boolean =>
  !useZen().quietSeen && quietSupported();

/**
 * Whether this workout shows in Zen now. Zen can't add exercises, so a workout that opens without
 * any stays on the normal screen until you tap the Zen button, also with "Every workout" on.
 */
export function useZenOn(
  workoutId: Uuid,
  entries: readonly { sets: readonly unknown[] }[],
): boolean {
  const { every, picked } = useZen();
  const mine = picked?.workoutId === workoutId ? picked : null;
  const startsEmpty = every && !mine && entries.length === 0;
  useEffect(() => {
    if (startsEmpty) setZen({ picked: { workoutId, on: false } });
  }, [startsEmpty, workoutId]);
  return (mine?.on ?? every) && entries.some((e) => e.sets.length > 0);
}
