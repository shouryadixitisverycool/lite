import type { PullOwner, SyncEntity, Uuid } from "../protocol/types.ts";
import {
  createInitialSyncMetadata,
  type OutboxEntry,
  type StoredWorkoutSet,
  type SyncMetadata,
  type SyncStore,
  type SyncStoreTx,
  type WatchInboxEntry,
} from "../sync/store.ts";
import {
  type CheckpointMode,
  type CheckpointResult,
  CheckpointScheduler,
  runCheckpoint,
  type SqliteCheckpointOptions,
  validateCheckpointOptions,
} from "./checkpoint.ts";
import type { SqlDatabase, SqlRow, SqlRunResult, SqlValue } from "./driver.ts";
import {
  type FriendProfile,
  type FriendWorkoutsPage,
  type IncomingReaction,
  type ReadFriendProfileOptions,
  type ReadFriendWorkoutsOptions,
  type ReadIncomingReactionsOptions,
  type ReadRecentFriendActivityOptions,
  type RecentFriendActivity,
  readFriendProfile,
  readFriendWorkouts,
  readIncomingReactions,
  readRecentFriendActivity,
} from "./friend-profile.ts";
import {
  type FriendsOverview,
  type FriendsOverviewOptions,
  type FriendWorkoutDetail,
  type FriendWorkoutDetailOptions,
  readFriendsOverview,
  readFriendWorkoutDetail,
} from "./friends.ts";
import {
  bodyWeightCodec,
  commentCodec,
  customExerciseCodec,
  decodeOutboxRow,
  decodeSyncErrorRow,
  ENTITY_TABLES,
  encodeOutboxAncestry,
  entryCodec,
  exerciseNoteCodec,
  OWNED_TABLES,
  profileCodec,
  reactionCodec,
  routineCodec,
  routineFolderCodec,
  SOCIAL_TABLES,
  selectSql,
  setCodec,
  type TableCodec,
  upsertSql,
  workoutCodec,
} from "./rows.ts";
import { migrateSqliteSchema } from "./schema.ts";
import {
  type IncomingActivity,
  type ReadIncomingActivityOptions,
  type ReadWorkoutSocialOptions,
  readIncomingActivity,
  readWorkoutSocial,
  type WorkoutSocialView,
} from "./social.ts";
import { withWorkoutBatch } from "./workout-batch.ts";

function jsonIds(ids: Iterable<Uuid>): string {
  return JSON.stringify(Array.from(ids));
}

const IN_IDS = "IN (SELECT value FROM json_each(?))";

interface MetaRow extends SqlRow {
  cursor: string | null;
  last_protocol_version: number | null;
  first_sync_done: number;
  pending_pr_recompute: number;
  server_clock_offset_ms: number;
  hevy_deleted_skipped_ids_json: string;
  activity_seen_ms: number | null;
}

interface OwnerRow extends SqlRow {
  user_id: string;
  self: number;
  display_name: string;
  friends_since: string | null;
}

export async function readSyncMetadata(db: SqlDatabase): Promise<SyncMetadata> {
  const meta = await db.get<MetaRow>(
    "SELECT cursor, last_protocol_version, first_sync_done, pending_pr_recompute, server_clock_offset_ms, hevy_deleted_skipped_ids_json, activity_seen_ms FROM sync_meta WHERE id = 1",
  );
  const owners = await db.all<OwnerRow>(
    "SELECT user_id, self, display_name, friends_since FROM owners ORDER BY position",
  );
  if (!meta) return createInitialSyncMetadata();
  return {
    cursor: meta.cursor === null ? null : String(meta.cursor),
    lastProtocolVersion:
      meta.last_protocol_version === null
        ? null
        : Number(meta.last_protocol_version),
    firstSyncDone: Number(meta.first_sync_done) === 1,
    pendingPrRecompute: Number(meta.pending_pr_recompute) === 1,
    serverClockOffsetMs: Number(meta.server_clock_offset_ms),
    owners: owners.map(
      (o): PullOwner => ({
        userId: String(o.user_id),
        self: Number(o.self) === 1,
        displayName: String(o.display_name),
        friendsSince: o.friends_since === null ? null : String(o.friends_since),
      }),
    ),
    hevyDeletedSkippedIds: JSON.parse(
      String(meta.hevy_deleted_skipped_ids_json),
    ) as Uuid[],
    activitySeenMs:
      meta.activity_seen_ms === null ? null : Number(meta.activity_seen_ms),
  };
}

