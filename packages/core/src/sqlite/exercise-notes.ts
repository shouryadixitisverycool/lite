import type { Uuid } from "../protocol/types.ts";
import type { SqlDatabase } from "./driver.ts";

/** The user's lasting note on an exercise, or null if there's none. */
export async function readExerciseNote(
  db: SqlDatabase,
  ownerId: Uuid,
  exerciseId: Uuid,
): Promise<string | null> {
  const row = await db.get<{ text: string | null }>(
    "SELECT text FROM exercise_notes WHERE owner_id = ? AND exercise_id = ?",
    [ownerId, exerciseId],
  );
  return row?.text ?? null;
}
