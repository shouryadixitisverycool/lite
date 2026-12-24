import {
  WATCH_HANDLED_LIMIT,
  WATCH_INBOX_LIMIT,
  WATCH_PROTOCOL_VERSION,
  WATCH_PUBLISH_COALESCE_MS,
} from "../protocol/constants.ts";
import type {
  Timestamp,
  Uuid,
  WatchCommandPayload,
  WatchStatePayload,
} from "../protocol/types.ts";
import { utf8ByteLength } from "../protocol/utf8.ts";
import {
  DEFAULT_REST_PREFERENCES,
  type RestPreferences,
} from "../rest-timer.ts";
import {
  createDefaultScheduler,
  type SyncScheduler,
  type TimerHandle,
} from "../sync/engine.ts";
import type {
  StoredWorkout,
  SyncStore,
  SyncStoreTx,
  WatchInboxEntry,
} from "../sync/store.ts";
import type { SetActions } from "../workout/set-actions.ts";
import {
  type ApplyCommandResult,
  applyWatchCommandInTx,
  parseWatchCommand,
  recordInvalidCommandInTx,
  type WatchCommandItem,
} from "./commands.ts";
import {
  buildWatchState,
  compareMsgIds,
  defaultExerciseNameResolver,
  type ExerciseNameResolver,
  encodeWatchStatePayload,
  type PlanCompletionsFn,
} from "./state.ts";

type Work =
  | { kind: "command"; path: string; command: WatchCommandPayload }
  | { kind: "invalid"; path: string; msgId: Uuid };

function msgIdOf(w: Work): Uuid {
  return w.kind === "command" ? w.command.msgId : w.msgId;
}

/** Delay between passes over a backlog longer than `handled` holds. */
export const WATCH_BACKLOG_PASS_MS = 1_000;
/** Retry delays after a failed command transaction or state write: 1 s doubling to 30 s. */
export const WATCH_RETRY_BASE_MS = 1_000;
export const WATCH_RETRY_MAX_MS = 30_000;
/** How many times `finishWorkout` rolls back for commands that arrived during it. */
const FINISH_ATTEMPTS = 5;

class FinishInterrupted extends Error {}

/** Clones phone-local rest preferences so caller mutations never alias relay state. */
function cloneRestPreferences(preferences: RestPreferences): RestPreferences {
  return {
    on: preferences.on,
    defaultSeconds: preferences.defaultSeconds,
    exercises: { ...preferences.exercises },
  };
}

/** `acks` with `entry` moved to the end, keeping the newest `WATCH_HANDLED_LIMIT`. */
function withAck(
  acks: readonly WatchInboxEntry[],
  entry: WatchInboxEntry,
): WatchInboxEntry[] {
  const rest = acks.filter((e) => e.msgId !== entry.msgId);
  rest.push(entry);
  return rest.slice(Math.max(0, rest.length - WATCH_HANDLED_LIMIT));
}

/**
 * "wait": results are waiting for pacing capacity. "hold": the watch is disconnected.
 */
type FlushResult = "ok" | "wait" | "hold" | "put_failed" | "delete_failed";

/** `finishWorkout` refused to finish because a pending watch command could not be applied. */
export class WatchCommandsFailedError extends Error {
  readonly failed: number;
  constructor(failed: number) {
    super(
      `${failed} watch command(s) could not be applied; the workout was not finished`,
    );
    this.name = "WatchCommandsFailedError";
    this.failed = failed;
  }
}

export interface WatchTransportListener {
  /**
   * New or changed `/lite/v1/cmd/*` items, from `WearableListenerService.onDataChanged`.
   * Forward only `DataEvent.TYPE_CHANGED`. Deletions, including the phone's own, are not
   * commands. The relay ignores items with empty `data` in case one slips through.
   */
  onCommands(items: WatchCommandItem[]): void;
  /** `NodeClient` connected-node changes. */
  onConnectionChange(connected: boolean): void;
}

/**
 * What the native Data Layer module implements. Every method maps to one Data Layer call.
 */
