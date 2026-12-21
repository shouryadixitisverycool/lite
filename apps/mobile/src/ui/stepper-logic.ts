// Pure NumberStepper logic, kept free of React Native so vitest runs it in Node.
import {
  BAR_WEIGHT,
  GRAMS_PER_LB,
  gramsToUnit,
  type WeightUnit,
} from "@lite/core";

/**
 * Delay before the next auto-repeat, given how many repeats already fired.
 * The first repeat waits 500 ms, then each gap is 80% of the one before, down
 * to 100 ms. Gaps: 500, 400, 320, 256, 205, 164, 131, 105, then 100 from about
 * 2.1 s into the hold.
 */
export function repeatDelayMs(repeatsFired: number): number {
  return Math.max(100, Math.round(500 * 0.8 ** repeatsFired));
}

/**
 * Which haptic one step from `fromGrams` to `toGrams` plays. Reaching last
 * time's weight, as shown in `unit`, confirms. On a barbell, a step that adds
 * or removes a pair of big plates (20 kg, or 45 lb) clicks. Everything else
 * ticks.
 */
export function stepHaptic(
  fromGrams: number,
  toGrams: number,
  opts: { barbell: boolean; lastTimeGrams: number | null; unit: WeightUnit },
): "tick" | "click" | "confirm" {
  const { unit, lastTimeGrams } = opts;
  if (
    lastTimeGrams !== null &&
    gramsToUnit(toGrams, unit) === gramsToUnit(lastTimeGrams, unit)
  )
    return "confirm";
  // Whole pairs on the bar, counted from the stored total. The rounded
  // "/ side" figure would click a step early on a weight just under a pair.
  // The big plate weighs the same as the bar in both units. The bar stays
  // unrounded (45 lb is 20411.66 g) and the half gram covers the rounding in
  // the stored total, so 135 lb (61235 g) holds exactly one pair.
  const barG = BAR_WEIGHT[unit] * (unit === "lb" ? GRAMS_PER_LB : 1000);
  const pairs = (g: number) =>
    Math.max(0, Math.floor((g + 0.5 - barG) / (2 * barG)));
  if (opts.barbell && pairs(fromGrams) !== pairs(toGrams)) return "click";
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
