import type {
  OpenString,
  Timestamp,
  Uuid,
  WeightUnit,
} from "../protocol/types.ts";
import type { SyncErrorEntry } from "../sync/store.ts";
import type { SqlDatabase, SqlRow } from "./driver.ts";
import { decodeSyncErrorRow } from "./rows.ts";

export const DEFAULT_SYNC_ERRORS_LIMIT = 50;

export type SyncErrorItem = SyncErrorEntry;

export interface SyncDiagnosticsProfile {
  displayName: string;
  weightUnit: OpenString<WeightUnit>;
  /** New workouts start as "Only me". */
  privateByDefault: boolean;
  updatedAt: Timestamp | null;
  syncError: boolean;
}

export interface ReadSyncDiagnosticsOptions {
  ownerId: Uuid;
  /** Maximum number of `sync_errors` entries to return (newest first). Defaults to 50. */
  errorLimit?: number;
}

export interface SyncDiagnostics {
  pendingOutboxCount: number;
  /** Of those, ops that wait until the server is updated. */
  heldOutboxCount: number;
  firstSyncDone: boolean;
  hevyDeletedSkippedCount: number;
  /** Total rows currently in `sync_errors` (may exceed `errors.length` when capped). */
  totalErrorCount: number;
  /** Most recent rows from `sync_errors`, ordered newest first. */
  errors: SyncErrorItem[];
  profile: SyncDiagnosticsProfile | null;
}

interface CountRow extends SqlRow {
  count: number;
}

interface MetaDiagRow extends SqlRow {
  first_sync_done: number;
  hevy_deleted_skipped_ids_json: string;
}

interface ProfileDiagRow extends SqlRow {
  display_name: string;
  weight_unit: string;
  private_by_default: number;
  updated_at: string | null;
  sync_error: number;
}

const SELECT_OUTBOX_COUNT_SQL = "SELECT COUNT(*) AS count FROM outbox";
// `min_protocol > 1` lets the count use the partial index `outbox_min_protocol`.
const SELECT_HELD_COUNT_SQL =
  "SELECT COUNT(*) AS count FROM outbox WHERE min_protocol > 1 AND min_protocol > (SELECT last_protocol_version FROM sync_meta WHERE id = 1)";
const SELECT_SYNC_META_SQL =
  "SELECT first_sync_done, hevy_deleted_skipped_ids_json FROM sync_meta WHERE id = 1";
const SELECT_SYNC_ERROR_COUNT_SQL = "SELECT COUNT(*) AS count FROM sync_errors";
// Reverse rowid B-tree walk (`Last` -> `Prev`) matches the inverse of
// `SqliteSyncStore.listSyncErrors()` (`ORDER BY rowid`), reads at most `LIMIT`
// rows, and avoids any temp B-tree sort without needing an extra index.
const SELECT_SYNC_ERRORS_SQL =
  "SELECT id, op_id, entity, row_id, code, message, created_at FROM sync_errors ORDER BY rowid DESC LIMIT ?";
const SELECT_PROFILE_SQL =
  "SELECT display_name, weight_unit, private_by_default, updated_at, sync_error FROM profiles WHERE id = ?";

const DELETE_SYNC_ERROR_BY_ID_SQL = "DELETE FROM sync_errors WHERE id = ?";
const DELETE_ALL_SYNC_ERRORS_SQL = "DELETE FROM sync_errors";

function countSkippedIds(jsonText: string | undefined): number {
  if (!jsonText) return 0;
  try {
    const parsed: unknown = JSON.parse(jsonText);
    return Array.isArray(parsed) ? parsed.length : 0;
  } catch {
    return 0;
  }
}

/**
 * Reads Settings sync diagnostics and the signed-in user's profile directly
 * from SQLite:
 * - `pendingOutboxCount` (covering index count on `outbox`)
 * - `heldOutboxCount` (partial index `outbox_min_protocol`)
 * - `firstSyncDone` and `hevyDeletedSkippedCount` (PK lookup on `sync_meta`)
 * - `totalErrorCount` and newest-first `errors` capped at `errorLimit` (default 50)
 * - `profile` (PK lookup on `profiles` by normalized lowercase `ownerId`)
 *
 * Call inside `store.read((db) => readSyncDiagnostics(db, options))` so all
 * queries share one serialized read transaction snapshot on `SqliteSyncStore`.
 */
