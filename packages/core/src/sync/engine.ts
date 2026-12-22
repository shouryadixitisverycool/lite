import {
  DEFAULT_PULL_LIMIT,
  HTTP_BACKOFF_BASE_MS,
  HTTP_BACKOFF_MAX_MS,
  MAX_PULL_LIMIT,
  MAX_PUSH_OPS,
  META_STALE_MS,
  PROTOCOL_VERSION,
  TARGET_PUSH_BYTES,
  WS_CLOSE_PROTOCOL_TOO_NEW,
  WS_CLOSE_PROTOCOL_TOO_OLD,
  WS_CLOSE_UNAUTHORIZED,
} from "../protocol/constants.ts";
import { createUuidv7Generator } from "../protocol/ids.ts";
import type {
  MetaResponse,
  PullResponse,
  PushResponse,
  Uuid,
} from "../protocol/types.ts";
import {
  applyPullPageInTx,
  applyPushResponseInTx,
  buildPushBatch,
  type CommentNotPostedNotice,
  type WorkoutDeletedNotice,
} from "./apply.ts";
import { computeBackoffDelayMs } from "./backoff.ts";
import type { OutboxEntry, SyncStore, SyncStoreTx } from "./store.ts";
import type { HttpResult, SyncTransport } from "./transport.ts";

export type TimerHandle = unknown;

export interface SyncScheduler {
  setTimeout(callback: () => void, delayMs: number): TimerHandle;
  clearTimeout(handle: TimerHandle): void;
}

interface GlobalTimerApi {
  setTimeout?: (cb: () => void, ms: number) => TimerHandle;
  clearTimeout?: (handle: TimerHandle) => void;
}

export function createDefaultScheduler(): SyncScheduler {
  return {
    setTimeout(callback, delayMs) {
      const g = globalThis as unknown as GlobalTimerApi;
      if (typeof g.setTimeout !== "function") {
        throw new Error(
          "globalThis.setTimeout is unavailable; pass a custom scheduler.",
        );
      }
      return g.setTimeout(callback, delayMs);
    },
    clearTimeout(handle) {
      const g = globalThis as unknown as GlobalTimerApi;
      if (typeof g.clearTimeout === "function") {
        g.clearTimeout(handle);
      }
    },
  };
}

export type SyncTriggerReason =
  | "launch"
  | "local_write"
  | "live_hello"
  | "live_changed"
  | "foreground"
  | "online"
  | "manual_refresh";

export type SyncBlockState =
  | { kind: "unauthorized" }
  | {
      kind: "protocol_too_old";
      minProtocolVersion?: number;
      serverProtocolVersion?: number;
    }
  | {
      kind: "protocol_too_new";
      serverProtocolVersion?: number;
      minProtocolVersion?: number;
    }
  | {
      kind: "client_error";
      status: number;
      code: string | null;
      message: string | null;
    };

export interface SyncPullProgress {
  pagesApplied: number;
  rowsApplied: number;
  setsApplied: number;
  hasMore: boolean;
}

export type SyncEngineEvent =
  | { type: "cycle_started" }
  | {
      type: "cycle_succeeded";
      pushedOps: number;
      /**
       * Pushed ops the server rejected since the last cycle_succeeded,
       * including ones from cycles that then failed. Their rows may have
       * changed locally (reverted to the server's copy, or deleted) without
       * a pulled row.
       */
      rejectedOps: number;
      /** This cycle's pages only, so it can be 0 while pulledRows isn't. */
      pulledPages: number;
      /**
       * Rows pulled since the last cycle_succeeded, including pages that
       * committed in a cycle that then failed. The cycle's own result counts
       * only its own rows.
       */
      pulledRows: number;
    }
  | {
      type: "cycle_backoff";
      attempt: number;
      delayMs: number;
      reason: string;
    }
  | { type: "blocked"; block: SyncBlockState }
  | { type: "pull_progress"; progress: SyncPullProgress }
  | { type: "pr_recomputed" }
  | WorkoutDeletedNotice
  | CommentNotPostedNotice;

export type SyncEngineStatus = "idle" | "syncing" | "backoff" | "blocked";

export interface SyncEngineState {
  status: SyncEngineStatus;
  attempt: number;
  nextRetryAtMs: number | null;
  retryAfterUntilMs: number | null;
  block: SyncBlockState | null;
  lastMeta: MetaResponse | null;
  lastMetaCheckAtMs: number | null;
}

export type SyncCycleResult =
  | {
      status: "ok";
      pushedOps: number;
      pulledPages: number;
      pulledRows: number;
      prRecomputed: boolean;
    }
  | {
      status: "backoff";
      attempt: number;
      delayMs: number;
      reason: string;
    }
  | {
      status: "blocked";
      block: SyncBlockState;
    }
  | {
      status: "stopped";
    };

export interface SyncEngineOptions {
  store: SyncStore;
  transport: SyncTransport;
  protocolVersion?: number;
  selfUserId?: Uuid | null;
  pullLimit?: number;
  maxPushOps?: number;
  targetPushBytes?: number;
  metaStaleMs?: number;
  backoffBaseMs?: number;
  backoffMaxMs?: number;
  now?: () => number;
  random?: () => number;
  scheduler?: SyncScheduler;
  generateId?: () => Uuid;
  /**
   * Called inside an atomic store transaction when a pull finishes (`hasMore: false`)
   * with `pendingPrRecompute` set. The callback should recompute `prKinds` over the
   * user's own sets and append field-patch ops for any set whose flags changed.
   * `pendingPrRecompute` is cleared in the same transaction once this resolves.
   * Required so full resyncs never silently skip PR reconciliation.
   */
  recomputePrs: (tx: SyncStoreTx) => Promise<void>;
  onEvent?: (event: SyncEngineEvent) => void;
}

class SyncAbortedError extends Error {
  constructor() {
    super("Sync cycle aborted");
  }
}

const DELETABLE_ENTITIES = new Set<string>([
  "workout",
  "exerciseEntry",
  "set",
  "routine",
  "routineFolder",
  "bodyWeight",
]);

