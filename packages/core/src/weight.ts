import type { WeightUnit } from "./protocol/types.ts";

/** Weights are stored as integer grams (data-model.md). Converts on commit. */
export function kgToGrams(kg: number): number {
  return Math.round(kg * 1000);
}

export const GRAMS_PER_LB = 453.59237;

/**
 * Stored grams as a number in `unit`. Kilograms are exact. Pounds round to
 * 0.01 lb, so 102058 g shows as 225 lb again (sync-protocol.md).
 */
export function gramsToUnit(grams: number, unit: WeightUnit): number {
  if (unit === "lb") return Math.round((grams / GRAMS_PER_LB) * 100) / 100;
  return grams / 1000;
}

/** A weight typed or stepped in `unit`, as the whole grams the store keeps. */
export function unitToGrams(value: number, unit: WeightUnit): number {
  return Math.round(value * (unit === "lb" ? GRAMS_PER_LB : 1000));
}

/** "62.5 kg", "135 lb". */
export function formatWeight(grams: number, unit: WeightUnit): string {
  return `${gramsToUnit(grams, unit)} ${unit}`;
}

// shortcut: the pound steps (5 lb, 10 lb on machines) are a guess. Open question 2 in docs/UI.md; change them once someone checks real gyms.
const SMALL_STEP: Record<WeightUnit, ReadonlyMap<string, number>> = {
  kg: new Map([
    ["barbell", 2.5],
    ["dumbbell", 2],
    ["machine", 5],
  ]),
  lb: new Map([
    ["barbell", 5],
    ["dumbbell", 5],
    ["machine", 10],
  ]),
};

/**
 * Stepper step sizes in `unit` for an exercise's `equipment` (Flexify's kg
 * values). Other or missing equipment gets the barbell step.
 */
export function stepSizes(
  equipment: string | null,
  unit: WeightUnit = "kg",
): { small: number; big: number } {
  const steps = SMALL_STEP[unit];
  const small =
    (equipment !== null && steps.get(equipment)) || steps.get("barbell") || 0;
  return { small, big: small * 2 };
}

/** The empty bar: 20 kg, or 45 lb in a pound gym. */
export const BAR_WEIGHT: Record<WeightUnit, number> = { kg: 20, lb: 45 };

/**
 * Plate weight on each side of a barbell loaded to `total` (in `unit`), for
 * the "37.5 / side" line. Worked out in whole grams, so 22.56 kg shows
 * 1.28 / side, not 1.2799999999999994.
 */
export function platesPerSide(total: number, unit: WeightUnit = "kg"): number {
  const sideG = Math.round(
    (unitToGrams(total, unit) - unitToGrams(BAR_WEIGHT[unit], unit)) / 2,
  );
  return Math.max(0, gramsToUnit(sideG, unit));
}

/**
 * The number and unit a stored weight was most likely loaded in. The store
 * keeps grams only, and friends never see each other's `weightUnit`, so this
 * reads it off the weight. Multiples of 0.25 kg are kilograms. Otherwise a
 * weight within 0.025 lb of a half pound is pounds, which also covers Hevy
 * exports that round 135 lb to 61.23 kg.
 *
 * Some weights could be either, because Hevy exports 222 lb as 100.7 kg. A
 * multiple of 0.1 kg is pounds only on a 2.5 lb step, which ordinary plates can
 * load: 120.2 kg is 265 lb and 60.1 kg is 132.5 lb, but 100.7 kg stays kilos.
 */
export function loadedWeight(grams: number): {
  value: number;
  unit: WeightUnit;
} {
  if (grams % 250 !== 0) {
    const step = grams % 100 === 0 ? 2.5 : 0.5;
    const pounds = grams / GRAMS_PER_LB;
    const nearest = Math.round(pounds / step) * step;
    if (Math.abs(pounds - nearest) <= 0.025) {
      return { value: nearest, unit: "lb" };
    }
  }
  return { value: grams / 1000, unit: "kg" };
}
