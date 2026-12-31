// The reps while a finger still moves them, before they're saved. The same idea as src/workout/live-weight.ts, so the
// big number and the set's row always agree.
import { useSyncExternalStore } from "react";

let live: { key: string; reps: number } | null = null;
const listeners = new Set<() => void>();

function show(next: typeof live) {
  live = next;
  for (const listener of listeners) listener();
}

export const showLiveReps = (key: string, reps: number): void =>
  show({ key, reps });

/** A save of `reps` is over. A count that came after a good one stays. */
export function endLiveReps(key: string, reps: number, saved: boolean): void {
  if (live?.key === key && (!saved || live.reps === reps)) show(null);
}

/** The deck went away. */
export function dropLiveReps(key: string): void {
  if (live?.key === key) show(null);
}

const subscribe = (onChange: () => void) => {
  listeners.add(onChange);
  return () => {
    listeners.delete(onChange);
  };
};

export const useLiveReps = (key: string): number | null =>
  useSyncExternalStore(subscribe, () =>
    live && live.key === key ? live.reps : null,
  );