type FailureClassification =
  | {
      kind: "retry";
      retryAfterMs: number | null;
      reason: string;
      /** True when no HTTP response came back (refused, reset, timed out). */
      network?: boolean;
    }
  | { kind: "blocked"; block: SyncBlockState };

function classifyHttpFailure(
  result: Exclude<HttpResult<unknown>, { ok: true }>,
): FailureClassification {
  if (result.kind === "network") {
    return {
      kind: "retry",
      retryAfterMs: null,
      reason: result.message,
      network: true,
    };
  }

  const { status, errorBody, retryAfterMs } = result;
  if (status === 401) {
    return { kind: "blocked", block: { kind: "unauthorized" } };
  }
  if (status === 426 || errorBody?.error === "protocol_too_old") {
    const block: SyncBlockState = {
      kind: "protocol_too_old",
      ...(errorBody?.minProtocolVersion !== undefined
        ? { minProtocolVersion: errorBody.minProtocolVersion }
        : {}),
      ...(errorBody?.protocolVersion !== undefined
        ? { serverProtocolVersion: errorBody.protocolVersion }
        : {}),
    };
    return { kind: "blocked", block };
  }
  if (status === 400 && errorBody?.error === "protocol_too_new") {
    const block: SyncBlockState = {
      kind: "protocol_too_new",
      ...(errorBody.protocolVersion !== undefined
        ? { serverProtocolVersion: errorBody.protocolVersion }
        : {}),
      ...(errorBody.minProtocolVersion !== undefined
        ? { minProtocolVersion: errorBody.minProtocolVersion }
        : {}),
    };
    return { kind: "blocked", block };
  }
  if (status === 429) {
    return {
      kind: "retry",
      retryAfterMs,
      reason: errorBody?.message ?? "HTTP 429 rate limited",
    };
  }
  if (status === 500 || status === 502 || status === 503 || status === 504) {
    return {
      kind: "retry",
      retryAfterMs,
      reason: errorBody?.message ?? `HTTP ${status}`,
    };
  }
  if (status >= 400 && status < 500) {
    return {
      kind: "blocked",
      block: {
        kind: "client_error",
        status,
        code: errorBody?.error ?? null,
        message: errorBody?.message ?? null,
      },
    };
  }

  return {
    kind: "retry",
    retryAfterMs: null,
    reason: errorBody?.message ?? `HTTP ${status}`,
  };
}

function isValidPullResponse(
  page: PullResponse,
  expectedSelfUserId: Uuid | null,
): boolean {
  if (!page || typeof page !== "object") {
    return false;
  }
  if (
    typeof page.serverTime !== "string" ||
    typeof page.cursor !== "string" ||
    typeof page.hasMore !== "boolean" ||
    typeof page.reset !== "boolean"
  ) {
    return false;
  }
  if (!Array.isArray(page.owners) || page.owners.length === 0) {
    return false;
  }

  let selfCount = 0;
  let selfUserId: Uuid | null = null;
  for (const owner of page.owners) {
    if (
      !owner ||
      typeof owner !== "object" ||
      typeof owner.userId !== "string" ||
      owner.userId.length === 0 ||
      typeof owner.self !== "boolean" ||
      typeof owner.displayName !== "string"
    ) {
      return false;
    }
    if (owner.self) {
      selfCount += 1;
      selfUserId = owner.userId;
    }
  }
  if (selfCount !== 1) {
    return false;
  }
  if (expectedSelfUserId !== null && selfUserId !== expectedSelfUserId) {
    return false;
  }

  if (
    page.profile !== null &&
    (typeof page.profile !== "object" || typeof page.profile.id !== "string")
  ) {
    return false;
  }

  if (
    !Array.isArray(page.workouts) ||
    !Array.isArray(page.customExercises) ||
    !Array.isArray(page.routines) ||
    !Array.isArray(page.routineFolders) ||
    !Array.isArray(page.bodyWeights) ||
    !Array.isArray(page.people) ||
    !Array.isArray(page.deleted)
  ) {
    return false;
  }

  for (const workout of page.workouts) {
    if (
      !workout ||
      typeof workout !== "object" ||
      typeof workout.id !== "string" ||
      typeof workout.ownerId !== "string" ||
      !Array.isArray(workout.entries) ||
      !Array.isArray(workout.reactions) ||
      !Array.isArray(workout.comments)
    ) {
      return false;
    }
    for (const entry of workout.entries) {
      if (
        !entry ||
        typeof entry !== "object" ||
        typeof entry.id !== "string" ||
        !Array.isArray(entry.sets)
      ) {
        return false;
      }
      for (const set of entry.sets) {
        if (!set || typeof set !== "object" || typeof set.id !== "string") {
          return false;
        }
      }
    }
  }

  return true;
}

function isValidCurrentSnapshot(
  expected: OutboxEntry,
  current: unknown,
  expectedSelfUserId: Uuid | null,
): boolean {
  if (current === null) {
    return true;
  }
  if (!current || typeof current !== "object") {
    return false;
  }
  const obj = current as Record<string, unknown>;
  if (typeof obj.id !== "string" || obj.id.length === 0) {
    return false;
  }

  if (expectedSelfUserId !== null) {
    if (expected.entity === "profile") {
      if (obj.id !== expectedSelfUserId) {
        return false;
      }
    } else if (obj.ownerId !== expectedSelfUserId) {
      return false;
    }
  }

  if (
    expected.entity === "workout" ||
    expected.entity === "exerciseEntry" ||
    expected.entity === "set"
  ) {
    if (typeof obj.ownerId !== "string" || !Array.isArray(obj.entries)) {
      return false;
    }
    if (expected.entity === "workout" && obj.id !== expected.rowId) {
      return false;
    }
    if (expected.entity === "exerciseEntry" || expected.entity === "set") {
      const parentW =
        expected.parentWorkoutId ??
        (typeof expected.fields?.workoutId === "string"
          ? expected.fields.workoutId
          : null);
      if (parentW !== null && obj.id !== parentW) {
        return false;
      }
    }
    for (const entry of obj.entries) {
      if (
        !entry ||
        typeof entry !== "object" ||
        typeof (entry as { id?: unknown }).id !== "string" ||
        !Array.isArray((entry as { sets?: unknown }).sets)
      ) {
        return false;
      }
    }
    return true;
  }

  if (obj.id !== expected.rowId) {
    return false;
  }

  if (expected.entity === "routine" && !Array.isArray(obj.exercises)) {
    return false;
  }

  return true;
}

