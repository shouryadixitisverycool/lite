import {
  readFriendProfile,
  readFriendsOverview,
  readGroupActivityLeaderboard,
  SqliteSyncStore,
  type Uuid,
} from "@lite/core";
import initSqlJs from "sql.js";
import { describe, expect, it } from "vitest";
import { seedFakeFriends } from "../friends/dev-seed";
import { sqljsDriver } from "./sqljs-driver";

const SELF: Uuid = "00000000-0000-7000-8000-000000000001";
const JUN: Uuid = "00000000-0000-7000-8000-00000000f002";

describe("sqljsDriver", () => {
  it("runs core SQLite migrations, writes, seeds friends, and serves friend queries", async () => {
    const SQL = await initSqlJs();
    const raw = new SQL.Database();
    let store: SqliteSyncStore | null = null;
    try {
      const db = sqljsDriver(raw);
      store = await SqliteSyncStore.open(db);
      const nowMs = Date.parse("2026-06-15T12:00:00.000Z");

      await store.transaction((tx) => seedFakeFriends(tx, SELF, nowMs));

      const overview = await store.read((conn) =>
        readFriendsOverview(conn, { nowMs }),
      );
      expect(overview.friends.map((f) => f.owner.displayName)).toEqual([
        "Mira",
        "Jun",
        "Noa",
      ]);

      const profile = await store.read((conn) =>
        readFriendProfile(conn, { friendId: JUN, nowMs }),
      );
      expect(profile?.owner.displayName).toBe("Jun");
      expect(profile?.stats.totalWorkouts).toBeGreaterThan(20);

      const board = await store.read((conn) =>
        readGroupActivityLeaderboard(conn, { nowMs, days: 30 }),
      );
      expect(board.entries.length).toBeGreaterThanOrEqual(3);
    } finally {
      store?.stopCheckpoints();
      raw.close();
    }
  });

  it("handles run counts, missing rows, blobs, constraint errors, and transaction rollback", async () => {
    const SQL = await initSqlJs();
    const raw = new SQL.Database();
    let store: SqliteSyncStore | null = null;
    try {
      const db = sqljsDriver(raw);
      await db.exec(
        "CREATE TABLE kv (id INTEGER PRIMARY KEY AUTOINCREMENT, k TEXT UNIQUE NOT NULL, v BLOB)",
      );

      const payload = new Uint8Array([1, 2, 3, 255]);
      const inserted = await db.run("INSERT INTO kv (k, v) VALUES (?, ?)", [
        "a",
        payload,
      ]);
      expect(inserted).toEqual({ changes: 1, lastInsertRowId: 1 });

      const missing = await db.get("SELECT k, v FROM kv WHERE k = ?", ["none"]);
      expect(missing).toBeNull();

      const row = await db.get<{ k: string; v: Uint8Array }>(
        "SELECT k, v FROM kv WHERE k = ?",
        ["a"],
      );
      expect(row?.k).toBe("a");
      expect(Array.from(row?.v ?? [])).toEqual([1, 2, 3, 255]);

      await expect(
        db.run("INSERT INTO kv (k, v) VALUES (?, ?)", ["a", null]),
      ).rejects.toThrow();

      // Store transactions roll back cleanly when the callback throws.
      store = await SqliteSyncStore.open(db);
      await expect(
        store.transaction(async (tx) => {
          await tx.upsertProfile({
            id: SELF,
            displayName: "Rolled Back",
            weightUnit: "kg",
            privateByDefault: false,
            updatedAt: "2026-06-15T12:00:00.000Z",
            syncError: false,
          });
          throw new Error("abort");
        }),
      ).rejects.toThrow("abort");

      const rolledBack = await store.read((conn) =>
        conn.get("SELECT id FROM profiles WHERE id = ?", [SELF]),
      );
      expect(rolledBack).toBeNull();
    } finally {
      store?.stopCheckpoints();
      raw.close();
    }
  });
});
