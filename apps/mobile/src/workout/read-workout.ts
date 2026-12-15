import type { SqlDatabase, Uuid } from "@lite/core";
import { readLastTime } from "./last-time";
import type { WeightReps } from "./logic";

export type SetRow = WeightReps & {
  id: Uuid;
  type: string;
  completedAt: string | null;
};

export interface EntryView {
  id: Uuid;
  exerciseId: Uuid;
  restSeconds: number | null;
  sets: SetRow[];
  lastTime: WeightReps[];
}

export interface WorkoutView {
  id: Uuid;
  entries: EntryView[];
}

/** The owner's newest unfinished workout, for the logging screen. Run it inside `store.read()`. */
export async function readActiveWorkout(
  db: SqlDatabase,
  ownerId: Uuid,
): Promise<WorkoutView | null> {
  const workout = await db.get<{ id: Uuid }>(
    `SELECT id FROM workouts WHERE owner_id = ? AND finished_at IS NULL
     ORDER BY started_at_ms DESC, id DESC LIMIT 1`,
    [ownerId],
  );
  if (!workout) return null;
  const entries = await db.all<{
    id: Uuid;
    exerciseId: Uuid;
    restSeconds: number | null;
  }>(
    `SELECT id, exercise_id AS exerciseId, rest_seconds AS restSeconds FROM exercise_entries
     WHERE workout_id = ? ORDER BY position, id`,
    [workout.id],
  );
  const sets = await db.all<SetRow & { entryId: Uuid }>(
    `SELECT id, entry_id AS entryId, type, weight_g AS weightG, reps, completed_at AS completedAt
     FROM sets WHERE workout_id = ? ORDER BY position, id`,
    [workout.id],
  );
  // One statement at a time: expo-sqlite gives no ordering promise for overlapping calls on one connection.
  const views: EntryView[] = [];
  for (const e of entries) {
    views.push({
      ...e,
      sets: sets
        .filter((s) => s.entryId === e.id)
        .map(({ entryId: _, ...s }) => s),
      lastTime: await readLastTime(db, ownerId, e.exerciseId, workout.id),
    });
  }
  return { id: workout.id, entries: views };
}