function isValidPushResponse(
  response: PushResponse,
  sentBatch: readonly OutboxEntry[],
  expectedSelfUserId: Uuid | null,
): boolean {
  if (!response || typeof response !== "object") {
    return false;
  }
  if (!Array.isArray(response.results)) {
    return false;
  }
  if (response.results.length !== sentBatch.length) {
    return false;
  }
  for (let i = 0; i < sentBatch.length; i++) {
    const res = response.results[i];
    const expected = sentBatch[i];
    if (!res || !expected || res.opId !== expected.opId) {
      return false;
    }
    if (res.status === "applied" || res.status === "duplicate") {
      continue;
    }
    if (res.status === "rejected") {
      if (typeof res.code !== "string" || typeof res.message !== "string") {
        return false;
      }
      if (!isValidCurrentSnapshot(expected, res.current, expectedSelfUserId)) {
        return false;
      }
      if (res.code === "deleted") {
        if (
          expected.kind === "delete" ||
          !DELETABLE_ENTITIES.has(expected.entity)
        ) {
          return false;
        }
        if (
          typeof res.deletedEntity !== "string" ||
          typeof res.deletedId !== "string" ||
          !DELETABLE_ENTITIES.has(res.deletedEntity)
        ) {
          return false;
        }
        if (res.deletedEntity === expected.entity) {
          if (res.deletedId !== expected.rowId) {
            return false;
          }
        } else if (
          expected.entity === "exerciseEntry" &&
          res.deletedEntity === "workout"
        ) {
          const parentW =
            expected.parentWorkoutId ??
            (typeof expected.fields?.workoutId === "string"
              ? expected.fields.workoutId
              : null);
          if (parentW !== null && res.deletedId !== parentW) {
            return false;
          }
        } else if (
          expected.entity === "set" &&
          res.deletedEntity === "exerciseEntry"
        ) {
          const parentE =
            expected.parentEntryId ??
            (typeof expected.fields?.entryId === "string"
              ? expected.fields.entryId
              : null);
          if (parentE !== null && res.deletedId !== parentE) {
            return false;
          }
        } else if (
          expected.entity === "set" &&
          res.deletedEntity === "workout"
        ) {
          const parentW =
            expected.parentWorkoutId ??
            (typeof expected.fields?.workoutId === "string"
              ? expected.fields.workoutId
              : null);
          if (parentW !== null && res.deletedId !== parentW) {
            return false;
          }
        } else {
          return false;
        }
      }
      continue;
    }
    return false;
  }
  return true;
}

function isImmediateBypassTrigger(reason: SyncTriggerReason): boolean {
  return (
    reason === "launch" ||
    reason === "foreground" ||
    reason === "online" ||
    reason === "manual_refresh"
  );
}

function assertPositiveIntMax(
  name: string,
  value: number,
  max: number,
): number {
  if (!Number.isInteger(value) || value < 1 || value > max) {
    throw new RangeError(
      `${name} must be an integer between 1 and ${max} (got ${value})`,
    );
  }
  return value;
}

interface QueuedManualCycle {
  resolve: (result: SyncCycleResult) => void;
}

/**
 * Single-flight push-then-pull sync engine.
 * Push and pull never overlap; manual `runCycle()` and reactive `trigger()` share
 * one serialized execution queue, and all store transitions run inside atomic transactions.
 */
export class SyncEngine {
  private readonly store: SyncStore;
  private readonly transport: SyncTransport;
  private readonly protocolVersion: number;
  private readonly selfUserId: Uuid | null;
  private readonly pullLimit: number;
  private readonly maxPushOps: number;
  private readonly targetPushBytes: number;
  private readonly metaStaleMs: number;
  private readonly backoffBaseMs: number;
  private readonly backoffMaxMs: number;
  private readonly now: () => number;
  private readonly random: () => number;
  private readonly scheduler: SyncScheduler;
  private readonly generateId: () => Uuid;
  private readonly recomputePrs: (tx: SyncStoreTx) => Promise<void>;
  private readonly listeners = new Set<(event: SyncEngineEvent) => void>();

  private status: SyncEngineStatus = "idle";
  private attempt = 0;
  private nextRetryAtMs: number | null = null;
  private retryAfterUntilMs: number | null = null;
  // Local changes no cycle_succeeded has reported yet. A cycle commits its
  // push and each pull page as it goes and can still fail after that, e.g.
  // on its next page or the PR recompute. The next success reports them.
  private unreportedRejectedOps = 0;
  private unreportedPulledRows = 0;
  /** The failure behind the current backoff got no HTTP response at all. */
  private backoffAfterNetworkError = false;
  /** A live signal already cut this failure streak's backoff short. */
  private reachableBypassUsed = false;
  /** True once a pull fails in the current streak; sticky so pushes cannot reset it. */
  private pullFailedInStreak = false;
  /** Good-news signals that arrived while a cycle was already running. */
  private pendingImmediateBypass = false;
  private pendingHelloSignal = false;
  private pendingReachableSignal = false;
  private block: SyncBlockState | null = null;
  private lastMeta: MetaResponse | null = null;
  private lastMetaCheckAtMs: number | null = null;

  private started = false;
  private stopped = false;
  private sessionGeneration = 0;
  private runnerActive = false;
  private dirty = false;
  private drainDirtyAutomatically = false;
  /** Resolvers from requestCycle(), released when a cycle consumes the dirty flag and finishes. */
  private dirtyWaiters: Array<() => void> = [];
  private retryTimer: TimerHandle | null = null;
  private manualQueue: QueuedManualCycle[] = [];

