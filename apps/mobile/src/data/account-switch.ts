import type { SqlDatabase, SqliteSyncStore } from "@lite/core";

/** Whose data `lite.db` holds. Kept apart from the session, which can be lost. */
export interface LocalDataOwner {
  userId: string;
  serverUrl: string;
  /** Fills in "Sign in" after a sign-out. An older app didn't save it. */
  username?: string;
}

/**
 * "HTTPS://Lite.Example.com/" and "https://lite.example.com" are one server:
 * the scheme and host are case-insensitive and a trailing slash means nothing.
 * The path keeps its case.
 */
export function serverKey(url: string): string {
  const trimmed = url.trim().replace(/\/+$/, "");
  const m = /^([a-z][a-z0-9+.-]*:\/\/[^/]*)(.*)$/i.exec(trimmed);
  return m ? (m[1] ?? "").toLowerCase() + (m[2] ?? "") : trimmed;
}

export const sameOwner = (a: LocalDataOwner, b: LocalDataOwner) =>
  a.userId === b.userId && serverKey(a.serverUrl) === serverKey(b.serverUrl);

/**
 * The user the last pull ran as, from the owners list. Covers installs that
 * synced before the data owner was recorded and lost their session since.
 */
export async function readSyncedUserId(
  db: SqlDatabase,
): Promise<string | null> {
  const row = await db.get<{ user_id: string }>(
    "SELECT user_id FROM owners WHERE self = 1 LIMIT 1",
  );
  return row ? String(row.user_id) : null;
}

/** Local changes not yet pushed, for "N changes haven't synced". */
export async function countPendingChanges(db: SqlDatabase): Promise<number> {
  const row = await db.get<{ n: number }>("SELECT COUNT(*) AS n FROM outbox");
  return Number(row?.n ?? 0);
}

/**
 * Empties every table and resets the sync state, for signing into a
 * different account on this install (sync-protocol.md, "Auth assumption").
 * Lists tables from sqlite_master, so tables added by later migrations go too.
 */
export function wipeLocalData(
  store: SqliteSyncStore,
  db: SqlDatabase,
): Promise<void> {
  // Raw SQL inside store.transaction runs on the same connection, inside its BEGIN.
  return store.transaction(async () => {
    const tables = await db.all<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\'",
    );
    for (const { name } of tables) await db.run(`DELETE FROM "${name}"`);
    await db.run("INSERT INTO sync_meta (id) VALUES (1)");
  });
}
