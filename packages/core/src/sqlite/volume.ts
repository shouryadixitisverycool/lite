import {
  ALL_LIBRARY_EXERCISES,
  getLibraryExercise,
} from "../library/catalog.ts";
import { normalizeSides } from "../protocol/sides.ts";
import type { Sides, Uuid } from "../protocol/types.ts";
import {
  type ExerciseRules,
  exerciseRulesFrom,
} from "../workout/pr-detection.ts";
import type { SqlDatabase, SqlRow } from "./driver.ts";
import { numOrNull } from "./rows.ts";

const LOOKUP_CHUNK_SIZE = 500;

/** True when the side in the `other_*` columns is logged. An open side's numbers are only a plan. */
export const OTHER_SIDE_DONE_SQL =
  "s.other_completed_at IS NOT NULL AND s.side IN ('left', 'right')";

/** `isAnySideLogged` for a query over `sets s`. The second half is a row `settleSides` hasn't swapped yet. */
export const ANY_SIDE_LOGGED_SQL = `(s.completed_at IS NOT NULL OR (${OTHER_SIDE_DONE_SQL}))`;

/**
 * The higher value of a set's logged sides, for a query over `sets s`. `expr`
 * builds a side's value from its weight and reps columns, and may give NULL.
 */
export function betterSideSql(
  expr: (weightG: string, reps: string) => string,
): string {
  const first = expr("s.weight_g", "s.reps");
  const other = expr("s.other_weight_g", "s.other_reps");
  return `CASE WHEN ${OTHER_SIDE_DONE_SQL}
    THEN CASE WHEN s.completed_at IS NULL THEN ${other}
      ELSE IFNULL(MAX(${first}, ${other}), COALESCE(${first}, ${other})) END
    ELSE ${first} END`;
}

/** Estimated 1RM times 30, so grams and reps stay whole numbers. */
export function scaledOneRmSql(weightG: string, reps: string): string {
  return `CASE WHEN ${weightG} > 0 AND ${reps} > 0 THEN
    CASE WHEN ${reps} = 1 THEN ${weightG} * 30 ELSE ${weightG} * (30 + ${reps}) END
  END`;
}

/**
 * Scaled 1RM, then weight, in one integer, so the highest key is the best lift.
 * The whole key can pass 2^53, so don't read it into JS.
 */
export const BEST_LIFT_KEY_SQL = betterSideSql(
  (weightG, reps) => `CASE WHEN ${weightG} > 0 AND ${reps} > 0 THEN
    (CASE WHEN ${reps} = 1 THEN 30 ELSE 30 + ${reps} END) * ${weightG} * 10000000 + ${weightG}
  END`,
);

/** The left plus the right of a split set, or the one side that's logged. */
export const SPLIT_VOLUME_SQL = `(
  CASE WHEN s.weight_g > 0 AND s.reps > 0
      AND (s.completed_at IS NOT NULL OR s.other_completed_at IS NULL)
      THEN s.weight_g * s.reps ELSE 0 END
  + CASE WHEN ${OTHER_SIDE_DONE_SQL} AND s.other_weight_g > 0 AND s.other_reps > 0
      THEN s.other_weight_g * s.other_reps ELSE 0 END
)`;

/**
 * When a logged set was last logged, in ms: the later of its two times. If the
 * second can't be parsed, the first counts. If the first can't, the workout's
 * start, `w.started_at_ms`, stands in for it.
 */
export const LAST_LOGGED_MS_SQL = `COALESCE(
  MAX(
    COALESCE(s.completed_at_ms, w.started_at_ms),
    CAST(ROUND((julianday(s.other_completed_at) - 2440587.5) * 86400000) AS INTEGER)
  ),
  s.completed_at_ms,
  w.started_at_ms
)`;

/** Reps of a logged set: the higher side of a split one. */
export const SET_REPS_SQL = betterSideSql(
  (_, reps) => `CASE WHEN ${reps} > 0 THEN ${reps} END`,
);

/**
 * Volume columns for a query over `sets s` and `exercise_entries e` that groups
 * by `e.exercise_id`. SQL applies the entries' own overrides, and adds up the
 * sides of split sets, which `sides` never multiplies. Volume that depends on
 * the exercise's default comes back unmultiplied in its own column, and
 * {@link groupVolumeG} finishes it in JS.
 *
 * That keeps library defaults out of the database, so there is no copy to
 * refresh when `libraryVersion` changes, and it costs one default lookup per
 * exercise rather than one per set.
 */