  constructor(options: SyncEngineOptions) {
    this.store = options.store;
    this.transport = options.transport;
    this.protocolVersion = assertPositiveIntMax(
      "protocolVersion",
      options.protocolVersion ?? PROTOCOL_VERSION,
      Number.MAX_SAFE_INTEGER,
    );
    this.selfUserId = options.selfUserId ?? null;
    this.pullLimit = assertPositiveIntMax(
      "pullLimit",
      options.pullLimit ?? DEFAULT_PULL_LIMIT,
      MAX_PULL_LIMIT,
    );
    this.maxPushOps = assertPositiveIntMax(
      "maxPushOps",
      options.maxPushOps ?? MAX_PUSH_OPS,
      MAX_PUSH_OPS,
    );
    this.targetPushBytes = assertPositiveIntMax(
      "targetPushBytes",
      options.targetPushBytes ?? TARGET_PUSH_BYTES,
      Number.MAX_SAFE_INTEGER,
    );
    this.metaStaleMs = options.metaStaleMs ?? META_STALE_MS;
    this.backoffBaseMs = options.backoffBaseMs ?? HTTP_BACKOFF_BASE_MS;
    this.backoffMaxMs = options.backoffMaxMs ?? HTTP_BACKOFF_MAX_MS;
    this.now = options.now ?? (() => Date.now());
    this.random = options.random ?? Math.random;
    this.scheduler = options.scheduler ?? createDefaultScheduler();
    this.generateId =
      options.generateId ?? createUuidv7Generator({ now: this.now });
    this.recomputePrs = options.recomputePrs;
    if (options.onEvent) {
      this.listeners.add(options.onEvent);
    }
  }

  getState(): SyncEngineState {
    return {
      status: this.status,
      attempt: this.attempt,
      nextRetryAtMs: this.nextRetryAtMs,
      retryAfterUntilMs: this.retryAfterUntilMs,
      block: this.block,
      lastMeta: this.lastMeta,
      lastMetaCheckAtMs: this.lastMetaCheckAtMs,
    };
  }

  subscribe(listener: (event: SyncEngineEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(event: SyncEngineEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // Isolate observer exceptions so they never break the sync loop.
      }
    }
  }

  /**
   * Starts the background sync loop and triggers an initial launch sync.
   */
  start(): void {
    this.started = true;
    this.stopped = false;
    this.trigger("launch");
  }

  /**
   * Stops scheduling new cycles or retries and cancels any active cycle before its next step.
   */
  stop(): void {
    this.started = false;
    this.stopped = true;
    this.sessionGeneration += 1;
    this.dirty = false;
    this.drainDirtyAutomatically = false;
    this.clearPendingSignals();
    this.clearRetryTimer();
    this.releaseWaiters();

    const queued = this.manualQueue.splice(0);
    for (const waiter of queued) {
      waiter.resolve({ status: "stopped" });
    }

    if (!this.runnerActive && this.status !== "blocked") {
      this.status = "idle";
    }
  }

  /**
   * Clears an unauthorized block after the user signs in with a new token and triggers sync.
   */
  resumeAfterAuth(): void {
    if (this.block?.kind === "unauthorized") {
      this.block = null;
      this.status = "idle";
      this.resetBackoffStreak();
      this.retryAfterUntilMs = null;
      this.sessionGeneration += 1;
    }
    this.stopped = false;
    this.started = true;
    this.trigger("online");
  }

  /**
   * Handles terminal WebSocket close codes from GET /v1/live (4401, 4426, 4400).
   */
  handleLiveCloseCode(code: number): void {
    if (code === WS_CLOSE_UNAUTHORIZED) {
      this.enterBlocked({ kind: "unauthorized" });
    } else if (code === WS_CLOSE_PROTOCOL_TOO_OLD) {
      this.enterBlocked({ kind: "protocol_too_old" });
    } else if (code === WS_CLOSE_PROTOCOL_TOO_NEW) {
      this.enterBlocked({ kind: "protocol_too_new" });
    }
  }

  /**
   * Marks the sync loop dirty. Starts immediately if idle, or bypasses client jitter
   * (while still honoring any server-mandated Retry-After floor) for
   * launch / foreground / online / manual_refresh triggers.
   * live_hello bypasses once per failure streak; live_changed bypasses once per
   * failure streak after a network error only (see noteServerReachable()).
   */
  trigger(reason: SyncTriggerReason): void {
    this.markDirty(reason, null);
  }

  /**
   * Call when something other than a sync request shows the server is
   * reachable: a live `ping`, or any live traffic the app doesn't nudge on.
   * If the loop is waiting out a backoff that a network error caused (no HTTP
   * response), the retry runs now. If a cycle is already running, the signal is
   * kept for when that cycle finishes, in case it times out into backoff. This
   * happens at most once per failure streak, so a link where the socket works
   * and HTTP doesn't costs one extra attempt, not one per keepalive. A backoff
   * after an HTTP error stands: the server answered then too, so hearing from
   * it again proves nothing.
   */
  noteServerReachable(): void {
    if (this.stopped || this.block !== null) {
      return;
    }
    if (this.runnerActive) {
      this.pendingReachableSignal = true;
      return;
    }
    if (
      this.retryTimer === null ||
      this.getRemainingRetryAfterMs() > 0 ||
      !this.takeReachableBypass()
    ) {
      return;
    }
    this.clearRetryTimer();
    this.dirty = true;
    this.drainDirtyAutomatically = true;
    void this.drainQueue();
  }

  private takeHelloBypass(): boolean {
    if (this.reachableBypassUsed) {
      return false;
    }
    this.reachableBypassUsed = true;
    return true;
  }

  private takeReachableBypass(): boolean {
    if (!this.backoffAfterNetworkError || this.reachableBypassUsed) {
      return false;
    }
    this.reachableBypassUsed = true;
    return true;
  }

