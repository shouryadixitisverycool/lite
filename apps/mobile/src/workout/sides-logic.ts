import {
  type DoneAs,
  EVEN_SET,
  gramsToUnit,
  isExerciseKind,
  type Sides,
  type SplitFields,
  setVolumeG,
  type WeightUnit,
} from "@lite/core";
import { groupDigits } from "../friends/stats";
import type { WeightReps } from "./logic";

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

/**
 * Whether an exercise can be done one side at a time, so it has a setting for
 * how you do it. Timed and distance exercises have none.
 */
export function hasDoneAs(kind: string | null | undefined): boolean {
  return (
    countsSides(kind) || kind === "repsOnly" || kind === "assistedBodyweight"
  );
}

/** How an exercise of this kind can be done. `each` needs a volume to count twice. */
export function doneAsFor(kind: string, doneAs: DoneAs): DoneAs {
  if (!hasDoneAs(kind)) return "once";
  return doneAs === "each" && !countsSides(kind) ? "once" : doneAs;
}

const volumeG = ({ weightG, reps }: WeightReps, sides: Sides) =>
  setVolumeG({ ...EVEN_SET, completedAt: null, weightG, reps }, sides);

/**
 * The newest set with a weight and reps, as the sheet's example. A drop only if
 * there's no other. `sets` is oldest first. Skips split sets, because `sides`
 * doesn't change their volume.
 */
export function exampleSet(
  sets: readonly (WeightReps & Pick<SplitFields, "side"> & { type?: string })[],
): WeightReps | null {
  const counted = sets.filter((s) => s.side == null && volumeG(s, 1) > 0);
  return counted.findLast((s) => s.type !== "drop") ?? counted.at(-1) ?? null;
}

/** What one set counts for, like "20 × 10 × 2" and "400 kg". */
export function sidesMath(set: WeightReps, sides: Sides, unit: WeightUnit) {
  return {
    sum: `${gramsToUnit(set.weightG ?? 0, unit)} × ${set.reps}${sides === 2 ? " × 2" : ""}`,
    total: `${groupDigits(gramsToUnit(volumeG(set, sides), unit))} ${unit}`,
  };
}
