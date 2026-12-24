import { getLibraryExercise } from "../library/catalog.ts";
import type { StoredWorkout } from "../sync/store.ts";
import {
  createPrDetector,
  type ExercisePrBests,
  type ExerciseWorkoutsFromQuery,
  emptyExercisePrBests,
  type PriorExercisePrQuery,
} from "../workout/pr-detection.ts";
import type { DetectPrKinds } from "../workout/set-actions.ts";
import type { SqlDatabase } from "./driver.ts";
import { workoutCodec } from "./rows.ts";
import {
  ANY_SIDE_LOGGED_SQL,
  betterSideSql,
  SET_REPS_SQL,
  SPLIT_VOLUME_SQL,
  scaledOneRmSql,
} from "./volume.ts";

type PriorPrBestsRow = {
  max_weight_g: number | null;
  max_scaled_one_rm: number | null;
  max_volume: number | null;
  max_both_sides_volume: number | null;
  has_split_set: number | null;
  max_reps: number | null;
  max_duration_s: number | null;
  max_distance_m: number | null;
};

// The first two parameters are the library default (null when the exercise isn't
// in the library) and the exercise ID. The custom_exercises subquery doesn't
// depend on the outer row, so SQLite runs it at most once per statement.
//
// Unary `+` on `w.owner_id` and `s.owner_id` keeps the defensive owner check
// while preventing SQLite's planner (without ANALYZE) from picking `sets_owner`
// or `workouts_owner_*` over `exercise_entries_owner_exercise` -> PK -> `sets_entry`.
const SELECT_MAX_PROJECTION = `
SELECT
  MAX(${betterSideSql((w) => `CASE WHEN ${w} > 0 THEN ${w} END`)}) AS max_weight_g,
  MAX(${betterSideSql(scaledOneRmSql)}) AS max_scaled_one_rm,
  MAX(
    CASE
      WHEN s.side IS NOT NULL THEN NULLIF(${SPLIT_VOLUME_SQL}, 0)
      WHEN s.weight_g > 0 AND s.reps > 0 THEN
        s.weight_g * s.reps * COALESCE(
          e.sides,
          ?,
          (SELECT c.sides FROM custom_exercises c WHERE c.id = ?),
          1
        )
    END
  ) AS max_volume,
  MAX(
    CASE
      WHEN s.side IS NOT NULL THEN NULLIF(${SPLIT_VOLUME_SQL}, 0)
      WHEN s.weight_g > 0 AND s.reps > 0 THEN s.weight_g * s.reps * 2
    END
  ) AS max_both_sides_volume,
  MAX(s.side IS NOT NULL) AS has_split_set,
  MAX(${SET_REPS_SQL}) AS max_reps,
  MAX(CASE WHEN s.duration_s > 0 THEN s.duration_s END) AS max_duration_s,
  MAX(CASE WHEN s.distance_m > 0 THEN s.distance_m END) AS max_distance_m
FROM exercise_entries e
JOIN workouts w ON w.id = e.workout_id
JOIN sets s ON s.entry_id = e.id
WHERE e.owner_id = ?
  AND e.exercise_id = ?
  AND +w.owner_id = ?
  AND w.id != ?`;

const PRIOR_BY_MS_SQL = `${SELECT_MAX_PROJECTION}
  AND w.started_at_ms < ?
  AND +s.owner_id = ?
  AND ${ANY_SIDE_LOGGED_SQL}
  AND s.type != 'warmup'`;

const PRIOR_BY_FALLBACK_SQL = `${SELECT_MAX_PROJECTION}
  AND (w.started_at_ms IS NOT NULL OR w.started_at < ?)
  AND +s.owner_id = ?
  AND ${ANY_SIDE_LOGGED_SQL}
  AND s.type != 'warmup'`;

const WORKOUT_COLUMNS = workoutCodec.columns.map((c) => `w.${c}`).join(", ");

