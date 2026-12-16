import type { SqlDatabase, SqlRow } from "./driver.ts";

/**
 * `PASSIVE` copies what it can without waiting on readers or writers.
 * `TRUNCATE` resets the WAL and cuts the file to zero bytes. See
 * https://sqlite.org/pragma.html#pragma_wal_checkpoint.
 */
export type CheckpointMode = "PASSIVE" | "FULL" | "RESTART" | "TRUNCATE";

const VALID_MODES: ReadonlySet<string> = new Set<CheckpointMode>([
  "PASSIVE",
  "FULL",
  "RESTART",
  "TRUNCATE",
]);

/** Why a checkpoint ran. */
export type CheckpointReason =
  "startup" | "idle" | "cap" | "background" | "manual";

export interface CheckpointResult {
  mode: CheckpointMode;
  reason: CheckpointReason;
  /**
   * True when SQLite couldn't finish: another connection held a lock, or
   * a reader still needs old frames. The store tries again later.
   */
  busy: boolean;
  /** Frames in the WAL when the checkpoint ran, or -1 if not in WAL mode. */
  walFrames: number;
  /** Frames copied into the database file, or -1 if not in WAL mode. */
  checkpointedFrames: number;
  durationMs: number;
}

export interface TimerApi {
  setTimeout(callback: () => void, delayMs: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface SqliteCheckpointOptions {
  /**
   * Run a checkpoint once the store has had no write transaction for this long.
   * Default 1,000 ms. A set tapped every minute leaves 59 s of idle. Normally
   * runs `PASSIVE`; if a prior safety-cap checkpoint grew the WAL past
   * `journalSizeLimitBytes`, runs a non-blocking `TRUNCATE` to reclaim disk
   * space once writes pause.
   */
  idleMs?: number;
  /**
   * Safety cap for when the store is never idle. Once the estimated WAL
   * size since the last checkpoint passes this many pages, a `PASSIVE`
   * checkpoint runs on the low-priority queue so the WAL is reused in place
   * without blocking on `TRUNCATE`. Default 16,384 pages (64 MiB at SQLite's
   * default 4 KiB page): a 10,000-set import crosses it once.
   */
  capPages?: number;
  /**
   * Incremental WAL flush threshold in estimated pages while writes run
   * without an idle pause. Under `synchronous = NORMAL`, commits append to
   * `-wal` without calling `fsync`, so a cap checkpoint at 16k pages would
   * otherwise flush 50+ MiB of dirty WAL in one blocking call. Every
   * `walSyncPages` pages, a short background sync (~8-10 ms) flushes `-wal`
   * between transactions so the later `PASSIVE` cap only copies pages to the
   * main database file. Default 1,024 pages (~4 MiB). Pass `0` to disable
   * incremental WAL flushes.
   */
  walSyncPages?: number;
  /**
   * `PRAGMA journal_size_limit`: when SQLite resets the WAL after a full
   * checkpoint, it shrinks the file to this size. Default 4 MiB.
   */
  journalSizeLimitBytes?: number;
  /** Called after every checkpoint, including failed ones (with `error`). */
  onCheckpoint?: (result: CheckpointResult | { error: unknown }) => void;
  /** Timers for idle and background checkpoint scheduling. Defaults to `globalThis`. */
  timers?: TimerApi;
  /** Clock for idle tracking. Defaults to `performance.now` or `Date.now`. */
  now?: () => number;
}

export interface ValidatedCheckpointOptions {
  idleMs: number;
  capPages: number;
  walSyncPages: number;
  journalSizeLimitBytes: number;
}

export const DEFAULT_IDLE_MS = 1_000;
export const DEFAULT_CAP_PAGES = 16_384;
export const DEFAULT_WAL_SYNC_PAGES = 1_024;
export const DEFAULT_JOURNAL_SIZE_LIMIT_BYTES = 4 * 1024 * 1024;

/** Validates checkpoint options before any database PRAGMA runs. */
export function validateCheckpointOptions(
  options: SqliteCheckpointOptions = {},
): ValidatedCheckpointOptions {
  const idleMs = options.idleMs ?? DEFAULT_IDLE_MS;
  const capPages = options.capPages ?? DEFAULT_CAP_PAGES;
  const walSyncPages = options.walSyncPages ?? DEFAULT_WAL_SYNC_PAGES;
  const journalSizeLimitBytes =
    options.journalSizeLimitBytes ?? DEFAULT_JOURNAL_SIZE_LIMIT_BYTES;
  if (!Number.isFinite(idleMs) || idleMs < 0) {
    throw new RangeError(`idleMs must be a finite number >= 0 (got ${idleMs})`);
  }
  if (!Number.isFinite(capPages) || capPages <= 0) {
    throw new RangeError(
      `capPages must be a finite number > 0 (got ${capPages})`,
    );
  }
  if (!Number.isFinite(walSyncPages) || walSyncPages < 0) {
    throw new RangeError(
      `walSyncPages must be a finite number >= 0 (got ${walSyncPages})`,
    );
  }
  if (!Number.isFinite(journalSizeLimitBytes) || journalSizeLimitBytes < 0) {
    throw new RangeError(
      `journalSizeLimitBytes must be a finite number >= 0 (got ${journalSizeLimitBytes})`,
    );
  }
  return {
    idleMs,
    capPages,
    walSyncPages: walSyncPages === 0 ? 0 : Math.ceil(walSyncPages),
    journalSizeLimitBytes: Math.floor(journalSizeLimitBytes),
  };
}

/**
 * Estimate of the WAL pages one write transaction appends. SQLite doesn't
 * report WAL size without running a checkpoint, so the store counts changed
 * rows instead. Measured on `node:sqlite` with the import benchmark's data:
 * a live set (2 changed rows: 1 set + 1 outbox) appends 7-9 pages, and a
 * 10,000-set import (about 24,800 changed rows across 136 transactions)
 * appends 24,684 pages, about 1 per changed row. Writes spread over a large
 * table with random keys can dirty a page per index, so the real WAL can
 * exceed the estimate under random scatter; `capPages` leaves headroom.
 */
export const PAGES_PER_WRITE_TX = 8;
export const PAGES_PER_CHANGED_ROW = 1;

/** Max backoff when a checkpoint keeps returning busy. */
const MAX_BUSY_BACKOFF_MS = 30_000;

/**
 * Max additional write commits allowed after crossing `nextCapAtPages` while
 * waiting for the yield timer before enqueuing directly. Prevents a tight
 * microtask write loop (or unadvanced fake timers) from starving the safety
 * cap.
 */
const MAX_CAP_DEFERRALS = 4;

/**
 * Short timer yield before queuing a background WAL flush or cap checkpoint.
 * Giving already-due user input / timer callbacks a 5 ms turn ahead of
 * background maintenance prevents a flush or cap from stacking ahead of a
 * live tap that became due during the preceding chunk.
 */
const BG_YIELD_MS = 5;

interface CheckpointRow extends SqlRow {
  busy: number;
  log: number;
  checkpointed: number;
}

interface BusyTimeoutRow extends SqlRow {
  timeout: number;
}

interface SynchronousRow extends SqlRow {
  synchronous: number;
}

interface UserVersionRow extends SqlRow {
  user_version: number;
}

function isSqliteBusyError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const errcode = (error as { errcode?: unknown }).errcode;
  if (
    typeof errcode === "number" &&
    ((errcode & 0xff) === 5 || (errcode & 0xff) === 6)
  ) {
    return true;
  }
  const message =
    error instanceof Error
      ? error.message
      : typeof (error as { message?: unknown }).message === "string"
        ? (error as { message: string }).message
        : "";
  return /database is locked|sqlite_busy|sqlite_locked/i.test(message);
}

function defaultTimers(): TimerApi {
  const g = globalThis as unknown as {
    setTimeout?: (cb: () => void, ms: number) => unknown;
    clearTimeout?: (handle: unknown) => void;
  };
  return {
    setTimeout(callback, delayMs) {
      if (typeof g.setTimeout !== "function") return undefined;
      const handle = g.setTimeout(callback, delayMs);
      // Node: an idle checkpoint shouldn't keep a CLI process alive.
      (handle as { unref?: () => void } | undefined)?.unref?.();
      return handle;
    },
    clearTimeout(handle) {
      if (typeof g.clearTimeout === "function") g.clearTimeout(handle);
    },
  };
}

export function defaultNow(): () => number {
  const perf = (globalThis as { performance?: { now(): number } }).performance;
  return perf ? () => perf.now() : () => Date.now();
}

export interface RunCheckpointOptions {
  now?: () => number;
  /**
   * When false on non-PASSIVE modes, temporarily sets `PRAGMA busy_timeout = 0`
   * so another connection's read snapshot causes an immediate `busy: true`
   * return instead of blocking the store queue for `busy_timeout` (5 s).
   */
  waitForBusy?: boolean;
  /** Called if restoring `PRAGMA busy_timeout` throws after the checkpoint. */
  onRestoreError?: (error: unknown, timeoutMs?: number) => void;
}

/** Runs `PRAGMA wal_checkpoint(mode)`. Must not run inside a transaction. */
export async function runCheckpoint(
  db: SqlDatabase,
  mode: CheckpointMode,
  reason: CheckpointReason,
  options: RunCheckpointOptions = {},
): Promise<CheckpointResult> {
  if (!VALID_MODES.has(mode)) {
    throw new RangeError(`Invalid SQLite checkpoint mode: ${String(mode)}`);
  }
  const now = options.now ?? defaultNow();
  const skipBusyWait = options.waitForBusy === false && mode !== "PASSIVE";
  let savedTimeout: number | null = null;
  let clearedTimeout = false;
  try {
    if (skipBusyWait) {
      const prev = await db.get<BusyTimeoutRow>("PRAGMA busy_timeout");
      const ms = Number(prev?.timeout ?? 5000);
      if (Number.isFinite(ms) && ms > 0) {
        savedTimeout = Math.floor(ms);
        await db.exec("PRAGMA busy_timeout = 0");
        clearedTimeout = true;
      }
    }
    const started = now();
    const row = await db.get<CheckpointRow>(`PRAGMA wal_checkpoint(${mode})`);
    const walFrames = Number(row?.log ?? -1);
    const checkpointedFrames = Number(row?.checkpointed ?? -1);
    return {
      mode,
      reason,
      busy:
        row === null ||
        Number(row.busy) !== 0 ||
        checkpointedFrames < walFrames,
      walFrames,
      checkpointedFrames,
      durationMs: now() - started,
    };
  } finally {
    if (clearedTimeout && savedTimeout !== null) {
      const restoreMs = savedTimeout;
      await db.exec(`PRAGMA busy_timeout = ${restoreMs}`).catch((error) => {
        options.onRestoreError?.(error, restoreMs);
      });
    }
  }
}

export interface FlushWalOptions {
  /** Called if restoring `synchronous` or `busy_timeout` throws. */
  onRestoreError?: (
    error: unknown,
    pragma?: "synchronous" | "busy_timeout",
    timeoutMs?: number,
  ) => void;
}

/**
 * Flushes pending `-wal` pages to disk under `synchronous = NORMAL` by running
 * a zero-diff `PRAGMA user_version = <current>` transaction under temporary
 * `synchronous = FULL` and `busy_timeout = 0`.
 *
 * Returns `true` if the WAL was flushed, `false` if skipped (non-NORMAL
 * synchronous mode, missing `user_version` pragma result, or another
 * connection held the write lock). Must not run inside a transaction.
 */
export async function flushWal(
  db: SqlDatabase,
  options: FlushWalOptions = {},
): Promise<boolean> {
  const syncRow = await db.get<SynchronousRow>("PRAGMA synchronous");
  // Only needed under synchronous = NORMAL (1). Under FULL (2) or EXTRA (3),
  // every commit already synced the WAL; under OFF (0), respect the caller.
  if (Number(syncRow?.synchronous) !== 1) return false;

  let savedTimeout: number | null = null;
  let clearedTimeout = false;
  let switchedSync = false;
  let inTx = false;
  try {
    const prev = await db.get<BusyTimeoutRow>("PRAGMA busy_timeout");
    const ms = Number(prev?.timeout ?? 5000);
    if (Number.isFinite(ms) && ms > 0) {
      savedTimeout = Math.floor(ms);
      await db.exec("PRAGMA busy_timeout = 0");
      clearedTimeout = true;
    }
    await db.exec("PRAGMA synchronous = FULL");
    switchedSync = true;
    await db.exec("BEGIN IMMEDIATE");
    inTx = true;
    const uvRow = await db.get<UserVersionRow>("PRAGMA user_version");
    const rawUv = uvRow?.user_version;
    if (rawUv === null || rawUv === undefined) {
      await db.exec("ROLLBACK").catch(() => undefined);
      inTx = false;
      return false;
    }
    const uv = Number(rawUv);
    if (!Number.isInteger(uv)) {
      await db.exec("ROLLBACK").catch(() => undefined);
      inTx = false;
      return false;
    }
    await db.exec(`PRAGMA user_version = ${uv}; COMMIT;`);
    inTx = false;
    return true;
  } catch (error) {
    if (inTx) {
      await db.exec("ROLLBACK").catch(() => undefined);
    }
    if (isSqliteBusyError(error)) {
      return false;
    }
    throw error;
  } finally {
    if (switchedSync) {
      await db.exec("PRAGMA synchronous = NORMAL").catch((error) => {
        options.onRestoreError?.(error, "synchronous");
      });
    }
    if (clearedTimeout && savedTimeout !== null) {
      const restoreMs = savedTimeout;
      await db.exec(`PRAGMA busy_timeout = ${restoreMs}`).catch((error) => {
        options.onRestoreError?.(error, "busy_timeout", restoreMs);
      });
    }
  }
}

export interface CheckpointQueue {
  /** High-priority lane: explicit checkpoints and `onBackground()`. */
  enqueueNormal<T>(run: () => Promise<T>): Promise<T>;
  /** Low-priority lane: idle, cap, and incremental WAL syncs. */
  enqueueBackground<T>(run: () => Promise<T>): Promise<T>;
  /** Total active or queued operations across both lanes. */
  activeOrQueued(): number;
  /** Normal-lane operations currently waiting to start. */
  pendingNormal(): number;
}

/**
 * Decides when `SqliteSyncStore` checkpoints. It never runs SQL directly: the
 * store passes a two-lane `CheckpointQueue`, so checkpoints always run between
 * transactions and background maintenance yields to waiting user work without
 * ever starving.
 */
export class CheckpointScheduler {
  private readonly idleMs: number;
  private readonly capPages: number;
  private readonly walSyncPages: number;
  private readonly journalSizeLimitBytes: number;
  private readonly walMode: boolean;
  private readonly timers: TimerApi;
  private readonly now: () => number;
  private readonly onCheckpoint: SqliteCheckpointOptions["onCheckpoint"];
  private readonly db: SqlDatabase;
  private readonly queue: CheckpointQueue;

