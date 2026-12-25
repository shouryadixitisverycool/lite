import type { Uuid } from "../protocol/types.ts";
import type { SyncStoreTx, WorkoutRowIds } from "../sync/store.ts";
import type { SqlDatabase, SqlRow, SqlValue } from "./driver.ts";
import {
  bulkUpsertSql,
  entryCodec,
  selectSql,
  setCodec,
  type TableCodec,
  workoutCodec,
} from "./rows.ts";

/** Rows per bulk INSERT. Keeps the JSON for one statement around 100 KB. */
const ROWS_PER_INSERT = 500;

const IN_IDS = "IN (SELECT value FROM json_each(?))";

/** Methods that never touch workouts, entries or sets, so they skip the batch. */
const UNRELATED: ReadonlySet<string> = new Set<keyof SyncStoreTx>([
  "getMetadata",
  "setMetadata",
  "listOutbox",
  "listSendableOutbox",
  "listHeldOutbox",
  "appendOutbox",
  "prependOutbox",
  "updateOutboxFields",
  "deleteOutboxByOpIds",
  "deleteOutboxByRowIds",
  "getProfile",
  "getCustomExercise",
  "getReaction",
  "deleteReaction",
  "getComment",
  "deleteComment",
]);

interface CachedRow {
  /** Rowid order: loaded rows first, then new ones as they are written. */
  order: number;
  values: SqlValue[];
}

/** One table's rows for the batch, with the writes SQLite hasn't seen yet. */
class TableBatch<T> {
  /** Null means the row is known to be missing. */
  private readonly rows = new Map<Uuid, CachedRow | null>();
  private readonly byWorkout = new Map<Uuid, Set<Uuid>>();
  private readonly dirty = new Set<Uuid>();
  private readonly deleted = new Set<Uuid>();
  private nextOrder = 0;
  private readonly codec: TableCodec<T>;
  private readonly workoutColumn: number;

  constructor(codec: TableCodec<T>, workoutColumn: string) {
    this.codec = codec;
    this.workoutColumn = codec.columns.indexOf(workoutColumn);
  }

  async load(
    db: SqlDatabase,
    ids: readonly Uuid[],
    workoutIds: readonly Uuid[],
  ): Promise<void> {
    for (const id of ids) this.rows.set(id, null);
    const { columns } = this.codec;
    const found = await db.all(
      `${selectSql(this.codec)} WHERE id ${IN_IDS} OR ${columns[this.workoutColumn]} ${IN_IDS} ORDER BY rowid`,
      [JSON.stringify(ids), JSON.stringify(workoutIds)],
    );
    for (const row of found) {
      this.put(
        String(row.id),
        columns.map((c) => row[c] as SqlValue),
      );
    }
  }

  has(id: Uuid): boolean {
    return this.rows.has(id);
  }

  get(id: Uuid): T | null {
    const row = this.rows.get(id);
    return row ? this.decode(row) : null;
  }

  listByWorkout(workoutId: Uuid): T[] {
    const rows: CachedRow[] = [];
    for (const id of this.byWorkout.get(workoutId) ?? []) {
      const row = this.rows.get(id);
      if (row) rows.push(row);
    }
    return rows.sort((a, b) => a.order - b.order).map((r) => this.decode(r));
  }

  upsert(row: T): void {
    const values = this.codec.encode(row);
    const id = String(values[0]);
    this.put(id, values);
    this.dirty.add(id);
  }

  delete(id: Uuid): void {
    this.unlink(id);
    this.rows.set(id, null);
    this.dirty.delete(id);
    this.deleted.add(id);
  }

  /** Sends the held writes. Deletes go first, so a row deleted and written again is new. */
  async flush(db: SqlDatabase): Promise<number> {
    let changes = 0;
    if (this.deleted.size > 0) {
      const ids = JSON.stringify([...this.deleted]);
      this.deleted.clear();
      const sql = `DELETE FROM ${this.codec.table} WHERE id ${IN_IDS}`;
      changes += (await db.run(sql, [ids])).changes;
    }
    if (this.dirty.size === 0) return changes;
    const rows = [...this.dirty]
      .map((id) => this.rows.get(id) as CachedRow)
      .sort((a, b) => a.order - b.order);
    this.dirty.clear();
    const sql = bulkUpsertSql(this.codec);
    for (let i = 0; i < rows.length; i += ROWS_PER_INSERT) {
      const chunk = rows.slice(i, i + ROWS_PER_INSERT).map((r) => r.values);
      changes += (await db.run(sql, [JSON.stringify(chunk)])).changes;
    }
    return changes;
  }

  private put(id: Uuid, values: SqlValue[]): void {
    const order = this.rows.get(id)?.order ?? this.nextOrder++;
    this.unlink(id);
    this.rows.set(id, { order, values });
    const workoutId = String(values[this.workoutColumn]);
    const ids = this.byWorkout.get(workoutId);
    if (ids) ids.add(id);
    else this.byWorkout.set(workoutId, new Set([id]));
  }

