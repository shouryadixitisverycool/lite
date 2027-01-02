// A finished workout with what `liftsOf` needs to say what each exercise beat.
import {
  type ExercisePrBests,
  readCustomExercises,
  readPriorExercisePrBests,
  readSelfWorkoutDetail,
  type SqlDatabase,
  type Uuid,
} from "@lite/core";

export async function readFinished(
  db: SqlDatabase,
  ownerId: Uuid,
  workoutId: Uuid,
) {
  const detail = await readSelfWorkoutDetail(db, { ownerId, workoutId });
  if (!detail) return null;
  // The old bests for each exercise that set a record, to say what it beat.
  const before: Record<Uuid, ExercisePrBests> = {};
  for (const e of detail.entries) {
    if (!e.sets.some((s) => s.prKinds.length > 0)) continue;
    before[e.id] = await readPriorExercisePrBests(db, {
      ownerId,
      exerciseId: e.exerciseId,
      beforeStartedAt: detail.workout.startedAt,
      excludeWorkoutId: detail.workout.id,
    });
  }
  const custom = await readCustomExercises(db, ownerId, {
    includeArchived: true,
  });
  return { ...detail, before, custom };
}
