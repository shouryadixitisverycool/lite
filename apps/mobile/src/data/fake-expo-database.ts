import type { SqlValue } from "@lite/core";
import type { ExpoSqliteDatabaseLike } from "./expo-sqlite-driver";

interface NodeDatabase {
  exec(sql: string): void;
  prepare(sql: string): {
    run(...params: SqlValue[]): {
      changes: number | bigint;
      lastInsertRowid: number | bigint;
    };
    get(...params: SqlValue[]): unknown;
    all(...params: SqlValue[]): unknown[];
  };
}

/** Test double: expo-sqlite's async API on top of a `node:sqlite` DatabaseSync, so Node tests reach the real adapter. */
export function fakeExpoDatabase(db: NodeDatabase): ExpoSqliteDatabaseLike {
  return {
    async execAsync(sql) {
      db.exec(sql);
    },
    async runAsync(sql, params) {
      const r = db.prepare(sql).run(...params);
      return {
        changes: Number(r.changes),
        lastInsertRowId: Number(r.lastInsertRowid),
      };
    },
    async getFirstAsync<T>(sql: string, params: SqlValue[]) {
      return (db.prepare(sql).get(...params) as T | undefined) ?? null;
    },
    async getAllAsync<T>(sql: string, params: SqlValue[]) {
      return db.prepare(sql).all(...params) as T[];
    },
  };
}
