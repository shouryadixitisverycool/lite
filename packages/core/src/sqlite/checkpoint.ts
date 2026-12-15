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
   * Run a PASSIVE checkpoint once the store has had no write transaction for
   * this long. Default 1,000 ms. A set tapped every minute leaves 59 s of idle.
   */
  idleMs?: number;
  /**
   * Safety cap for when the store is never idle. Once the estimated WAL
   * size since the last checkpoint passes this many pages, a non-blocking
   * TRUNCATE checkpoint is queued behind the transactions already waiting.
   * Default 16,384 pages (64 MiB at SQLite's default 4 KiB page): a
   * 10,000-set import crosses it once. A lower cap means more checkpoints
   * during a long import, and a live set that lands behind one waits for it.
   */
  capPages?: number;
  /**
   * `PRAGMA journal_size_limit`: when SQLite resets the WAL after a full
   * checkpoint, it shrinks the file to this size. Default 4 MiB.
   */
  journalSizeLimitBytes?: number;
  /** Called after every checkpoint, including failed ones (with `error`). */
  onCheckpoint?: (result: CheckpointResult | { error: unknown }) => void;
  /** Timers for the idle checkpoint. Defaults to `globalThis`. */
  timers?: TimerApi;
  /** Clock for idle tracking. Defaults to `performance.now` or `Date.now`. */
  now?: () => number;
}

export interface ValidatedCheckpointOptions {
  idleMs: number;
  capPages: number;
  journalSizeLimitBytes: number;
}

export const DEFAULT_IDLE_MS = 1_000;
export const DEFAULT_CAP_PAGES = 16_384;
export const DEFAULT_JOURNAL_SIZE_LIMIT_BYTES = 4 * 1024 * 1024;

/** Validates checkpoint options before any database PRAGMA runs. */
export function validateCheckpointOptions(
  options: SqliteCheckpointOptions = {},
): ValidatedCheckpointOptions {
  const idleMs = options.idleMs ?? DEFAULT_IDLE_MS;
  const capPages = options.capPages ?? DEFAULT_CAP_PAGES;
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
  if (!Number.isFinite(journalSizeLimitBytes) || journalSizeLimitBytes < 0) {
    throw new RangeError(
      `journalSizeLimitBytes must be a finite number >= 0 (got ${journalSizeLimitBytes})`,
    );
  }
  return {
    idleMs,
    capPages,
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

interface CheckpointRow extends SqlRow {
  busy: number;
  log: number;
  checkpointed: number;
}

interface BusyTimeoutRow extends SqlRow {
  timeout: number;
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
  onRestoreError?: (error: unknown) => void;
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
      await db.exec(`PRAGMA busy_timeout = ${savedTimeout}`).catch((error) => {
        options.onRestoreError?.(error);
      });
    }
  }
}

/**
 * Decides when `SqliteSyncStore` checkpoints. It never runs SQL itself: the
 * store passes `enqueue`, which puts the checkpoint on the same queue as
 * transactions, so a checkpoint always runs between two transactions and
 * never inside one.
 */
export class CheckpointScheduler {
  private readonly idleMs: number;
  private readonly capPages: number;
  private readonly timers: TimerApi;
  private readonly now: () => number;
  private readonly onCheckpoint: SqliteCheckpointOptions["onCheckpoint"];
  private readonly db: SqlDatabase;
  private readonly enqueue: <T>(run: () => Promise<T>) => Promise<T>;
  private readonly queueLength: () => number;

  /** Estimated WAL pages appended since the last complete checkpoint. */
  private pendingPages = 0;
  /** Next estimated-page threshold that triggers a cap checkpoint. */
  private nextCapAtPages: number;
  private lastWriteAt = 0;
  private busyRetries = 0;
  private timer: unknown = null;
  private capQueued = false;
  /** True after `stop()`: disables idle timers, keeps safety cap active. */
  private idleStopped = false;

