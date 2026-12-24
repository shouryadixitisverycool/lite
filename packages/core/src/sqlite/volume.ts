import { getLibraryExercise } from "../library/catalog.ts";
import { defaultSidesFrom } from "../library/sides.ts";
import { normalizeSides } from "../protocol/sides.ts";
import type { Sides, Uuid } from "../protocol/types.ts";
import type { SqlDatabase, SqlRow } from "./driver.ts";
import { numOrNull } from "./rows.ts";

const LOOKUP_CHUNK_SIZE = 500;

/**
 * Volume columns for a query over `sets s` and `exercise_entries e` that groups
 * by `e.exercise_id`. SQL applies the entries' own overrides. Volume that
 * depends on the exercise's default comes back unmultiplied in its own column,
 * and {@link groupVolumeG} finishes it in JS.
 *
 * That keeps library defaults out of the database, so there is no copy to
 * refresh when `libraryVersion` changes, and it costs one default lookup per
 * exercise rather than one per set.
 */
export const VOLUME_COLUMNS_SQL = `
  COALESCE(
    SUM(
      CASE WHEN e.sides IS NULL AND s.weight_g > 0 AND s.reps > 0
        THEN s.weight_g * s.reps ELSE 0 END
    ),
    0
  ) AS default_sides_volume_g,
  COALESCE(
    SUM(
      CASE WHEN e.sides IS NOT NULL AND s.weight_g > 0 AND s.reps > 0
        THEN s.weight_g * s.reps * e.sides ELSE 0 END
    ),
    0
  ) AS override_volume_g`;

/**
 * The set that `sets s` counts under: itself, or for a drop, the set above it.
 * Drops with none above count as one, under their entry. Counting distinct ones
 * counts a set and its drops once. The rule is `groupSets` in `workout/drops.ts`.
 */
export const SET_GROUP_SQL = `
  CASE WHEN s.type != 'drop' THEN s.id ELSE COALESCE((
    SELECT h.id
    FROM sets h INDEXED BY sets_entry
    WHERE h.entry_id = s.entry_id
      AND +h.owner_id = s.owner_id
      AND h.type != 'drop'
      AND (h.position, h.id) < (s.position, s.id)
    ORDER BY h.position DESC, h.id DESC
    LIMIT 1
  ), s.entry_id) END`;

export interface VolumeColumns {
  /** Weight x reps of entries without an override, before their default applies. */
  default_sides_volume_g: number;
  /** Effective volume of entries that override `sides`. */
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
 * Loads the default sides of `exerciseIds`, whoever owns them: a friend's
 * entries point at the friend's own custom exercises, and IDs are unique across
 * owners. Reads `custom_exercises` by primary key, only for IDs that aren't in
 * the library.
 */
export async function readDefaultSides(
  db: SqlDatabase,
  exerciseIds: Iterable<Uuid>,
): Promise<DefaultSidesOf> {
  const customIds = Array.from(new Set(exerciseIds)).filter(
    (id) => getLibraryExercise(id) === null,
  );
  const customSides = new Map<Uuid, Sides | null>();
  for (let i = 0; i < customIds.length; i += LOOKUP_CHUNK_SIZE) {
    const chunk = customIds.slice(i, i + LOOKUP_CHUNK_SIZE);
    const rows = await db.all<{ id: string; sides: number }>(
      `SELECT id, sides FROM custom_exercises WHERE id IN (${chunk.map(() => "?").join(", ")})`,
      chunk,
    );
    for (const row of rows) {
      customSides.set(String(row.id), normalizeSides(Number(row.sides)));
    }
  }
  return (exerciseId) =>
    defaultSidesFrom(exerciseId, customSides.get(exerciseId));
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

const FINISHED_TOTALS_SQL = `
SELECT
  e.exercise_id AS exercise_id,
  COUNT(DISTINCT ${SET_GROUP_SQL}) AS completed_sets,
  ${VOLUME_COLUMNS_SQL}
FROM workouts w INDEXED BY workouts_owner_finished
JOIN exercise_entries e INDEXED BY exercise_entries_workout ON e.workout_id = w.id
JOIN sets s INDEXED BY sets_entry ON s.entry_id = e.id
WHERE w.owner_id = ?
  AND w.finished_at IS NOT NULL
  AND +e.owner_id = ?
  AND +s.owner_id = ?
  AND s.completed_at IS NOT NULL`;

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
  const rows = range
    ? await db.all<SetTotalsRow>(
        `${FINISHED_TOTALS_SQL}
  AND w.started_at_ms >= ?
  AND w.started_at_ms <= ?${range.sharedOnly ? "\n  AND w.private = 0" : ""}
GROUP BY e.exercise_id`,
        [ownerId, ownerId, ownerId, range.sinceMs, range.untilMs],
      )
    : await db.all<SetTotalsRow>(
        `${FINISHED_TOTALS_SQL}
GROUP BY e.exercise_id`,
        [ownerId, ownerId, ownerId],
      );
  return sumTotals(db, rows);
}

const WORKOUT_TOTALS_SQL = `
SELECT
  e.exercise_id AS exercise_id,
  COUNT(DISTINCT ${SET_GROUP_SQL}) AS completed_sets,
  COALESCE(SUM(CASE WHEN s.reps > 0 THEN s.reps ELSE 0 END), 0) AS total_reps,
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