  /** Estimated WAL pages appended since the last complete checkpoint. */
  private pendingPages = 0;
  /** Estimated WAL pages appended since the last WAL sync or checkpoint. */
  private unsyncedPages = 0;
  /** Next estimated-page threshold that triggers a cap checkpoint. */
  private nextCapAtPages: number;
  /** Next unsynced-page threshold that triggers an incremental WAL flush. */
  private nextSyncAtPages: number;
  private lastWriteAt = 0;
  private busyRetries = 0;
  private idleTimer: unknown = null;
  private bgTimer: unknown = null;
  private capQueued = false;
  private syncQueued = false;
  private capDeferrals = 0;
  /** Bumped on `stop()` and `onBackground()` to invalidate stale bg jobs. */
  private bgGeneration = 0;
  /** True while `PRAGMA journal_size_limit = -1` is active after a cap PASSIVE. */
  private journalLimitLifted = false;
  /** True after a cap PASSIVE grew the WAL and idle/background should shrink it. */
  private walNeedsShrink = false;
  /** Retry state if restoring `synchronous` or `busy_timeout` ever fails. */
  private pendingSyncRestore = false;
  private pendingBusyTimeoutRestore: number | null = null;
  /** True after `stop()`: disables idle timers, keeps safety cap active. */
  private idleStopped = false;