export async function readSyncDiagnostics(
  db: SqlDatabase,
  options: ReadSyncDiagnosticsOptions,
): Promise<SyncDiagnostics> {
  const ownerId = options.ownerId.toLowerCase();
  const rawLimit = options.errorLimit ?? DEFAULT_SYNC_ERRORS_LIMIT;
  const safeLimit = Number.isFinite(rawLimit)
    ? Math.max(0, Math.floor(rawLimit))
    : DEFAULT_SYNC_ERRORS_LIMIT;

  const [outboxRow, heldRow, metaRow, errorCountRow, errorRows, profileRow] =
    await Promise.all([
      db.get<CountRow>(SELECT_OUTBOX_COUNT_SQL),
      db.get<CountRow>(SELECT_HELD_COUNT_SQL),
      db.get<MetaDiagRow>(SELECT_SYNC_META_SQL),
      db.get<CountRow>(SELECT_SYNC_ERROR_COUNT_SQL),
      safeLimit > 0
        ? db.all(SELECT_SYNC_ERRORS_SQL, [safeLimit])
        : Promise.resolve([]),
      db.get<ProfileDiagRow>(SELECT_PROFILE_SQL, [ownerId]),
    ]);

  return {
    pendingOutboxCount: Number(outboxRow?.count ?? 0),
    heldOutboxCount: Number(heldRow?.count ?? 0),
    firstSyncDone: Number(metaRow?.first_sync_done ?? 0) === 1,
    hevyDeletedSkippedCount: countSkippedIds(
      metaRow?.hevy_deleted_skipped_ids_json === undefined
        ? undefined
        : String(metaRow.hevy_deleted_skipped_ids_json),
    ),
    totalErrorCount: Number(errorCountRow?.count ?? 0),
    errors: errorRows.map(decodeSyncErrorRow),
    profile: profileRow
      ? {
          displayName: String(profileRow.display_name),
          weightUnit: String(profileRow.weight_unit),
          privateByDefault: Number(profileRow.private_by_default) === 1,
          updatedAt:
            profileRow.updated_at === null
              ? null
              : String(profileRow.updated_at),
          syncError: Number(profileRow.sync_error) === 1,
        }
      : null,
  };
}

/** How many changes wait to be sent, how many are held for a server update, and how many the server refused. */
export async function readSyncCounts(
  db: SqlDatabase,
): Promise<{ waiting: number; held: number; refused: number }> {
  const [outbox, heldRow, errors] = await Promise.all([
    db.get<CountRow>(SELECT_OUTBOX_COUNT_SQL),
    db.get<CountRow>(SELECT_HELD_COUNT_SQL),
    db.get<CountRow>(SELECT_SYNC_ERROR_COUNT_SQL),
  ]);
  const held = Number(heldRow?.count ?? 0);
  return {
    waiting: Number(outbox?.count ?? 0) - held,
    held,
    refused: Number(errors?.count ?? 0),
  };
}

/**
 * Removes a single diagnostic log row from `sync_errors` by its error `id`.
 *
 * Intentionally does NOT clear `sync_error = 1` on any local data row: per
 * `docs/sync/push-pull.md`, rows marked `sync_error = 1` stay protected from
 * pull replacement and reset until the user explicitly deletes them so no
 * local data is silently lost.
 *
 * Call inside `store.transaction(async () => dismissSyncError(db, { errorId }))`
 * using the `SqlDatabase` connection backing `store` so the write runs inside
 * `BEGIN IMMEDIATE` on `SqliteSyncStore`'s serialized queue (avoid `store.read()`
 * for writes, which skips `BEGIN IMMEDIATE` and checkpoint commit accounting).
 * Returns `true` when a row was deleted.
 */
export async function dismissSyncError(
  db: SqlDatabase,
  options: { errorId: Uuid },
): Promise<boolean> {
  const result = await db.run(DELETE_SYNC_ERROR_BY_ID_SQL, [options.errorId]);
  return result.changes > 0;
}

/**
 * Removes all diagnostic log rows from `sync_errors`.
 *
 * Like {@link dismissSyncError}, this intentionally leaves `sync_error = 1`
 * flags on data rows intact so pull replacement and reset never silently drop
 * unsynced local data (see `docs/sync/push-pull.md`).
 *
 * Call inside `store.transaction(async () => clearSyncErrors(db))` using the
 * `SqlDatabase` connection backing `store` so the write runs inside
 * `BEGIN IMMEDIATE` on `SqliteSyncStore`'s serialized queue.
 * Returns the number of deleted diagnostic rows.
 */
export async function clearSyncErrors(db: SqlDatabase): Promise<number> {
  const result = await db.run(DELETE_ALL_SYNC_ERRORS_SQL);
  return result.changes;
}
