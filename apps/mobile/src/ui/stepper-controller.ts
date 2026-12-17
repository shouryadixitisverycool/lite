// NumberStepper's hold, repeat and commit rules, kept free of React Native so
// vitest can drive them with fake timers. The component feeds it slot changes
// and pad input and renders whatever value it reports.
import { gramsToUnit, unitToGrams, type WeightUnit } from "@lite/core";
import { repeatDelayMs, stepHaptic } from "./stepper-logic";

export const MAX_GRAMS = 1_000_000; // data-model.md caps weightG at 1,000,000.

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
  /** One accessibility step, committed at once. */
  nudge(step: number): void;
  /** A weight confirmed on the number pad. */
  enter(valueGrams: number): void;
  /** Stops any repeat. Call on unmount. */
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
  // True from the first step of a drag until release, even while the thumb
  // rests on the middle slot, so a re-read can't replace the dragged weight.
  let dragging = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  function set(next: number) {
    value = next;
    opts.onChange(next);
  }

  function step(by: number) {
    const { equipment, unit, lastTimeGrams } = opts.inputs();
    const from = gramsToUnit(value, unit);
    const grams = Math.min(
      MAX_GRAMS,
      Math.max(0, unitToGrams(from + by, unit)),
    );
    if (grams === value) return;
    opts.haptic(
      stepHaptic(from, gramsToUnit(grams, unit), {
        barbell: equipment === "barbell",
        lastTime:
          lastTimeGrams == null ? null : gramsToUnit(lastTimeGrams, unit),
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
      step(by);
      repeat(by, fired + 1);
    }, repeatDelayMs(fired));
  }

  return {
    get valueGrams() {
      return value;
    },
    sync(valueGrams) {
      committed = valueGrams;
      if (dragging) return;
      set(valueGrams);
    },
    hold(by) {
      if (by === held) return;
      stop();
      held = by;
      if (by !== 0) dragging = true;
      if (by !== 0) {
        step(by);
        repeat(by, 0);
      }
    },
    release() {
      stop();
      held = 0;
      dragging = false;
      commit();
    },
    nudge(by) {
      step(by);
      commit();
    },
    enter(grams) {
      const { unit, lastTimeGrams } = opts.inputs();
      const shown = (g: number) => gramsToUnit(g, unit);
      // Pounds round to 0.01 lb, so OK on the number already shown can map
      // back to a gram or two off the stored weight. That's not a change.
      if (shown(grams) === shown(value)) return;
      // Typing last time's weight as shown stores last time's exact grams,
      // not the pound round trip (49.6 lb is 22498 g, last time was 22500).
      const lastTime =
        lastTimeGrams != null && shown(grams) === shown(lastTimeGrams);
      if (lastTime) opts.haptic("confirm");
      set(lastTime ? lastTimeGrams : grams);
      commit();
    },
    dispose: stop,
  };
}