  constructor(
    db: SqlDatabase,
    enqueue: <T>(run: () => Promise<T>) => Promise<T>,
    queueLength: () => number,
    options: SqliteCheckpointOptions,
    initialPendingPages = 0,
  ) {
    const validated = validateCheckpointOptions(options);
    this.db = db;
    this.enqueue = enqueue;
    this.queueLength = queueLength;
    this.idleMs = validated.idleMs;
    this.capPages = validated.capPages;
    this.timers = options.timers ?? defaultTimers();
    this.now = options.now ?? defaultNow();
    this.lastWriteAt = this.now();
    this.onCheckpoint = options.onCheckpoint;
    this.pendingPages = Math.max(0, initialPendingPages);
    this.nextCapAtPages =
      this.pendingPages >= this.capPages
        ? this.pendingPages + this.capPages
        : this.capPages;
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

  /** Call after a write transaction commits, with the rows it changed. */
  noteCommit(changedRows: number): void {
    if (changedRows <= 0) return;
    this.lastWriteAt = this.now();
    this.busyRetries = 0;
    this.pendingPages +=
      PAGES_PER_WRITE_TX + changedRows * PAGES_PER_CHANGED_ROW;
    if (this.pendingPages >= this.nextCapAtPages) {
      if (!this.capQueued) {
        this.capQueued = true;
        void this.run("TRUNCATE", "cap", false, false).catch(() => undefined);
      }
      return;
    }
    this.armIdle(this.idleMs);
  }

  /** Queues a checkpoint now. Resolves after it ran. */
  checkpoint(
    mode: CheckpointMode,
    reason: CheckpointReason,
    waitForBusy = reason !== "background",
  ): Promise<CheckpointResult> {
    if (reason === "background") this.clearIdle();
    return this.run(mode, reason, false, waitForBusy);
  }

  /**
   * Stops the idle checkpoint timer. The safety cap stays active so further
   * writes cannot grow the WAL without bound while `wal_autocheckpoint = 0`.
   */
  stop(): void {
    this.idleStopped = true;
    this.clearIdle();
  }

  private clearIdle(): void {
    if (this.timer !== null) {
      this.timers.clearTimeout(this.timer);
      this.timer = null;
    }
  }

  private armIdle(delayMs: number): void {
    if (this.timer !== null || this.idleStopped) return;
    this.timer = this.timers.setTimeout(
      () => {
        this.timer = null;
        this.onIdleTimer();
      },
      Math.max(1, delayMs),
    );
  }

  private nextBusyDelay(): number {
    const base = Math.max(1, this.idleMs);
    const delay = base * 2 ** Math.min(this.busyRetries, 10);
    this.busyRetries++;
    return Math.min(Math.max(base, MAX_BUSY_BACKOFF_MS), delay);
  }

  private onIdleTimer(): void {
    if (this.idleStopped || this.pendingPages === 0) return;
    // If anything is running or queued (even a long transaction past idleMs),
    // wait a real interval instead of clamping (idleMs - idleFor) to 1 ms.
    if (this.queueLength() > 0) {
      this.armIdle(this.idleMs > 0 ? this.idleMs : 50);
      return;
    }
    const idleFor = this.now() - this.lastWriteAt;
    if (idleFor < this.idleMs) {
      this.armIdle(this.idleMs - Math.max(0, idleFor));
      return;
    }
    void this.run("PASSIVE", "idle", true, false).catch(() => undefined);
  }

  private run(
    mode: CheckpointMode,
    reason: CheckpointReason,
    yieldToWork: boolean,
    waitForBusy: boolean,
  ): Promise<CheckpointResult> {
    return this.enqueue(async () => {
      try {
        if (this.idleStopped && reason === "idle") {
          return {
            mode,
            reason,
            busy: true,
            walFrames: -1,
            checkpointedFrames: -1,
            durationMs: 0,
          };
        }
        // If an earlier checkpoint (e.g. onBackground()) already drained the
        // WAL before this queued cap ran, skip the redundant TRUNCATE so
        // shutdown doesn't race a close after awaiting onBackground().
        if (reason === "cap" && this.pendingPages === 0) {
          return {
            mode,
            reason,
            busy: false,
            walFrames: 0,
            checkpointedFrames: 0,
            durationMs: 0,
          };
        }
        // An idle checkpoint gives way to a transaction queued behind it: the
        // user's tap goes first and the timer tries again.
        // queueLength() counts this checkpoint too.
        if (yieldToWork && this.queueLength() > 1) {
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
        let result: CheckpointResult;
        try {
          result = await runCheckpoint(this.db, mode, reason, {
            now: this.now,
            waitForBusy,
            onRestoreError: (error) => {
              this.onCheckpoint?.({ error });
            },
          });
        } catch (error) {
          if (reason === "cap") {
            this.nextCapAtPages = this.pendingPages + this.capPages;
          }
          this.onCheckpoint?.({ error });
          // Don't re-arm on thrown errors (e.g. a closed connection). The next
          // commit or explicit checkpoint tries again.
          throw error;
        }
        if (result.busy) {
          // Another connection held a lock or read mark. Keep the estimate (or
          // raise it to the real WAL size if larger) and retry with backoff.
          if (result.walFrames > this.pendingPages) {
            this.pendingPages = result.walFrames;
          }
          if (reason === "cap") {
            // Back off the next cap trigger so a stuck reader doesn't trigger
            // another cap checkpoint on every single commit.
            this.nextCapAtPages = this.pendingPages + this.capPages;
          }
          this.armIdle(this.nextBusyDelay());
        } else {
          // The checkpoint runs on the queue, so every commit so far, including
          // ones that landed while it waited, was in the WAL it copied.
          this.pendingPages = 0;
          this.nextCapAtPages = this.capPages;
          this.busyRetries = 0;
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