  private clearPendingSignals(): void {
    this.pendingImmediateBypass = false;
    this.pendingHelloSignal = false;
    this.pendingReachableSignal = false;
  }

  private takeUnreported(): { rejectedOps: number; pulledRows: number } {
    const taken = {
      rejectedOps: this.unreportedRejectedOps,
      pulledRows: this.unreportedPulledRows,
    };
    this.unreportedRejectedOps = 0;
    this.unreportedPulledRows = 0;
    return taken;
  }

  /** A request succeeded: the next failure starts a fresh streak. */
  private resetBackoffStreak(): void {
    this.attempt = 0;
    this.backoffAfterNetworkError = false;
    this.reachableBypassUsed = false;
    this.pullFailedInStreak = false;
  }

  /**
   * Same as trigger(), but resolves once the cycle that picked up this trigger
   * has finished, successfully or not. Resolves at once when the engine parks
   * the trigger instead of running it (stopped, blocked, or waiting out a
   * backoff), because no cycle will start without further input. The dirty
   * flag stays set in the backoff case, so the retry still covers it. Never
   * rejects.
   */
  requestCycle(reason: SyncTriggerReason): Promise<void> {
    return new Promise<void>((resolve) => {
      this.markDirty(reason, resolve);
    });
  }

  private markDirty(
    reason: SyncTriggerReason,
    waiter: (() => void) | null,
  ): void {
    if (this.stopped || this.block !== null) {
      waiter?.();
      return;
    }

    this.dirty = true;
    this.drainDirtyAutomatically = true;
    if (waiter !== null) {
      this.dirtyWaiters.push(waiter);
    }

    if (this.runnerActive) {
      if (isImmediateBypassTrigger(reason)) {
        this.pendingImmediateBypass = true;
      } else if (reason === "live_hello") {
        this.pendingHelloSignal = true;
      } else if (reason === "live_changed") {
        this.pendingReachableSignal = true;
      }
      // The running loop consumes the dirty flag, and these waiters with it.
      return;
    }

    const remainingFloor = this.getRemainingRetryAfterMs();
    if (remainingFloor > 0) {
      // Never bypass a server-mandated Retry-After floor; strip client jitter
      // on immediate triggers, and once per streak on live_hello (only spending
      // the token when the timer actually extends past the floor).
      if (
        isImmediateBypassTrigger(reason) ||
        this.retryTimer === null ||
        (reason === "live_hello" &&
          this.retryExtendsPastFloor(remainingFloor) &&
          this.takeHelloBypass())
      ) {
        this.scheduleRetryTimer(remainingFloor);
      }
      this.releaseWaiters();
      return;
    }

    if (this.retryTimer !== null) {
      // A live `hello` cuts backoff short once per failure streak; `changed`
      // does so only after a network error, like noteServerReachable().
      const bypass =
        isImmediateBypassTrigger(reason) ||
        (reason === "live_hello" && this.takeHelloBypass()) ||
        (reason === "live_changed" && this.takeReachableBypass());
      if (!bypass) {
        this.releaseWaiters();
        return;
      }
      this.clearRetryTimer();
    }

    void this.drainQueue();
  }

  private releaseWaiters(
    waiters: Array<() => void> = this.dirtyWaiters.splice(0),
  ): void {
    for (const resolve of waiters) {
      resolve();
    }
  }

  /**
   * Enqueues one single-flight push-then-pull cycle and resolves with its outcome.
   * Multiple concurrent callers are strictly serialized and never overlap.
   */
  runCycle(): Promise<SyncCycleResult> {
    if (this.block !== null) {
      return Promise.resolve({ status: "blocked", block: this.block });
    }
    if (this.stopped) {
      return Promise.resolve({ status: "stopped" });
    }

    const remainingFloor = this.getRemainingRetryAfterMs();
    if (!this.runnerActive && remainingFloor > 0) {
      return Promise.resolve({
        status: "backoff",
        attempt: this.attempt,
        delayMs: remainingFloor,
        reason: "Waiting for Retry-After",
      });
    }

    return new Promise<SyncCycleResult>((resolve) => {
      this.manualQueue.push({ resolve });
      if (!this.runnerActive) {
        this.clearRetryTimer();
        void this.drainQueue();
      }
    });
  }

  /**
   * Checks GET /v1/meta explicitly (used at launch or to verify server compatibility).
   */
  async checkMeta(): Promise<
    | { ok: true; meta: MetaResponse }
    | { ok: false; classification: FailureClassification }
  > {
    const res = await this.transport.getMeta();
    if (!res.ok) {
      return { ok: false, classification: classifyHttpFailure(res) };
    }

    const meta = res.data;
    if (
      !meta ||
      typeof meta !== "object" ||
      typeof meta.protocolVersion !== "number" ||
      typeof meta.minProtocolVersion !== "number"
    ) {
      return {
        ok: false,
        classification: {
          kind: "retry",
          retryAfterMs: null,
          reason: "Invalid /v1/meta response",
        },
      };
    }

    this.lastMeta = meta;

    if (this.protocolVersion < meta.minProtocolVersion) {
      return {
        ok: false,
        classification: {
          kind: "blocked",
          block: {
            kind: "protocol_too_old",
            minProtocolVersion: meta.minProtocolVersion,
            serverProtocolVersion: meta.protocolVersion,
          },
        },
      };
    }

    if (this.protocolVersion > meta.protocolVersion) {
      return {
        ok: false,
        classification: {
          kind: "blocked",
          block: {
            kind: "protocol_too_new",
            serverProtocolVersion: meta.protocolVersion,
            minProtocolVersion: meta.minProtocolVersion,
          },
        },
      };
    }

    this.lastMetaCheckAtMs = this.now();
    return { ok: true, meta };
  }

  private getRemainingRetryAfterMs(): number {
    if (this.retryAfterUntilMs === null) {
      return 0;
    }
    const remaining = this.retryAfterUntilMs - this.now();
    if (remaining <= 0) {
      this.retryAfterUntilMs = null;
      return 0;
    }
    return remaining;
  }

