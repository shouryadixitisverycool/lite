import type { Uuid } from "../protocol/types.ts";
import type { SyncStore } from "../sync/store.ts";
import type { NodeSqliteDatabaseLike } from "./node-driver.ts";
import {
  commentCodec,
  customExerciseCodec,
  decodeOutboxRow,
  decodeSyncErrorRow,
  entryCodec,
  reactionCodec,
  routineCodec,
  routineFolderCodec,
  selectSql,
  setCodec,
  type TableCodec,
  workoutCodec,
} from "./rows.ts";
import type { SqliteSyncStore } from "./sqlite-store.ts";

/**
 * Test support, not exported from the package. Wraps a `SqliteSyncStore`
 * with synchronous read helpers that query the same connection directly,
 * matching the helpers `MemorySyncStore` has. Only call them while no
 * transaction is running.
 */
export function inspectSqliteStore(
  store: SqliteSyncStore,
  db: NodeSqliteDatabaseLike,
) {
  const rows = (sql: string, ...params: string[]) =>
    db.prepare(sql).all(...params) as Record<string, unknown>[];
  const list = <T>(
    codec: TableCodec<T>,
    column: string,
    value: Uuid | undefined,
    order = "rowid",
  ): T[] =>
    (value === undefined
      ? rows(`${selectSql(codec)} ORDER BY ${order}`)
      : rows(`${selectSql(codec)} WHERE ${column} = ? ORDER BY ${order}`, value)
    ).map((r) => codec.decode(r));

  const inspector = {
    transaction: store.transaction.bind(store) as SyncStore["transaction"],
    getMetadata() {
      const meta = rows("SELECT * FROM sync_meta WHERE id = 1")[0] ?? {};
      return {
        cursor: (meta.cursor as string | null) ?? null,
        lastProtocolVersion:
          meta.last_protocol_version === null
            ? null
            : Number(meta.last_protocol_version),
        firstSyncDone: Number(meta.first_sync_done) === 1,
        pendingPrRecompute: Number(meta.pending_pr_recompute) === 1,
        serverClockOffsetMs: Number(meta.server_clock_offset_ms),
        owners: rows(
          "SELECT user_id, self, display_name, friends_since, invited FROM owners ORDER BY position",
        ).map((o) => ({
          userId: String(o.user_id),
          self: Number(o.self) === 1,
          displayName: String(o.display_name),
          friendsSince: (o.friends_since as string | null) ?? null,
          ...(o.invited === null ? {} : { invited: Number(o.invited) === 1 }),
        })),
        hevyDeletedSkippedIds: JSON.parse(
          String(meta.hevy_deleted_skipped_ids_json),
        ) as Uuid[],
        activitySeenMs:
          meta.activity_seen_ms === null ? null : Number(meta.activity_seen_ms),
        pullUnfinished: Number(meta.pull_unfinished) === 1,
        finishTimesRepaired: Number(meta.finish_times_repaired) === 1,
      };
    },
    getOutbox: () =>
      rows("SELECT * FROM outbox ORDER BY seq").map(decodeOutboxRow),
    getSyncErrors: () =>
      rows("SELECT * FROM sync_errors ORDER BY rowid").map(decodeSyncErrorRow),
    getWorkout: (id: Uuid) => list(workoutCodec, "id", id)[0] ?? null,
    listWorkouts: (ownerId?: Uuid) => list(workoutCodec, "owner_id", ownerId),
    listEntries: (workoutId?: Uuid) =>
      list(entryCodec, "workout_id", workoutId, "position, id"),
    listSets: (workoutId?: Uuid) =>
      list(setCodec, "workout_id", workoutId, "position, id"),
    listCustomExercises: (ownerId?: Uuid) =>
      list(customExerciseCodec, "owner_id", ownerId),
    listRoutineFolders: (ownerId?: Uuid) =>
      list(routineFolderCodec, "owner_id", ownerId),
    listRoutines: (ownerId?: Uuid) => list(routineCodec, "owner_id", ownerId),
    listReactions: (ownerId?: Uuid) => list(reactionCodec, "owner_id", ownerId),
    listComments: (workoutId?: Uuid) =>
      list(commentCodec, "workout_id", workoutId),
    getPeople: () =>
      Object.fromEntries(
        rows("SELECT user_id, display_name FROM people ORDER BY rowid").map(
          (p) => [String(p.user_id), String(p.display_name)],
        ),
      ) as Record<Uuid, string>,
    getWatchInbox: () =>
      rows("SELECT * FROM watch_inbox ORDER BY seq").map((r) => ({
        msgId: String(r.msg_id),
        setId: (r.set_id as string | null) ?? null,
        side: (r.side as "left" | "right" | null) ?? null,
        ok: Number(r.ok) === 1,
        reason: (r.reason as string | null) ?? null,
        handledAt: Number(r.handled_at),
      })),
  };
  return inspector;
}
