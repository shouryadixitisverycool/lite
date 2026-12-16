// Pure NumberStepper logic, kept free of React Native so vitest runs it in Node.
import {
  BAR_WEIGHT,
  platesPerSide,
  unitToGrams,
  type WeightUnit,
} from "@lite/core";

/** Delay before the next auto-repeat, given how many repeats already fired. */
export function repeatDelayMs(repeatsFired: number): number {
  return Math.max(100, 200 - 20 * repeatsFired);
}

/**
 * Which haptic one step from `from` to `to` (both in `unit`) plays. Reaching
 * last time's weight confirms. On a barbell, a step that adds or removes a
 * pair of big plates (20 kg, or 45 lb) clicks. Everything else ticks.
 */
export function stepHaptic(
  from: number,
  to: number,
  opts: { barbell: boolean; lastTime: number | null; unit: WeightUnit },
): "tick" | "click" | "confirm" {
  const { unit, lastTime } = opts;
  if (
    lastTime !== null &&
    unitToGrams(to, unit) === unitToGrams(lastTime, unit)
  )
    return "confirm";
  // The big plate weighs the same as the bar in both units.
  const pairs = (v: number) =>
    Math.floor(platesPerSide(v, unit) / BAR_WEIGHT[unit]);
  if (opts.barbell && pairs(from) !== pairs(to)) return "click";
  return "tick";
}

/** The number pad's text. `fresh` is true until the first key press after opening. */
export type PadState = { draft: string; fresh: boolean };

/** One key on the number pad. The first digit or point replaces the old value; delete edits it. */
export function padPress({ draft, fresh }: PadState, key: string): PadState {
  if (key === "⌫") return { draft: draft.slice(0, -1), fresh: false };
  const base = fresh ? "" : draft;
  if ((key === "." && base.includes(".")) || base.length >= 7)
    return { draft, fresh };
  return { draft: base + key, fresh: false };
}
