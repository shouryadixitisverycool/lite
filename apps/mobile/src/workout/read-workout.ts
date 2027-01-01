import {
  ANY_SIDE_LOGGED_SQL,
  type Sides,
  type SplitFields,
  type SqlDatabase,
  type Uuid,
} from "@lite/core";
import { type LastSet, readLastTime } from "./last-time";
import type { SetTime } from "./logic";

export type SetRow = SplitFields &
  SetTime & {
    id: Uuid;
    type: string;
    completedAt: string | null;
    /** The PRs this set holds right now. Recomputes change them; only a live tap celebrates. */
    prKinds: string[];
  };

export interface EntryView {
  id: Uuid;
  exerciseId: Uuid;
  /** Neighbours with the same number are done as one. */
  supersetGroup: number | null;
  restSeconds: number | null;
  /** The note for this workout only. */
  notes: string | null;
  /** The note that stays with the exercise. */
  lastingNote: string | null;
  /** Its own override. Null follows the exercise's default. */
  sides: Sides | null;
  sets: SetRow[];
  lastTime: LastSet[];
  /** Every weight used for this exercise, in grams, so each has a place on the 3D shelf. */
  ownWeightsG: number[];
}

export interface WorkoutView {
  id: Uuid;
  /** The routine it was started from. */
  routineId: Uuid | null;
  title: string;
  notes: string | null;
  startedAt: string;
  /** Only you can see it. */
  private: boolean;
  entries: EntryView[];
  /** Logged sets of this workout still waiting in the outbox. */
  unsynced: number;
}

/** Parses the JSON `pr_kinds_json` column. A bad value reads as no PRs rather than breaking the screen. */
function parsePrKinds(raw: unknown): string[] {
  if (typeof raw !== "string" || raw.length === 0) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((k): k is string => typeof k === "string")
      : [];
  } catch {
    return [];
  }
}

/** The owner's newest unfinished workout, for the logging screen. Run it inside `store.read()`. */
export async function readActiveWorkout(
  db: SqlDatabase,
  ownerId: Uuid,
): Promise<WorkoutView | null> {
  const workout = await db.get<{
    id: Uuid;
    routineId: Uuid | null;
    title: string;
    notes: string | null;
    startedAt: string;
    private: number;
  }>(
    `SELECT id, routine_id AS routineId, title, notes, started_at AS startedAt, private FROM workouts
     WHERE owner_id = ? AND finished_at IS NULL
     ORDER BY started_at_ms DESC, id DESC LIMIT 1`,
    [ownerId],
  );
  if (!workout) return null;
  const entries = await db.all<{
    id: Uuid;
    exerciseId: Uuid;
    supersetGroup: number | null;
    restSeconds: number | null;
    notes: string | null;
    lastingNote: string | null;
    sides: Sides | null;
  }>(
    `SELECT e.id, e.exercise_id AS exerciseId, e.superset_group AS supersetGroup, e.rest_seconds AS restSeconds, e.notes, e.sides, n.text AS lastingNote
     FROM exercise_entries e
     LEFT JOIN exercise_notes n ON n.owner_id = ? AND n.exercise_id = e.exercise_id
     WHERE e.workout_id = ? ORDER BY e.position, e.id`,
    [ownerId, workout.id],
  );
  const sets = await db.all<
    Omit<SetRow, "prKinds"> & { entryId: Uuid; prKinds: unknown }
  >(
    `SELECT id, entry_id AS entryId, type, side, weight_g AS weightG, reps, duration_s AS durationS, completed_at AS completedAt,
       other_weight_g AS otherWeightG, other_reps AS otherReps, other_completed_at AS otherCompletedAt,
       pr_kinds_json AS prKinds
     FROM sets WHERE workout_id = ? ORDER BY position, id`,
    [workout.id],
  );
  const unsynced = await db.get<{ n: number }>(
    `SELECT COUNT(DISTINCT o.row_id) AS n FROM outbox o JOIN sets s ON s.id = o.row_id
     WHERE o.entity = 'set' AND s.workout_id = ? AND ${ANY_SIDE_LOGGED_SQL}`,
    [workout.id],
  );
  // One statement at a time: expo-sqlite gives no ordering promise for overlapping calls on one connection.
  const views: EntryView[] = [];
  for (const e of entries) {
    const lastTime = await readLastTime(db, ownerId, e.exerciseId, workout.id);
    const own = await db.all<{ weightG: number }>(
      `WITH own AS (
         SELECT weight_g, other_weight_g FROM sets WHERE entry_id IN (
           SELECT id FROM exercise_entries WHERE owner_id = ? AND exercise_id = ?))
       SELECT weight_g AS weightG FROM own WHERE weight_g != 0
       UNION SELECT other_weight_g FROM own WHERE other_weight_g != 0`,
      [ownerId, e.exerciseId],
    );
    views.push({
      ...e,
      sets: sets
        .filter((s) => s.entryId === e.id)
        .map(({ entryId: _, prKinds, ...s }) => ({
          ...s,
          prKinds: parsePrKinds(prKinds),
        })),
      lastTime,
      ownWeightsG: own.map((w) => w.weightG),
    });
  }
  return {
    ...workout,
    private: workout.private === 1,
    entries: views,
    unsynced: unsynced?.n ?? 0,
  };
}