export interface WatchTransport {
  /** `putDataItem` on `/lite/v1/state` with `setUrgent()`. `json` is the whole payload. */
  putState(json: string): Promise<void>;
  /** Every `/lite/v1/cmd/*` item currently in the Data Layer (`getDataItems`). */
  listCommands(): Promise<WatchCommandItem[]>;
  /** `deleteDataItems` for one command path. */
  deleteCommand(path: string): Promise<void>;
  /** True if `NodeClient` reports a connected watch. */
  isWatchConnected(): Promise<boolean>;
  subscribe(listener: WatchTransportListener): () => void;
}

export type WatchRelayEvent =
  | {
      type: "command_handled";
      msgId: Uuid;
      ok: boolean;
      reason: string | null;
      duplicate: boolean;
    }
  | { type: "command_too_new"; path: string; v: number }
  | { type: "command_dropped"; path: string; why: string }
  | { type: "state_published"; bytes: number; state: WatchStatePayload };

export interface WatchRelayOptions {
  store: SyncStore;
  transport: WatchTransport;
  selfUserId: Uuid;
  /** The same set actions the phone UI calls. */
  actions: SetActions;
  /** Defaults to custom exercises only. The app passes one that knows the library. */
  resolveExerciseName?: ExerciseNameResolver;
  /**
   * Phone-local rest preferences (Settings -> Rest timer and per-exercise picks).
   * Call `setRestPreferences()` when a pick, the default, or "Start after each set" changes.
   */
  restPreferences?: RestPreferences;
  /**
   * Finds the running workout. The default scans the user's workouts for `finishedAt: null`.
   * It remembers the ID for command writes, and scans again after `notifyChanged()`,
   * `publishNow()` and `resync()`, because those can follow a new workout. That scan is off the
   * tap path (after the 16 ms coalescing), and a SQLite store can pass an indexed query here.
   */
  findActiveWorkout?: (tx: SyncStoreTx) => Promise<StoredWorkout | null>;
  scheduler?: SyncScheduler;
  now?: () => number;
  coalesceMs?: number;
  phoneMaxV?: number;
  onEvent?: (event: WatchRelayEvent) => void;
  onError?: (error: unknown, where: string) => void;
}

/**
 * The phone side of the watch relay (live-and-watch.md, "Watch relay").
 *
 * All work runs one job at a time: command batches, state writes and `finishWorkout` never
 * interleave. Call `notifyChanged()` after every write that can change the workout: phone taps,
 * edits, and pulls that touched the active workout or the user's finished workouts. Call
 * `setRestPreferences()` when the phone's rest settings change.
 */
export class WatchRelay {
  private readonly store: SyncStore;
  private readonly transport: WatchTransport;
  private readonly selfUserId: Uuid;
  private readonly actions: SetActions;
  private readonly resolveExerciseName: ExerciseNameResolver;
  private restPreferences: RestPreferences;
  private readonly planCompletions: PlanCompletionsFn;
  private readonly findActiveWorkoutOverride:
    | ((tx: SyncStoreTx) => Promise<StoredWorkout | null>)
    | null;
  private readonly scheduler: SyncScheduler;
  private readonly now: () => number;
  private readonly coalesceMs: number;
  private readonly phoneMaxV: number;
  private readonly onEvent: (event: WatchRelayEvent) => void;
  private readonly onError: (error: unknown, where: string) => void;

  private chain: Promise<void> = Promise.resolve();
  /** Command items not yet applied. */
  private readonly pending = new Map<string, WatchCommandItem>();
  /** Applied (committed) commands whose result hasn't gone out with their item deleted yet. */
  private readonly committed = new Map<string, WatchInboxEntry>();
  /** Paths of committed commands whose result was in a written state but whose delete failed. */
  private readonly sentPaths = new Set<string>();
  /** Items with no usable msgId whose delete failed. */
  private readonly undeletable = new Set<string>();
  /** From `NodeClient`. Results are held while false. */
  private watchIsConnected = true;
  private disconnectedAt = 0;
  /** Pacing entries from just before a drop, to be written again on reconnect. */
  private repeatOnReconnect: Array<{ at: number; count: number }> = [];
  private listedOnce = false;
  /** Results written to the watch recently, for pacing. */
  private recentAcks: Array<{ at: number; count: number }> = [];
  private processScheduled = false;
  private followUpTimer: TimerHandle | null = null;
  private retryAttempt = 0;
  private publishRetryAttempt = 0;
  private publishTimer: TimerHandle | null = null;
  private publishDueAt = 0;
  private dirty = false;
  private lastPublishedJson: string | null = null;
  /** The `msgId`s in the `handled` list of the last state actually written. */
  private lastPublishedIds = new Set<Uuid>();
  private activeWorkoutId: Uuid | null = null;
  /** Results acknowledged since start, oldest first. They go last in `handled`. */
  private sessionAcks: WatchInboxEntry[] = [];
  private unsubscribe: (() => void) | null = null;
  private stopped = false;

