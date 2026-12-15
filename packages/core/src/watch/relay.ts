import {
  WATCH_HANDLED_LIMIT,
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
  customExerciseNameResolver,
  type ExerciseNameResolver,
  encodeWatchStatePayload,
} from "./state.ts";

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
  /** New or changed `/lite/v1/cmd/*` items, from `WearableListenerService`. */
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
   * Finds the running workout. The default scans the user's workouts for `finishedAt: null` once,
   * then remembers the ID. A SQLite store can pass an indexed query.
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
 * edits, and pulls that touched the active workout.
 */
export class WatchRelay {
  private readonly store: SyncStore;
  private readonly transport: WatchTransport;
  private readonly selfUserId: Uuid;
  private readonly actions: SetActions;
  private readonly resolveExerciseName: ExerciseNameResolver;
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
  private readonly pending = new Map<string, WatchCommandItem>();
  private processScheduled = false;
  private publishTimer: TimerHandle | null = null;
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
    this.resolveExerciseName =
      options.resolveExerciseName ?? customExerciseNameResolver;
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
    this.unsubscribe = this.transport.subscribe({
      onCommands: (items) => {
        void this.handleCommands(items);
      },
      onConnectionChange: (connected) => {
        if (connected) void this.resync();
      },
    });
    await this.resync();
  }

  stop(): void {
    this.stopped = true;
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.cancelPublishTimer();
  }

  /** Something in the workout may have changed. Writes the state within `coalesceMs`. */
  notifyChanged(): void {
    if (this.stopped) return;
    this.dirty = true;
    // The change may have started or pulled in a newer workout. Look it up again.
    this.activeWorkoutId = null;
    if (this.publishTimer !== null) return;
    this.publishTimer = this.scheduler.setTimeout(() => {
      this.publishTimer = null;
      void this.exclusive("publish", async () => {
        if (this.dirty) await this.publishInLock(false);
      });
    }, this.coalesceMs);
  }

  /** Queues command items and handles them in `msgId` order. Resolves when they are done. */
  handleCommands(items: readonly WatchCommandItem[]): Promise<void> {
    for (const item of items) this.pending.set(item.path, item);
    if (this.processScheduled) return this.chain;
    this.processScheduled = true;
    return this.exclusive("commands", async () => {
      this.processScheduled = false;
      await this.processPendingInLock();
    });
  }

  /** Lists every command in the Data Layer, handles them, and rewrites the state. */
  resync(): Promise<void> {
    return this.exclusive("resync", async () => {
      this.activeWorkoutId = null;
      await this.drainInLock();
      await this.publishInLock(true);
    });
  }

  /** For the finish dialog's "Your watch is disconnected" line. */
  watchConnected(): Promise<boolean> {
    return this.transport.isWatchConnected();
  }

  /**
   * Finishing on the phone. Handles every command already in the phone's Data Layer first, so
   * taps that reached the phone count, then deletes incomplete sets and sets `finishedAt` in one
   * transaction. Commands that arrive later get `workout_finished`.
   *
   * Rejects without finishing if a command's transaction failed, so the tap isn't lost to the
   * set deletion. The UI can let the user try again. If only listing the Data Layer fails, the
   * finish goes ahead (live-and-watch.md).
   */
  finishWorkout(workoutId: Uuid, finishedAt: Timestamp): Promise<void> {
    return this.exclusive(
      "finish",
      async () => {
        let failed = await this.drainInLock();
        // Commands delivered while the drain ran are on the phone too. They count.
        while (this.pending.size > 0 && failed === 0) {
          failed += await this.processPendingInLock();
        }
        if (failed > 0) {
          throw new WatchCommandsFailedError(failed);
        }
        await this.store.transaction((tx) =>
          this.actions.finishWorkout(tx, workoutId, finishedAt),
        );
        this.activeWorkoutId = null;
        try {
          await this.publishInLock(false);
        } catch (error) {
          // The finish is committed. The next change or reconnect writes the state.
          this.onError(error, "finish publish");
        }
      },
      true,
    );
  }

  /** Writes the state now, skipping the coalescing delay. */
  publishNow(): Promise<void> {
    return this.exclusive("publish", () => this.publishInLock(false));
  }

  /** Resolves once all queued work has run. */
  idle(): Promise<void> {
    return this.chain;
  }

  // ------------------------------------------------------------------------------------------

  private exclusive(
    where: string,
    fn: () => Promise<void>,
    rethrow = false,
  ): Promise<void> {
    const run = async () => {
      try {
        await fn();
      } catch (error) {
        this.onError(error, where);
        if (rethrow) throw error;
      }
    };
    const next = this.chain.then(run);
    this.chain = next.catch(() => {});
    return next;
  }

  /** Returns the number of commands whose transaction failed. */
  private async drainInLock(): Promise<number> {
    try {
      const items = await this.transport.listCommands();
      for (const item of items) this.pending.set(item.path, item);
    } catch (error) {
      this.onError(error, "listCommands");
    }
    return this.processPendingInLock();
  }

  /**
   * Handles everything in `pending`, in chunks of at most `WATCH_HANDLED_LIMIT`. Each chunk is
   * committed, then one state write carries its results, then its items are deleted. An item is
   * deleted only if its `msgId` is in the `handled` list that was actually written, so a result
   * can never be lost to the window. Returns the number of commands whose transaction failed.
   */
  private async processPendingInLock(): Promise<number> {
    if (this.pending.size === 0) return 0;
    const items = [...this.pending.values()];
    this.pending.clear();

    type Work =
      | { kind: "command"; path: string; command: WatchCommandPayload }
      | { kind: "invalid"; path: string; msgId: Uuid };
    const work: Work[] = [];
    const toDelete: string[] = [];

    for (const item of items) {
      const parsed = parseWatchCommand(item, this.phoneMaxV);
      if (parsed.kind === "too_new") {
        // Left in the Data Layer for a newer phone app.
        this.onEvent({ type: "command_too_new", path: item.path, v: parsed.v });
      } else if (parsed.kind === "invalid") {
        if (parsed.msgId === null) {
          this.onEvent({
            type: "command_dropped",
            path: item.path,
            why: parsed.why,
          });
          toDelete.push(item.path);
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

    const msgIdOf = (w: Work) =>
      w.kind === "command" ? w.command.msgId : w.msgId;
    work.sort((a, b) => compareMsgIds(msgIdOf(a), msgIdOf(b)));

    for (const path of toDelete) await this.deleteItem(path);

    let failed = 0;
    for (let start = 0; start < work.length; start += WATCH_HANDLED_LIMIT) {
      const chunk = work.slice(start, start + WATCH_HANDLED_LIMIT);
      failed += await this.processChunkInLock(chunk, msgIdOf);
    }
    return failed;
  }

  private async processChunkInLock(
    chunk: ReadonlyArray<
      | { kind: "command"; path: string; command: WatchCommandPayload }
      | { kind: "invalid"; path: string; msgId: Uuid }
    >,
    msgIdOf: (w: (typeof chunk)[number]) => Uuid,
  ): Promise<number> {
    const handled: Array<{ path: string; msgId: Uuid }> = [];
    let failed = 0;
    for (const w of chunk) {
      let result: ApplyCommandResult;
      try {
        result = await this.store.transaction((tx) =>
          w.kind === "command"
            ? applyWatchCommandInTx(tx, w.command, {
                selfUserId: this.selfUserId,
                actions: this.actions,
                now: this.now,
              })
            : recordInvalidCommandInTx(tx, w.msgId, { now: this.now }),
        );
      } catch (error) {
        // Nothing committed. The item stays in the Data Layer and runs again on the next drain.
        this.onError(error, `command ${msgIdOf(w)}`);
        failed++;
        continue;
      }
      this.ack(result.entry);
      this.onEvent({
        type: "command_handled",
        msgId: result.entry.msgId,
        ok: result.entry.ok,
        reason: result.entry.reason,
        duplicate: result.duplicate,
      });
      handled.push({ path: w.path, msgId: result.entry.msgId });
    }
    if (handled.length === 0) return failed;

    // Step 4: the state with the results goes out before any command item is deleted.
    // If the write fails, the items stay and are acknowledged again on the next drain.
    try {
      await this.publishInLock(false);
    } catch (error) {
      this.onError(error, "putState");
      return failed;
    }
    for (const h of handled) {
      if (this.lastPublishedIds.has(h.msgId)) await this.deleteItem(h.path);
    }
    return failed;
  }

  private async deleteItem(path: string): Promise<void> {
    try {
      await this.transport.deleteCommand(path);
    } catch (error) {
      this.onError(error, `deleteCommand ${path}`);
    }
  }

  private ack(entry: WatchInboxEntry): void {
    const rest = this.sessionAcks.filter((e) => e.msgId !== entry.msgId);
    rest.push(entry);
    this.sessionAcks = rest.slice(
      Math.max(0, rest.length - WATCH_HANDLED_LIMIT),
    );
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
      if (
        best === null ||
        w.startedAt > best.startedAt ||
        (w.startedAt === best.startedAt && w.id > best.id)
      ) {
        best = w;
      }
    }
    this.activeWorkoutId = best?.id ?? null;
    return best;
  }

  private async publishInLock(force: boolean): Promise<void> {
    this.cancelPublishTimer();
    this.dirty = false;
    const state = await this.store.transaction(async (tx) =>
      buildWatchState(tx, {
        selfUserId: this.selfUserId,
        workout: await this.findActiveWorkout(tx),
        resolveExerciseName: this.resolveExerciseName,
        sessionAcks: this.sessionAcks,
        phoneMaxV: this.phoneMaxV,
      }),
    );
    const encoded = encodeWatchStatePayload(state);
    const json = encoded.json;
    if (!force && json === this.lastPublishedJson) return;
    await this.transport.putState(json);
    this.lastPublishedJson = json;
    this.lastPublishedIds = new Set(encoded.state.handled.map((h) => h.msgId));
    this.onEvent({
      type: "state_published",
      bytes: utf8ByteLength(json),
      state: encoded.state,
    });
  }
}
