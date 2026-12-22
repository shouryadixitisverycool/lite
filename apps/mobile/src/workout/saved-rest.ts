import type { RestTimer, Uuid } from "@lite/core";
import Storage from "expo-sqlite/kv-store";

/** A rest and the open workout it belongs to. */
export interface SavedRest {
  workoutId: Uuid;
  /** The set that started it. Null when a preset did, or an older version saved it. */
  setId: Uuid | null;
  timer: RestTimer;
  /** Names that set on the lock screen: "Bench press, set 2". */
  label?: string | undefined;
}

/** A rest is forgotten this long after it was over, in the app and on the lock screen. */
export const REST_STALE_MS = 30 * 60 * 1000;

// On this phone only, like the direction. It holds end times, so it's right however long the app was closed.
const KEY = "rest";

// One at a time, so a slow write can't land after a newer one and a read sees the last write.
let last: Promise<unknown> = Promise.resolve();
/** Queues a read or write of the key-value store behind the ones before it. */
export const inOrder = <T>(run: () => Promise<T>): Promise<T> => {
  const next = last.then(run);
  last = next.catch(() => {});
  return next;
};

export const saveRest = (rest: SavedRest | null): Promise<unknown> =>
  inOrder(() =>
    rest ? Storage.setItem(KEY, JSON.stringify(rest)) : Storage.removeItem(KEY),
  );

/** The saved rest, or null when there is none, it was over long ago or the value is unusable. */
export const loadRest = (nowMs = Date.now()): Promise<SavedRest | null> =>
  inOrder(async () => parseRest(await Storage.getItem(KEY), nowMs));

function parseRest(json: string | null, nowMs: number): SavedRest | null {
  let value: Partial<SavedRest> | null;
  try {
    value = JSON.parse(json ?? "null");
  } catch {
    return null;
  }
  const { workoutId, setId, timer, label } = value ?? {};
  if (typeof workoutId !== "string" || !timer) return null;
  const { startedAt, endsAt, readyMs } = timer;
  if (![startedAt, endsAt, readyMs].every(Number.isFinite)) return null;
  if (nowMs >= endsAt + readyMs + REST_STALE_MS) return null;
  return {
    workoutId,
    setId: typeof setId === "string" ? setId : null,
    timer: { startedAt, endsAt, readyMs },
    ...(typeof label === "string" && { label }),
  };
}

/** The rest after Stop (null) or "+1 min" on the notification. The same rest if the change is about another one. */
export function applyRestChange(
  rest: SavedRest | null,
  change: { startedAt: number; knownEnds: number[]; endsAt: number | null },
): SavedRest | null {
  if (
    rest?.timer.startedAt !== change.startedAt ||
    !change.knownEnds.includes(rest.timer.endsAt)
  )
    return rest;
  return change.endsAt === null
    ? null
    : { ...rest, timer: { ...rest.timer, endsAt: change.endsAt } };
}
