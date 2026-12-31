// RepSlider's pull, tap and save rules, kept free of React Native so vitest can drive
// them with fake timers. `stepper-controller.ts` is the same for the weight.
import { repeatDelayMs } from "../ui/stepper-logic";
import { MAX_REPS } from "./logic";

/** Where a set with no reps and no last time starts. */
export const START_REPS = 8;
/** A row of taps is one change to save, as with the weight. */
const SETTLE_MS = 450;

export interface RepsController {
  readonly reps: number | null;
  /** The reps changed from outside, like on the number pad. Nothing moves under a finger. */
  sync(reps: number | null): void;
  /**
   * A finger is `by` reps from where it came down. `end` is the side of the screen
   * where it ran out of room, or 0. The reps go on by themselves there.
   */
  pull(by: number, end: -1 | 0 | 1): void;
  /** The finger lifted. Saves. */
  release(): void;
  /** The system took the finger, for example to go back. The reps are as before the pull. */
  cancel(): void;
  /** Saves once the taps stop, or on `flush`. */
  tap(by: number): void;
  /** Saves what isn't saved yet, now. */
  flush(): void;
  /** One step with a screen reader, saved at once. */
  nudge(by: number): void;
  /** Stops any repeat, and saves taps that haven't settled. Call on unmount. */
  dispose(): void;
}

export function createRepsController(o: {
  reps: number | null;
  lastTime(): number | null;
  haptic(kind: "tick" | "confirm" | "reject"): void;
  /** Every step, before it's saved. */
  onChange(reps: number | null): void;
  /** How far the finger has taken the reps. */
  onPull(by: number): void;
  onCommit(reps: number): void;
}): RepsController {
  let reps = o.reps;
  let saved = o.reps;
  /** A pull's start: the reps before it, and the count it goes by. */
  let origin: { reps: number | null; from: number } | null = null;
  let pulled = 0;
  /** Reps added at the edge of the screen, where the finger can't go on. */
  let extra = 0;
  let held: -1 | 0 | 1 = 0;
  let tapped = false;
  let refused = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  /** False where it can't go on. A set can have 0 from the pad, but no step goes there. */
  function set(next: number, from: number): boolean {
    const to = Math.min(MAX_REPS, Math.max(Math.min(1, from), next));
    const stuck = to !== next && to === reps;
    // Once for each time you get there, not for every step against it.
    if (stuck && !refused) o.haptic("reject");
    refused = stuck;
    if (to !== reps) {
      reps = to;
      o.haptic(to === o.lastTime() ? "confirm" : "tick");
      o.onChange(to);
    }
    return !stuck;
  }
  const step = (by: number) =>
    reps === null ? set(START_REPS, START_REPS) : set(reps + by, reps);

  function apply(from: number): boolean {
    const moved = set(from + pulled + extra, from);
    const by = (reps ?? from) - from;
    // What went past the limit would have to be pulled back first.
    if (held !== 0) extra = by - pulled;
    o.onPull(by);
    return moved;
  }
  function repeat(from: number, fired: number) {
    timer = setTimeout(
      () => {
        extra += held;
        if (apply(from)) repeat(from, fired + 1);
        // Quicker to start than a hold on the weight, because the finger came a long way already.
      },
      repeatDelayMs(fired + 2),
    );
  }

  function commit() {
    if (reps === saved || reps === null) return;
    saved = reps;
    o.onCommit(reps);
  }
  function rest() {
    clearTimeout(timer);
    origin = null;
    pulled = 0;
    extra = 0;
    held = 0;
    tapped = false;
    refused = false;
  }
  function release() {
    rest();
    commit();
  }
  const flush = () => (tapped ? release() : commit());

  return {
    get reps() {
      return reps;
    },
    sync(next) {
      saved = next;
      if (!origin && !tapped) reps = next;
    },
    pull(by, end) {
      if (!origin) {
        flush();
        origin = { reps, from: reps ?? START_REPS };
      }
      const { from } = origin;
      pulled = by;
      const turned = end !== held;
      held = end;
      if (turned) clearTimeout(timer);
      apply(from);
      if (turned && end !== 0) repeat(from, 0);
    },
    release,
    cancel() {
      const before = origin;
      rest();
      if (!before || before.reps === reps) return;
      reps = before.reps;
      o.onChange(reps);
      // A flush in the middle of the pull has saved some of it.
      commit();
    },
    tap(by) {
      clearTimeout(timer);
      tapped = true;
      step(by);
      timer = setTimeout(release, SETTLE_MS);
    },
    flush,
    nudge(by) {
      flush();
      step(by);
      refused = false;
      commit();
    },
    dispose() {
      if (tapped) commit();
      rest();
    },
  };
}
