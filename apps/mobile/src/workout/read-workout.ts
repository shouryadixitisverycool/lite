import {
  ANY_SIDE_LOGGED_SQL,
  type Sides,
  type SplitFields,
  type SqlDatabase,
  type Uuid,
} from "@lite/core";
import { type LastSet, readLastTimeBatch } from "./last-time";
import type { SetTime } from "./logic";
import { isDone } from "./parts";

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

/** Lightweight snapshot for the global provider (bar, start button, stopwatch). */
export interface RunningWorkoutSummary {
  id: Uuid;
  title: string;
  startedAt: string;
  openSetIds: ReadonlySet<Uuid>;
}

interface CachedExerciseHistory {
  lastTime: LastSet[];
  /** Distinct non-zero weights (grams) from other workouts, sorted ascending. Null until loaded. */
  historicalOwnWeightsG: number[] | null;
}

/**
 * Per-workout cache for other-workout exercise history (`lastTime` and other-workout `ownWeightsG`).
 * Invalidate on sync pulls/rejections, edits to other workouts, focus returns, or account switches.
 */
export interface ActiveWorkoutHistoryCache {
  invalidate(): void;
}

class HistoryCache implements ActiveWorkoutHistoryCache {
  private generation = 0;
  private ownerId: Uuid | null = null;
  private workoutId: Uuid | null = null;
  private byExercise = new Map<Uuid, CachedExerciseHistory>();

  invalidate(): void {
    this.generation++;
    this.ownerId = null;
    this.workoutId = null;
    this.byExercise.clear();
  }

  bind(ownerId: Uuid, workoutId: Uuid): number {
    if (this.ownerId !== ownerId || this.workoutId !== workoutId) {
      this.generation++;
      this.ownerId = ownerId;
      this.workoutId = workoutId;
      this.byExercise.clear();
    }
    return this.generation;
  }

  get(exerciseId: Uuid): CachedExerciseHistory | undefined {
    return this.byExercise.get(exerciseId);
  }

  setIfCurrent(
    generation: number,
    ownerId: Uuid,
    workoutId: Uuid,
    exerciseId: Uuid,
    entry: CachedExerciseHistory,
  ): void {
    if (
      this.generation !== generation ||
      this.ownerId !== ownerId ||
      this.workoutId !== workoutId
    )
      return;
    this.byExercise.set(exerciseId, entry);
  }
}

export function createActiveWorkoutHistoryCache(): ActiveWorkoutHistoryCache {
  return new HistoryCache();
}

