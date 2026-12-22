import { normalizeSides } from "../protocol/sides.ts";
import type { Sides, Uuid } from "../protocol/types.ts";
import type { StoredWorkoutSet } from "../sync/store.ts";
import {
  type CustomExerciseLookup,
  findCustomExercise,
  getLibraryExercise,
} from "./catalog.ts";

/**
 * An exercise's default sides, given the `sides` of its custom exercise row if
 * the caller has one. The library wins over a custom row with the same ID, and
 * an ID in neither is 1.
 */
export function defaultSidesFrom(
  exerciseId: Uuid,
  customSides: Sides | null | undefined,
): Sides {
  const library = getLibraryExercise(exerciseId);
  if (library !== null) return library.sides ?? 1;
  return normalizeSides(customSides) ?? 1;
}

/**
 * An exercise's default sides: what an entry without an override uses. Pass the
 * custom exercises of whoever logged the entry, archived ones included.
 */
export function resolveDefaultSides(
  exerciseId: Uuid,
  customExercises?: CustomExerciseLookup,
): Sides {
  return defaultSidesFrom(
    exerciseId,
    findCustomExercise(exerciseId, customExercises)?.sides,
  );
}

/**
 * How many times each set of `entry` counts toward volume: the entry's own
 * override, else its exercise's default, else 1.
 */
export function resolveEffectiveSides(
  entry: { readonly exerciseId: Uuid; readonly sides?: Sides | null },
  customExercises?: CustomExerciseLookup,
): Sides {
  return (
    normalizeSides(entry.sides) ??
    resolveDefaultSides(entry.exerciseId, customExercises)
  );
}

/**
 * One set's volume in gram-reps: weight x reps x sides, or 0 unless weight and
 * reps are both positive. Doesn't check whether the set is completed.
 */
export function setVolumeG(
  set: Pick<StoredWorkoutSet, "weightG" | "reps">,
  sides: Sides,
): number {
  const { weightG, reps } = set;
  if (weightG === null || weightG <= 0 || reps === null || reps <= 0) return 0;
  return weightG * reps * sides;
}
