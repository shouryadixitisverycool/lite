import type { SqlDatabase, SqliteSyncStore, Uuid } from "@lite/core";

/** The owner of rows logged by builds before sign-in existed (items 5 to 7). */
export const LOCAL_OWNER_ID: Uuid = "00000000-0000-7000-8000-000000000001";

const OWNED_TABLES = [
  "workouts",
  "exercise_entries",
  "sets",
  "custom_exercises",
  "routine_folders",
  "routines",
  "body_weights",
  "reactions",
];

/**
 * Gives every row owned by LOCAL_OWNER_ID to the signed-in user, in one
 * transaction. Their outbox ops carry no owner, so they push as that user.
 */
export function reownLocalRows(
  store: SqliteSyncStore,
  db: SqlDatabase,
  userId: Uuid,
): Promise<void> {
  // Raw SQL inside store.transaction runs on the same connection, inside its BEGIN.
  return store.transaction(async () => {
    for (const table of OWNED_TABLES)
      await db.run(`UPDATE ${table} SET owner_id = ? WHERE owner_id = ?`, [
        userId,
        LOCAL_OWNER_ID,
      ]);
    const moved = await db.run("DELETE FROM known_owners WHERE owner_id = ?", [
      LOCAL_OWNER_ID,
    ]);
    if (moved.changes > 0)
      await db.run("INSERT OR IGNORE INTO known_owners (owner_id) VALUES (?)", [
        userId,
      ]);
  });
}
