// NumberStepper's hold, repeat and commit rules, kept free of React Native so
// vitest can drive them with fake timers. The component feeds it slot changes
// and renders whatever value it reports. `typedWeight` holds the pad's rule.
import { gramsToUnit, unitToGrams, type WeightUnit } from "@lite/core";
import { repeatDelayMs, stepHaptic } from "./stepper-logic";

export const MAX_GRAMS = 1_000_000; // data-model.md caps weightG at 1,000,000.

/** A row of taps is one change to save, as with the plates in 3D. */
const SETTLE_MS = 450;

export type StepperHaptic = "tick" | "click" | "confirm";

/** What the stepper reads at the moment it acts, so callers can pass fresh props. */
export interface StepperInputs {
  equipment: string | null;
  /** Steps and haptics work in this unit. The value stays in grams. */
  unit: WeightUnit;
  lastTimeGrams?: number | null;
  onCommit(valueGrams: number): void;
}

export interface StepperController {
  readonly valueGrams: number;
  /**
   * The committed weight changed from outside, e.g. after a save. During a
   * drag it only updates what counts as committed, so a re-read can't move
   * the number under the finger.
   */
  sync(valueGrams: number): void;
  /** The thumb sits on a slot worth `step` (in the input unit); 0 is the rest slot. Repeats while held. */
  hold(step: number): void;
  /** The finger lifted or the gesture was taken away. Stops repeats and commits. */
  release(): void;
  /** A tap on a slot. Commits once the taps stop, or on `flush`. */
  tap(step: number): void;
  /** Commits a tap that hasn't settled, now. */
  flush(): void;
  /** One accessibility step, committed at once. */
  nudge(step: number): void;
  /** Stops any repeat, and commits a tap that hasn't settled. Call on unmount. */
  dispose(): void;
}

export function createStepperController(opts: {
  initialGrams: number;
  inputs(): StepperInputs;
  haptic(kind: StepperHaptic): void;
  onChange(valueGrams: number): void;
}): StepperController {
  let value = opts.initialGrams;
  let committed = opts.initialGrams;
  let held = 0;
  // The weight before the held slot's first step, or null once it repeats.
  let before: number | null = null;
  // True from the first step of a drag until release, even while the thumb
  // rests on the middle slot, so a re-read can't replace the dragged weight.
  let dragging = false;
  let tapped = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  function set(next: number) {
    value = next;
    opts.onChange(next);
  }

  function step(by: number, base = value) {
    const { equipment, unit, lastTimeGrams } = opts.inputs();
    const from = gramsToUnit(base, unit);
    const grams = Math.min(
      MAX_GRAMS,
      Math.max(0, unitToGrams(from + by, unit)),
    );
    if (grams === value) return;
    opts.haptic(
      stepHaptic(value, grams, {
        barbell: equipment === "barbell",
        lastTimeGrams: lastTimeGrams ?? null,
        unit,
      }),
    );
    set(grams);
  }

  function commit() {
    if (value === committed) return;
    committed = value;
    opts.inputs().onCommit(value);
  }

  function stop() {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  }

  function repeat(by: number, fired: number) {
    const unit = opts.inputs().unit;
    timer = setTimeout(() => {
      // `by` is a step in the unit the hold began in. If the unit changed,
      // stop and let the next move pick the new slot size.
      if (opts.inputs().unit !== unit) {
        timer = null;
        held = 0;
        return;
      }
      before = null;
      step(by);
      repeat(by, fired + 1);
    }, repeatDelayMs(fired));
  }

  function release() {
    stop();
    held = 0;
    dragging = false;
    tapped = false;
    commit();
  }

  const flush = () => {
    if (!tapped) return;
    // A finger that came down after the tap keeps its slot. Letting go of it here would add its step again on the next move.
    if (held !== 0) {
      // The tap is saved. What's left is a plain drag, which only letting go saves.
      tapped = false;
      commit();
    } else release();
  };

  return {
    get valueGrams() {
      return value;
    },
    sync(valueGrams) {
      committed = valueGrams;
      // Also runs on mount, when a set without a weight comes in as 0. That's no change.
      if (dragging || valueGrams === value) return;
      set(valueGrams);
    },
    hold(by) {
      if (by === held) return;
      stop();
      // On the way out to the big step the thumb crosses the small one. Unless
      // the small step repeated, the big one replaces it instead of adding to it.
      const outward =
        Math.sign(by) === Math.sign(held) && Math.abs(by) > Math.abs(held);
      const base = outward && before !== null ? before : value;
      held = by;
      if (by !== 0) {
        dragging = true;
        before = base;
        step(by, base);
        repeat(by, 0);
      }
    },
    release,
    tap(by) {
      stop();
      // Holds off a re-read, like a drag.
      dragging = true;
      tapped = true;
      step(by);
      timer = setTimeout(release, SETTLE_MS);
    },
    flush,
    nudge(by) {
      step(by);
      commit();
    },
    dispose() {
      flush();
      stop();
    },
  };
}

/**
 * What a weight typed on the number pad stores, or null when it's no change.
 * Pounds round to 0.01 lb, so OK on the number already shown can map back to
 * a gram or two off the stored weight; that's not a change. Typing last
 * time's weight as shown stores last time's exact grams, not the pound round
 * trip (49.6 lb is 22498 g, last time was 22500), and confirms.
 */
export function typedWeight(
  grams: number,
  currentGrams: number | null,
  lastTimeGrams: number | null,
  unit: WeightUnit,
): { grams: number; confirm: boolean } | null {
  const shown = (g: number) => gramsToUnit(g, unit);
  if (currentGrams !== null && shown(grams) === shown(currentGrams))
    return null;
  const lastTime =
    lastTimeGrams !== null && shown(grams) === shown(lastTimeGrams);
  return lastTime
    ? { grams: lastTimeGrams, confirm: true }
    : { grams, confirm: false };
}
