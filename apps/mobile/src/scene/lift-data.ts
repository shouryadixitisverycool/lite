import {
  type ExerciseProgressRange,
  type ExerciseProgressResult,
  readExerciseProgress,
  type SqlDatabase,
  type Uuid,
} from "@lite/core";
import { useCallback } from "react";
import { useAppStore } from "@/data/app-store";
import { useSelfRead } from "@/history/use-self-read";
import type { BlockSet } from "@/space/set-block";

/** How many past sessions stand behind the front one. Farther ones are lost in the air anyway. */
export const DEPTH_SESSIONS = 12;

export interface LiftData {
  range: ExerciseProgressRange;
  progress: ExerciseProgressResult;
  /** Done sets of the newest sessions, newest session first. */
  sessions: { workoutId: Uuid; startedMs: number; sets: BlockSet[] }[];
}

export async function readLiftSessions(
  db: SqlDatabase,
  ownerId: Uuid,
  exerciseId: Uuid,
  limit = DEPTH_SESSIONS,
): Promise<LiftData["sessions"]> {
  const rows = await db.all<{
    workoutId: Uuid;
    startedMs: number;
    weightG: number | null;
    reps: number | null;
  }>(
    `SELECT s.workout_id AS workoutId, w.started_at_ms AS startedMs, s.weight_g AS weightG, s.reps
     FROM sets s
     JOIN exercise_entries e ON e.id = s.entry_id
     JOIN workouts w ON w.id = s.workout_id
     WHERE e.owner_id = ? AND e.exercise_id = ? AND s.completed_at IS NOT NULL
       AND s.type <> 'warmup' AND w.finished_at IS NOT NULL AND w.id IN (
         SELECT DISTINCT e2.workout_id FROM exercise_entries e2
         JOIN workouts w2 ON w2.id = e2.workout_id
         WHERE e2.owner_id = ? AND e2.exercise_id = ? AND w2.finished_at IS NOT NULL
         ORDER BY w2.started_at_ms DESC LIMIT ?)
     ORDER BY w.started_at_ms DESC, w.id, e.position, s.position, s.id`,
    [ownerId, exerciseId, ownerId, exerciseId, limit],
  );
  const out: LiftData["sessions"] = [];
  for (const r of rows) {
    let last = out.at(-1);
    if (last?.workoutId !== r.workoutId) {
      last = { workoutId: r.workoutId, startedMs: r.startedMs, sets: [] };
      out.push(last);
    }
    last.sets.push({ weightG: r.weightG, reps: r.reps });
  }
  return out;
}

export function useLift(exerciseId: Uuid, range: ExerciseProgressRange) {
  const app = useAppStore();
  const read = useCallback(
    async (db: SqlDatabase, nowMs: number): Promise<LiftData> => ({
      range,
      progress: await readExerciseProgress(db, {
        ownerId: app.ownerId,
        exerciseId,
        nowMs,
        range,
      }),
      sessions: await readLiftSessions(db, app.ownerId, exerciseId),
    }),
    [app.ownerId, exerciseId, range],
  );
  return useSelfRead(read, "Couldn't load progress");
}