  private isAborted(gen: number): boolean {
    return (
      this.stopped || this.block !== null || gen !== this.sessionGeneration
    );
  }

  private async drainQueue(): Promise<void> {
    if (this.runnerActive) {
      return;
    }
    this.runnerActive = true;

    try {
      for (;;) {
        if (this.stopped) {
          const queued = this.manualQueue.splice(0);
          for (const waiter of queued) {
            waiter.resolve({ status: "stopped" });
          }
          return;
        }

        if (this.block !== null) {
          const block = this.block;
          const queued = this.manualQueue.splice(0);
          for (const waiter of queued) {
            waiter.resolve({ status: "blocked", block });
          }
          return;
        }

        const manual = this.manualQueue.shift();
        if (manual) {
          const remainingFloor = this.getRemainingRetryAfterMs();
          if (remainingFloor > 0) {
            manual.resolve({
              status: "backoff",
              attempt: this.attempt,
              delayMs: remainingFloor,
              reason: "Waiting for Retry-After",
            });
            continue;
          }

          this.dirty = false;
          this.clearPendingSignals();
          const waiters = this.dirtyWaiters.splice(0);
          let result: SyncCycleResult;
          try {
            result = await this.executeSingleCycle(
              this.drainDirtyAutomatically,
            );
          } finally {
            this.releaseWaiters(waiters);
          }
          manual.resolve(result);

          if (result.status === "backoff" && this.manualQueue.length === 0) {
            if (!this.stopped && this.block === null) {
              if (this.shouldFollowUpAfterBackoff()) {
                continue;
              }
              if (
                this.dirty &&
                this.drainDirtyAutomatically &&
                this.retryTimer === null
              ) {
                this.scheduleRetryTimer(
                  Math.max(result.delayMs, this.getRemainingRetryAfterMs()),
                );
              }
            }
            return;
          }
          continue;
        }

        if (this.dirty && this.drainDirtyAutomatically) {
          const remainingFloor = this.getRemainingRetryAfterMs();
          if (remainingFloor > 0) {
            this.scheduleRetryTimer(remainingFloor);
            return;
          }
          this.dirty = false;
          this.clearPendingSignals();
          const waiters = this.dirtyWaiters.splice(0);
          let result: SyncCycleResult;
          try {
            result = await this.executeSingleCycle(true);
          } finally {
            this.releaseWaiters(waiters);
          }
          if (result.status === "ok") {
            continue;
          }
          // If the cycle aborted due to stop/block, but start()/resumeAfterAuth() has since
          // re-enabled the engine while the old cycle was unwinding, keep draining instead of stranding!
          if (
            (result.status === "stopped" || result.status === "blocked") &&
            !this.stopped &&
            this.block === null
          ) {
            continue;
          }
          // A good-news signal that arrived while this stale cycle was in
          // flight still runs its one follow-up instead of sitting in backoff.
          if (
            result.status === "backoff" &&
            !this.stopped &&
            this.block === null &&
            this.shouldFollowUpAfterBackoff()
          ) {
            continue;
          }
          return;
        }

        return;
      }
    } finally {
      this.runnerActive = false;
      this.clearPendingSignals();
      // Whatever is still waiting won't run without new input: the loop
      // stopped, blocked, or parked the dirty flag behind a retry timer.
      this.releaseWaiters();
      if (this.block !== null) {
        this.status = "blocked";
      } else if (this.stopped) {
        this.status = "idle";
      } else if (this.status === "syncing") {
        this.status = this.retryTimer !== null ? "backoff" : "idle";
      }
    }
  }

  private retryExtendsPastFloor(floorMs: number): boolean {
    return (
      this.nextRetryAtMs !== null && this.nextRetryAtMs > this.now() + floorMs
    );
  }

  private shouldFollowUpAfterBackoff(): boolean {
    const floor = this.getRemainingRetryAfterMs();
    if (floor > 0) {
      if (
        this.pendingImmediateBypass ||
        (this.pendingHelloSignal &&
          this.retryExtendsPastFloor(floor) &&
          this.takeHelloBypass())
      ) {
        this.scheduleRetryTimer(floor);
      }
      return false;
    }
    const bypass =
      this.pendingImmediateBypass ||
      (this.pendingHelloSignal && this.takeHelloBypass()) ||
      (this.pendingReachableSignal && this.takeReachableBypass());
    if (!bypass) {
      return false;
    }
    this.clearRetryTimer();
    this.dirty = true;
    this.drainDirtyAutomatically = true;
    return true;
  }

  private clearRetryTimer(): void {
    if (this.retryTimer !== null) {
      this.scheduler.clearTimeout(this.retryTimer);
      this.retryTimer = null;
      this.nextRetryAtMs = null;
    }
  }

  private scheduleRetryTimer(delayMs: number): void {
    this.clearRetryTimer();
    const clampedDelay = Math.max(0, delayMs);
    this.nextRetryAtMs = this.now() + clampedDelay;
    const gen = this.sessionGeneration;
    this.retryTimer = this.scheduler.setTimeout(() => {
      this.retryTimer = null;
      this.nextRetryAtMs = null;
      if (!this.isAborted(gen)) {
        this.dirty = true;
        this.drainDirtyAutomatically = true;
        void this.drainQueue();
      }
    }, clampedDelay);
  }

  private enterBlocked(block: SyncBlockState): SyncCycleResult {
    this.clearRetryTimer();
    this.dirty = false;
    this.drainDirtyAutomatically = false;
    this.clearPendingSignals();
    this.block = block;
    this.status = "blocked";
    this.releaseWaiters();
    const queued = this.manualQueue.splice(0);
    for (const waiter of queued) {
      waiter.resolve({ status: "blocked", block });
    }
    this.emit({ type: "blocked", block });
    return { status: "blocked", block };
  }