export const VOLUME_COLUMNS_SQL = `
  COALESCE(
    SUM(
      CASE WHEN e.sides IS NULL AND s.side IS NULL AND s.weight_g > 0 AND s.reps > 0
        THEN s.weight_g * s.reps ELSE 0 END
    ),
    0
  ) AS default_sides_volume_g,
  COALESCE(
    SUM(
      CASE
        WHEN s.side IS NOT NULL THEN ${SPLIT_VOLUME_SQL}
        WHEN e.sides IS NOT NULL AND s.weight_g > 0 AND s.reps > 0
          THEN s.weight_g * s.reps * e.sides
        ELSE 0
      END
    ),
    0
  ) AS override_volume_g`;

/**
 * Counts completed sets in `sets s`, each with its drops as one, without a temp
 * DISTINCT B-tree. Every completed non-drop leads its own group and counts as 1.
 * A completed drop counts as 1 iff no earlier completed set belongs to its drop
 * group, which holds iff the nearest earlier set in its entry that is either a
 * non-drop or completed does not exist or is uncompleted. The rule is
 * `groupSets` in `workout/drops.ts`.
 */
export const COUNT_SET_GROUPS_SQL = `COALESCE(SUM(
  CASE WHEN s.type != 'drop' THEN 1 ELSE COALESCE((
    SELECT h.completed_at IS NULL
    FROM sets h INDEXED BY sets_entry
    WHERE h.entry_id = s.entry_id
      AND +h.owner_id = s.owner_id
      AND (h.type != 'drop' OR h.completed_at IS NOT NULL)
      AND (h.position, h.id) < (s.position, s.id)
    ORDER BY h.position DESC, h.id DESC
    LIMIT 1
  ), 1) END
), 0)`;

const LIBRARY_SIDES_2_SQL = ALL_LIBRARY_EXERCISES.filter((e) => e.sides === 2)
  .map((e) => `'${e.id.replace(/'/g, "''")}'`)
  .join(", ");

export interface VolumeColumns {
  /** Weight x reps of entries without an override, before their default applies. */
  default_sides_volume_g: number;
  /** Effective volume of split sets, and of entries that override `sides`. */
  override_volume_g: number;
}

/** Effective volume of one `e.exercise_id` group. */
export function groupVolumeG(row: VolumeColumns, defaultSides: Sides): number {
  return (
    Number(row.default_sides_volume_g) * defaultSides +
    Number(row.override_volume_g)
  );
}

export type DefaultSidesOf = (exerciseId: Uuid) => Sides;

/**
 * Loads the rules of `exerciseIds`, whoever owns them: a friend's entries point
 * at the friend's own custom exercises, and IDs are unique across owners. Reads
 * `custom_exercises` by primary key, only for IDs that aren't in the library.
 */
export async function readExerciseRules(
  db: SqlDatabase,
  exerciseIds: Iterable<Uuid>,
): Promise<(exerciseId: Uuid) => ExerciseRules> {
  const customIds = Array.from(new Set(exerciseIds)).filter(
    (id) => getLibraryExercise(id) === null,
  );
  const custom = new Map<Uuid, { kind: string; sides: Sides | null }>();
  for (let i = 0; i < customIds.length; i += LOOKUP_CHUNK_SIZE) {
    const chunk = customIds.slice(i, i + LOOKUP_CHUNK_SIZE);
    const rows = await db.all<{ id: string; kind: string; sides: number }>(
      `SELECT id, kind, sides FROM custom_exercises WHERE id IN (${chunk.map(() => "?").join(", ")})`,
      chunk,
    );
    for (const row of rows) {
      custom.set(String(row.id), {
        kind: String(row.kind),
        sides: normalizeSides(Number(row.sides)),
      });
    }
  }
  return (exerciseId) => exerciseRulesFrom(exerciseId, custom.get(exerciseId));
}

/** The default sides of `exerciseIds`, from {@link readExerciseRules}. */
export async function readDefaultSides(
  db: SqlDatabase,
  exerciseIds: Iterable<Uuid>,
): Promise<DefaultSidesOf> {
  const rulesOf = await readExerciseRules(db, exerciseIds);
  return (exerciseId) => rulesOf(exerciseId).defaultSides;
}

export interface SetTotals {
  /** Completed sets, warm-ups included, each with its drops as one. */
  completedSets: number;
  /** Effective volume of those sets in gram-reps. */
  volumeG: number;
}

