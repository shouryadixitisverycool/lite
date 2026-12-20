import type { Uuid } from "../protocol/types.ts";
import type { StoredCustomExercise } from "../sync/store.ts";
import type { SqlDatabase } from "./driver.ts";
import { customExerciseCodec, selectSql } from "./rows.ts";

export interface ReadCustomExercisesOptions {
  /** Include archived custom exercises. Defaults to `false`. */
  includeArchived?: boolean | undefined;
}

const DEFAULT_RECENT_EXERCISES_LIMIT = 20;

const SELECT_CUSTOM_ACTIVE_SQL = `${selectSql(customExerciseCodec)} INDEXED BY custom_exercises_owner WHERE owner_id = ? AND archived = 0`;

const SELECT_CUSTOM_ALL_SQL = `${selectSql(customExerciseCodec)} INDEXED BY custom_exercises_owner WHERE owner_id = ?`;

function compareCustomByName(
  a: StoredCustomExercise,
  b: StoredCustomExercise,
): number {
  const aLower = a.name.toLowerCase();
  const bLower = b.name.toLowerCase();
  if (aLower !== bLower) return aLower < bLower ? -1 : 1;
  if (a.name !== b.name) return a.name < b.name ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

// Streams workouts newest-first from `workouts_owner_started` without a sort
// step, joining each workout's entries via `exercise_entries_workout` and
// stopping as soon as `LIMIT` distinct exercise IDs are collected. Unary `+`
// on `e.owner_id` keeps the defensive owner check without steering the planner
// toward `exercise_entries_owner`.
const SELECT_RECENT_EXERCISE_IDS_SQL = `
SELECT DISTINCT e.exercise_id
FROM workouts w INDEXED BY workouts_owner_started
JOIN exercise_entries e INDEXED BY exercise_entries_workout ON e.workout_id = w.id
WHERE w.owner_id = ?
  AND +e.owner_id = ?
ORDER BY w.started_at_ms DESC
LIMIT ?`;

/**
 * Reads an owner's custom exercises via the `custom_exercises_owner` index,
 * ordered case-insensitively by name (matching `mergeExerciseCatalog`,
 * including non-ASCII names). Excludes archived exercises by default.
 */
export async function readCustomExercises(
  db: SqlDatabase,
  ownerId: Uuid,
  options: ReadCustomExercisesOptions = {},
): Promise<StoredCustomExercise[]> {
  const sql =
    options.includeArchived === true
      ? SELECT_CUSTOM_ALL_SQL
      : SELECT_CUSTOM_ACTIVE_SQL;
  const rows = await db.all(sql, [ownerId]);
  return rows.map(customExerciseCodec.decode).sort(compareCustomByName);
}

/**
 * Reads the owner's most recently logged distinct exercise IDs, ordered from
 * most recent workout to oldest. Uses `workouts_owner_started` and
 * `exercise_entries_workout` with early stopping at `limit`.
 */
export async function readRecentExerciseIds(
  db: SqlDatabase,
  ownerId: Uuid,
  limit: number = DEFAULT_RECENT_EXERCISES_LIMIT,
): Promise<Uuid[]> {
  const safeLimit = Math.floor(limit);
  if (!Number.isFinite(safeLimit) || safeLimit <= 0) {
    return [];
  }
  const rows = await db.all<{ exercise_id: string }>(
    SELECT_RECENT_EXERCISE_IDS_SQL,
    [ownerId, ownerId, safeLimit],
  );
  return rows.map((row) => String(row.exercise_id));
}
