import { MAX_OP_FIELDS_BYTES } from "../protocol/constants.ts";
import type {
  RoutineRightSide,
  RoutineSetTemplate,
  Uuid,
} from "../protocol/types.ts";
import { utf8ByteLength } from "../protocol/utf8.ts";
import { EVEN_SET, type StoredWorkoutSet } from "../sync/store.ts";
import { previousLift } from "./previous-performance.ts";
import {
  hasTwoSides,
  isSplit,
  type SideLift,
  type SplitFields,
} from "./split-sets.ts";

// Sides of sets that are only planned: in a routine, and in a workout made from
// a routine or another workout.

/** A split set with nothing logged. The left goes first, as in every open set. */
export function plannedSplit(left: SideLift, right: SideLift): SplitFields {
  return {
    weightG: left.weightG,
    reps: left.reps,
    completedAt: null,
    side: "left",
    otherWeightG: right.weightG,
    otherReps: right.reps,
    otherCompletedAt: null,
  };
}

/**
 * A logged set as the plan for doing it again. A side its owner hadn't done yet
 * takes the numbers of the one they had.
 */
export function planFromLogged(set: SplitFields): SplitFields {
  if (hasTwoSides(set))
    return plannedSplit(previousLift(set, "left"), previousLift(set, "right"));
  const { weightG, reps, side } = set;
  return { ...EVEN_SET, weightG, reps, completedAt: null, side };
}

/** The same for a set that has to start even. It takes the left side's numbers. */
export function planEven(set: SplitFields): SplitFields {
  return { ...EVEN_SET, ...routineLeftLift(set), completedAt: null };
}

/**
 * The right side to plan in a routine for each of an exercise's logged sets, or
 * null for an even one. Finish makes a one-sided set out of a skipped side, so
 * beside a set with both sides it's planned with both. An exercise with only
 * one-sided sets is done that way, and a routine can't say so. Its sets go in
 * even and start the way the exercise does.
 */
export function routineRightLifts(
  sets: readonly SplitFields[],
): (SideLift | null)[] {
  const twoSided = sets.some(hasTwoSides);
  return sets.map((set) =>
    twoSided && isSplit(set) ? previousLift(set, "right") : null,
  );
}

/** The left side, or the set's own numbers when it's even. */
export function routineLeftLift(set: SplitFields): SideLift {
  return previousLift(set, isSplit(set) ? "left" : null);
}

/**
 * A routine's `rightSides`, from its exercises and the right side of each set.
 * A set's number counts through every entry of its exercise, so an exercise
 * that's in the routine twice stays clear.
 *
 * Leaves out the last ones past the size limit of one operation. Those sets
 * start even.
 */
export function buildRightSides(
  exercises: readonly {
    exerciseId: Uuid;
    sets: readonly Pick<RoutineSetTemplate, "weightG" | "reps">[];
    /** One for each set. Null for an even one. */
    rights: readonly (SideLift | null)[];
  }[],
): RoutineRightSide[] {
  const items: RoutineRightSide[] = [];
  const counts = new Map<Uuid, number>();
  for (const { exerciseId, sets, rights } of exercises) {
    sets.forEach(({ weightG, reps }, i) => {
      const setNumber = (counts.get(exerciseId) ?? 0) + 1;
      counts.set(exerciseId, setNumber);
      const right = rights[i] ?? null;
      if (right === null) return;
      items.push({
        exerciseId,
        setNumber,
        weightG,
        reps,
        rightWeightG: right.weightG,
        rightReps: right.reps,
      });
    });
  }
  let bytes = utf8ByteLength(JSON.stringify({ rightSides: items }));
  while (bytes > MAX_OP_FIELDS_BYTES) {
    bytes -= utf8ByteLength(JSON.stringify(items.pop())) + 1;
  }
  return items;
}

/**
 * Finds the right side of a routine's sets. Call it once for each set, in the
 * routine's order. An app from before split sets rewrites `exercises` and leaves
 * `rightSides`, so an item only counts while the set still has its left values.
 */
export function createRightSideReader(
  rightSides: readonly RoutineRightSide[],
): (
  exerciseId: Uuid,
  set: Pick<StoredWorkoutSet, "weightG" | "reps">,
) => SideLift | null {
  const key = (exerciseId: Uuid, setNumber: number) =>
    `${exerciseId}:${setNumber}`;
  const items = new Map(
    rightSides.map((item) => [key(item.exerciseId, item.setNumber), item]),
  );
  const counts = new Map<Uuid, number>();
  return (exerciseId, set) => {
    const setNumber = (counts.get(exerciseId) ?? 0) + 1;
    counts.set(exerciseId, setNumber);
    const item = items.get(key(exerciseId, setNumber));
    if (!item || item.weightG !== set.weightG || item.reps !== set.reps)
      return null;
    return { weightG: item.rightWeightG, reps: item.rightReps };
  };
}