const META_COLUMNS: Partial<
  Record<keyof SyncMetadata, (value: never) => [string, SqlValue]>
> = {
  cursor: (v: string | null) => ["cursor", v],
  lastProtocolVersion: (v: number | null) => ["last_protocol_version", v],
  firstSyncDone: (v: boolean) => ["first_sync_done", v ? 1 : 0],
  pendingPrRecompute: (v: boolean) => ["pending_pr_recompute", v ? 1 : 0],
  serverClockOffsetMs: (v: number) => ["server_clock_offset_ms", Math.round(v)],
  activitySeenMs: (v: number | null) => ["activity_seen_ms", v],
  hevyDeletedSkippedIds: (v: Uuid[]) => [
    "hevy_deleted_skipped_ids_json",
    JSON.stringify(v),
  ],
};

class ClosedTransactionError extends Error {
  constructor() {
    super("SyncStoreTx used after its transaction finished");
  }
}

export interface SqliteSyncStoreOptions {
  /**
   * When the store checkpoints the WAL. By default SQLite's auto-checkpoint
   * is off and the store checkpoints when idle (see README.md). `false`
   * leaves SQLite's own auto-checkpoint on, which runs inside whichever
   * commit crosses 1,000 WAL pages.
   */
  checkpoint?: SqliteCheckpointOptions | false;
}

/**
 * `SyncStore` backed by SQLite through a `SqlDatabase` adapter.
 *
 * Transactions run one at a time on the single connection: each one is
 * BEGIN IMMEDIATE, the callback, then COMMIT, or ROLLBACK if the callback
 * throws. Reads from app screens go through `read()` so they never see a
 * half-written transaction. WAL checkpoints and incremental WAL syncs run on
 * the same queue, between transactions.
 */
export class SqliteSyncStore implements SyncStore {
  private chain: Promise<void> = Promise.resolve();
  /** Operations currently running or queued on `chain`. */
  private queued = 0;

  private readonly db: SqlDatabase;
  private readonly checkpoints: CheckpointScheduler | null;

  private constructor(
    db: SqlDatabase,
    options: SqliteSyncStoreOptions,
    initialPendingPages: number,
    walMode: boolean,
  ) {
    this.db = db;
    this.checkpoints =
      options.checkpoint === false
        ? null
        : new CheckpointScheduler(
            db,
            (run) => this.enqueue(run),
            () => this.queued,
            options.checkpoint ?? {},
            initialPendingPages,
            walMode,
          );
  }

  /** Runs migrations, then returns a store. Call once per connection. */
  static async open(
    db: SqlDatabase,
    options: SqliteSyncStoreOptions = {},
  ): Promise<SqliteSyncStore> {
    const checkpointOpts =
      options.checkpoint === false ? undefined : options.checkpoint;
    const validated =
      options.checkpoint === false
        ? null
        : validateCheckpointOptions(checkpointOpts);
    await migrateSqliteSchema(db);
    let initialPendingPages = 0;
    let walMode = true;
    if (validated !== null) {
      // Per connection, so set on every open. A second connection to the
      // same file keeps SQLite's default of 1,000 pages.
      await db.exec(
        `PRAGMA wal_autocheckpoint = 0; PRAGMA journal_size_limit = ${validated.journalSizeLimitBytes};`,
      );
      // Drain any WAL left behind by a killed process immediately (a no-op on
      // a clean open) so crash-restart loops without an idle window cannot
      // accumulate an unbounded WAL. If another connection holds a read lock,
      // seed the scheduler with the actual WAL frame count.
      const startup = await runCheckpoint(db, "PASSIVE", "startup", {
        ...(checkpointOpts?.now ? { now: checkpointOpts.now } : {}),
      });
      if (startup.walFrames < 0) {
        walMode = false;
      }
      if (startup.busy && startup.walFrames > 0) {
        initialPendingPages = startup.walFrames;
      }
      if (startup.walFrames > 0 || startup.busy) {
        checkpointOpts?.onCheckpoint?.(startup);
      }
    }
    return new SqliteSyncStore(db, options, initialPendingPages, walMode);
  }