  private enterBackoff(
    reason: string,
    retryAfterMs: number | null,
    scheduleTimer: boolean,
    networkError = false,
  ): SyncCycleResult {
    const nowMs = this.now();
    this.backoffAfterNetworkError = networkError;
    if (retryAfterMs !== null) {
      const candidateUntil = nowMs + retryAfterMs;
      this.retryAfterUntilMs =
        this.retryAfterUntilMs === null
          ? candidateUntil
          : Math.max(this.retryAfterUntilMs, candidateUntil);
    }

    const jittered = computeBackoffDelayMs(
      this.attempt,
      this.backoffBaseMs,
      this.backoffMaxMs,
      this.random,
    );
    const serverFloor = this.getRemainingRetryAfterMs();
    const delayMs = Math.max(serverFloor, jittered);
    const currentAttempt = this.attempt;
    this.attempt += 1;
    this.status = "backoff";
    this.nextRetryAtMs = nowMs + delayMs;

    this.emit({
      type: "cycle_backoff",
      attempt: currentAttempt,
      delayMs,
      reason,
    });

    if (scheduleTimer && !this.stopped && this.block === null) {
      this.scheduleRetryTimer(delayMs);
    }

    return {
      status: "backoff",
      attempt: currentAttempt,
      delayMs,
      reason,
    };
  }

  private handleClassification(
    classification: FailureClassification,
    scheduleTimer: boolean,
  ): SyncCycleResult {
    if (classification.kind === "blocked") {
      return this.enterBlocked(classification.block);
    }
    return this.enterBackoff(
      classification.reason,
      classification.retryAfterMs,
      scheduleTimer,
      classification.network === true,
    );
  }

  private async ensureProtocolVersionMigrated(gen: number): Promise<void> {
    await this.store.transaction(async (tx) => {
      if (this.isAborted(gen)) {
        throw new SyncAbortedError();
      }
      const meta = await tx.getMetadata();
      if (meta.lastProtocolVersion === this.protocolVersion) {
        return;
      }
      // Spec: when the app's protocol version changes, discard the cursor for a full pull.
      // If a cursor existed, disable Hevy import (`firstSyncDone: false`) and mark PR recompute
      // until the full pull finishes.
      if (meta.cursor !== null) {
        await tx.setMetadata({
          cursor: null,
          lastProtocolVersion: this.protocolVersion,
          firstSyncDone: false,
          pendingPrRecompute: true,
        });
      } else {
        await tx.setMetadata({
          lastProtocolVersion: this.protocolVersion,
        });
      }
      if (this.isAborted(gen)) {
        throw new SyncAbortedError();
      }
    });
  }

  private abortResult(): SyncCycleResult {
    if (this.block !== null) {
      return { status: "blocked", block: this.block };
    }
    return { status: "stopped" };
  }

