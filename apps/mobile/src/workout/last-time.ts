import {
  ANY_SIDE_LOGGED_SQL,
  type SplitFields,
  type SqlDatabase,
  settleSides,
  type Uuid,
} from "@lite/core";
import type { SetTime, WeightReps } from "./logic";

/** A set of last time. */
export type LastSet = WeightReps &
  SetTime &
  Pick<
    SplitFields,
    "side" | "otherWeightG" | "otherReps" | "otherCompletedAt"
  > & {
    type: string;
    completedAt: string;
  };

/**
 * The owner's completed sets of `exerciseId` from the most recently started workout other than
 * `workoutId` that has any, in position order, each with that workout's start. With `beforeMs`,
 * only workouts started before it count (a past workout's summary). Call it inside `store.read()`
 * or a transaction.
 */
// shortcut: no index on exercise_entries.exercise_id, so this walks the owner's entries (a few thousand after years). Add the index in a core migration if it shows up in a profile.
export async function readLastTime(
  db: SqlDatabase,
  ownerId: Uuid,
  exerciseId: Uuid,
  workoutId: Uuid,
  beforeMs: number | null = null,
): Promise<(LastSet & { startedAtMs: number | null })[]> {
  const sets = await db.all<LastSet & { startedAtMs: number | null }>(
    `SELECT type, side, weight_g AS weightG, reps, completed_at AS completedAt,
       other_weight_g AS otherWeightG, other_reps AS otherReps, other_completed_at AS otherCompletedAt,
       duration_s AS durationS,
       (SELECT started_at_ms FROM workouts w WHERE w.id = s.workout_id) AS startedAtMs
     FROM sets s
     WHERE ${ANY_SIDE_LOGGED_SQL} AND entry_id = (
       SELECT e.id FROM exercise_entries e JOIN workouts w ON w.id = e.workout_id
       WHERE e.owner_id = ? AND e.exercise_id = ? AND e.workout_id <> ?
         AND (? IS NULL OR w.started_at_ms < ?)
         AND EXISTS (SELECT 1 FROM sets s WHERE s.entry_id = e.id AND ${ANY_SIDE_LOGGED_SQL})
       ORDER BY w.started_at_ms DESC, e.position DESC
       LIMIT 1)
     ORDER BY position, id`,
    [ownerId, exerciseId, workoutId, beforeMs, beforeMs],
  );
  // Settled, a set with any side logged has a `completedAt`.
  return sets.map((s) => ({ ...s, ...settleSides(s) }) as typeof s);
}
