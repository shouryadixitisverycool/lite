import {
  gramsToUnit,
  isExerciseKind,
  type Sides,
  setVolumeG,
  type WeightUnit,
} from "@lite/core";
import type { WeightReps } from "./logic";
import { thousands } from "./summary-logic";

/**
 * Whether an exercise has a volume that `sides` can double. A time, a distance
 * or bare reps has none, and assistance isn't weight lifted. A kind from a
 * newer app gets the control, since its sets may well have a weight.
 */
export function countsSides(kind: string | null | undefined): boolean {
  if (!kind) return false;
  return (
    kind === "weightReps" ||
    kind === "weightedBodyweight" ||
    !isExerciseKind(kind)
  );
}

/** The newest set with a weight and reps, as the sheet's example. A drop only if there's no other. `sets` is oldest first. */
export function exampleSet(
  sets: readonly (WeightReps & { type?: string })[],
): WeightReps | null {
  const counted = sets.filter((s) => setVolumeG(s, 1) > 0);
  return counted.findLast((s) => s.type !== "drop") ?? counted.at(-1) ?? null;
}

/** What one set counts for, like "20 × 10 × 2" and "400 kg". */
export function sidesMath(set: WeightReps, sides: Sides, unit: WeightUnit) {
  return {
    sum: `${gramsToUnit(set.weightG ?? 0, unit)} × ${set.reps}${sides === 2 ? " × 2" : ""}`,
    total: `${thousands(gramsToUnit(setVolumeG(set, sides), unit))} ${unit}`,
  };
}
