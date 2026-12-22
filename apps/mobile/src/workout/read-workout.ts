import type { SqlDatabase, Uuid } from "@lite/core";
import { readLastTime } from "./last-time";
import type { WeightReps } from "./logic";

export type SetRow = WeightReps & {
  id: Uuid;
  type: string;
  completedAt: string | null;
  /** The PRs this set holds right now. Recomputes change them; only a live tap celebrates. */
  prKinds: string[];
};

export interface EntryView {
  id: Uuid;
  exerciseId: Uuid;
  restSeconds: number | null;
  notes: string | null;
  sets: SetRow[];
  lastTime: WeightReps[];
}

export interface WorkoutView {
  id: Uuid;
  title: string;
  notes: string | null;
  startedAt: string;
  entries: EntryView[];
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
    title: string;
    notes: string | null;
    startedAt: string;
  }>(
    `SELECT id, title, notes, started_at AS startedAt FROM workouts
     WHERE owner_id = ? AND finished_at IS NULL
     ORDER BY started_at_ms DESC, id DESC LIMIT 1`,
    [ownerId],
  );
  if (!workout) return null;
  const entries = await db.all<{
    id: Uuid;
    exerciseId: Uuid;
    restSeconds: number | null;
    notes: string | null;
  }>(
    `SELECT id, exercise_id AS exerciseId, rest_seconds AS restSeconds, notes FROM exercise_entries
     WHERE workout_id = ? ORDER BY position, id`,
    [workout.id],
  );
  const sets = await db.all<
    Omit<SetRow, "prKinds"> & { entryId: Uuid; prKinds: unknown }
  >(
    `SELECT id, entry_id AS entryId, type, weight_g AS weightG, reps, completed_at AS completedAt,
       pr_kinds_json AS prKinds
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
        .map(({ entryId: _, prKinds, ...s }) => ({
          ...s,
          prKinds: parsePrKinds(prKinds),
        })),
      lastTime: await readLastTime(db, ownerId, e.exerciseId, workout.id),
    });
  }
  return { ...workout, entries: views };
}
