import type {
  SqlDatabase,
  SqlParams,
  SqlRow,
  SqlRunResult,
  SqlValue,
} from "@lite/core";

/** The parts of sql.js's Statement that the adapter calls. */
export interface SqlJsStatementLike {
  bind(values?: SqlValue[]): boolean;
  step(): boolean;
  getAsObject(): Record<string, unknown>;
  free(): boolean;
}

/** The parts of sql.js's Database that the adapter calls. */
export interface SqlJsDatabaseLike {
  exec(sql: string): unknown;
  run(sql: string, params?: SqlValue[]): unknown;
  prepare(sql: string): SqlJsStatementLike;
  getRowsModified(): number;
}

/**
 * Wraps an in-memory `sql.js` Database as `@lite/core`'s `SqlDatabase`.
 * Runs real SQLite migrations and queries in the browser without OPFS locks or
 * COOP/COEP headers.
 */
export function sqljsDriver(db: SqlJsDatabaseLike): SqlDatabase {
  const lastInsertRowId = (): number => {
    const stmt = db.prepare("SELECT last_insert_rowid() AS id");
    try {
      if (!stmt.step()) return 0;
      const row = stmt.getAsObject();
      return Number(row.id ?? 0);
    } finally {
      stmt.free();
    }
  };

  return {
    async exec(sql) {
      db.exec(sql);
    },
    async run(sql, params = []): Promise<SqlRunResult> {
      db.run(sql, [...params]);
      const changes = db.getRowsModified();
      return { changes, lastInsertRowId: lastInsertRowId() };
    },
    async get<T extends SqlRow>(sql: string, params: SqlParams = []) {
      const stmt = db.prepare(sql);
      try {
        stmt.bind([...params]);
        if (!stmt.step()) return null;
        return stmt.getAsObject() as T;
      } finally {
        stmt.free();
      }
    },
    async all<T extends SqlRow>(sql: string, params: SqlParams = []) {
      const stmt = db.prepare(sql);
      try {
        stmt.bind([...params]);
        const rows: T[] = [];
        while (stmt.step()) rows.push(stmt.getAsObject() as T);
        return rows;
      } finally {
        stmt.free();
      }
    },
  };
}
