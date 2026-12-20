import {
  type ExercisePrBests,
  readPriorExercisePrBests,
  type SqlDatabase,
  type Uuid,
} from "@lite/core";
import { readLastTime } from "./last-time";
import type { WeightReps } from "./logic";

export interface HistoryRow {
  id: Uuid;
  title: string;
  startedAtMs: number;
  finishedAtMs: number;
  /** Logged sets. */
  sets: number;
  volumeG: number;
  hasPr: boolean;
}

/** The owner's finished workouts, newest first, with their totals. Run it inside `store.read()`. */
// shortcut: reads every finished workout at once (a few hundred rows after years). Page it if the list gets slow to open.
export async function readHistory(
  db: SqlDatabase,
  ownerId: Uuid,
): Promise<HistoryRow[]> {
  const rows = await db.all<{
    id: Uuid;
    title: string;
    startedAt: string;
    startedAtMs: number | null;
    finishedAt: string;
    sets: number;
    volumeG: number;
    hasPr: number;
  }>(
    `SELECT w.id, w.title, w.started_at AS startedAt, w.started_at_ms AS startedAtMs,
       w.finished_at AS finishedAt, COUNT(s.id) AS sets,
       COALESCE(SUM(COALESCE(s.weight_g, 0) * COALESCE(s.reps, 0)), 0) AS volumeG,
       COALESCE(MAX(s.pr_kinds_json <> '[]'), 0) AS hasPr
     FROM workouts w LEFT JOIN sets s ON s.workout_id = w.id AND s.completed_at IS NOT NULL
     WHERE w.owner_id = ? AND w.finished_at IS NOT NULL
     GROUP BY w.id ORDER BY w.started_at_ms DESC, w.id DESC`,
    [ownerId],
  );
  return rows.map(({ startedAt, finishedAt, hasPr, ...r }) => ({
    ...r,
    startedAtMs: r.startedAtMs ?? Date.parse(startedAt),
    finishedAtMs: Date.parse(finishedAt),
    hasPr: hasPr === 1,
  }));
}

export type SummarySet = WeightReps & {
  id: Uuid;
  type: string;
  prKinds: string[];
};

export interface SummaryEntry {
  id: Uuid;
  exerciseId: Uuid;
  /** Logged sets only: Finish deletes the rest (spec call 22). */
  sets: SummarySet[];
  /** The exercise's sets from the last workout before this one. */
  lastTime: WeightReps[];
  lastTimeAtMs: number | null;
  /** The record kinds this workout's sets set, and the bests from before it. Null with no record. */
  records: { kinds: string[]; before: ExercisePrBests } | null;
}

export interface WorkoutSummary {
  id: Uuid;
  title: string;
  startedAtMs: number;
  /** Null while the workout is still going. */
  finishedAtMs: number | null;
  entries: SummaryEntry[];
}

/** One workout's summary, for the screen after Finish and for history. Null if it isn't the owner's. Run it inside `store.read()`. */
export async function readWorkoutSummary(
  db: SqlDatabase,
  ownerId: Uuid,
  workoutId: Uuid,
): Promise<WorkoutSummary | null> {
  const w = await db.get<{
    title: string;
    startedAt: string;
    startedAtMs: number | null;
    finishedAt: string | null;
  }>(
    `SELECT title, started_at AS startedAt, started_at_ms AS startedAtMs, finished_at AS finishedAt
     FROM workouts WHERE id = ? AND owner_id = ?`,
    [workoutId, ownerId],
  );
  if (!w) return null;
  const startedAtMs = w.startedAtMs ?? Date.parse(w.startedAt);
  const entries = await db.all<{ id: Uuid; exerciseId: Uuid }>(
    `SELECT id, exercise_id AS exerciseId FROM exercise_entries
     WHERE workout_id = ? ORDER BY position, id`,
    [workoutId],
  );
  const sets = await db.all<
    WeightReps & { id: Uuid; entryId: Uuid; type: string; prKindsJson: string }
  >(
    `SELECT id, entry_id AS entryId, type, weight_g AS weightG, reps, pr_kinds_json AS prKindsJson
     FROM sets WHERE workout_id = ? AND completed_at IS NOT NULL ORDER BY position, id`,
    [workoutId],
  );
  // One statement at a time: expo-sqlite gives no ordering promise for overlapping calls on one connection.
  const out: SummaryEntry[] = [];
  for (const e of entries) {
    const own = sets
      .filter((s) => s.entryId === e.id)
      .map(({ entryId: _, prKindsJson, ...s }) => ({
        ...s,
        prKinds: JSON.parse(prKindsJson) as string[],
      }));
    if (own.length === 0) continue;
    const lastTime = await readLastTime(
      db,
      ownerId,
      e.exerciseId,
      workoutId,
      startedAtMs,
    );
    const kinds = [...new Set(own.flatMap((s) => s.prKinds))];
    const before =
      kinds.length > 0
        ? await readPriorExercisePrBests(db, {
            ownerId,
            exerciseId: e.exerciseId,
            beforeStartedAt: w.startedAt,
            excludeWorkoutId: workoutId,
          })
        : null;
    out.push({
      ...e,
      sets: own,
      lastTime,
      lastTimeAtMs: lastTime[0]?.startedAtMs ?? null,
      records: before && { kinds, before },
    });
  }
  return {
    id: workoutId,
    title: w.title,
    startedAtMs,
    finishedAtMs: w.finishedAt === null ? null : Date.parse(w.finishedAt),
    entries: out,
  };
}