  constructor(options: WatchRelayOptions) {
    this.store = options.store;
    this.transport = options.transport;
    this.selfUserId = options.selfUserId;
    this.actions = options.actions;
    this.planCompletions = (tx, workoutId, targets) =>
      this.actions.planCompletions(tx, workoutId, targets);
    this.resolveExerciseName =
      options.resolveExerciseName ?? defaultExerciseNameResolver;
    this.restPreferences = cloneRestPreferences(
      options.restPreferences ?? DEFAULT_REST_PREFERENCES,
    );
    this.findActiveWorkoutOverride = options.findActiveWorkout ?? null;
    this.scheduler = options.scheduler ?? createDefaultScheduler();
    this.now = options.now ?? (() => Date.now());
    this.coalesceMs = options.coalesceMs ?? WATCH_PUBLISH_COALESCE_MS;
    this.phoneMaxV = options.phoneMaxV ?? WATCH_PROTOCOL_VERSION;
    this.onEvent = options.onEvent ?? (() => {});
    this.onError = options.onError ?? (() => {});
  }

  /**
   * Subscribes to the transport, handles every command waiting in the Data Layer (step 2: the
   * app may have been dead when they arrived), then writes the state.
   */
  async start(): Promise<void> {
    this.stopped = false;
    this.unsubscribe?.();
    let changedDuringStart = false;
    this.unsubscribe = this.transport.subscribe({
      onCommands: (items) => {
        void this.handleCommands(items);
      },
      onConnectionChange: (connected) => {
        changedDuringStart = true;
        this.setWatchConnected(connected);
      },
    });
    // NodeClient reports changes, not the state at subscribe time, so ask once. This runs as a
    // queued job: commands delivered meanwhile wait until the connection state is known.
    await this.exclusive("start", async () => {
      let connected: boolean;
      try {
        connected = await this.transport.isWatchConnected();
      } catch (error) {
        // Unknown: keep what we last knew.
        this.onError(error, "isWatchConnected");
        connected = this.watchIsConnected;
      }
      if (!changedDuringStart) this.applyConnection(connected);
    });
    if (this.stopped) return;
    await this.resync();
  }

  private setWatchConnected(connected: boolean): void {
    const wasConnected = this.watchIsConnected;
    this.applyConnection(connected);
    if (connected) {
      void this.resync();
    } else if (wasConnected && this.pending.size > 0) {
      // Keep applying what's queued, so the phone's screen stays current. Results are held.
      void this.exclusive("commands", async () => {
        await this.passInLock();
      });
    }
  }

  /** The one place the connection flag changes. */
  private applyConnection(connected: boolean): void {
    if (connected === this.watchIsConnected) return;
    if (!connected) {
      this.watchIsConnected = false;
      this.disconnectedAt = this.now();
      this.cancelFollowUp();
      return;
    }
    // The last results written before the drop may never have reached the watch. The next
    // flush, whichever pass runs it, writes them again before anything else and gives that
    // write a full interval. Merge, so a quick flap doesn't lose a repeat not yet written.
    const cutoff = this.disconnectedAt - WATCH_BACKLOG_PASS_MS;
    this.repeatOnReconnect = [
      ...this.repeatOnReconnect,
      ...this.recentAcks.filter((r) => r.at > cutoff),
    ];
    this.recentAcks = [];
    this.watchIsConnected = true;
  }

  stop(): void {
    this.stopped = true;
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.cancelPublishTimer();
    this.cancelFollowUp();
  }