export interface ReadActiveWorkoutOptions {
  /** Reuses historical `lastTime` and other-workout `ownWeightsG` across in-workout reads. */
  historyCache?: ActiveWorkoutHistoryCache;
  /** Whether to load `ownWeightsG` (defaults to true). Set false when the caller skips the 3D shelf. */
  includeOwnWeights?: boolean;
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

async function readHistoricalOwnWeightsBatch(
  db: SqlDatabase,
  ownerId: Uuid,
  exerciseIds: readonly Uuid[],
  workoutId: Uuid,
): Promise<Map<Uuid, number[]>> {
  const result = new Map<Uuid, number[]>();
  if (exerciseIds.length === 0) return result;
  const rows = await db.all<{
    exerciseId: Uuid;
    weightG: number | null;
    otherWeightG: number | null;
  }>(
    `SELECT DISTINCT e.exercise_id AS exerciseId, s.weight_g AS weightG, s.other_weight_g AS otherWeightG
     FROM exercise_entries e INDEXED BY exercise_entries_owner_exercise
     CROSS JOIN sets s INDEXED BY sets_entry ON s.entry_id = e.id
     WHERE e.owner_id = ?
       AND e.exercise_id IN (SELECT value FROM json_each(?))
       AND e.workout_id <> ?
       AND +s.owner_id = ?
       AND (s.weight_g != 0 OR s.other_weight_g != 0)`,
    [ownerId, JSON.stringify(exerciseIds), workoutId, ownerId],
  );
  const byExercise = new Map<Uuid, Set<number>>();
  for (const row of rows) {
    let set = byExercise.get(row.exerciseId);
    if (!set) {
      set = new Set<number>();
      byExercise.set(row.exerciseId, set);
    }
    if (row.weightG !== null && row.weightG !== 0) set.add(row.weightG);
    if (row.otherWeightG !== null && row.otherWeightG !== 0)
      set.add(row.otherWeightG);
  }
  for (const [exerciseId, weights] of byExercise) {
    result.set(
      exerciseId,
      Array.from(weights).sort((a, b) => a - b),
    );
  }
  return result;
}

function mergeOwnWeights(
  historical: readonly number[],
  current: ReadonlySet<number> | undefined,
): number[] {
  if (!current || current.size === 0) return [...historical];
  if (historical.length === 0) return Array.from(current).sort((a, b) => a - b);
  const merged = new Set(historical);
  for (const w of current) merged.add(w);
  return Array.from(merged).sort((a, b) => a - b);
}

/**
 * The owner's newest unfinished workout in minimal form, for the global provider.
 * Skips exercise history, lasting notes and outbox counts. Run inside `store.read()`.
 */
export async function readRunningWorkout(
  db: SqlDatabase,
  ownerId: Uuid,
): Promise<RunningWorkoutSummary | null> {
  const workout = await db.get<{
    id: Uuid;
    title: string;
    startedAt: string;
  }>(
    `SELECT id, title, started_at AS startedAt
     FROM workouts INDEXED BY workouts_owner_in_progress
     WHERE owner_id = ? AND finished_at IS NULL
     ORDER BY started_at_ms DESC, id DESC LIMIT 1`,
    [ownerId],
  );
  if (!workout) return null;
  const sets = await db.all<{
    id: Uuid;
    side: SplitFields["side"];
    completedAt: string | null;
    otherCompletedAt: string | null;
  }>(
    `SELECT s.id, s.side, s.completed_at AS completedAt, s.other_completed_at AS otherCompletedAt
     FROM sets s INDEXED BY sets_workout
     JOIN exercise_entries e ON e.id = s.entry_id
     WHERE s.workout_id = ? AND e.workout_id = ?`,
    [workout.id, workout.id],
  );
  const openSetIds = new Set<Uuid>();
  for (const s of sets) {
    if (!isDone(s)) openSetIds.add(s.id);
  }
  return {
    id: workout.id,
    title: workout.title,
    startedAt: workout.startedAt,
    openSetIds,
  };
}

/** The owner's newest unfinished workout, for the logging screen. Run it inside `store.read()`. */
export async function readActiveWorkout(
  db: SqlDatabase,
  ownerId: Uuid,
  options?: ReadActiveWorkoutOptions,
): Promise<WorkoutView | null> {
  const cache =
    options?.historyCache instanceof HistoryCache ? options.historyCache : null;
  const includeOwnWeights = options?.includeOwnWeights ?? true;

  const workout = await db.get<{
    id: Uuid;
    routineId: Uuid | null;
    title: string;
    notes: string | null;
    startedAt: string;
    private: number;
  }>(
    `SELECT id, routine_id AS routineId, title, notes, started_at AS startedAt, private
     FROM workouts INDEXED BY workouts_owner_in_progress
     WHERE owner_id = ? AND finished_at IS NULL
     ORDER BY started_at_ms DESC, id DESC LIMIT 1`,
    [ownerId],
  );
  if (!workout) {
    cache?.invalidate();
    return null;
  }

  const gen = cache ? cache.bind(ownerId, workout.id) : 0;

  // One statement at a time: expo-sqlite gives no ordering promise for overlapping calls on one connection.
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
     FROM sets INDEXED BY sets_workout WHERE workout_id = ? ORDER BY position, id`,
    [workout.id],
  );
  const unsynced = await db.get<{ n: number }>(
    `SELECT COUNT(DISTINCT o.row_id) AS n
     FROM sets s INDEXED BY sets_workout
     CROSS JOIN outbox o INDEXED BY outbox_row_id ON o.row_id = s.id
     WHERE s.workout_id = ? AND ${ANY_SIDE_LOGGED_SQL} AND o.entity = 'set'`,
    [workout.id],
  );

  const entryExerciseById = new Map<Uuid, Uuid>();
  const uniqueExerciseIds: Uuid[] = [];
  const seenExercises = new Set<Uuid>();
  for (const e of entries) {
    entryExerciseById.set(e.id, e.exerciseId);
    if (!seenExercises.has(e.exerciseId)) {
      seenExercises.add(e.exerciseId);
      uniqueExerciseIds.push(e.exerciseId);
    }
  }

  const setsByEntry = new Map<Uuid, SetRow[]>();
  const currentWeightsByExercise = new Map<Uuid, Set<number>>();
  for (const { entryId, prKinds, ...s } of sets) {
    let list = setsByEntry.get(entryId);
    if (!list) {
      list = [];
      setsByEntry.set(entryId, list);
    }
    list.push({ ...s, prKinds: parsePrKinds(prKinds) });

    if (includeOwnWeights) {
      const exerciseId = entryExerciseById.get(entryId);
      if (exerciseId) {
        if (s.weightG !== null && s.weightG !== 0) {
          let w = currentWeightsByExercise.get(exerciseId);
          if (!w) {
            w = new Set<number>();
            currentWeightsByExercise.set(exerciseId, w);
          }
          w.add(s.weightG);
        }
        if (s.otherWeightG !== null && s.otherWeightG !== 0) {
          let w = currentWeightsByExercise.get(exerciseId);
          if (!w) {
            w = new Set<number>();
            currentWeightsByExercise.set(exerciseId, w);
          }
          w.add(s.otherWeightG);
        }
      }
    }
  }

  const lastTimeByExercise = new Map<Uuid, LastSet[]>();
  const historicalOwnWeightsByExercise = new Map<Uuid, number[]>();
  const missingLastTimeIds: Uuid[] = [];
  const missingOwnWeightsIds: Uuid[] = [];

  for (const exerciseId of uniqueExerciseIds) {
    const cached = cache?.get(exerciseId);
    if (cached) {
      lastTimeByExercise.set(exerciseId, cached.lastTime);
      if (includeOwnWeights) {
        if (cached.historicalOwnWeightsG !== null) {
          historicalOwnWeightsByExercise.set(
            exerciseId,
            cached.historicalOwnWeightsG,
          );
        } else {
          missingOwnWeightsIds.push(exerciseId);
        }
      }
    } else {
      missingLastTimeIds.push(exerciseId);
      if (includeOwnWeights) missingOwnWeightsIds.push(exerciseId);
    }
  }

  if (missingLastTimeIds.length > 0) {
    const fetchedLastTime = await readLastTimeBatch(
      db,
      ownerId,
      missingLastTimeIds,
      workout.id,
    );
    for (const exerciseId of missingLastTimeIds) {
      lastTimeByExercise.set(exerciseId, fetchedLastTime.get(exerciseId) ?? []);
    }
  }

  if (missingOwnWeightsIds.length > 0) {
    const fetchedOwnWeights = await readHistoricalOwnWeightsBatch(
      db,
      ownerId,
      missingOwnWeightsIds,
      workout.id,
    );
    for (const exerciseId of missingOwnWeightsIds) {
      historicalOwnWeightsByExercise.set(
        exerciseId,
        fetchedOwnWeights.get(exerciseId) ?? [],
      );
    }
  }

  if (
    cache &&
    (missingLastTimeIds.length > 0 || missingOwnWeightsIds.length > 0)
  ) {
    const toCache = new Set([...missingLastTimeIds, ...missingOwnWeightsIds]);
    for (const exerciseId of toCache) {
      const existing = cache.get(exerciseId);
      cache.setIfCurrent(gen, ownerId, workout.id, exerciseId, {
        lastTime:
          lastTimeByExercise.get(exerciseId) ?? existing?.lastTime ?? [],
        historicalOwnWeightsG: includeOwnWeights
          ? (historicalOwnWeightsByExercise.get(exerciseId) ?? [])
          : (existing?.historicalOwnWeightsG ?? null),
      });
    }
  }

  const ownWeightsByExercise = new Map<Uuid, number[]>();
  if (includeOwnWeights) {
    for (const exerciseId of uniqueExerciseIds) {
      ownWeightsByExercise.set(
        exerciseId,
        mergeOwnWeights(
          historicalOwnWeightsByExercise.get(exerciseId) ?? [],
          currentWeightsByExercise.get(exerciseId),
        ),
      );
    }
  }

  const views: EntryView[] = entries.map((e) => ({
    ...e,
    sets: setsByEntry.get(e.id) ?? [],
    lastTime: [...(lastTimeByExercise.get(e.exerciseId) ?? [])],
    ownWeightsG: includeOwnWeights
      ? [...(ownWeightsByExercise.get(e.exerciseId) ?? [])]
      : [],
  }));

  return {
    ...workout,
    private: workout.private === 1,
    entries: views,
    unsynced: unsynced?.n ?? 0,
  };
}