  private unlink(id: Uuid): void {
    const row = this.rows.get(id);
    if (row) {
      this.byWorkout.get(String(row.values[this.workoutColumn]))?.delete(id);
    }
  }

  private decode({ values }: CachedRow): T {
    const row: SqlRow = {};
    this.codec.columns.forEach((column, i) => {
      row[column] = values[i];
    });
    return this.codec.decode(row);
  }
}

/**
 * Runs `fn` with a transaction that has read `ids` ahead in a few statements,
 * and holds its workout, entry and set writes in memory to send them the same
 * way. Each statement on a phone costs several native calls, so one per row is
 * what makes a large pull slow.
 *
 * Callers see the same rows in the same order as without the batch, as long as
 * `ids` covers every existing row they write. Any method the batch doesn't know
 * sends the held writes first, then ends the batch.
 */
export async function withWorkoutBatch<T>(
  db: SqlDatabase,
  base: SyncStoreTx,
  ids: WorkoutRowIds,
  noteChanges: (changes: number) => void,
  fn: (tx: SyncStoreTx) => Promise<T>,
): Promise<T> {
  const workouts = new TableBatch(workoutCodec, "id");
  const entries = new TableBatch(entryCodec, "workout_id");
  const sets = new TableBatch(setCodec, "workout_id");
  const loaded = new Set(ids.workoutIds);
  const owners = new Set<Uuid>();
  await workouts.load(db, ids.workoutIds, []);
  await entries.load(db, ids.entryIds, ids.workoutIds);
  await sets.load(db, ids.setIds, ids.workoutIds);
  const withSocial = async (table: "reactions" | "comments") => {
    const rows = await db.all<{ workout_id: string }>(
      `SELECT DISTINCT workout_id FROM ${table} WHERE workout_id ${IN_IDS}`,
      [JSON.stringify(ids.workoutIds)],
    );
    return new Set(rows.map((r) => String(r.workout_id)));
  };
  const reacted = await withSocial("reactions");
  const commented = await withSocial("comments");

  let open = true;
  const flush = async () => {
    for (const table of [workouts, entries, sets]) {
      noteChanges(await table.flush(db));
    }
    if (owners.size > 0) {
      const { changes } = await db.run(
        "INSERT OR IGNORE INTO known_owners (owner_id) SELECT value FROM json_each(?)",
        [JSON.stringify([...owners])],
      );
      owners.clear();
      noteChanges(changes);
    }
  };

  const batched: Partial<SyncStoreTx> = {
    getWorkout: async (id) =>
      workouts.has(id) ? workouts.get(id) : base.getWorkout(id),
    upsertWorkout: async (row) => {
      owners.add(row.ownerId);
      workouts.upsert(row);
    },
    deleteWorkout: async (id) => workouts.delete(id),

    getEntry: async (id) =>
      entries.has(id) ? entries.get(id) : base.getEntry(id),
    upsertEntry: async (row) => {
      owners.add(row.ownerId);
      entries.upsert(row);
    },
    deleteEntry: async (id) => entries.delete(id),
    listEntriesByWorkout: async (workoutId) => {
      if (loaded.has(workoutId)) return entries.listByWorkout(workoutId);
      await flush();
      return base.listEntriesByWorkout(workoutId);
    },

    getSet: async (id) => (sets.has(id) ? sets.get(id) : base.getSet(id)),
    upsertSet: async (row) => {
      owners.add(row.ownerId);
      sets.upsert(row);
    },
    deleteSet: async (id) => sets.delete(id),
    listSetsByWorkout: async (workoutId) => {
      if (loaded.has(workoutId)) return sets.listByWorkout(workoutId);
      await flush();
      return base.listSetsByWorkout(workoutId);
    },
    listSetsByEntry: async (entryId) => {
      await flush();
      return base.listSetsByEntry(entryId);
    },

    listReactionsByWorkout: async (workoutId) =>
      loaded.has(workoutId) && !reacted.has(workoutId)
        ? []
        : base.listReactionsByWorkout(workoutId),
    upsertReaction: (row) => {
      reacted.add(row.workoutId);
      return base.upsertReaction(row);
    },
    listCommentsByWorkout: async (workoutId) =>
      loaded.has(workoutId) && !commented.has(workoutId)
        ? []
        : base.listCommentsByWorkout(workoutId),
    upsertComment: (row) => {
      commented.add(row.workoutId);
      return base.upsertComment(row);
    },
  };

  type Method = (...args: unknown[]) => Promise<unknown>;
  const direct = base as unknown as Record<string, Method>;
  const own = batched as unknown as Record<string, Method>;
  const view: Record<string, Method> = {};
  for (const name of Object.keys(direct)) {
    const send: Method = (...args) => (direct[name] as Method)(...args);
    const viaBatch =
      own[name] ??
      (UNRELATED.has(name)
        ? send
        : async (...args: unknown[]) => {
            open = false;
            await flush();
            return send(...args);
          });
    view[name] = (...args) => (open ? viaBatch(...args) : send(...args));
  }

  try {
    const result = await fn(view as unknown as SyncStoreTx);
    if (open) await flush();
    return result;
  } finally {
    open = false;
  }
}
