import { getLibraryExercise } from "../library/catalog.ts";
import { normalizeSides } from "../protocol/sides.ts";
import type { Uuid } from "../protocol/types.ts";
import type { StoredWorkout } from "../sync/store.ts";
import {
  createPrDetector,
  type ExercisePrBests,
  type ExerciseWorkoutsFromQuery,
  type ExerciseWorkoutWithSets,
  emptyExercisePrBests,
  exerciseRulesFrom,
  type HelpedReps,
  type PriorExercisePrQuery,
} from "../workout/pr-detection.ts";
import type { DetectPrKinds } from "../workout/set-actions.ts";
import type { SqlDatabase } from "./driver.ts";
import { numOrNull as rowNumOrNull, setCodec, workoutCodec } from "./rows.ts";
import {
  ANY_SIDE_LOGGED_SQL,
  betterSideSql,
  OTHER_SIDE_DONE_SQL,
  SET_REPS_SQL,
  SPLIT_VOLUME_SQL,
  scaledOneRmSql,
} from "./volume.ts";

type PriorPrBestsRow = {
  max_weight_g: number | null;
  max_line_weight_g: number | null;
  max_scaled_one_rm: number | null;
  max_volume: number | null;
  max_both_sides_volume: number | null;
  has_split_set: number | null;
  max_reps: number | null;
  max_reps_without_help: number | null;
  max_duration_s: number | null;
  max_distance_m: number | null;
  custom_kind: string | null;
};

type HelpedRepsRow = { weight_g: number; reps: number };

// The first three parameters are the library default (null when the exercise
// isn't in the library) and the exercise ID, twice. The custom_exercises
// subqueries don't depend on the outer row, so SQLite runs each at most once per
// statement.
//
// Assisted exercises read the two columns that count help, and others the two
// that don't. `setPrMetrics` has the same rules.
//
// Unary `+` on `w.owner_id` and `s.owner_id` keeps the defensive owner check
// while preventing SQLite's planner (without ANALYZE) from picking `sets_owner`
// or `workouts_owner_*` over `exercise_entries_owner_exercise` -> PK -> `sets_entry`.
const SELECT_MAX_PROJECTION = `
SELECT
  MAX(${betterSideSql((w) => `CASE WHEN ${w} > 0 THEN ${w} END`)}) AS max_weight_g,
  MAX(${betterSideSql((w, reps) => `CASE WHEN ${w} > 0 OR ${reps} > 0 THEN IFNULL(${w}, 0) END`)}) AS max_line_weight_g,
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
  MAX(${betterSideSql((w, reps) => `CASE WHEN ${reps} > 0 AND IFNULL(${w}, 0) >= 0 THEN ${reps} END`)}) AS max_reps_without_help,
  MAX(CASE WHEN s.duration_s > 0 THEN s.duration_s END) AS max_duration_s,
  MAX(CASE WHEN s.distance_m > 0 THEN s.distance_m END) AS max_distance_m,
  (SELECT c.kind FROM custom_exercises c WHERE c.id = ?) AS custom_kind`;

const FROM_PRIOR_SETS = `
FROM exercise_entries e
JOIN workouts w ON w.id = e.workout_id
JOIN sets s ON s.entry_id = e.id
WHERE e.owner_id = ?
  AND e.exercise_id = ?
  AND +w.owner_id = ?
  AND w.id != ?`;

const BEFORE_MS_SQL = `
  AND w.started_at_ms < ?
  AND +s.owner_id = ?
  AND s.type != 'warmup'`;

const BEFORE_FALLBACK_SQL = `
  AND (w.started_at_ms IS NOT NULL OR w.started_at < ?)
  AND +s.owner_id = ?
  AND s.type != 'warmup'`;

const priorSql = (before: string) =>
  `${SELECT_MAX_PROJECTION}${FROM_PRIOR_SETS}${before}
  AND ${ANY_SIDE_LOGGED_SQL}`;

/** The most reps with each amount of help, from either side. */
const helpedRepsSql = (before: string) => `
SELECT weight_g, MAX(reps) AS reps FROM (
SELECT s.weight_g AS weight_g, MAX(s.reps) AS reps${FROM_PRIOR_SETS}${before}
  AND s.completed_at IS NOT NULL AND s.weight_g < 0 AND s.reps > 0
GROUP BY s.weight_g
UNION ALL
SELECT s.other_weight_g AS weight_g, MAX(s.other_reps) AS reps${FROM_PRIOR_SETS}${before}
  AND ${OTHER_SIDE_DONE_SQL} AND s.other_weight_g < 0 AND s.other_reps > 0
GROUP BY s.other_weight_g
)
GROUP BY weight_g`;

const PRIOR_BY_MS_SQL = priorSql(BEFORE_MS_SQL);
const PRIOR_BY_FALLBACK_SQL = priorSql(BEFORE_FALLBACK_SQL);
const HELPED_REPS_BY_MS_SQL = helpedRepsSql(BEFORE_MS_SQL);
const HELPED_REPS_BY_FALLBACK_SQL = helpedRepsSql(BEFORE_FALLBACK_SQL);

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

const SET_COLUMNS = setCodec.columns.map((c) => `s.${c} AS ${c}`).join(", ");

