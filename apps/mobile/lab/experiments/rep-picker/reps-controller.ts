// When reps change, repeat and save. It follows src/ui/stepper-controller.ts, which counts grams from 0. Reps start at 1,
// and a set may have none yet.
import { repeatDelayMs } from "@/ui/stepper-logic";
import { MAX_REPS } from "@/workout/logic";
import type { Buzz } from "./buzz";

/** Where a set without any reps starts. The rep strip opens around 8 too. */
export const START = 8;
/** A row of taps is one change to save. */
const SETTLE_MS = 450;

export interface RepsController {
  /** The reps changed from outside, like on the number pad. */
  sync(reps: number | null): void;
  /** The thumb is on a slot worth `by`. 0 is the middle. Repeats while it stays there. */
  hold(by: number): void;
  /** A finger pulls the reps to this count. */
  pullTo(reps: number): void;
  /** The finger lifted. Stops repeating and saves. */
  release(): void;
  tap(by: number): void;
  /** Saves a tap that still waits for the next one. */
  flush(): void;
  dispose(): void;
  readonly reps: number | null;
}

export const clampReps = (n: number) => Math.min(MAX_REPS, Math.max(1, n));

export function createRepsController(o: {
  reps: number | null;
  lastTime(): number | null;
  buzz(kind: Buzz): void;
  onChange(reps: number): void;
  onCommit(reps: number): void;
}): RepsController {
  let reps = o.reps;
  let saved = o.reps;
  let held = 0;
  /** The reps before the held slot's first step. Null once it repeats. */
  let before: { reps: number | null } | null = null;
  let busy = false;
  let tapped = false;
  let atEnd = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  /** False at 1 or at the most, where there's nowhere to go. */
  function set(next: number): boolean {
    const to = clampReps(next);
    const stuck = to !== next && to === reps;
    // Once for each time you get there, not for every step against it.
    if (stuck && !atEnd) o.buzz("reject");
    atEnd = stuck;
    if (to === reps) return !stuck;
    reps = to;
    o.buzz(to === o.lastTime() ? "confirm" : "tick");
    o.onChange(to);
    return true;
  }
  const step = (by: number, from: number | null) =>
    set(from === null ? START : from + by);

  function repeat(by: number, fired: number) {
    timer = setTimeout(() => {
      before = null;
      if (step(by, reps)) repeat(by, fired + 1);
    }, repeatDelayMs(fired));
  }

  function release() {
    clearTimeout(timer);
    held = 0;
    before = null;
    busy = false;
    tapped = false;
    atEnd = false;
    if (reps === saved || reps === null) return;
    saved = reps;
    o.onCommit(reps);
  }
  const flush = () => {
    if (tapped) release();
  };

  return {
    get reps() {
      return reps;
    },
    sync(next) {
      saved = next;
      // Nothing moves under a finger.
      if (!busy) reps = next;
    },
    hold(by) {
      if (by === held) return;
      clearTimeout(timer);
      // On the way to the big step the thumb crosses the small one. The big one replaces it, unless it repeated.
      const outward =
        Math.sign(by) === Math.sign(held) && Math.abs(by) > Math.abs(held);
      const from = outward && before ? before.reps : reps;
      held = by;
      if (by === 0) return;
      busy = true;
      before = { reps: from };
      if (step(by, from)) repeat(by, 0);
    },
    pullTo(next) {
      clearTimeout(timer);
      busy = true;
      set(next);
    },
    release,
    tap(by) {
      clearTimeout(timer);
      busy = true;
      tapped = true;
      step(by, reps);
      timer = setTimeout(release, SETTLE_MS);
    },
    flush,
    dispose() {
      if (busy) release();
      clearTimeout(timer);
    },
  };
}