interface SetTotalsRow extends SqlRow, VolumeColumns {
  exercise_id: string | null;
  completed_sets: number;
}

async function sumTotals(
  db: SqlDatabase,
  rows: readonly SetTotalsRow[],
): Promise<SetTotals> {
  const defaultSidesOf = await readDefaultSides(
    db,
    rows.flatMap((r) =>
      r.exercise_id === null ? [] : [String(r.exercise_id)],
    ),
  );
  let completedSets = 0;
  let volumeG = 0;
  for (const row of rows) {
    completedSets += Number(row.completed_sets);
    volumeG += groupVolumeG(
      row,
      row.exercise_id === null ? 1 : defaultSidesOf(String(row.exercise_id)),
    );
  }
  return { completedSets, volumeG };
}

const FINISHED_TOTALS_GROUPED_SQL = `
SELECT
  e.exercise_id AS exercise_id,
  ${COUNT_SET_GROUPS_SQL} AS completed_sets,
  ${VOLUME_COLUMNS_SQL}
FROM workouts w INDEXED BY workouts_owner_finished
JOIN exercise_entries e INDEXED BY exercise_entries_workout ON e.workout_id = w.id
JOIN sets s INDEXED BY sets_entry ON s.entry_id = e.id
WHERE w.owner_id = ?
  AND w.finished_at IS NOT NULL
  AND +e.owner_id = ?
  AND +s.owner_id = ?
  AND s.completed_at IS NOT NULL`;

function finishedTotalsFlatSql(
  customSides2Count: number,
  range?: { sinceMs: number; untilMs: number; sharedOnly?: boolean },
): string {
  const twoSidedSql =
    customSides2Count === 0
      ? `e.exercise_id IN (${LIBRARY_SIDES_2_SQL})`
      : `(e.exercise_id IN (${LIBRARY_SIDES_2_SQL}) OR e.exercise_id IN (${Array.from({ length: customSides2Count }, () => "?").join(", ")}))`;
  return `
SELECT
  ${COUNT_SET_GROUPS_SQL} AS completed_sets,
  COALESCE(
    SUM(
      CASE
        WHEN s.side IS NOT NULL THEN ${SPLIT_VOLUME_SQL}
        WHEN s.weight_g > 0 AND s.reps > 0 THEN
          s.weight_g * s.reps * COALESCE(e.sides, CASE WHEN ${twoSidedSql} THEN 2 ELSE 1 END)
        ELSE 0
      END
    ),
    0
  ) AS volume_g
FROM workouts w INDEXED BY workouts_owner_finished
JOIN exercise_entries e INDEXED BY exercise_entries_workout ON e.workout_id = w.id
JOIN sets s INDEXED BY sets_entry ON s.entry_id = e.id
WHERE w.owner_id = ?
  AND w.finished_at IS NOT NULL
  AND +e.owner_id = ?
  AND +s.owner_id = ?
  AND s.completed_at IS NOT NULL${
    range
      ? `\n  AND w.started_at_ms >= ?\n  AND w.started_at_ms <= ?${range.sharedOnly ? "\n  AND w.private = 0" : ""}`
      : ""
  }`;
}

/**
 * Totals across an owner's finished workouts, optionally only those started in
 * `[sinceMs, untilMs]`. Sets whose entry is missing locally don't count.
 * `sharedOnly` leaves out private workouts.
 */
export async function readFinishedSetTotals(
  db: SqlDatabase,
  ownerId: Uuid,
  range?: { sinceMs: number; untilMs: number; sharedOnly?: boolean },
): Promise<SetTotals> {
  const customSides2Rows = await db.all<{ id: string }>(
    "SELECT id FROM custom_exercises WHERE owner_id = ? AND sides = 2",
    [ownerId],
  );
  const customSides2 = customSides2Rows
    .map((r) => String(r.id))
    .filter((id) => getLibraryExercise(id) === null);

  if (customSides2.length <= LOOKUP_CHUNK_SIZE) {
    const params = range
      ? [
          ...customSides2,
          ownerId,
          ownerId,
          ownerId,
          range.sinceMs,
          range.untilMs,
        ]
      : [...customSides2, ownerId, ownerId, ownerId];
    const row = await db.get<{ completed_sets: number; volume_g: number }>(
      finishedTotalsFlatSql(customSides2.length, range),
      params,
    );
    return {
      completedSets: Number(row?.completed_sets ?? 0),
      volumeG: Number(row?.volume_g ?? 0),
    };
  }

  const rows = range
    ? await db.all<SetTotalsRow>(
        `${FINISHED_TOTALS_GROUPED_SQL}
  AND w.started_at_ms >= ?
  AND w.started_at_ms <= ?${range.sharedOnly ? "\n  AND w.private = 0" : ""}
GROUP BY e.exercise_id`,
        [ownerId, ownerId, ownerId, range.sinceMs, range.untilMs],
      )
    : await db.all<SetTotalsRow>(
        `${FINISHED_TOTALS_GROUPED_SQL}
GROUP BY e.exercise_id`,
        [ownerId, ownerId, ownerId],
      );
  return sumTotals(db, rows);
}

