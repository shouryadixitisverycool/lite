import type { SqlDatabase, SqlRow } from "./driver.ts";

/**
 * `PASSIVE` copies what it can without waiting on readers or writers.
 * `TRUNCATE` also waits for readers, resets the WAL and cuts the file to
 * zero bytes. See https://sqlite.org/pragma.html#pragma_wal_checkpoint.
 */
export type CheckpointMode = "PASSIVE" | "FULL" | "RESTART" | "TRUNCATE";

const VALID_MODES: ReadonlySet<string> = new Set<CheckpointMode>([
  "PASSIVE",
  "FULL",
  "RESTART",
  "TRUNCATE",
]);

/** Why a checkpoint ran. */
export type CheckpointReason = "idle" | "cap" | "background" | "manual";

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
   * Run a PASSIVE checkpoint once the store has had no transaction for this
   * long. Default 1,000 ms. A set tapped every minute leaves 59 s of idle.
   */
  idleMs?: number;
  /**
   * Safety cap for when the store is never idle. Once the estimated WAL
   * size since the last checkpoint passes this many pages, a TRUNCATE
   * checkpoint is queued behind the transactions already waiting. Default
   * 16,384 pages (64 MiB at SQLite's default 4 KiB page): a 10,000-set
   * import crosses it once. A lower cap means more checkpoints during a
   * long import, and a live set that lands behind one waits for it.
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

function defaultNow(): () => number {
  const perf = (globalThis as { performance?: { now(): number } }).performance;
  return perf ? () => perf.now() : () => Date.now();
}

/** Runs `PRAGMA wal_checkpoint(mode)`. Must not run inside a transaction. */
export async function runCheckpoint(
  db: SqlDatabase,
  mode: CheckpointMode,
  reason: CheckpointReason,
  now: () => number = defaultNow(),
): Promise<CheckpointResult> {
  if (!VALID_MODES.has(mode)) {
    throw new RangeError(`Invalid SQLite checkpoint mode: ${String(mode)}`);
  }
  const started = now();
  const row = await db.get<CheckpointRow>(`PRAGMA wal_checkpoint(${mode})`);
  const walFrames = Number(row?.log ?? -1);
  const checkpointedFrames = Number(row?.checkpointed ?? -1);
  return {
    mode,
    reason,
    busy:
      row === null || Number(row.busy) !== 0 || checkpointedFrames < walFrames,
    walFrames,
    checkpointedFrames,
    durationMs: now() - started,
  };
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
  /** True on a fresh open until one idle checkpoint checks for leftover WAL. */
  private needsInitialCheck = true;
  private lastActivityAt = 0;
  private busyRetries = 0;
  private timer: unknown = null;
  private capQueued = false;
  private stopped = false;

  constructor(
    db: SqlDatabase,
    enqueue: <T>(run: () => Promise<T>) => Promise<T>,
    queueLength: () => number,
    options: SqliteCheckpointOptions,
  ) {
    const idleMs = options.idleMs ?? 1_000;
    const capPages = options.capPages ?? 16_384;
    if (!Number.isFinite(idleMs) || idleMs < 0) {
      throw new RangeError(
        `idleMs must be a finite number >= 0 (got ${idleMs})`,
      );
    }
    if (!Number.isFinite(capPages) || capPages <= 0) {
      throw new RangeError(
        `capPages must be a finite number > 0 (got ${capPages})`,
      );
    }
    this.db = db;
    this.enqueue = enqueue;
    this.queueLength = queueLength;
    this.idleMs = idleMs;
    this.capPages = capPages;
    this.nextCapAtPages = capPages;
    this.timers = options.timers ?? defaultTimers();
    this.now = options.now ?? defaultNow();
    this.lastActivityAt = this.now();
    this.onCheckpoint = options.onCheckpoint;
    this.armIdle(this.idleMs);
  }

  /** Estimated pages since the last complete checkpoint. For tests. */
  get estimatedPendingPages(): number {
    return this.pendingPages;
  }

  /** Call when any queued operation finishes. */
  noteActivity(): void {
    this.lastActivityAt = this.now();
  }

  /** Call after a write transaction commits, with the rows it changed. */
  noteCommit(changedRows: number): void {
    this.lastActivityAt = this.now();
    if (changedRows <= 0 || this.stopped) return;
    this.busyRetries = 0;
    this.pendingPages +=
      PAGES_PER_WRITE_TX + changedRows * PAGES_PER_CHANGED_ROW;
    if (this.pendingPages >= this.nextCapAtPages) {
      if (!this.capQueued) {
        this.capQueued = true;
        void this.run("TRUNCATE", "cap", false)
          .catch(() => undefined)
          .finally(() => {
            this.capQueued = false;
          });
      }
      return;
    }
    this.armIdle(this.idleMs);
  }

  /** Queues a checkpoint now. Resolves after it ran. */
  checkpoint(
    mode: CheckpointMode,
    reason: CheckpointReason,
  ): Promise<CheckpointResult> {
    if (reason === "background") this.clearIdle();
    return this.run(mode, reason, false);
  }

  stop(): void {
    this.stopped = true;
    this.clearIdle();
  }

  private clearIdle(): void {
    if (this.timer !== null) {
      this.timers.clearTimeout(this.timer);
      this.timer = null;
    }
  }

  private armIdle(delayMs: number): void {
    if (this.timer !== null || this.stopped) return;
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
    if (this.stopped) return;
    if (this.pendingPages === 0 && !this.needsInitialCheck) return;
    const idleFor = this.now() - this.lastActivityAt;
    if (this.queueLength() > 0 || idleFor < this.idleMs) {
      // Re-arm for the rest of the idle window instead of resetting a timer
      // on every transaction.
      this.armIdle(this.idleMs - Math.max(0, idleFor));
      return;
    }
    void this.run("PASSIVE", "idle", true).catch(() => undefined);
  }

  private run(
    mode: CheckpointMode,
    reason: CheckpointReason,
    yieldToWork: boolean,
  ): Promise<CheckpointResult> {
    const automatic = reason === "idle" || reason === "cap";
    return this.enqueue(async () => {
      if (this.stopped && automatic) {
        return {
          mode,
          reason,
          busy: true,
          walFrames: -1,
          checkpointedFrames: -1,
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
        result = await runCheckpoint(this.db, mode, reason, this.now);
      } catch (error) {
        if (reason === "cap") {
          this.nextCapAtPages = this.pendingPages + this.capPages;
        }
        this.onCheckpoint?.({ error });
        // Don't re-arm on thrown errors (e.g. a closed connection). The next
        // commit or explicit checkpoint tries again.
        throw error;
      }
      this.needsInitialCheck = false;
      if (result.busy) {
        // Another connection held a lock or read mark. Keep the estimate (or
        // raise it to the real WAL size if larger) and retry with backoff.
        if (result.walFrames > this.pendingPages) {
          this.pendingPages = result.walFrames;
        }
        if (reason === "cap") {
          // Back off the next cap trigger so a stuck reader doesn't make
          // every subsequent commit wait for busy_timeout.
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
    });
  }
}
