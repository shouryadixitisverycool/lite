import type { SqlDatabase, SqlParams, SqlRow, SqlRunResult } from "./driver.ts";

/**
 * The parts of `node:sqlite`'s `StatementSync` this adapter calls. Typed
 * structurally so this file never imports a Node built-in.
 */
export interface NodeSqliteStatementLike {
  run(...params: SqlParams): {
    changes: number | bigint;
    lastInsertRowid: number | bigint;
  };
  get(...params: SqlParams): unknown;
  all(...params: SqlParams): unknown[];
}

const MAX_CACHED_STATEMENTS = 256;

/** The parts of `node:sqlite`'s `DatabaseSync` this adapter calls. */
export interface NodeSqliteDatabaseLike {
  exec(sql: string): void;
  prepare(sql: string): NodeSqliteStatementLike;
}

/**
 * Wraps a `node:sqlite` `DatabaseSync` (Node 22.13+) as a `SqlDatabase`.
 * Prepared statements are cached by SQL text, keeping the 256 most recently used. Used by the tests and
 * benchmarks, and by any plain Node tool that wants a local store.
 */
export function createNodeSqliteDriver(
  db: NodeSqliteDatabaseLike,
): SqlDatabase {
  const statements = new Map<string, NodeSqliteStatementLike>();
  const prepare = (sql: string): NodeSqliteStatementLike => {
    let statement = statements.get(sql);
    if (statement) {
      // Move to the back so the store's hot statements are evicted last.
      statements.delete(sql);
    } else {
      statement = db.prepare(sql);
      // The store uses a fixed set of statements. Caller SQL passed through
      // read() may not be, so drop the least recently used past the cap.
      const oldest = statements.keys().next();
      if (statements.size >= MAX_CACHED_STATEMENTS && !oldest.done) {
        statements.delete(oldest.value);
      }
    }
    statements.set(sql, statement);
    return statement;
  };

  return {
    async exec(sql) {
      db.exec(sql);
    },
    async run(sql, params = []): Promise<SqlRunResult> {
      const result = prepare(sql).run(...params);
      return {
        changes: Number(result.changes),
        lastInsertRowId: Number(result.lastInsertRowid),
      };
    },
    async get<T extends SqlRow>(sql: string, params: SqlParams = []) {
      return (prepare(sql).get(...params) as T | undefined) ?? null;
    },
    async all<T extends SqlRow>(sql: string, params: SqlParams = []) {
      return prepare(sql).all(...params) as T[];
    },
  };
}
