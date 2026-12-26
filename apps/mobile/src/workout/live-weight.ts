// The weight in the 3D while it still moves, or on the number pad while you type
// it, before it's saved. The big number, the set's row and the picture of the
// weight read it from here, so they always agree, and only those render as it changes.
import type { Uuid } from "@lite/core";
import { useSyncExternalStore } from "react";

let live: { setId: Uuid; grams: number } | null = null;
const listeners = new Set<() => void>();

function show(next: typeof live) {
  live = next;
  for (const listener of listeners) listener();
}

/** Null when it ends up as it was. */
export const showLiveWeight = (setId: Uuid, grams: number | null): void =>
  show(grams === null ? null : { setId, grams });

/** A save of `grams` is over. A weight that came after a good one stays. */
export function endLiveWeight(setId: Uuid, grams: number, saved: boolean) {
  if (live?.setId === setId && (!saved || live.grams === grams)) show(null);
}

const subscribe = (onChange: () => void) => {
  listeners.add(onChange);
  return () => listeners.delete(onChange);
};

/** The set's weight in the 3D or on the pad, or null when that's the saved one. */
export const useLiveWeight = (setId: Uuid | null): number | null =>
  useSyncExternalStore(subscribe, () =>
    live && live.setId === setId ? live.grams : null,
  );