  /**
   * Updates the phone-local rest preferences (a pick during a workout, the default rest, or
   * "Start after each set") and sends the watch a new state once started. Unchanged bytes skip
   * the Data Layer write as usual.
   */
  setRestPreferences(preferences: RestPreferences): void {
    this.restPreferences = cloneRestPreferences(preferences);
    if (this.unsubscribe !== null) this.notifyChanged();
  }

  /**
   * Something in the workout may have changed. Writes the state within `coalesceMs`. Also call
   * it after a pull that changed one of the user's finished workouts: `upcoming` shows weight and
   * reps from them. An unchanged state costs one build and no Data Layer write.
   */
  notifyChanged(): void {
    if (this.stopped) return;
    // The change may have started or pulled in a newer workout. Look it up again.
    this.activeWorkoutId = null;
    this.schedulePublish(this.coalesceMs);
  }

  private retryPublishLater(): void {
    this.publishRetryAttempt++;
    this.schedulePublish(
      Math.min(
        WATCH_RETRY_MAX_MS,
        WATCH_RETRY_BASE_MS * 2 ** (this.publishRetryAttempt - 1),
      ),
    );
  }

  private schedulePublish(delayMs: number): void {
    if (this.stopped) return;
    this.dirty = true;
    const dueAt = this.now() + delayMs;
    // A phone edit during a long retry backoff still goes out within one frame.
    if (this.publishTimer !== null && this.publishDueAt <= dueAt) return;
    this.cancelPublishTimer();
    this.publishDueAt = dueAt;
    this.publishTimer = this.scheduler.setTimeout(() => {
      this.publishTimer = null;
      void this.exclusive("publish", async () => {
        if (!this.dirty) return;
        try {
          await this.publishInLock(false);
        } catch (error) {
          // Try again shortly, so the watch doesn't keep a stale screen.
          this.onError(error, "putState");
          this.dirty = false;
          this.retryPublishLater();
        }
      });
    }, delayMs);
  }

  /**
   * Queues command items and handles them in `msgId` order. Resolves after the first pass. A
   * backlog over 100 results, or a retry, continues in later passes.
   */
  handleCommands(items: readonly WatchCommandItem[]): Promise<void> {
    this.addItems(items);
    if (this.processScheduled) return this.chain;
    this.processScheduled = true;
    return this.exclusive("commands", async () => {
      this.processScheduled = false;
      await this.passInLock();
    });
  }

  /** Lists every command in the Data Layer, handles them, and rewrites the state. */
  resync(): Promise<void> {
    return this.exclusive("resync", async () => {
      this.activeWorkoutId = null;
      // Forget the last write, so this write and any retry of it go out even if the bytes
      // haven't changed. The pass below may already write it.
      this.lastPublishedJson = null;
      await this.listIntoPending();
      const flushed = await this.passInLock();
      // A failed write in the pass is already being retried.
      if (flushed === "put_failed") return;
      try {
        await this.publishInLock(false);
      } catch (error) {
        this.onError(error, "putState");
        this.retryPublishLater();
      }
    });
  }

  /** For the finish dialog's "Your watch is disconnected" line. */
  watchConnected(): Promise<boolean> {
    return this.transport.isWatchConnected();
  }

