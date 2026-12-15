/** Weights are stored as integer grams (data-model.md). Converts on commit. */
export function kgToGrams(kg: number): number {
  return Math.round(kg * 1000);
}

// shortcut: kg only. Pound step sizes are open question 2 in docs/UI.md, add them once someone checks real gyms.
const SMALL_STEP_KG = new Map([
  ["barbell", 2.5],
  ["dumbbell", 2],
  ["machine", 5],
]);

/**
 * Stepper step sizes for an exercise's `equipment` (Flexify's values).
 * Other or missing equipment gets the barbell step.
 */
export function stepSizesKg(equipment: string | null): {
  small: number;
  big: number;
} {
  const small = (equipment !== null && SMALL_STEP_KG.get(equipment)) || 2.5;
  return { small, big: small * 2 };
}

export const BAR_KG = 20;

/** Plate weight on each side of a barbell loaded to `totalKg`, for the "37.5 / side" line. */
export function platesPerSideKg(totalKg: number): number {
  return Math.max(0, (totalKg - BAR_KG) / 2);
}