const WORKOUT_TOTALS_SQL = `
SELECT
  e.exercise_id AS exercise_id,
  ${COUNT_SET_GROUPS_SQL} AS completed_sets,
  COALESCE(SUM(${SET_REPS_SQL}), 0) AS total_reps,
  ${VOLUME_COLUMNS_SQL}
FROM sets s INDEXED BY sets_workout
LEFT JOIN exercise_entries e ON e.id = s.entry_id
WHERE s.workout_id = ?
  AND +s.owner_id = ?
  AND s.completed_at IS NOT NULL
GROUP BY e.exercise_id`;

/**
 * Totals of one workout. Unlike {@link readFinishedSetTotals} this counts sets
 * whose entry is missing, once each, the same as the workout's own summary.
 */
export async function readWorkoutSetTotals(
  db: SqlDatabase,
  ownerId: Uuid,
  workoutId: Uuid,
): Promise<SetTotals & { reps: number }> {
  const rows = await db.all<SetTotalsRow & { total_reps: number }>(
    WORKOUT_TOTALS_SQL,
    [workoutId, ownerId],
  );
  return {
    ...(await sumTotals(db, rows)),
    reps: rows.reduce((sum, row) => sum + Number(row.total_reps), 0),
  };
}

const LAST_SET_SPLIT_SQL = `
SELECT s.side IS NOT NULL AS split
FROM exercise_entries e INDEXED BY exercise_entries_owner_exercise
JOIN workouts w ON w.id = e.workout_id
JOIN sets s INDEXED BY sets_entry ON s.entry_id = e.id
WHERE e.owner_id = ?
  AND e.exercise_id = ?
  AND +w.owner_id = ?
  AND ${ANY_SIDE_LOGGED_SQL}
  AND s.type != 'drop'
ORDER BY w.started_at_ms DESC, w.id DESC, ${LAST_LOGGED_MS_SQL} DESC,
  e.position DESC, e.id DESC, s.position DESC, s.id DESC
LIMIT 1`;

/**
 * True when the owner's last logged set of an exercise was a split one, leaving
 * out drops, which are even anyway. The next workout then starts it split, so
 * there's no setting to find.
 *
 * Call it inside the transaction that creates the entry, before creating it.
 */
export async function readLastSetWasSplit(
  db: SqlDatabase,
  options: { ownerId: Uuid; exerciseId: Uuid },
): Promise<boolean> {
  const { ownerId, exerciseId } = options;
  const row = await db.get<{ split: number }>(LAST_SET_SPLIT_SQL, [
    ownerId,
    exerciseId,
    ownerId,
  ]);
  return Number(row?.split ?? 0) === 1;
}

const LAST_ENTRY_SIDES_SQL = `
SELECT e.sides AS sides
FROM exercise_entries e INDEXED BY exercise_entries_owner_exercise
JOIN workouts w ON w.id = e.workout_id
WHERE e.owner_id = ?
  AND e.exercise_id = ?
  AND +w.owner_id = ?
ORDER BY w.started_at_ms DESC, w.id DESC, e.position DESC, e.id DESC
LIMIT 1`;

/**
 * The `sides` override on the owner's latest entry for an exercise, or null when
 * that entry has none or there is no entry. Pass it as `sides` when creating an
 * entry, so someone who logs each arm as its own set says so once.
 *
 * Call it inside the transaction that creates the entry, before creating it.
 */
export async function readLastEntrySides(
  db: SqlDatabase,
  options: { ownerId: Uuid; exerciseId: Uuid },
): Promise<Sides | null> {
  const { ownerId, exerciseId } = options;
  const row = await db.get<{ sides: number | null }>(LAST_ENTRY_SIDES_SQL, [
    ownerId,
    exerciseId,
    ownerId,
  ]);
  return row ? normalizeSides(numOrNull(row, "sides")) : null;
}