  /**
   * Finishing on the phone. Applies every command already in the phone's Data Layer, and any
   * delivered while the finish runs, then deletes incomplete sets and sets `finishedAt` in one
   * transaction. If a command arrives during that transaction, it rolls back and goes again,
   * up to `FINISH_ATTEMPTS` times. Results go to the watch at the usual pace afterwards.
   *
   * Rejects with `WatchCommandsFailedError`, without finishing, if a command's transaction
   * failed, so the tap isn't lost to the set deletion. The UI can offer "Finish anyway", which
   * passes `force: true` and finishes without those commands. If only listing the Data Layer
   * fails, the finish goes ahead (live-and-watch.md).
   *
   * Resolves to false when the workout was already finished. After true, the finish screen can
   * call `readAchievementsEarnedByWorkout`.
   */
  finishWorkout(
    workoutId: Uuid,
    finishedAt: Timestamp,
    options: { force?: boolean } = {},
  ): Promise<boolean> {
    return this.exclusive(
      "finish",
      async () => {
        await this.listIntoPending();
        // Paths whose transaction failed. Only filled with force: true.
        const skip = new Set<string>();
        let finished = false;
        try {
          for (let attempt = 1; ; attempt++) {
            // Apply until nothing new is waiting: commands delivered during an apply count too.
            while ([...this.pending.keys()].some((p) => !skip.has(p))) {
              const failedPaths = await this.applyPendingInLock(
                Number.POSITIVE_INFINITY,
                skip,
              );
              if (failedPaths.length === 0) continue;
              if (!options.force) {
                throw new WatchCommandsFailedError(failedPaths.length);
              }
              for (const path of failedPaths) skip.add(path);
            }
            try {
              await this.store.transaction(async (tx) => {
                const before = await tx.getWorkout(workoutId);
                finished = before !== null && before.finishedAt === null;
                await this.actions.finishWorkout(tx, workoutId, finishedAt);
                // A command delivered while this transaction ran would lose its set to the
                // delete. Roll back and apply it first.
                const arrived = [...this.pending.keys()].some(
                  (p) => !skip.has(p),
                );
                if (arrived && attempt <= FINISH_ATTEMPTS) {
                  throw new FinishInterrupted();
                }
              });
              break;
            } catch (error) {
              if (!(error instanceof FinishInterrupted)) throw error;
            }
          }
        } catch (error) {
          // Not finished. Results for commands applied so far still go out.
          this.scheduleAfterPass("put_failed");
          throw error;
        }
        this.activeWorkoutId = null;
        const flushed = await this.flushCommittedInLock();
        if (flushed !== "put_failed") {
          try {
            await this.publishInLock(false);
          } catch (error) {
            // The finish is committed. Keep trying, so the watch leaves the workout screen.
            this.onError(error, "finish publish");
            this.retryPublishLater();
          }
        }
        // A failed flush retries with backoff and writes the finished state with its results.
        this.scheduleAfterPass(flushed);
        return finished;
      },
      true,
    );
  }

  /** Writes the state now, skipping the coalescing delay. Rejects if the write fails. */
  publishNow(): Promise<void> {
    this.activeWorkoutId = null;
    return this.exclusive(
      "publish",
      async () => {
        try {
          await this.publishInLock(false);
        } catch (error) {
          this.retryPublishLater();
          throw error;
        }
      },
      true,
    );
  }

  /** Resolves once all queued work has run. */
  idle(): Promise<void> {
    return this.chain;
  }

  // ------------------------------------------------------------------------------------------

  private exclusive<T>(
    where: string,
    fn: () => Promise<T>,
    rethrow: true,
  ): Promise<T>;
  private exclusive(
    where: string,
    fn: () => Promise<void>,
    rethrow?: false,
  ): Promise<void>;
  private exclusive(
    where: string,
    fn: () => Promise<unknown>,
    rethrow = false,
  ): Promise<unknown> {
    const run = async () => {
      try {
        return await fn();
      } catch (error) {
        this.onError(error, where);
        if (rethrow) throw error;
      }
    };
    const next = this.chain.then(run);
    this.chain = next.then(
      () => {},
      () => {},
    );
    return next;
  }

  private addItems(items: readonly WatchCommandItem[]): void {
    for (const item of items) {
      // Already applied and waiting for its result to go out. Don't apply it again.
      if (this.committed.has(item.path)) continue;
      // A deletion event, which the module should not forward. Nothing to apply.
      if (item.data === "") continue;
      this.pending.set(item.path, item);
    }
  }

  private async listIntoPending(): Promise<void> {
    try {
      this.addItems(await this.transport.listCommands());
      this.listedOnce = true;
    } catch (error) {
      this.onError(error, "listCommands");
    }
  }

