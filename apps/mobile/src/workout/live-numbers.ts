// The weight and the reps while they still move, in the 3D, on a slider or on the
// number pad, before they're saved. The big number, the set's row and the picture of
// the weight read them from here, so they always agree, and only those render as they change.
import type { Uuid } from "@lite/core";
import { useSyncExternalStore } from "react";

function liveNumber() {
  let live: { setId: Uuid; value: number } | null = null;
  const listeners = new Set<() => void>();
  const set = (next: typeof live) => {
    live = next;
    for (const listener of listeners) listener();
  };
  const subscribe = (onChange: () => void) => {
    listeners.add(onChange);
    return () => listeners.delete(onChange);
  };
  return {
    /** Null when it ends up as it was. */
    show: (setId: Uuid, value: number | null): void =>
      set(value === null ? null : { setId, value }),
    /** A save of `value` is over. A number that came after a good one stays. */
    end(setId: Uuid, value: number, saved: boolean): void {
      if (live?.setId === setId && (!saved || live.value === value)) set(null);
    },
    /** The set's number while it moves, or null when that's the saved one. */
    use: (setId: Uuid | null): number | null =>
      useSyncExternalStore(subscribe, () =>
        live && live.setId === setId ? live.value : null,
      ),
  };
}

/** In grams. */
export const {
  show: showLiveWeight,
  end: endLiveWeight,
  use: useLiveWeight,
} = liveNumber();

export const {
  show: showLiveReps,
  end: endLiveReps,
  use: useLiveReps,
} = liveNumber();
