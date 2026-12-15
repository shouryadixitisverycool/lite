import type { SqlDatabase, SqlParams, SqlRow, SqlValue } from "@lite/core";

/** The parts of expo-sqlite's `SQLiteDatabase` the adapter calls. */
export interface ExpoSqliteDatabaseLike {
  execAsync(sql: string): Promise<void>;
  runAsync(
    sql: string,
    params: SqlValue[],
  ): Promise<{ changes: number; lastInsertRowId: number }>;
  getFirstAsync<T>(sql: string, params: SqlValue[]): Promise<T | null>;
  getAllAsync<T>(sql: string, params: SqlValue[]): Promise<T[]>;
}

/** core's `SqlDatabase` on an expo-sqlite connection. The store sends BEGIN and COMMIT itself (packages/core/src/sqlite/README.md). */
export function expoSqliteDriver(db: ExpoSqliteDatabaseLike): SqlDatabase {
  return {
    exec: (sql) => db.execAsync(sql),
    run: async (sql, params = []) => {
      const r = await db.runAsync(sql, [...params]);
      return { changes: r.changes, lastInsertRowId: r.lastInsertRowId };
    },
    get: <T extends SqlRow>(sql: string, params: SqlParams = []) =>
      db.getFirstAsync<T>(sql, [...params]),
    all: <T extends SqlRow>(sql: string, params: SqlParams = []) =>
      db.getAllAsync<T>(sql, [...params]),
  };
}
