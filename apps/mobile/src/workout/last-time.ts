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

type LastSetRow = LastSet & { entryId: Uuid };

async function readLoggedSetsForEntries(
  db: SqlDatabase,
  entryIds: readonly Uuid[],
): Promise<Map<Uuid, LastSet[]>> {
  const byEntry = new Map<Uuid, LastSet[]>();
  if (entryIds.length === 0) return byEntry;
  const rows = await db.all<LastSetRow>(
    `SELECT s.entry_id AS entryId, s.type, s.side, s.weight_g AS weightG, s.reps,
       s.completed_at AS completedAt, s.other_weight_g AS otherWeightG,
       s.other_reps AS otherReps, s.other_completed_at AS otherCompletedAt,
       s.duration_s AS durationS
     FROM sets s INDEXED BY sets_entry
     WHERE s.entry_id IN (SELECT value FROM json_each(?))
       AND ${ANY_SIDE_LOGGED_SQL}
     ORDER BY s.position, s.id`,
    [JSON.stringify(entryIds)],
  );
  for (const { entryId, ...s } of rows) {
    // Settled, a set with any side logged has a `completedAt`.
    const settled = { ...s, ...settleSides(s) } as LastSet;
    let list = byEntry.get(entryId);
    if (!list) {
      list = [];
      byEntry.set(entryId, list);
    }
    list.push(settled);
  }
  return byEntry;
}

/**
 * The owner's completed sets for each exercise in `exerciseIds` from the most recently started
 * workout other than `workoutId` that has any, in position order. Call inside `store.read()` or
 * a transaction.
 *
 * First picks the single newest prior entry per exercise without probing `sets`. Only falls back
 * to an `EXISTS` scan for exercises whose newest prior entry has no logged sets.
 */
export async function readLastTimeBatch(
  db: SqlDatabase,
  ownerId: Uuid,
  exerciseIds: readonly Uuid[],
  workoutId: Uuid,
): Promise<Map<Uuid, LastSet[]>> {
  const result = new Map<Uuid, LastSet[]>();
  const uniqueIds = Array.from(new Set(exerciseIds));
  if (uniqueIds.length === 0) return result;
  for (const id of uniqueIds) result.set(id, []);

  const candidates = await db.all<{ exerciseId: Uuid; entryId: Uuid | null }>(
    `SELECT ids.value AS exerciseId, (
       SELECT e.id
       FROM exercise_entries e INDEXED BY exercise_entries_owner_exercise
       JOIN workouts w ON w.id = e.workout_id
       WHERE e.owner_id = ? AND e.exercise_id = ids.value AND e.workout_id <> ?
       ORDER BY w.started_at_ms DESC, e.position DESC
       LIMIT 1
     ) AS entryId
     FROM json_each(?) AS ids`,
    [ownerId, workoutId, JSON.stringify(uniqueIds)],
  );

  const candidateEntryIds: Uuid[] = [];
  for (const c of candidates) {
    if (c.entryId !== null) candidateEntryIds.push(c.entryId);
  }
  if (candidateEntryIds.length === 0) return result;

  const setsByEntry = await readLoggedSetsForEntries(db, candidateEntryIds);
  const fallbackExerciseIds: Uuid[] = [];
  for (const c of candidates) {
    if (c.entryId === null) continue;
    const sets = setsByEntry.get(c.entryId);
    if (sets && sets.length > 0) result.set(c.exerciseId, sets);
    else fallbackExerciseIds.push(c.exerciseId);
  }

  if (fallbackExerciseIds.length > 0) {
    const fallbackCandidates = await db.all<{
      exerciseId: Uuid;
      entryId: Uuid | null;
    }>(
      `SELECT ids.value AS exerciseId, (
         SELECT e.id
         FROM exercise_entries e INDEXED BY exercise_entries_owner_exercise
         JOIN workouts w ON w.id = e.workout_id
         WHERE e.owner_id = ? AND e.exercise_id = ids.value AND e.workout_id <> ?
           AND EXISTS (
             SELECT 1 FROM sets s INDEXED BY sets_entry
             WHERE s.entry_id = e.id AND ${ANY_SIDE_LOGGED_SQL}
           )
         ORDER BY w.started_at_ms DESC, e.position DESC
         LIMIT 1
       ) AS entryId
       FROM json_each(?) AS ids`,
      [ownerId, workoutId, JSON.stringify(fallbackExerciseIds)],
    );
    const fallbackEntryIds: Uuid[] = [];
    for (const c of fallbackCandidates) {
      if (c.entryId !== null) fallbackEntryIds.push(c.entryId);
    }
    if (fallbackEntryIds.length > 0) {
      const fallbackSets = await readLoggedSetsForEntries(db, fallbackEntryIds);
      for (const c of fallbackCandidates) {
        if (c.entryId === null) continue;
        result.set(c.exerciseId, fallbackSets.get(c.entryId) ?? []);
      }
    }
  }

  return result;
}

/**
 * The owner's completed sets of `exerciseId` from the most recently started workout other than
 * `workoutId` that has any, in position order. Call it inside `store.read()` or a transaction.
 */
export async function readLastTime(
  db: SqlDatabase,
  ownerId: Uuid,
  exerciseId: Uuid,
  workoutId: Uuid,
): Promise<LastSet[]> {
  const batch = await readLastTimeBatch(db, ownerId, [exerciseId], workoutId);
  return batch.get(exerciseId) ?? [];
}