const WORKOUTS_FROM_BASE_SQL = `
SELECT DISTINCT ${WORKOUT_COLUMNS}
FROM exercise_entries e
JOIN workouts w ON w.id = e.workout_id
WHERE e.owner_id = ?
  AND e.exercise_id = ?
  AND +w.owner_id = ?
  AND w.id != ?`;

const WORKOUTS_FROM_BY_MS_SQL = `${WORKOUTS_FROM_BASE_SQL}
  AND (w.started_at_ms IS NULL OR w.started_at_ms >= ?)`;

const WORKOUTS_FROM_BY_FALLBACK_SQL = `${WORKOUTS_FROM_BASE_SQL}
  AND w.started_at_ms IS NULL
  AND w.started_at >= ?`;

function numOrNull(v: number | null | undefined): number | null {
  return v === null || v === undefined ? null : Number(v);
}

/**
 * Computes the owner's prior-workout PR baselines for one exercise in a single
 * indexed SQL query using `exercise_entries_owner_exercise`, `workouts`' PK,
 * and `sets_entry`. Safe to run inside a `SqliteSyncStore.transaction` on the
 * store's `SqlDatabase` connection.
 */
export async function readPriorExercisePrBests(
  db: SqlDatabase,
  query: PriorExercisePrQuery,
): Promise<ExercisePrBests> {
  const beforeMs = Date.parse(query.beforeStartedAt);
  const library = getLibraryExercise(query.exerciseId);
  const librarySides = library === null ? null : (library.sides ?? 1);
  const row = Number.isFinite(beforeMs)
    ? await db.get<PriorPrBestsRow>(PRIOR_BY_MS_SQL, [
        librarySides,
        query.exerciseId,
        query.ownerId,
        query.exerciseId,
        query.ownerId,
        query.excludeWorkoutId,
        beforeMs,
        query.ownerId,
      ])
    : await db.get<PriorPrBestsRow>(PRIOR_BY_FALLBACK_SQL, [
        librarySides,
        query.exerciseId,
        query.ownerId,
        query.exerciseId,
        query.ownerId,
        query.excludeWorkoutId,
        query.beforeStartedAt,
        query.ownerId,
      ]);

  if (!row) return emptyExercisePrBests();
  return {
    weight: numOrNull(row.max_weight_g),
    oneRm: numOrNull(row.max_scaled_one_rm),
    volume: numOrNull(row.max_volume),
    reps: numOrNull(row.max_reps),
    duration: numOrNull(row.max_duration_s),
    distance: numOrNull(row.max_distance_m),
    bothSidesVolume: numOrNull(row.max_both_sides_volume),
    hasSplitSet: Number(row.has_split_set ?? 0) === 1,
  };
}

/**
 * Lists the owner's workouts containing `exerciseId` with
 * `startedAt >= fromStartedAt` (excluding `excludeWorkoutId`) in a single
 * indexed SQL query using `exercise_entries_owner_exercise` and `workouts`' PK.
 */
export async function readExerciseWorkoutsFrom(
  db: SqlDatabase,
  query: ExerciseWorkoutsFromQuery,
): Promise<StoredWorkout[]> {
  const fromMs = Date.parse(query.fromStartedAt);
  const rows = Number.isFinite(fromMs)
    ? await db.all(WORKOUTS_FROM_BY_MS_SQL, [
        query.ownerId,
        query.exerciseId,
        query.ownerId,
        query.excludeWorkoutId,
        fromMs,
      ])
    : await db.all(WORKOUTS_FROM_BY_FALLBACK_SQL, [
        query.ownerId,
        query.exerciseId,
        query.ownerId,
        query.excludeWorkoutId,
        query.fromStartedAt,
      ]);

  return rows.map((row) => workoutCodec.decode(row));
}

/**
 * Fast SQLite-backed {@link DetectPrKinds} that reads all prior-workout PR
 * baselines in one indexed SQL query and layers in earlier sets of the current
 * workout from `tx`.
 */
export function createSqlitePrDetector(db: SqlDatabase): DetectPrKinds {
  return createPrDetector({
    loadPriorBest: (_tx, query) => readPriorExercisePrBests(db, query),
  });
}
