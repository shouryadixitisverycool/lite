import { normalizeDoneAs } from "../protocol/done-as.ts";
import type { DoneAs, Uuid } from "../protocol/types.ts";
import type { SqlDatabase } from "./driver.ts";
import {
  readDefaultSides,
  readLastEntrySides,
  readLastSetWasSplit,
} from "./volume.ts";

interface ExerciseQuery {
  ownerId: Uuid;
  exerciseId: Uuid;
}

/** How the user said they do an exercise, or null if they never did. */
export async function readExerciseSetting(
  db: SqlDatabase,
  { ownerId, exerciseId }: ExerciseQuery,
): Promise<DoneAs | null> {
  const row = await db.get<{ done_as: string }>(
    "SELECT done_as FROM exercise_settings WHERE owner_id = ? AND exercise_id = ?",
    [ownerId, exerciseId],
  );
  return normalizeDoneAs(row?.done_as);
}

/**
 * How the user does an exercise: what they set, else what they did last, else
 * the exercise's default. A one-sided last set doesn't say `left` or `right`,
 * because Finish also makes one from a set whose other side was skipped.
 */
export async function readDoneAs(
  db: SqlDatabase,
  query: ExerciseQuery,
): Promise<DoneAs> {
  const saved = await readExerciseSetting(db, query);
  if (saved !== null) return saved;
  if (await readLastSetWasSplit(db, query)) return "leftRight";
  const sides =
    (await readLastEntrySides(db, query)) ??
    (await readDefaultSides(db, [query.exerciseId]))(query.exerciseId);
  return sides === 2 ? "each" : "once";
}