  constructor(
    db: SqlDatabase,
    queue: CheckpointQueue,
    options: SqliteCheckpointOptions,
    initialPendingPages = 0,
    walMode = true,
  ) {
    const validated = validateCheckpointOptions(options);
    this.db = db;
    this.queue = queue;
    this.idleMs = validated.idleMs;
    this.capPages = validated.capPages;
    this.walSyncPages = validated.walSyncPages;
    this.journalSizeLimitBytes = validated.journalSizeLimitBytes;
    this.walMode = walMode;
    this.timers = options.timers ?? defaultTimers();
    this.now = options.now ?? defaultNow();
    this.lastWriteAt = this.now();
    this.onCheckpoint = options.onCheckpoint;
    this.pendingPages = Math.max(0, initialPendingPages);
    this.unsyncedPages = this.pendingPages;
    this.nextCapAtPages =
      this.pendingPages >= this.capPages
        ? this.pendingPages + this.capPages
        : this.capPages;
    this.nextSyncAtPages =
      this.walSyncPages > 0
        ? this.unsyncedPages >= this.walSyncPages
          ? this.unsyncedPages + this.walSyncPages
          : this.walSyncPages
        : Number.POSITIVE_INFINITY;
    if (this.pendingPages > 0) {
      this.armIdle(this.idleMs);
    }
  }