  /**
   * One pass: apply pending commands, then send results for committed ones. Both steps respect
   * the capacity, so however a pass is started, the watch never gets more than
   * `WATCH_HANDLED_LIMIT` new results within `WATCH_BACKLOG_PASS_MS`. The Data Layer only syncs
   * the latest value of `/lite/v1/state`, so results written faster than that could replace
   * each other before the watch sees them.
   */
  private async passInLock(): Promise<FlushResult> {
    this.cancelFollowUp();
    // Only results the watch hasn't been sent yet compete for capacity. Items whose result is
    // already in the written state and only need their delete retried don't.
    // While the watch is away, apply everything: results are held anyway, and the phone's
    // own screen should show every tap. Pacing applies when the results go out.
    const room = this.watchIsConnected
      ? Math.max(0, this.capacity() - this.unsentCommitted().length)
      : Number.POSITIVE_INFINITY;
    const failed = await this.applyPendingInLock(room);
    const flushed = await this.flushCommittedInLock();
    this.scheduleAfterPass(failed.length > 0 ? "put_failed" : flushed);
    return flushed;
  }

  private unsentCommitted(): Array<[string, WatchInboxEntry]> {
    return [...this.committed.entries()].filter(
      ([path]) => !this.sentPaths.has(path),
    );
  }

  /**
   * `watch_inbox` keeps 500 rows, and never fewer than the commands whose items are still in
   * the Data Layer. A finish can apply more than 500 before deleting any, and a row pruned
   * before its item is gone would let a restart apply that command again.
   */
  private inboxKeep(): number {
    // Until the Data Layer has been listed once, items from before a crash may be waiting that
    // `pending` doesn't know about yet. Don't prune at all until then.
    if (!this.listedOnce) return Number.MAX_SAFE_INTEGER;
    // Pending items count too: after a restart, `committed` is empty while the Data Layer
    // still holds items whose rows were written before the crash.
    return Math.max(
      WATCH_INBOX_LIMIT,
      this.committed.size + this.pending.size + 1,
    );
  }

  /** How many more results may go out before the oldest recent write is a pass interval old. */
  private capacity(): number {
    // Nothing new goes out until the reconnect repeat has been written.
    if (this.repeatOnReconnect.length > 0) return 0;
    const now = this.now();
    const cutoff = now - WATCH_BACKLOG_PASS_MS;
    // An entry from the future means the wall clock moved back. Count it as written now, so
    // the backlog waits one interval on the new clock, not the size of the jump.
    this.recentAcks = this.recentAcks
      .map((r) => (r.at > now ? { ...r, at: now } : r))
      .filter((r) => r.at > cutoff);
    const used = this.recentAcks.reduce((n, r) => n + r.count, 0);
    return Math.max(0, WATCH_HANDLED_LIMIT - used);
  }

  /**
   * Step 3 for up to `limit` pending commands, oldest `msgId` first, each in its own
   * transaction. Applied ones move to `committed`. Failed ones stay in `pending` and in the
   * Data Layer for a retry. Returns the paths that failed.
   */
  private async applyPendingInLock(
    limit: number,
    skip?: ReadonlySet<string>,
  ): Promise<string[]> {
    const work: Work[] = [];
    for (const item of [...this.pending.values()]) {
      const parsed = parseWatchCommand(item, this.phoneMaxV);
      if (parsed.kind === "too_new") {
        // Left in the Data Layer for a newer phone app.
        this.pending.delete(item.path);
        this.emit({ type: "command_too_new", path: item.path, v: parsed.v });
      } else if (parsed.kind === "invalid") {
        if (parsed.msgId === null) {
          this.pending.delete(item.path);
          this.emit({
            type: "command_dropped",
            path: item.path,
            why: parsed.why,
          });
          // Deleted in the flush step, with retries.
          this.undeletable.add(item.path);
        } else {
          work.push({ kind: "invalid", path: item.path, msgId: parsed.msgId });
        }
      } else {
        work.push({
          kind: "command",
          path: item.path,
          command: parsed.command,
        });
      }
    }
    work.sort((a, b) => compareMsgIds(msgIdOf(a), msgIdOf(b)));

    let applied = 0;
    const failed: string[] = [];
    for (const w of work) {
      if (applied >= limit) break;
      if (skip?.has(w.path)) continue;
      let result: ApplyCommandResult;
      try {
        result = await this.store.transaction((tx) =>
          w.kind === "command"
            ? applyWatchCommandInTx(tx, w.command, {
                selfUserId: this.selfUserId,
                actions: this.actions,
                now: this.now,
                inboxLimit: this.inboxKeep(),
              })
            : recordInvalidCommandInTx(tx, w.msgId, {
                now: this.now,
                inboxLimit: this.inboxKeep(),
              }),
        );
      } catch (error) {
        this.onError(error, `command ${msgIdOf(w)}`);
        failed.push(w.path);
        continue;
      }
      applied++;
      this.pending.delete(w.path);
      this.committed.set(w.path, result.entry);
      this.emit({
        type: "command_handled",
        msgId: result.entry.msgId,
        ok: result.entry.ok,
        reason: result.entry.reason,
        duplicate: result.duplicate,
      });
    }
    return failed;
  }