// CROSS JOIN locks the join order to e -> w -> s even after ANALYZE, so
// workouts outside the date range are filtered before probing `sets_entry`.
const WORKOUT_SETS_FROM_BASE_SQL = `
SELECT
  w.id AS w_id,
  w.started_at AS w_started_at,
  e.id AS e_id,
  e.position AS e_position,
  e.sides AS e_sides,
  ${SET_COLUMNS}
FROM exercise_entries e INDEXED BY exercise_entries_owner_exercise
CROSS JOIN workouts w ON w.id = e.workout_id
CROSS JOIN sets s INDEXED BY sets_entry ON s.entry_id = e.id
WHERE e.owner_id = ?
  AND e.exercise_id = ?
  AND +w.owner_id = ?
  AND w.id != ?
  AND +s.owner_id = ?`;

const WORKOUT_SETS_FROM_BY_MS_SQL = `${WORKOUT_SETS_FROM_BASE_SQL}
  AND (w.started_at_ms IS NULL OR w.started_at_ms >= ?)`;

const WORKOUT_SETS_FROM_BY_FALLBACK_SQL = `${WORKOUT_SETS_FROM_BASE_SQL}
  AND w.started_at_ms IS NULL
  AND w.started_at >= ?`;

function toNumberOrNull(v: number | null | undefined): number | null {
  return v === null || v === undefined ? null : Number(v);
}

/**
 * Computes the owner's prior-workout PR baselines for one exercise in a single
 * indexed SQL query using `exercise_entries_owner_exercise`, `workouts`' PK,
 * and `sets_entry`. An assisted exercise takes a second one. Safe to run inside a `SqliteSyncStore.transaction` on the
 * store's `SqlDatabase` connection.
 */
export async function readPriorExercisePrBests(
  db: SqlDatabase,
  query: PriorExercisePrQuery,
): Promise<ExercisePrBests> {
  const beforeMs = Date.parse(query.beforeStartedAt);
  const library = getLibraryExercise(query.exerciseId);
  const librarySides = library === null ? null : (library.sides ?? 1);
  const byMs = Number.isFinite(beforeMs);
  const where = [
    query.ownerId,
    query.exerciseId,
    query.ownerId,
    query.excludeWorkoutId,
    byMs ? beforeMs : query.beforeStartedAt,
    query.ownerId,
  ];
  const row = await db.get<PriorPrBestsRow>(
    byMs ? PRIOR_BY_MS_SQL : PRIOR_BY_FALLBACK_SQL,
    [librarySides, query.exerciseId, query.exerciseId, ...where],
  );

  if (!row) return emptyExercisePrBests();
  const { assisted } = exerciseRulesFrom(query.exerciseId, {
    kind: row.custom_kind,
  });
  const helpedReps = assisted
    ? await db.all<HelpedRepsRow>(
        byMs ? HELPED_REPS_BY_MS_SQL : HELPED_REPS_BY_FALLBACK_SQL,
        [...where, ...where],
      )
    : [];
  return {
    weight: toNumberOrNull(assisted ? row.max_line_weight_g : row.max_weight_g),
    oneRm: toNumberOrNull(row.max_scaled_one_rm),
    volume: toNumberOrNull(row.max_volume),
    reps: toNumberOrNull(assisted ? row.max_reps_without_help : row.max_reps),
    duration: toNumberOrNull(row.max_duration_s),
    distance: toNumberOrNull(row.max_distance_m),
    bothSidesVolume: toNumberOrNull(row.max_both_sides_volume),
    hasSplitSet: Number(row.has_split_set ?? 0) === 1,
    helpedReps: helpedReps.map(
      (r): HelpedReps => ({
        weightG: Number(r.weight_g),
        reps: Number(r.reps),
      }),
    ),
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
 * Loads all sets (eligible and ineligible, including unlogged split sets) of
 * `ownerId` for `exerciseId` across every workout with
 * `startedAt >= fromStartedAt` (excluding `excludeWorkoutId`), grouped by
 * workout in a single indexed SQL query (`exercise_entries_owner_exercise` ->
 * `workouts` PK -> `sets_entry`).
 */
export async function readExerciseWorkoutSetsFrom(
  db: SqlDatabase,
  query: ExerciseWorkoutsFromQuery,
): Promise<ExerciseWorkoutWithSets[]> {
  const fromMs = Date.parse(query.fromStartedAt);
  const rows = Number.isFinite(fromMs)
    ? await db.all(WORKOUT_SETS_FROM_BY_MS_SQL, [
        query.ownerId,
        query.exerciseId,
        query.ownerId,
        query.excludeWorkoutId,
        query.ownerId,
        fromMs,
      ])
    : await db.all(WORKOUT_SETS_FROM_BY_FALLBACK_SQL, [
        query.ownerId,
        query.exerciseId,
        query.ownerId,
        query.excludeWorkoutId,
        query.ownerId,
        query.fromStartedAt,
      ]);

  const byWorkout = new Map<Uuid, ExerciseWorkoutWithSets>();
  for (const row of rows) {
    const workoutId = String(row.w_id);
    let group = byWorkout.get(workoutId);
    if (!group) {
      group = {
        workout: {
          id: workoutId,
          startedAt: String(row.w_started_at),
        },
        sets: [],
      };
      byWorkout.set(workoutId, group);
    }
    group.sets.push({
      set: setCodec.decode(row),
      entry: {
        id: String(row.e_id),
        position: Number(row.e_position),
        sides: normalizeSides(rowNumOrNull(row, "e_sides")),
      },
    });
  }

  return [...byWorkout.values()];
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