  private async executeSingleCycle(
    scheduleBackoffTimer: boolean,
  ): Promise<SyncCycleResult> {
    const gen = this.sessionGeneration;
    this.status = "syncing";

    try {
      this.emit({ type: "cycle_started" });

      // Step 0: Check /v1/meta at launch and whenever older than 1 hour.
      const needsMetaCheck =
        this.lastMetaCheckAtMs === null ||
        this.now() - this.lastMetaCheckAtMs > this.metaStaleMs;

      if (needsMetaCheck) {
        const metaResult = await this.checkMeta();
        if (this.isAborted(gen)) {
          return this.abortResult();
        }
        if (!metaResult.ok) {
          return this.handleClassification(
            metaResult.classification,
            scheduleBackoffTimer,
          );
        }
      }

      // Discard cursor atomically if client protocol version changed since last sync.
      await this.ensureProtocolVersionMigrated(gen);
      if (this.isAborted(gen)) {
        return this.abortResult();
      }

      // Check whether an interrupted first sync / full resync / pending PR recompute is in progress.
      // Per docs/sync/examples.md #5 & push-pull.md: provisional ops logged during first sync
      // wait until full history finishes pulling and PRs are recomputed, then push next cycle.
      const preCycleMeta = await this.store.transaction((tx) =>
        tx.getMetadata(),
      );
      if (this.isAborted(gen)) {
        return this.abortResult();
      }
      const skipPushDuringFullResync =
        !preCycleMeta.firstSyncDone || preCycleMeta.pendingPrRecompute;

      // Step 1: Push batches from the head of the outbox until empty.
      // If a push fails, stop here and back off — never pull after a failed push.
      let totalPushedOps = 0;
      if (!skipPushDuringFullResync) {
        for (;;) {
          if (this.isAborted(gen)) {
            return this.abortResult();
          }
          const outboxHead = await this.store.transaction((tx) =>
            tx.listOutbox(this.maxPushOps),
          );
          if (this.isAborted(gen)) {
            return this.abortResult();
          }
          if (outboxHead.length === 0) {
            break;
          }

          let batch = buildPushBatch(
            outboxHead,
            this.maxPushOps,
            this.targetPushBytes,
          );

          let batchDone = false;
          while (!batchDone) {
            if (this.isAborted(gen)) {
              return this.abortResult();
            }
            const pushRes = await this.transport.push(
              { ops: batch.ops },
              this.protocolVersion,
            );
            if (this.isAborted(gen)) {
              return this.abortResult();
            }

            if (!pushRes.ok) {
              if (pushRes.kind === "http" && pushRes.status === 413) {
                if (batch.entries.length > 1) {
                  const half = Math.max(
                    1,
                    Math.floor(batch.entries.length / 2),
                  );
                  const nextEntries = batch.entries.slice(0, half);
                  const nextOps = batch.ops.slice(0, half);
                  batch = {
                    entries: nextEntries,
                    ops: nextOps,
                    byteLength: batch.byteLength,
                  };
                  // Retry immediately without backoff.
                  continue;
                }

                // Single op still got 413: mark local sync_error and drop from outbox.
                const oversized = batch.entries[0];
                if (oversized) {
                  await this.store.transaction(async (tx) => {
                    if (this.isAborted(gen)) {
                      throw new SyncAbortedError();
                    }
                    await tx.deleteOutboxByOpIds([oversized.opId]);
                    await tx.markRowSyncError(
                      oversized.entity,
                      oversized.rowId,
                      true,
                    );
                    await tx.addSyncError({
                      id: this.generateId(),
                      opId: oversized.opId,
                      entity: oversized.entity,
                      rowId: oversized.rowId,
                      code: pushRes.errorBody?.error ?? "too_large",
                      message:
                        pushRes.errorBody?.message ??
                        "Operation exceeded server push size limit (HTTP 413).",
                      createdAt: this.now(),
                    });
                    if (this.isAborted(gen)) {
                      throw new SyncAbortedError();
                    }
                  });
                }
                batchDone = true;
                continue;
              }

              return this.handleClassification(
                classifyHttpFailure(pushRes),
                scheduleBackoffTimer,
              );
            }

            if (
              !isValidPushResponse(pushRes.data, batch.entries, this.selfUserId)
            ) {
              return this.enterBackoff(
                "Invalid push response payload from server",
                null,
                scheduleBackoffTimer,
              );
            }

            if (!this.pullFailedInStreak) {
              this.resetBackoffStreak();
            }
            this.retryAfterUntilMs = null;

            const outcome = await this.store.transaction(async (tx) => {
              if (this.isAborted(gen)) {
                throw new SyncAbortedError();
              }
              const res = await applyPushResponseInTx(
                tx,
                batch.entries,
                pushRes.data,
                {
                  selfUserId: this.selfUserId,
                  nowMs: this.now(),
                  generateId: this.generateId,
                },
              );
              if (this.isAborted(gen)) {
                throw new SyncAbortedError();
              }
              return res;
            });

            totalPushedOps += batch.entries.length;
            this.unreportedRejectedOps += outcome.rejectedCount;
            for (const notice of outcome.notices) {
              this.emit(notice);
            }
            batchDone = true;
          }
        }
      }

      // Step 2: Pull pages until hasMore is false.
      let pulledPages = 0;
      let pulledRows = 0;
      let pulledSets = 0;
      let prRecomputed = false;

      for (;;) {
        if (this.isAborted(gen)) {
          return this.abortResult();
        }
        const meta = await this.store.transaction((tx) => tx.getMetadata());
        if (this.isAborted(gen)) {
          return this.abortResult();
        }
        const wasNoCursor = meta.cursor === null;

        const pullRes = await this.transport.pull(
          { cursor: meta.cursor, limit: this.pullLimit },
          this.protocolVersion,
        );
        if (this.isAborted(gen)) {
          return this.abortResult();
        }

        if (!pullRes.ok) {
          this.pullFailedInStreak = true;
          return this.handleClassification(
            classifyHttpFailure(pullRes),
            scheduleBackoffTimer,
          );
        }

        const page = pullRes.data;
        if (!isValidPullResponse(page, this.selfUserId)) {
          // Spec: malformed response (e.g. missing/invalid owners) is a server bug; discard and treat like 500.
          this.pullFailedInStreak = true;
          return this.enterBackoff(
            "Invalid pull response payload from server",
            null,
            scheduleBackoffTimer,
          );
        }

        this.resetBackoffStreak();
        this.retryAfterUntilMs = null;

        const serverTimeMs = Date.parse(page.serverTime);
        const serverClockOffsetMs = Number.isNaN(serverTimeMs)
          ? meta.serverClockOffsetMs
          : serverTimeMs - this.now();

        const counts = await this.store.transaction(async (tx) => {
          if (this.isAborted(gen)) {
            throw new SyncAbortedError();
          }
          const pageCounts = await applyPullPageInTx(tx, page, {
            wasNoCursor,
            serverClockOffsetMs,
          });
          if (this.isAborted(gen)) {
            throw new SyncAbortedError();
          }
          return pageCounts;
        });

        pulledPages += 1;
        pulledRows += counts.rows;
        this.unreportedPulledRows += counts.rows;
        pulledSets += counts.sets;

        this.emit({
          type: "pull_progress",
          progress: {
            pagesApplied: pulledPages,
            rowsApplied: pulledRows,
            setsApplied: pulledSets,
            hasMore: page.hasMore,
          },
        });
        if (this.isAborted(gen)) {
          return this.abortResult();
        }

        if (!page.hasMore) {
          const didRecompute = await this.store.transaction(async (tx) => {
            if (this.isAborted(gen)) {
              throw new SyncAbortedError();
            }
            const latestMeta = await tx.getMetadata();
            if (!latestMeta.pendingPrRecompute) {
              return false;
            }
            await this.recomputePrs(tx);
            if (this.isAborted(gen)) {
              throw new SyncAbortedError();
            }
            await tx.setMetadata({ pendingPrRecompute: false });
            if (this.isAborted(gen)) {
              throw new SyncAbortedError();
            }
            return true;
          });

          if (didRecompute) {
            prRecomputed = true;
            this.emit({ type: "pr_recomputed" });
          }

          // If ops accumulated during pull or recompute (or were deferred during full resync),
          // mark dirty so the background loop pushes them on the next cycle.
          const pendingOutbox = await this.store.transaction((tx) =>
            tx.listOutbox(1),
          );
          if (pendingOutbox.length > 0) {
            this.dirty = true;
            if (this.started) {
              this.drainDirtyAutomatically = true;
            }
          }
          break;
        }
      }

      if (this.isAborted(gen)) {
        return this.abortResult();
      }

      this.status = "idle";
      this.emit({
        type: "cycle_succeeded",
        pushedOps: totalPushedOps,
        pulledPages,
        ...this.takeUnreported(),
      });

      return {
        status: "ok",
        pushedOps: totalPushedOps,
        pulledPages,
        pulledRows,
        prRecomputed,
      };
    } catch (error) {
      if (error instanceof SyncAbortedError || this.isAborted(gen)) {
        return this.abortResult();
      }
      const message =
        error instanceof Error ? error.message : "Unexpected sync error";
      return this.enterBackoff(message, null, scheduleBackoffTimer);
    }
  }
}