  /** Estimated pages since the last complete checkpoint. For tests. */
  get estimatedPendingPages(): number {
    return this.pendingPages;
  }

  /** Call when a write transaction finishes so idle waits for write quietness. */
  noteWriteActivity(): void {
    this.lastWriteAt = this.now();
  }

  /** True when a prior pragma restore failed and should be retried before SQL. */
  get hasPendingPragmaRestore(): boolean {
    return this.pendingSyncRestore || this.pendingBusyTimeoutRestore !== null;
  }

  /** Retries any failed `synchronous` or `busy_timeout` restore on the queue. */
  async retryPendingRestores(): Promise<void> {
    if (this.pendingSyncRestore) {
      try {
        await this.db.exec("PRAGMA synchronous = NORMAL");
        this.pendingSyncRestore = false;
      } catch (error) {
        this.onCheckpoint?.({ error });
      }
    }
    if (this.pendingBusyTimeoutRestore !== null) {
      const ms = this.pendingBusyTimeoutRestore;
      try {
        await this.db.exec(`PRAGMA busy_timeout = ${ms}`);
        this.pendingBusyTimeoutRestore = null;
      } catch (error) {
        this.onCheckpoint?.({ error });
      }
    }
  }

  /** Call after a write transaction commits, with the rows it changed. */
  noteCommit(changedRows: number): void {
    if (changedRows <= 0) return;
    this.lastWriteAt = this.now();
    this.busyRetries = 0;
    const delta = PAGES_PER_WRITE_TX + changedRows * PAGES_PER_CHANGED_ROW;
    this.pendingPages += delta;
    this.unsyncedPages += delta;

    if (this.pendingPages >= this.nextCapAtPages) {
      if (!this.capQueued) {
        if (this.idleStopped) {
          this.clearBgTimer();
          this.enqueueCap();
        } else {
          this.capDeferrals++;
          if (this.capDeferrals >= MAX_CAP_DEFERRALS) {
            this.clearBgTimer();
            // If a WAL sync is also due, queue it right ahead of the forced
            // cap so the cap does not absorb the dirty WAL fsync.
            if (this.shouldSyncWal() && !this.syncQueued) {
              this.enqueueWalSync();
            }
            this.enqueueCap();
          } else {
            if (this.shouldForceWalSync() && !this.syncQueued) {
              this.enqueueWalSync();
            }
            this.armBgTimer();
          }
        }
      }
      return;
    }

    if (this.shouldSyncWal() && !this.syncQueued && !this.idleStopped) {
      if (this.shouldForceWalSync()) {
        this.clearBgTimer();
        this.enqueueWalSync();
      } else {
        this.armBgTimer();
      }
    }
    this.armIdle(this.idleMs);
  }

