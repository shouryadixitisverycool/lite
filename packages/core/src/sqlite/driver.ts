/**
 * The smallest SQLite API the store needs. It has no transaction method:
 * `SqliteSyncStore` issues BEGIN / COMMIT / ROLLBACK itself and serializes
 * every transaction, so an adapter only forwards these four calls.
 *
 * Adapters exist for `expo-sqlite` (see README.md in this folder) and for
 * Node's built-in `node:sqlite` (`createNodeSqliteDriver`).
 */
export type SqlValue = string | number | null | Uint8Array;

export type SqlParams = readonly SqlValue[];

export type SqlRow = Record<string, unknown>;

export interface SqlRunResult {
  changes: number;
  lastInsertRowId: number;
}

export interface SqlDatabase {
  /** Runs one or more statements with no parameters and no result. */
  exec(sql: string): Promise<void>;
  /** Runs one statement and reports changed rows. */
  run(sql: string, params?: SqlParams): Promise<SqlRunResult>;
  /** Returns the first row, or null. */
  get<T extends SqlRow = SqlRow>(
    sql: string,
    params?: SqlParams,
  ): Promise<T | null>;
  /** Returns every row. */
  all<T extends SqlRow = SqlRow>(sql: string, params?: SqlParams): Promise<T[]>;
}