  /**
   * Step 4. First retries deletes whose result was already in a written state. Then takes up
   * to `capacity()` unsent results, oldest first, puts them last in `handled`, writes the
   * state, and deletes each item whose `msgId` is in the state that was written. A failed write
   * or delete keeps the item in `committed` for the next pass.
   *
   * While the watch is disconnected, nothing is sent or deleted: the watch would only get the
   * latest state on reconnect, so earlier writes could be lost. `resync()` sends on reconnect.
   */
  private async flushCommittedInLock(): Promise<FlushResult> {
    // While the watch is away nothing is written or deleted. Reconnect resyncs.
    if (!this.watchIsConnected) {
      return this.committed.size > 0 || this.undeletable.size > 0
        ? "hold"
        : "ok";
    }
    if (this.repeatOnReconnect.length > 0) {
      try {
        await this.publishInLock(true);
      } catch (error) {
        this.onError(error, "putState");
        return "put_failed";
      }
      // The watch dropped again while that write was in flight. Keep the repeat for the next
      // reconnect, and write or delete nothing more now.
      if (!this.watchIsConnected) return "hold";
      const count = this.repeatOnReconnect.reduce((n, r) => n + r.count, 0);
      this.repeatOnReconnect = [];
      this.recentAcks.push({ at: this.now(), count });
    }
    let result: FlushResult = "ok";
    for (const path of [...this.undeletable]) {
      if (await this.deleteItem(path)) this.undeletable.delete(path);
      else result = "delete_failed";
    }
    if (this.committed.size === 0) return result;

    for (const path of [...this.committed.keys()]) {
      if (!this.sentPaths.has(path)) continue;
      if (await this.deleteItem(path)) {
        this.committed.delete(path);
        this.sentPaths.delete(path);
      } else {
        result = "delete_failed";
      }
    }

    const batch = this.unsentCommitted().slice(0, this.capacity());
    if (batch.length === 0) {
      return this.unsentCommitted().length > 0 && result === "ok"
        ? "wait"
        : result;
    }
    let acks = this.sessionAcks;
    for (const [, entry] of batch) acks = withAck(acks, entry);
    try {
      // The new results count as sent only once this write succeeds.
      await this.publishInLock(false, acks);
    } catch (error) {
      this.onError(error, "putState");
      return "put_failed";
    }
    this.recentAcks.push({ at: this.now(), count: batch.length });
    for (const [path, entry] of batch) {
      if (!this.lastPublishedIds.has(entry.msgId)) continue;
      if (await this.deleteItem(path)) {
        this.committed.delete(path);
      } else {
        // The result is in a written state. From now on only the delete is retried, so a
        // stuck item doesn't keep taking space in `handled` from new taps.
        this.sentPaths.add(path);
        result = "delete_failed";
      }
    }
    return result;
  }

  /**
   * After a pass. Back off after a failure. Come back after the pacing interval when results
   * are waiting for capacity. Hold while the watch is disconnected: reconnect resyncs.
   */
  private scheduleAfterPass(outcome: FlushResult): void {
    const moreToSend =
      this.watchIsConnected &&
      (this.pending.size > 0 || this.unsentCommitted().length > 0);
    if (outcome === "delete_failed" && moreToSend) {
      // A stuck delete is retried on the next pass, but it doesn't slow a backlog down.
      this.scheduleFollowUp(WATCH_BACKLOG_PASS_MS);
      return;
    }
    if (outcome === "put_failed" || outcome === "delete_failed") {
      this.retryAttempt++;
      this.scheduleFollowUp(
        Math.min(
          WATCH_RETRY_MAX_MS,
          WATCH_RETRY_BASE_MS * 2 ** (this.retryAttempt - 1),
        ),
      );
      return;
    }
    if (outcome === "hold") return;
    if (outcome === "ok") this.retryAttempt = 0;
    if (this.pending.size > 0 || this.committed.size > 0) {
      this.scheduleFollowUp(WATCH_BACKLOG_PASS_MS);
    }
  }