  /** Queues a checkpoint now on the normal lane. Resolves after it ran. */
  checkpoint(
    mode: CheckpointMode,
    reason: CheckpointReason,
    waitForBusy = reason !== "background",
  ): Promise<CheckpointResult> {
    if (reason === "background") {
      this.bgGeneration++;
      this.clearIdle();
      this.clearBgTimer();
    }
    return this.run(mode, reason, false, waitForBusy, true, this.bgGeneration);
  }

  /**
   * Stops the idle checkpoint timer and any pending macrotask deferral timer.
   * The safety cap stays active so further writes cannot grow the WAL without
   * bound while `wal_autocheckpoint = 0`.
   */
  stop(): void {
    this.idleStopped = true;
    this.bgGeneration++;
    this.clearIdle();
    this.clearBgTimer();
  }

  private shouldSyncWal(): boolean {
    return (
      this.walMode &&
      this.walSyncPages > 0 &&
      this.unsyncedPages >= this.nextSyncAtPages
    );
  }

  /**
   * True when a tight microtask write loop has kept writing past a full second
   * `walSyncPages` window without yielding to the macrotask timer, so we must
   * enqueue `flushWal()` directly instead of waiting for `bgTimer`.
   */
  private shouldForceWalSync(): boolean {
    return (
      this.shouldSyncWal() &&
      this.unsyncedPages >= this.nextSyncAtPages + this.walSyncPages
    );
  }

