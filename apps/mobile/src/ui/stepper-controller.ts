// NumberStepper's hold, repeat and commit rules, kept free of React Native so
// vitest can drive them with fake timers. The component feeds it slot changes
// and pad input and renders whatever value it reports.
import { kgToGrams } from "@lite/core";
import { repeatDelayMs, stepHaptic } from "./stepper-logic";

export const MAX_KG = 1000; // data-model.md caps weightG at 1,000,000.

export type StepperHaptic = "tick" | "click" | "confirm";

/** What the stepper reads at the moment it acts, so callers can pass fresh props. */
export interface StepperInputs {
  equipment: string | null;
  lastTimeGrams?: number | null;
  onCommit(valueGrams: number): void;
}

export interface StepperController {
  readonly valueKg: number;
  /**
   * The committed weight changed from outside, e.g. after a save. During a
   * drag it only updates what counts as committed, so a re-read can't move
   * the number under the finger.
   */
  sync(valueGrams: number): void;
  /** The thumb sits on a slot worth `stepKg`; 0 is the rest slot. Repeats while held. */
  hold(stepKg: number): void;
  /** The finger lifted or the gesture was taken away. Stops repeats and commits. */
  release(): void;
  /** One accessibility step, committed at once. */
  nudge(stepKg: number): void;
  /** A weight confirmed on the number pad. */
  enter(valueKg: number): void;
  /** Stops any repeat. Call on unmount. */
  dispose(): void;
}

export function createStepperController(opts: {
  initialGrams: number;
  inputs(): StepperInputs;
  haptic(kind: StepperHaptic): void;
  onChange(valueKg: number): void;
}): StepperController {
  let value = opts.initialGrams / 1000;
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
    const from = value;
    const to = Math.min(MAX_KG, Math.max(0, kgToGrams(from + by) / 1000));
    if (to === from) return;
    const { equipment, lastTimeGrams } = opts.inputs();
    opts.haptic(
      stepHaptic(from, to, {
        barbell: equipment === "barbell",
        lastTimeKg: lastTimeGrams == null ? null : lastTimeGrams / 1000,
      }),
    );
    set(to);
  }

  function commit() {
    const grams = kgToGrams(value);
    if (grams === committed) return;
    committed = grams;
    opts.inputs().onCommit(grams);
  }

  function stop() {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  }

  function repeat(by: number, fired: number) {
    timer = setTimeout(() => {
      step(by);
      repeat(by, fired + 1);
    }, repeatDelayMs(fired));
  }

  return {
    get valueKg() {
      return value;
    },
    sync(valueGrams) {
      committed = valueGrams;
      if (dragging) return;
      set(valueGrams / 1000);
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
    enter(valueKg) {
      const grams = kgToGrams(valueKg);
      if (grams === kgToGrams(value)) return;
      if (grams === opts.inputs().lastTimeGrams) opts.haptic("confirm");
      set(valueKg);
      commit();
    },
    dispose: stop,
  };
}