  private enqueue<T>(run: () => Promise<T>): Promise<T> {
    this.queued++;
    const settle = () => {
      this.queued--;
    };
    const next = this.chain.then(run, run);
    // Registered before `this.chain` so `queued` decrements before the next
    // queued operation starts, without adding a microtask to `next`.
    next.then(settle, settle);
    this.chain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  transaction<T>(fn: (tx: SyncStoreTx) => Promise<T>): Promise<T> {
    return this.enqueue(async () => {
      if (this.checkpoints?.hasPendingPragmaRestore) {
        await this.checkpoints.retryPendingRestores();
      }
      await this.db.exec("BEGIN IMMEDIATE");
      const state = { active: true, changes: 0 };
      try {
        const result = await fn(createSqliteTx(this.db, state));
        state.active = false;
        await this.db.exec("COMMIT");
        this.checkpoints?.noteCommit(state.changes);
        return result;
      } catch (error) {
        state.active = false;
        // SQLite rolls back by itself after some errors (SQLITE_FULL, a
        // failed COMMIT). Keep the original error either way.
        await this.db.exec("ROLLBACK").catch(() => undefined);
        this.checkpoints?.noteWriteActivity();
        throw error;
      }
    });
  }

  /**
   * Runs read-only queries in one read transaction, queued behind any
   * pending write. Use this for screen queries the store doesn't cover.
   *
   * Don't call `read()`, `getFriendsOverview()` or `transaction()` from
   * inside a `transaction()` or `read()` callback. They share one queue, so
   * the inner call waits for the outer one to finish, which never happens.
   * Inside `read()`, call `readFriendsOverview(db, options)` instead.
   */
  read<T>(fn: (db: SqlDatabase) => Promise<T>): Promise<T> {
    return this.enqueue(async () => {
      if (this.checkpoints?.hasPendingPragmaRestore) {
        await this.checkpoints.retryPendingRestores();
      }
      await this.db.exec("BEGIN");
      try {
        const result = await fn(this.db);
        await this.db.exec("COMMIT");
        return result;
      } catch (error) {
        await this.db.exec("ROLLBACK").catch(() => undefined);
        throw error;
      }
    });
  }

  /**
   * Checkpoints the WAL now, queued behind any running transaction. PASSIVE
   * by default, which never waits on another connection. Use it after a
   * bulk write you know is done.
   */
  checkpointNow(mode: CheckpointMode = "PASSIVE"): Promise<CheckpointResult> {
    if (this.checkpoints) return this.checkpoints.checkpoint(mode, "manual");
    return this.enqueue(() => runCheckpoint(this.db, mode, "manual"));
  }

  /**
   * Call when the app goes to the background. Runs a non-blocking TRUNCATE
   * checkpoint so the WAL file is empty while the app is suspended and the
   * next open doesn't replay it, without waiting on `busy_timeout` if another
   * connection holds a read snapshot.
   */
  onBackground(): Promise<CheckpointResult> {
    if (this.checkpoints) {
      return this.checkpoints.checkpoint("TRUNCATE", "background", false);
    }
    return this.enqueue(() =>
      runCheckpoint(this.db, "TRUNCATE", "background", { waitForBusy: false }),
    );
  }

  /**
   * Stops the idle checkpoint timer. Call before closing the connection
   * (after awaiting any in-flight work such as `onBackground()`). Transactions
   * still work afterwards and the safety cap stays active so the WAL cannot
   * grow without bound.
   */
  stopCheckpoints(): void {
    this.checkpoints?.stop();
  }

  /** Everything the friends screen shows, from local rows only. */
  getFriendsOverview(
    options: FriendsOverviewOptions,
  ): Promise<FriendsOverview> {
    return this.read((db) => readFriendsOverview(db, options));
  }

  /** One friend's workout detail (live or finished), from local rows only. */
  getFriendWorkoutDetail(
    options: FriendWorkoutDetailOptions,
  ): Promise<FriendWorkoutDetail | null> {
    return this.read((db) => readFriendWorkoutDetail(db, options));
  }

  /** One friend's full profile, streaks, stats, top PRs, and paginated history. */
  getFriendProfile(
    options: ReadFriendProfileOptions,
  ): Promise<FriendProfile | null> {
    return this.read((db) => readFriendProfile(db, options));
  }

  /** Cursor-paginated finished workouts for one friend. */
  getFriendWorkouts(
    options: ReadFriendWorkoutsOptions,
  ): Promise<FriendWorkoutsPage> {
    return this.read((db) => readFriendWorkouts(db, options));
  }

  /** Bounded chronological recent finished workouts across all friends. */
  getRecentFriendActivity(
    options: ReadRecentFriendActivityOptions,
  ): Promise<RecentFriendActivity> {
    return this.read((db) => readRecentFriendActivity(db, options));
  }

  /** Active incoming reactions from friends on the signed-in user's sets. */
  getIncomingReactions(
    options: ReadIncomingReactionsOptions,
  ): Promise<IncomingReaction[]> {
    return this.read((db) => readIncomingReactions(db, options));
  }

  /** Reactions and comments on one workout, with names. */
  getWorkoutSocial(
    options: ReadWorkoutSocialOptions,
  ): Promise<WorkoutSocialView | null> {
    return this.read((db) => readWorkoutSocial(db, options));
  }

  /** Reactions and comments by others on the signed-in user's workouts. */
  getIncomingActivity(
    options: ReadIncomingActivityOptions,
  ): Promise<IncomingActivity> {
    return this.read((db) => readIncomingActivity(db, options));
  }
}

function createSqliteTx(
  db: SqlDatabase,
  state: { active: boolean; changes: number },
): SyncStoreTx {
  const count = (result: SqlRunResult): SqlRunResult => {
    state.changes += result.changes;
    return result;
  };
  const check = (): void => {
    if (!state.active) throw new ClosedTransactionError();
  };

  async function getRow<T>(codec: TableCodec<T>, id: Uuid): Promise<T | null> {
    check();
    const row = await db.get(`${selectSql(codec)} WHERE id = ?`, [id]);
    return row ? codec.decode(row) : null;
  }

  async function listRows<T>(
    codec: TableCodec<T>,
    where: string,
    params: SqlValue[],
  ): Promise<T[]> {
    check();
    const rows = await db.all(
      `${selectSql(codec)} ${where} ORDER BY rowid`,
      params,
    );
    return rows.map((r) => codec.decode(r));
  }

  async function upsertRow<T>(codec: TableCodec<T>, row: T): Promise<void> {
    check();
    count(await db.run(upsertSql(codec), codec.encode(row)));
    count(
      await db.run("INSERT OR IGNORE INTO known_owners (owner_id) VALUES (?)", [
        codec.ownerOf(row),
      ]),
    );
  }

  async function deleteRow(codec: TableCodec<unknown>, id: Uuid) {
    check();
    count(await db.run(`DELETE FROM ${codec.table} WHERE id = ?`, [id]));
  }

  return {
    withWorkoutRows(ids, fn) {
      check();
      return withWorkoutBatch(
        db,
        this,
        ids,
        (changes) => {
          state.changes += changes;
        },
        fn,
      );
    },

    async getMetadata() {
      check();
      return readSyncMetadata(db);
    },

    async setMetadata(patch) {
      check();
      const assignments: string[] = [];
      const params: SqlValue[] = [];
      for (const [key, value] of Object.entries(patch)) {
        if (value === undefined) continue;
        const toColumn = META_COLUMNS[key as keyof SyncMetadata];
        if (!toColumn) continue;
        const [column, sqlValue] = toColumn(value as never);
        assignments.push(`${column} = ?`);
        params.push(sqlValue);
      }
      if (assignments.length > 0) {
        count(
          await db.run(
            `UPDATE sync_meta SET ${assignments.join(", ")} WHERE id = 1`,
            params,
          ),
        );
      }
      if (patch.owners !== undefined) {
        count(await db.run("DELETE FROM owners"));
        let position = 0;
        for (const owner of patch.owners) {
          count(
            await db.run(
              "INSERT OR REPLACE INTO owners (user_id, position, self, display_name, friends_since) VALUES (?, ?, ?, ?, ?)",
              [
                owner.userId,
                position++,
                owner.self ? 1 : 0,
                owner.displayName,
                owner.friendsSince,
              ],
            ),
          );
        }
      }
    },

    async listOutbox(limit) {
      check();
      const rows = await db.all(`${OUTBOX_SELECT} ORDER BY seq LIMIT ?`, [
        limit === undefined ? -1 : Math.max(0, limit),
      ]);
      return rows.map(decodeOutboxRow);
    },

    async listHeldOutbox(rowIds) {
      check();
      if (rowIds.length === 0) return [];
      const rows = await db.all(
        `${OUTBOX_SELECT} WHERE min_protocol > 1 AND +row_id ${IN_IDS} ORDER BY seq`,
        [jsonIds(rowIds)],
      );
      return rows.map(decodeOutboxRow);
    },

    async listSendableOutbox(protocolVersion, limit) {
      check();
      // Unary + keeps the walk in seq order instead of using the index.
      const rows = await db.all(
        `${OUTBOX_SELECT} WHERE +min_protocol <= ? ORDER BY seq LIMIT ?`,
        [protocolVersion, limit === undefined ? -1 : Math.max(0, limit)],
      );
      return rows.map(decodeOutboxRow);
    },

    async appendOutbox(op) {
      check();
      const duplicate = await db.get("SELECT 1 FROM outbox WHERE op_id = ?", [
        op.opId,
      ]);
      if (duplicate) {
        throw new Error(`Duplicate outbox opId: ${op.opId}`);
      }
      const fieldsJson = op.fields ? JSON.stringify(op.fields) : null;
      const result = count(
        await db.run(
          "INSERT INTO outbox (op_id, entity, row_id, kind, fields_json, created_at, ancestry_json, min_protocol) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
          [
            op.opId,
            op.entity,
            op.rowId,
            op.kind,
            fieldsJson,
            op.createdAt,
            encodeOutboxAncestry(op),
            op.minProtocol ?? 1,
          ],
        ),
      );
      const entry: OutboxEntry = {
        seq: result.lastInsertRowId,
        opId: op.opId,
        entity: op.entity,
        rowId: op.rowId,
        kind: op.kind,
        fields:
          fieldsJson === null
            ? null
            : (JSON.parse(fieldsJson) as Record<string, unknown>),
        createdAt: op.createdAt,
        ...(op.parentWorkoutId !== undefined
          ? { parentWorkoutId: op.parentWorkoutId }
          : {}),
        ...(op.parentEntryId !== undefined
          ? { parentEntryId: op.parentEntryId }
          : {}),
        ...(op.minProtocol !== undefined
          ? { minProtocol: op.minProtocol }
          : {}),
      };
      return entry;
    },

    async prependOutbox(op) {
      check();
      const first = await db.get<{ seq: number | null }>(
        "SELECT MIN(seq) AS seq FROM outbox",
      );
      if (first?.seq === null || first?.seq === undefined) {
        return this.appendOutbox(op);
      }
      const seq = Number(first.seq) - 1;
      count(
        await db.run(
          "INSERT INTO outbox (seq, op_id, entity, row_id, kind, fields_json, created_at, ancestry_json, min_protocol) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
          [
            seq,
            op.opId,
            op.entity,
            op.rowId,
            op.kind,
            op.fields ? JSON.stringify(op.fields) : null,
            op.createdAt,
            encodeOutboxAncestry(op),
            op.minProtocol ?? 1,
          ],
        ),
      );
      return { ...op, seq };
    },

    async updateOutboxFields(opId, fields) {
      check();
      count(
        await db.run("UPDATE outbox SET fields_json = ? WHERE op_id = ?", [
          JSON.stringify(fields),
          opId,
        ]),
      );
    },

    async deleteOutboxByOpIds(opIds) {
      check();
      if (opIds.length === 0) return;
      count(
        await db.run(`DELETE FROM outbox WHERE op_id ${IN_IDS}`, [
          jsonIds(opIds),
        ]),
      );
    },

    async deleteOutboxByRowIds(rowIds) {
      check();
      if (rowIds.length === 0) return;
      count(
        await db.run(`DELETE FROM outbox WHERE row_id ${IN_IDS}`, [
          jsonIds(rowIds),
        ]),
      );
    },

    async addSyncError(entry) {
      check();
      count(
        await db.run(
          "INSERT INTO sync_errors (id, op_id, entity, row_id, code, message, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
          [
            entry.id,
            entry.opId,
            entry.entity,
            entry.rowId,
            entry.code,
            entry.message,
            entry.createdAt,
          ],
        ),
      );
    },

    async listSyncErrors() {
      check();
      const rows = await db.all(
        "SELECT id, op_id, entity, row_id, code, message, created_at FROM sync_errors ORDER BY rowid",
      );
      return rows.map(decodeSyncErrorRow);
    },

    async markRowSyncError(entity: SyncEntity, id: Uuid, syncError: boolean) {
      check();
      const table = ENTITY_TABLES[entity];
      if (!table) return;
      count(
        await db.run(`UPDATE ${table} SET sync_error = ? WHERE id = ?`, [
          syncError ? 1 : 0,
          id,
        ]),
      );
    },

    getProfile: (id) => getRow(profileCodec, id),
    upsertProfile: (row) => upsertRow(profileCodec, row),

    getWorkout: (id) => getRow(workoutCodec, id),
    listWorkouts: (ownerId) =>
      ownerId === undefined
        ? listRows(workoutCodec, "", [])
        : listRows(workoutCodec, "WHERE owner_id = ?", [ownerId]),
    upsertWorkout: (row) => upsertRow(workoutCodec, row),
    deleteWorkout: (id) => deleteRow(workoutCodec, id),

    getEntry: (id) => getRow(entryCodec, id),
    listEntriesByWorkout: (workoutId) =>
      listRows(entryCodec, "WHERE workout_id = ?", [workoutId]),
    upsertEntry: (row) => upsertRow(entryCodec, row),
    deleteEntry: (id) => deleteRow(entryCodec, id),

    getSet: (id) => getRow(setCodec, id),
    listSetsByWorkout: (workoutId) =>
      listRows(setCodec, "WHERE workout_id = ?", [workoutId]),
    listSetsByEntry: (entryId) =>
      listRows(setCodec, "WHERE entry_id = ?", [entryId]),
    upsertSet: (row: StoredWorkoutSet) => upsertRow(setCodec, row),
    deleteSet: (id) => deleteRow(setCodec, id),

    getCustomExercise: (id) => getRow(customExerciseCodec, id),
    upsertCustomExercise: (row) => upsertRow(customExerciseCodec, row),
    deleteCustomExercise: (id) => deleteRow(customExerciseCodec, id),

    getRoutineFolder: (id) => getRow(routineFolderCodec, id),
    upsertRoutineFolder: (row) => upsertRow(routineFolderCodec, row),
    deleteRoutineFolder: (id) => deleteRow(routineFolderCodec, id),

    getRoutine: (id) => getRow(routineCodec, id),
    listRoutinesByFolder: (folderId) =>
      listRows(routineCodec, "WHERE folder_id = ?", [folderId]),
    upsertRoutine: (row) => upsertRow(routineCodec, row),
    deleteRoutine: (id) => deleteRow(routineCodec, id),

    getBodyWeight: (id) => getRow(bodyWeightCodec, id),
    upsertBodyWeight: (row) => upsertRow(bodyWeightCodec, row),
    deleteBodyWeight: (id) => deleteRow(bodyWeightCodec, id),

    getExerciseNote: (id) => getRow(exerciseNoteCodec, id),
    listExerciseNotes: () => listRows(exerciseNoteCodec, "", []),
    upsertExerciseNote: (row) => upsertRow(exerciseNoteCodec, row),

    getReaction: (id) => getRow(reactionCodec, id),
    upsertReaction: (row) => upsertRow(reactionCodec, row),
    listReactionsByWorkout: (workoutId) =>
      listRows(reactionCodec, "WHERE workout_id = ?", [workoutId]),
    deleteReaction: (id) => deleteRow(reactionCodec, id),

    getComment: (id) => getRow(commentCodec, id),
    listCommentsByWorkout: (workoutId) =>
      listRows(commentCodec, "WHERE workout_id = ?", [workoutId]),
    upsertComment: (row) => upsertRow(commentCodec, row),
    deleteComment: (id) => deleteRow(commentCodec, id),

    async getLatestIncomingActivityMs(ownerId) {
      check();
      const row = await db.get<{ at: number | null }>(
        `SELECT MAX(at) AS at FROM (
           SELECT * FROM (SELECT updated_at_ms AS at FROM reactions INDEXED BY reactions_target_active
             WHERE target_owner_id = ? AND removed = 0 AND owner_id != ? ORDER BY updated_at_ms DESC LIMIT 1)
           UNION ALL
           SELECT * FROM (SELECT created_at_ms AS at FROM comments INDEXED BY comments_target
             WHERE target_owner_id = ? AND owner_id != ? ORDER BY created_at_ms DESC LIMIT 1))`,
        [ownerId, ownerId, ownerId, ownerId],
      );
      return row?.at === null || row?.at === undefined ? null : Number(row.at);
    },

    async upsertPeople(people) {
      check();
      for (const p of people) {
        count(
          await db.run(
            "INSERT INTO people (user_id, display_name) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET display_name = excluded.display_name",
            [p.userId, p.displayName],
          ),
        );
      }
    },

    async prunePeople() {
      check();
      count(
        await db.run(
          `DELETE FROM people
           WHERE NOT EXISTS (SELECT 1 FROM reactions r WHERE r.owner_id = people.user_id)
             AND NOT EXISTS (SELECT 1 FROM comments c WHERE c.owner_id = people.user_id)`,
        ),
      );
    },

    async deleteRowsNotOwnedBy(ownerIds) {
      check();
      const known = await db.all<{ owner_id: string }>(
        "SELECT owner_id FROM known_owners",
      );
      for (const { owner_id } of known) {
        const ownerId = String(owner_id);
        if (ownerIds.has(ownerId)) continue;
        count(await db.run("DELETE FROM profiles WHERE id = ?", [ownerId]));
        for (const table of OWNED_TABLES) {
          count(
            await db.run(`DELETE FROM ${table} WHERE owner_id = ?`, [ownerId]),
          );
        }
        for (const table of SOCIAL_TABLES) {
          count(
            await db.run(`DELETE FROM ${table} WHERE target_owner_id = ?`, [
              ownerId,
            ]),
          );
        }
        count(
          await db.run("DELETE FROM known_owners WHERE owner_id = ?", [
            ownerId,
          ]),
        );
      }
    },

    async resetSyncedRows(pendingRowIds) {
      check();
      const pending = jsonIds(pendingRowIds);
      const keepSet = `(id ${IN_IDS} OR sync_error = 1)`;
      // Workouts first, then entries, then sets: the "kept" checks below read
      // sets and entries that the later statements delete.
      count(
        await db.run(
          `DELETE FROM workouts WHERE NOT (id ${IN_IDS} OR sync_error = 1)
           AND id NOT IN (SELECT workout_id FROM sets WHERE ${keepSet})
           AND id NOT IN (SELECT workout_id FROM exercise_entries WHERE ${keepSet})`,
          [pending, pending, pending],
        ),
      );
      count(
        await db.run(
          `DELETE FROM exercise_entries WHERE NOT ${keepSet}
           AND id NOT IN (SELECT entry_id FROM sets WHERE ${keepSet})`,
          [pending, pending],
        ),
      );
      count(await db.run(`DELETE FROM sets WHERE NOT ${keepSet}`, [pending]));
      for (const table of [
        profileCodec.table,
        customExerciseCodec.table,
        routineFolderCodec.table,
        routineCodec.table,
        bodyWeightCodec.table,
        exerciseNoteCodec.table,
        ...SOCIAL_TABLES,
      ]) {
        count(
          await db.run(`DELETE FROM ${table} WHERE NOT ${keepSet}`, [pending]),
        );
      }
    },

    async getWatchInboxEntry(msgId) {
      check();
      const row = await db.get(`${WATCH_INBOX_SELECT} WHERE msg_id = ?`, [
        msgId.toLowerCase(),
      ]);
      return row ? decodeWatchInboxRow(row) : null;
    },

    async getLatestWatchInboxMsgIdForSet(setId, side) {
      check();
      const row = await db.get<{ msg_id: string }>(
        "SELECT msg_id FROM watch_inbox WHERE set_id = ? AND ok = 1 AND side IS ? ORDER BY msg_id DESC LIMIT 1",
        [setId, side],
      );
      return row ? row.msg_id : null;
    },

    async insertWatchInboxEntry(entry, keep) {
      check();
      const msgId = entry.msgId.toLowerCase();
      const dup = await db.get("SELECT 1 FROM watch_inbox WHERE msg_id = ?", [
        msgId,
      ]);
      if (dup) throw new Error(`Duplicate watch inbox msgId: ${msgId}`);
      count(
        await db.run(
          "INSERT INTO watch_inbox (msg_id, set_id, side, ok, reason, handled_at) VALUES (?, ?, ?, ?, ?, ?)",
          [
            msgId,
            entry.setId,
            entry.side,
            entry.ok ? 1 : 0,
            entry.reason,
            entry.handledAt,
          ],
        ),
      );
      count(
        await db.run(
          "DELETE FROM watch_inbox WHERE seq <= (SELECT seq FROM watch_inbox ORDER BY seq DESC LIMIT 1 OFFSET ?)",
          [Math.max(0, keep)],
        ),
      );
    },

    async listRecentWatchInbox(limit) {
      check();
      const rows = await db.all(
        `SELECT * FROM (${WATCH_INBOX_SELECT} ORDER BY seq DESC LIMIT ?) ORDER BY seq`,
        [Math.max(0, limit)],
      );
      return rows.map(decodeWatchInboxRow);
    },
  };
}

const OUTBOX_SELECT =
  "SELECT seq, op_id, entity, row_id, kind, fields_json, created_at, ancestry_json, min_protocol FROM outbox";

const WATCH_INBOX_SELECT =
  "SELECT seq, msg_id, set_id, side, ok, reason, handled_at FROM watch_inbox";

function decodeWatchInboxRow(row: Record<string, unknown>): WatchInboxEntry {
  return {
    msgId: String(row.msg_id),
    setId: (row.set_id as string | null) ?? null,
    side: (row.side as WatchInboxEntry["side"]) ?? null,
    ok: Number(row.ok) === 1,
    reason: (row.reason as string | null) ?? null,
    handledAt: Number(row.handled_at),
  };
}