  private scheduleFollowUp(delayMs: number): void {
    if (this.stopped) return;
    this.cancelFollowUp();
    this.followUpTimer = this.scheduler.setTimeout(() => {
      this.followUpTimer = null;
      void this.exclusive("commands", async () => {
        await this.passInLock();
      });
    }, delayMs);
  }

  private cancelFollowUp(): void {
    if (this.followUpTimer !== null) {
      this.scheduler.clearTimeout(this.followUpTimer);
      this.followUpTimer = null;
    }
  }

  private emit(event: WatchRelayEvent): void {
    try {
      this.onEvent(event);
    } catch (error) {
      this.onError(error, "onEvent");
    }
  }

  private async deleteItem(path: string): Promise<boolean> {
    try {
      await this.transport.deleteCommand(path);
      return true;
    } catch (error) {
      this.onError(error, `deleteCommand ${path}`);
      return false;
    }
  }

  private cancelPublishTimer(): void {
    if (this.publishTimer !== null) {
      this.scheduler.clearTimeout(this.publishTimer);
      this.publishTimer = null;
    }
  }

  private async findActiveWorkout(
    tx: SyncStoreTx,
  ): Promise<StoredWorkout | null> {
    if (this.findActiveWorkoutOverride) {
      return this.findActiveWorkoutOverride(tx);
    }
    if (this.activeWorkoutId !== null) {
      const cached = await tx.getWorkout(this.activeWorkoutId);
      if (
        cached &&
        cached.finishedAt === null &&
        cached.ownerId === this.selfUserId
      ) {
        return cached;
      }
      this.activeWorkoutId = null;
    }
    let best: StoredWorkout | null = null;
    for (const w of await tx.listWorkouts(this.selfUserId)) {
      if (w.finishedAt !== null) continue;
      // An unparsable startedAt sorts before every real one.
      const time = (t: string) => {
        const ms = Date.parse(t);
        return Number.isFinite(ms) ? ms : Number.NEGATIVE_INFINITY;
      };
      const ms = time(w.startedAt);
      const bestMs = best === null ? Number.NaN : time(best.startedAt);
      if (best === null || ms > bestMs || (ms === bestMs && w.id > best.id)) {
        best = w;
      }
    }
    this.activeWorkoutId = best?.id ?? null;
    return best;
  }

  private async publishInLock(
    force: boolean,
    acks: WatchInboxEntry[] = this.sessionAcks,
  ): Promise<void> {
    this.cancelPublishTimer();
    this.dirty = false;
    const state = await this.store.transaction(async (tx) =>
      buildWatchState(tx, {
        selfUserId: this.selfUserId,
        workout: await this.findActiveWorkout(tx),
        resolveExerciseName: this.resolveExerciseName,
        planCompletions: this.planCompletions,
        restPreferences: this.restPreferences,
        sessionAcks: acks,
        unsent: new Set(
          this.unsentCommitted()
            .map(([, e]) => e.msgId)
            .filter((id) => !acks.some((a) => a.msgId === id)),
        ),
        phoneMaxV: this.phoneMaxV,
      }),
    );
    const encoded = encodeWatchStatePayload(state);
    const json = encoded.json;
    if (!force && json === this.lastPublishedJson) {
      // The watch already has this state from a write that succeeded.
      this.sessionAcks = acks;
      this.publishRetryAttempt = 0;
      return;
    }
    await this.transport.putState(json);
    this.sessionAcks = acks;
    this.publishRetryAttempt = 0;
    this.lastPublishedJson = json;
    this.lastPublishedIds = new Set(encoded.state.handled.map((h) => h.msgId));
    this.emit({
      type: "state_published",
      bytes: utf8ByteLength(json),
      state: encoded.state,
    });
  }
}