  private clearIdle(): void {
    if (this.idleTimer !== null) {
      this.timers.clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  private clearBgTimer(): void {
    if (this.bgTimer !== null) {
      this.timers.clearTimeout(this.bgTimer);
      this.bgTimer = null;
    }
  }

  private armIdle(delayMs: number): void {
    if (this.idleTimer !== null || this.idleStopped) return;
    this.idleTimer = this.timers.setTimeout(
      () => {
        this.idleTimer = null;
        this.onIdleTimer();
      },
      Math.max(1, delayMs),
    );
  }

  private armBgTimer(): void {
    if (this.bgTimer !== null || this.idleStopped) return;
    this.bgTimer = this.timers.setTimeout(() => {
      this.bgTimer = null;
      this.onBgTimer();
    }, BG_YIELD_MS);
  }

  private onBgTimer(): void {
    if (this.idleStopped) return;
    if (this.pendingPages >= this.nextCapAtPages) {
      if (this.shouldSyncWal() && !this.syncQueued) {
        // Flush unsynced WAL first; `enqueueWalSync()` re-arms `bgTimer` in
        // its `finally` block once the flush finishes so a live tap gets a
        // full yield window between the fsync and the cap page copy.
        this.enqueueWalSync();
        return;
      }
      if (!this.capQueued) {
        this.enqueueCap();
      }
      return;
    }
    if (this.shouldSyncWal() && !this.syncQueued) {
      this.enqueueWalSync();
    }
  }

  private enqueueCap(): void {
    this.capQueued = true;
    this.capDeferrals = 0;
    // When idle timers are stopped, no idle pass will ever run to shrink the
    // WAL later, so run non-blocking TRUNCATE instead of lifting the limit.
    const mode: CheckpointMode = this.idleStopped ? "TRUNCATE" : "PASSIVE";
    void this.run(mode, "cap", false, false, false, this.bgGeneration).catch(
      () => undefined,
    );
  }

  private enqueueWalSync(): void {
    this.syncQueued = true;
    const generation = this.bgGeneration;
    void this.queue
      .enqueueBackground(async () => {
        try {
          if (
            this.idleStopped ||
            generation !== this.bgGeneration ||
            !this.walMode ||
            this.unsyncedPages === 0 ||
            this.pendingPages === 0
          ) {
            return;
          }
          if (this.hasPendingPragmaRestore) {
            await this.retryPendingRestores();
          }
          const flushed = await flushWal(this.db, {
            onRestoreError: (error, pragma, timeoutMs) => {
              if (pragma === "synchronous") this.pendingSyncRestore = true;
              if (pragma === "busy_timeout" && timeoutMs !== undefined) {
                this.pendingBusyTimeoutRestore = timeoutMs;
              }
              this.onCheckpoint?.({ error });
            },
          });
          if (flushed) {
            this.unsyncedPages = 0;
            this.nextSyncAtPages = this.walSyncPages;
          } else {
            this.nextSyncAtPages = this.unsyncedPages + this.walSyncPages;
          }
        } catch (error) {
          this.nextSyncAtPages = this.unsyncedPages + this.walSyncPages;
          this.onCheckpoint?.({ error });
        } finally {
          this.syncQueued = false;
          if (
            !this.idleStopped &&
            generation === this.bgGeneration &&
            this.pendingPages >= this.nextCapAtPages &&
            !this.capQueued
          ) {
            this.armBgTimer();
          }
        }
      })
      .catch(() => undefined);
  }

  private nextBusyDelay(): number {
    const base = Math.max(1, this.idleMs);
    const delay = base * 2 ** Math.min(this.busyRetries, 10);
    this.busyRetries++;
    return Math.min(Math.max(base, MAX_BUSY_BACKOFF_MS), delay);
  }

  private onIdleTimer(): void {
    if (this.idleStopped || (this.pendingPages === 0 && !this.walNeedsShrink)) {
      return;
    }
    // If anything is running or queued (even a long transaction past idleMs),
    // wait a real interval instead of clamping (idleMs - idleFor) to 1 ms.
    if (this.queue.activeOrQueued() > 0) {
      this.armIdle(this.idleMs > 0 ? this.idleMs : 50);
      return;
    }
    const idleFor = this.now() - this.lastWriteAt;
    if (idleFor < this.idleMs) {
      this.armIdle(this.idleMs - Math.max(0, idleFor));
      return;
    }
    const mode: CheckpointMode = this.walNeedsShrink ? "TRUNCATE" : "PASSIVE";
    void this.run(mode, "idle", true, false, false, this.bgGeneration).catch(
      () => undefined,
    );
  }

  private async liftJournalSizeLimit(): Promise<void> {
    if (!this.walMode || this.journalLimitLifted) return;
    await this.db.exec("PRAGMA journal_size_limit = -1");
    this.journalLimitLifted = true;
  }

  private async restoreJournalSizeLimit(): Promise<void> {
    if (!this.walMode || !this.journalLimitLifted) return;
    await this.db.exec(
      `PRAGMA journal_size_limit = ${this.journalSizeLimitBytes}`,
    );
    this.journalLimitLifted = false;
  }

  private run(
    mode: CheckpointMode,
    reason: CheckpointReason,
    yieldToWork: boolean,
    waitForBusy: boolean,
    normalLane: boolean,
    generation: number,
  ): Promise<CheckpointResult> {
    const enqueue = normalLane
      ? this.queue.enqueueNormal
      : this.queue.enqueueBackground;
    return enqueue(async () => {
      try {
        if (
          reason === "idle" &&
          (this.idleStopped || generation !== this.bgGeneration)
        ) {
          return {
            mode,
            reason,
            busy: true,
            walFrames: -1,
            checkpointedFrames: -1,
            durationMs: 0,
          };
        }
        // If an earlier checkpoint or shutdown `onBackground()` superseded
        // this queued cap (even if `onBackground()` returned busy), skip it so
        // closing the DB after `await store.onBackground()` cannot race it.
        if (
          reason === "cap" &&
          (this.pendingPages === 0 || generation !== this.bgGeneration)
        ) {
          return {
            mode,
            reason,
            busy: false,
            walFrames: 0,
            checkpointedFrames: 0,
            durationMs: 0,
          };
        }
        // An idle checkpoint gives way to any normal transaction queued behind
        // it: the user's tap goes first and the timer tries again.
        if (yieldToWork && this.queue.pendingNormal() > 0) {
          this.armIdle(this.idleMs);
          return {
            mode,
            reason,
            busy: true,
            walFrames: -1,
            checkpointedFrames: -1,
            durationMs: 0,
          };
        }
        if (this.hasPendingPragmaRestore) {
          await this.retryPendingRestores();
        }
        let result: CheckpointResult;
        try {
          if (reason === "cap" && mode === "PASSIVE") {
            // Lift journal_size_limit so the next commit resets the WAL write
            // pointer in place without paying an inline ftruncate stall on a
            // live user tap. Idle or onBackground() restores the limit after a
            // non-busy TRUNCATE empties the WAL.
            await this.liftJournalSizeLimit();
            if (this.walMode) this.walNeedsShrink = true;
          }
          result = await runCheckpoint(this.db, mode, reason, {
            now: this.now,
            waitForBusy,
            onRestoreError: (error, timeoutMs) => {
              if (timeoutMs !== undefined) {
                this.pendingBusyTimeoutRestore = timeoutMs;
              }
              this.onCheckpoint?.({ error });
            },
          });
        } catch (error) {
          if (reason === "cap") {
            this.nextCapAtPages = this.pendingPages + this.capPages;
            this.capDeferrals = 0;
          }
          if (reason === "background") {
            this.bgGeneration++;
          }
          this.onCheckpoint?.({ error });
          // Don't re-arm on thrown errors (e.g. a closed connection). The next
          // commit or explicit checkpoint tries again.
          throw error;
        }
        if (result.busy) {
          // Another connection held a lock or read mark. Keep the estimate (or
          // raise it to the real WAL size if larger) and retry with backoff.
          // Leave journal_size_limit lifted if it was already -1 so a live tap
          // after the reader closes doesn't pay an inline ftruncate stall.
          if (result.walFrames > this.pendingPages) {
            this.pendingPages = result.walFrames;
          }
          if (reason === "cap") {
            // Back off the next cap trigger so a stuck reader doesn't trigger
            // another cap checkpoint on every single commit.
            this.nextCapAtPages = this.pendingPages + this.capPages;
            this.capDeferrals = 0;
          }
          if (reason === "background") {
            // Invalidate any cap/idle/sync queued before this onBackground()
            // ran and clear any timer armed while it waited, so shutdown
            // (`stopCheckpoints(); await onBackground(); db.close()`) cannot
            // race stale background work.
            this.bgGeneration++;
            this.clearBgTimer();
          }
          this.armIdle(this.nextBusyDelay());
        } else {
          // The checkpoint runs on the queue, so every commit so far, including
          // ones that landed while it waited, was in the WAL it copied.
          this.pendingPages = 0;
          this.unsyncedPages = 0;
          this.nextSyncAtPages =
            this.walSyncPages > 0
              ? this.walSyncPages
              : Number.POSITIVE_INFINITY;
          this.nextCapAtPages = this.capPages;
          this.capDeferrals = 0;
          this.busyRetries = 0;
          this.clearBgTimer();
          if (reason === "background") {
            this.bgGeneration++;
          }
          if (mode === "TRUNCATE") {
            // Only restore journal_size_limit once TRUNCATE actually emptied
            // the WAL, so a busy TRUNCATE never exposes a later tap to inline
            // walLimitSize truncation.
            try {
              await this.restoreJournalSizeLimit();
            } catch (error) {
              this.onCheckpoint?.({ error });
            }
            this.walNeedsShrink = this.journalLimitLifted;
          } else if (this.walNeedsShrink && !this.idleStopped) {
            // Arm idle so the WAL file shrinks to 0 B once the write burst ends.
            this.armIdle(this.idleMs);
          }
        }
        this.onCheckpoint?.(result);
        return result;
      } finally {
        // Cleared synchronously before the queued promise resolves so a
        // transaction queued right behind this cap sees `capQueued === false`.
        if (reason === "cap") this.capQueued = false;
      }
    });
  }
}
