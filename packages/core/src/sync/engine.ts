import {
  DEFAULT_PULL_LIMIT,
  HTTP_BACKOFF_BASE_MS,
  HTTP_BACKOFF_MAX_MS,
  MAX_PULL_LIMIT,
  MAX_PUSH_OPS,
  META_STALE_MS,
  MIN_SERVER_PROTOCOL_VERSION,
  PROTOCOL_VERSION,
  TARGET_PUSH_BYTES,
  VERSION_RAISE_RETRY_MS,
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
  DELETABLE_ENTITIES,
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

/** Why the last cycle failed, as far as this app can tell. */
export type SyncFailure =
  /** No answer: no network, a wrong address, a server that's off, or silence. */
  | { kind: "unreachable"; timedOut: boolean }
  /** Something else answered, like a Wi-Fi sign-in page. */
  | { kind: "not_lite" }
  /** The server answered with an error, or with something this app can't read. */
  | { kind: "server_error"; status: number | null }
  /**
   * This app failed, not the network or the server. With `storage`, the
   * database can't be written, so what someone logs may not be kept: no space
   * is left, or the file is damaged or locked away.
   */
  | { kind: "local"; storage: "full" | "broken" | null };

/** What SQLite's words for a failed write mean. The drivers wrap them in their own. */
export function storageFault(message: string): "full" | "broken" | null {
  if (/database or disk is full/i.test(message)) return "full";
  if (
    /disk I\/O error|disk image is malformed|readonly database|not a database|unable to open database/i.test(
      message,
    )
  )
    return "broken";
  return null;
}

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
      failure: SyncFailure;
    }
  | { type: "blocked"; block: SyncBlockState }
  /** The block is gone and sync runs again. */
  | { type: "unblocked" }
  /** The server took a batch of changes, and there may be more. */
  | { type: "push_progress" }
  | { type: "pull_progress"; progress: SyncPullProgress }
  | { type: "pr_recomputed" }
  /** `repairRows` changed local rows. */
  | { type: "rows_repaired" }
  | WorkoutDeletedNotice
  | CommentNotPostedNotice;

export type SyncEngineStatus = "idle" | "syncing" | "backoff" | "blocked";

export interface SyncEngineState {
  status: SyncEngineStatus;
  attempt: number;
  nextRetryAtMs: number | null;
  retryAfterUntilMs: number | null;
  block: SyncBlockState | null;
  /** Kept through the retries, until a cycle succeeds or sync is blocked. */
  failure: SyncFailure | null;
  lastMeta: MetaResponse | null;
  lastMetaCheckAtMs: number | null;
  /** The version spoken with this server. Null until the first meta check. */
  negotiatedVersion: number | null;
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
  /** The newest version this app speaks. Defaults to PROTOCOL_VERSION. */
  protocolVersion?: number;
  /** The oldest server to sync with. Defaults to MIN_SERVER_PROTOCOL_VERSION. */
  minServerProtocolVersion?: number;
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
  /**
   * One-time repairs of the user's own rows. Called in a transaction each time
   * a pull finishes, after `recomputePrs`, so it must keep its own "done" flag.
   * Returns whether it changed a row. If it throws, its changes roll back, the
   * sync goes on, and the next one calls it again.
   */
  repairRows?: (tx: SyncStoreTx) => Promise<boolean>;
  onEvent?: (event: SyncEngineEvent) => void;
}

/** Counts for one cycle. A restart keeps them, since its work is committed. */
interface CycleTotals {
  pushedOps: number;
  pulledPages: number;
  pulledRows: number;
  pulledSets: number;
  prRecomputed: boolean;
}

type CycleRestart = {
  status: "restart";
  /** Whether the meta check that follows may raise the version. */
  mayRaiseVersion: boolean;
};

class SyncAbortedError extends Error {
  constructor() {
    super("Sync cycle aborted");
  }
}

type FailureClassification =
  | {
      kind: "retry";
      retryAfterMs: number | null;
      reason: string;
      failure: SyncFailure;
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
      failure: { kind: "unreachable", timedOut: result.timeout !== undefined },
    };
  }

  const { status, errorBody, retryAfterMs } = result;
  const failure: SyncFailure = result.notJson
    ? { kind: "not_lite" }
    : { kind: "server_error", status };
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
      failure,
    };
  }
  if (status === 500 || status === 502 || status === 503 || status === 504) {
    return {
      kind: "retry",
      retryAfterMs,
      reason: errorBody?.message ?? `HTTP ${status}`,
      failure,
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
    failure,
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
    // Older servers leave this one out.
    (page.exerciseNotes !== undefined && !Array.isArray(page.exerciseNotes)) ||
    (page.exerciseSettings !== undefined &&
      !Array.isArray(page.exerciseSettings)) ||
    (page.inboxMarks !== undefined && !Array.isArray(page.inboxMarks)) ||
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
  private readonly minServerProtocolVersion: number;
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
  private readonly repairRows:
    | ((tx: SyncStoreTx) => Promise<boolean>)
    | undefined;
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
  /** Retries that live signals pulled forward in this failure streak. */
  private liveBypassCount = 0;
  /** When the last of those retries started. */
  private lastLiveBypassAtMs = 0;
  /** A live hello moved the pending retry timer; it counts once it fires. */
  private retryTimerPulledForward = false;
  /** True once a pull fails in the current streak; sticky so pushes cannot reset it. */
  private pullFailedInStreak = false;
  /** Good-news signals that arrived while a cycle was already running. */
  private pendingImmediateBypass = false;
  private pendingHelloSignal = false;
  private pendingReachableSignal = false;
  private block: SyncBlockState | null = null;
  private failure: SyncFailure | null = null;
  private lastMeta: MetaResponse | null = null;
  private lastMetaCheckAtMs: number | null = null;
  /** min(this app, the server). Null until the first meta check. */
  private negotiated: number | null = null;
  /** The server version last seen in a meta response or a live `hello`. */
  private seenServerVersion: number | null = null;
  // Meta is stale while these differ. A counter, not a flag, so a mark made
  // during a meta request survives that request.
  private metaStaleMarks = 0;
  private metaCleanMarks = 0;
  private metaRequestsInFlight = 0;
  /** `hello.v` from during a meta request, compared once that settles. */
  private helloVersionDuringMeta: number | null = null;
  private lastRaiseAtMs: number | null = null;
  private blockRecheckActive = false;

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
    this.minServerProtocolVersion = Math.min(
      this.protocolVersion,
      options.minServerProtocolVersion ?? MIN_SERVER_PROTOCOL_VERSION,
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
    this.repairRows = options.repairRows;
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
      failure: this.failure,
      lastMeta: this.lastMeta,
      lastMetaCheckAtMs: this.lastMetaCheckAtMs,
      negotiatedVersion: this.negotiated,
    };
  }

  /**
   * The version for the next /v1/live connect. Before the first meta check
   * it's the one last spoken with this server, or the lowest this app accepts
   * if there is none, so the socket opens without waiting for meta.
   */
  async getLiveProtocolVersion(): Promise<number> {
    if (this.negotiated === null) {
      const { lastProtocolVersion } = await this.store.transaction((tx) =>
        tx.getMetadata(),
      );
      return (
        this.negotiated ??
        Math.min(
          this.protocolVersion,
          Math.max(this.minServerProtocolVersion, lastProtocolVersion ?? 0),
        )
      );
    }
    return this.negotiated;
  }

  /**
   * Call with `v` from a live `hello`, before the nudge it causes. A version
   * that differs from the last one seen, or is above the one in use, makes the
   * next cycle re-check meta. The second case is a finished rolling deploy:
   * meta named the new version while push still refused it.
   */
  noteServerVersion(version: number): void {
    if (this.metaRequestsInFlight > 0) {
      this.helloVersionDuringMeta = version;
      return;
    }
    if (
      version !== this.seenServerVersion ||
      (this.negotiated !== null &&
        Math.min(version, this.protocolVersion) > this.negotiated)
    ) {
      this.seenServerVersion = version;
      this.metaStaleMarks += 1;
    }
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
      this.unblock();
    }
    this.stopped = false;
    this.started = true;
    this.trigger("online");
  }

  /**
   * Handles close codes from GET /v1/live. 4401 and 4426 block. 4400 only
   * re-checks meta, because the server may still be one this app can sync with.
   */
  handleLiveCloseCode(code: number): void {
    if (code === WS_CLOSE_UNAUTHORIZED) {
      this.enterBlocked({ kind: "unauthorized" });
    } else if (code === WS_CLOSE_PROTOCOL_TOO_OLD) {
      this.enterBlocked({ kind: "protocol_too_old" });
    } else if (code === WS_CLOSE_PROTOCOL_TOO_NEW) {
      void this.recheckMetaInCycle();
    }
  }

  /**
   * Handles /v1/live refusing the version it was sent (4400 or 4426). Returns
   * a promise that settles once a cycle has re-checked meta, after which the
   * socket may reconnect. Returns null if the refusal is final: the server
   * wants a newer version than this app has.
   */
  handleLiveVersionRefused(
    code: number,
    sentVersion: number,
  ): Promise<void> | null {
    if (
      code === WS_CLOSE_PROTOCOL_TOO_OLD &&
      sentVersion >= this.protocolVersion
    ) {
      return null;
    }
    return this.recheckMetaInCycle();
  }

  private recheckMetaInCycle(): Promise<void> {
    this.metaStaleMarks += 1;
    return this.requestCycle("live_hello");
  }

  private unblock(): void {
    this.block = null;
    this.status = "idle";
    this.resetBackoffStreak();
    this.retryAfterUntilMs = null;
    this.sessionGeneration += 1;
    this.emit({ type: "unblocked" });
  }

  /** Looks at meta again during a protocol block, and unblocks if it's fine. */
  private async recheckProtocolBlock(): Promise<void> {
    const block = this.block;
    if (
      this.blockRecheckActive ||
      (block?.kind !== "protocol_too_old" && block?.kind !== "protocol_too_new")
    ) {
      return;
    }
    this.blockRecheckActive = true;
    try {
      const result = await this.checkMeta();
      if (this.stopped || this.block !== block) {
        return;
      }
      if (!result.ok) {
        const next = result.classification;
        if (next.kind === "blocked" && next.block.kind !== block.kind) {
          this.enterBlocked(next.block);
        }
        return;
      }
      this.unblock();
      this.trigger("foreground");
    } catch {
      // The block stays. The next foreground tries again.
    } finally {
      this.blockRecheckActive = false;
    }
  }

  /**
   * Marks the sync loop dirty. Starts immediately if idle, or bypasses client jitter
   * (while still honoring any server-mandated Retry-After floor) for
   * launch / foreground / online / manual_refresh triggers.
   * live_hello bypasses too, with growing gaps between bypasses in one failure
   * streak (see takeHelloBypass()); live_changed bypasses once per failure
   * streak after a network error only (see noteServerReachable()).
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
   * happens at most once per failure streak, and not after a hello cut it short.
   * A link where the socket works and HTTP doesn't then costs one extra attempt,
   * not one per keepalive. A backoff after an HTTP error stands: the server
   * answered then too, so hearing from it again proves nothing.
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

  /**
   * A hello means a socket just connected, so it may pull the retry forward.
   * Returns true if the retry should run now. Otherwise the timer is moved to
   * the earliest time allowed, or left alone if it's due by then anyway.
   *
   * The first bypass in a failure streak has no gap to wait for. After that,
   * retries that live signals pulled forward start at least 2 s, 4 s, 8 s...
   * apart, up to the backoff cap. A last hello from a server that is going down
   * can use the first bypass, so the hello after the restart must still count.
   * The gap is what keeps a server that says hello and then fails every request
   * from being hammered.
   */
  private takeHelloBypass(): boolean {
    const nowMs = this.now();
    const delayMs = Math.max(
      this.getRemainingRetryAfterMs(),
      this.getLiveBypassGapMs(nowMs),
    );
    if (delayMs > 0 && !this.retryExtendsPast(delayMs)) {
      return false;
    }
    if (delayMs > 0) {
      this.scheduleRetryTimer(delayMs);
      this.retryTimerPulledForward = true;
      return false;
    }
    this.countLiveBypass();
    return true;
  }

  private countLiveBypass(): void {
    this.liveBypassCount += 1;
    this.lastLiveBypassAtMs = this.now();
  }

  private getLiveBypassGapMs(nowMs: number): number {
    if (this.liveBypassCount === 0) {
      return 0;
    }
    const gapMs = Math.min(
      this.backoffMaxMs,
      this.backoffBaseMs * 2 ** this.liveBypassCount,
    );
    // Never more than one gap, even if the device clock was set back.
    return Math.min(gapMs, this.lastLiveBypassAtMs + gapMs - nowMs);
  }

  private takeReachableBypass(): boolean {
    if (!this.backoffAfterNetworkError || this.liveBypassCount > 0) {
      return false;
    }
    this.countLiveBypass();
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
    this.liveBypassCount = 0;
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
    if (
      !this.stopped &&
      reason === "manual_refresh" &&
      this.block?.kind === "client_error"
    ) {
      // The app may ask the same thing again only because a person wants it to.
      this.unblock();
    }
    if (this.stopped || this.block !== null) {
      if (!this.stopped && isImmediateBypassTrigger(reason)) {
        void this.recheckProtocolBlock();
      }
      waiter?.();
      return;
    }
    if (
      reason === "foreground" &&
      this.negotiated !== null &&
      this.negotiated < this.protocolVersion
    ) {
      // The server may have been updated while the app was away.
      this.metaStaleMarks += 1;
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
      // on immediate triggers, and as far as takeHelloBypass() allows on
      // live_hello.
      if (isImmediateBypassTrigger(reason) || this.retryTimer === null) {
        // A retry a hello already moved to the floor still counts as its bypass.
        const pulledForward =
          this.retryTimerPulledForward &&
          !this.retryExtendsPast(remainingFloor);
        this.scheduleRetryTimer(remainingFloor);
        this.retryTimerPulledForward = pulledForward;
      } else if (reason === "live_hello" && this.takeHelloBypass()) {
        // The floor ran out since it was read above.
        this.scheduleRetryTimer(0);
      }
      this.releaseWaiters();
      return;
    }

    if (this.retryTimer !== null) {
      // A live `hello` cuts backoff short, now or as soon as takeHelloBypass()
      // allows; `changed` does so once per failure streak and only after a
      // network error, like noteServerReachable().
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
   * Checks GET /v1/meta and settles the version to speak: the lower of this
   * app's and the server's. Fails with a block when the server is older than
   * this app accepts, or wants a newer app.
   */
  async checkMeta(
    options: { mayRaiseVersion?: boolean } = {},
  ): Promise<
    | { ok: true; meta: MetaResponse }
    | { ok: false; classification: FailureClassification }
  > {
    const marks = this.metaStaleMarks;
    let meta: MetaResponse | null = null;
    this.metaRequestsInFlight += 1;
    try {
      const res = await this.transport.getMeta();
      if (!res.ok) {
        return { ok: false, classification: classifyHttpFailure(res) };
      }
      if (
        !res.data ||
        typeof res.data !== "object" ||
        typeof res.data.protocolVersion !== "number" ||
        typeof res.data.minProtocolVersion !== "number"
      ) {
        return {
          ok: false,
          classification: {
            kind: "retry",
            retryAfterMs: null,
            reason: "Invalid /v1/meta response",
            failure: { kind: "not_lite" },
          },
        };
      }
      meta = res.data;
      this.lastMeta = meta;
      this.seenServerVersion = meta.protocolVersion;
    } finally {
      this.metaRequestsInFlight -= 1;
      const hello = this.helloVersionDuringMeta;
      if (this.metaRequestsInFlight === 0 && hello !== null) {
        this.helloVersionDuringMeta = null;
        this.noteServerVersion(hello);
      }
    }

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

    if (meta.protocolVersion < this.minServerProtocolVersion) {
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

    const settled = this.adoptServerVersion(
      meta,
      options.mayRaiseVersion ?? true,
    );
    // A raise put off for later keeps meta stale, so a later cycle retries it.
    this.metaCleanMarks = settled ? marks : marks - 1;
    this.lastMetaCheckAtMs = this.now();
    return { ok: true, meta };
  }

  /** Returns false when it put off a raise that a later cycle should retry. */
  private adoptServerVersion(meta: MetaResponse, mayRaise: boolean): boolean {
    const next = Math.min(this.protocolVersion, meta.protocolVersion);
    if (this.negotiated === null || next <= this.negotiated) {
      this.negotiated = next;
      return true;
    }
    // Each raise costs a full pull. During a rolling deploy, meta can name a
    // version that push then refuses, over and over, so raises are spaced out.
    // Below the server's minimum there's nothing to lose, since it refuses
    // every request.
    const nowMs = this.now();
    if (
      this.negotiated >= meta.minProtocolVersion &&
      (!mayRaise ||
        (this.lastRaiseAtMs !== null &&
          nowMs - this.lastRaiseAtMs < VERSION_RAISE_RETRY_MS))
    ) {
      return false;
    }
    this.negotiated = next;
    this.lastRaiseAtMs = nowMs;
    return true;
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

  private retryExtendsPast(delayMs: number): boolean {
    return (
      this.nextRetryAtMs !== null && this.nextRetryAtMs > this.now() + delayMs
    );
  }

  private shouldFollowUpAfterBackoff(): boolean {
    const floor = this.getRemainingRetryAfterMs();
    if (floor > 0) {
      if (this.pendingImmediateBypass) {
        this.scheduleRetryTimer(floor);
      } else if (this.pendingHelloSignal && this.takeHelloBypass()) {
        // The floor ran out since it was read above.
        this.scheduleRetryTimer(0);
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
    this.retryTimerPulledForward = false;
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
      const pulledForward = this.retryTimerPulledForward;
      this.retryTimerPulledForward = false;
      if (!this.isAborted(gen)) {
        if (pulledForward) {
          this.countLiveBypass();
        }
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
    this.failure = null;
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
    failure: SyncFailure,
  ): SyncCycleResult {
    const nowMs = this.now();
    this.failure = failure;
    this.backoffAfterNetworkError = failure.kind === "unreachable";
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
      failure,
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
      classification.failure,
    );
  }

  /**
   * Handles a failed push or pull. A refused version asks for a restart, once
   * per cycle: the outbox must be listed again for the new version, or an op
   * the server doesn't know would be rejected and lost.
   */
  private handleRequestFailure(
    result: Exclude<HttpResult<unknown>, { ok: true }>,
    sentVersion: number,
    mayRestart: boolean,
    scheduleTimer: boolean,
  ): SyncCycleResult | CycleRestart {
    const classification = classifyHttpFailure(result);
    if (classification.kind !== "blocked") {
      return this.handleClassification(classification, scheduleTimer);
    }
    const { block } = classification;
    const tooNew = block.kind === "protocol_too_new";
    const tooOld =
      block.kind === "protocol_too_old" && sentVersion < this.protocolVersion;
    if (!tooNew && !tooOld) {
      return this.enterBlocked(block);
    }
    if (tooNew) {
      const serverVersion = block.serverProtocolVersion;
      if (
        serverVersion !== undefined &&
        serverVersion < this.minServerProtocolVersion
      ) {
        return this.enterBlocked(block);
      }
      // Lower it before the re-check, which may fail.
      if (serverVersion !== undefined && serverVersion < sentVersion) {
        this.negotiated = serverVersion;
      }
    }
    this.metaStaleMarks += 1;
    if (mayRestart) {
      return { status: "restart", mayRaiseVersion: tooOld };
    }
    return this.enterBackoff(
      `Server refused protocol version ${sentVersion}`,
      null,
      scheduleTimer,
      {
        kind: "server_error",
        status: result.kind === "http" ? result.status : null,
      },
    );
  }

  /** Records the version about to be spoken. Going up needs a full pull. */
  private async ensureProtocolVersionMigrated(
    gen: number,
    version: number,
  ): Promise<void> {
    await this.store.transaction(async (tx) => {
      if (this.isAborted(gen)) {
        throw new SyncAbortedError();
      }
      const meta = await tx.getMetadata();
      if (meta.lastProtocolVersion === version) {
        return;
      }
      if (
        meta.lastProtocolVersion !== null &&
        version < meta.lastProtocolVersion
      ) {
        // An older server has no fields this app hasn't seen.
        await tx.setMetadata({ lastProtocolVersion: version });
        return;
      }
      // Spec: when the version goes up, discard the cursor for a full pull.
      // If a cursor existed, disable Hevy import (`firstSyncDone: false`) and mark PR recompute
      // until the full pull finishes.
      if (meta.cursor !== null) {
        await tx.setMetadata({
          cursor: null,
          lastProtocolVersion: version,
          firstSyncDone: false,
          pendingPrRecompute: true,
        });
      } else {
        await tx.setMetadata({
          lastProtocolVersion: version,
        });
      }
      if (this.isAborted(gen)) {
        throw new SyncAbortedError();
      }
    });
  }

  /** Runs `repairRows` in its own transaction. Returns whether it changed a row. */
  private async runRepairs(gen: number): Promise<boolean> {
    const repairRows = this.repairRows;
    if (!repairRows) return false;
    try {
      return await this.store.transaction(async (tx) => {
        if (this.isAborted(gen)) throw new SyncAbortedError();
        const changed = await repairRows(tx);
        if (this.isAborted(gen)) throw new SyncAbortedError();
        return changed;
      });
    } catch {
      // Syncing matters more than a repair, which runs again after the next pull.
      return false;
    }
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
    const totals: CycleTotals = {
      pushedOps: 0,
      pulledPages: 0,
      pulledRows: 0,
      pulledSets: 0,
      prRecomputed: false,
    };
    this.status = "syncing";
    this.emit({ type: "cycle_started" });
    const first = await this.runCycleSteps(scheduleBackoffTimer, totals, null);
    if (first.status !== "restart") {
      return first;
    }
    const second = await this.runCycleSteps(
      scheduleBackoffTimer,
      totals,
      first,
    );
    if (second.status === "restart") {
      throw new Error("A cycle restarts at most once");
    }
    return second;
  }

  private async runCycleSteps(
    scheduleBackoffTimer: boolean,
    totals: CycleTotals,
    restart: CycleRestart | null,
  ): Promise<SyncCycleResult | CycleRestart> {
    const gen = this.sessionGeneration;

    try {
      if (this.isAborted(gen)) {
        return this.abortResult();
      }

      // Step 0: Check /v1/meta at launch, whenever older than 1 hour, and when
      // something hinted that the server's version changed.
      const needsMetaCheck =
        this.lastMetaCheckAtMs === null ||
        this.metaStaleMarks !== this.metaCleanMarks ||
        this.now() - this.lastMetaCheckAtMs > this.metaStaleMs;

      if (needsMetaCheck) {
        const metaResult = await this.checkMeta({
          mayRaiseVersion: restart?.mayRaiseVersion ?? true,
        });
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

      // Everything below speaks this one version, even if a re-check outside the
      // cycle changes it meanwhile.
      const version = this.negotiated ?? this.protocolVersion;

      // Discard the cursor atomically if the version went up since last sync.
      await this.ensureProtocolVersionMigrated(gen, version);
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
      if (!skipPushDuringFullResync) {
        for (;;) {
          if (this.isAborted(gen)) {
            return this.abortResult();
          }
          const outboxHead = await this.store.transaction((tx) =>
            tx.listSendableOutbox(version, this.maxPushOps),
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
          if (batch.entries.some((op) => (op.minProtocol ?? 1) > version)) {
            // The server would reject it, and the change would be lost.
            throw new Error(`Batch holds an op newer than protocol ${version}`);
          }

          let batchDone = false;
          while (!batchDone) {
            if (this.isAborted(gen)) {
              return this.abortResult();
            }
            const pushRes = await this.transport.push(
              { ops: batch.ops },
              version,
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
                  this.unreportedRejectedOps += 1;
                }
                batchDone = true;
                continue;
              }

              return this.handleRequestFailure(
                pushRes,
                version,
                restart === null,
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
                { kind: "server_error", status: pushRes.status },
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
                  protocolVersion: version,
                },
              );
              if (this.isAborted(gen)) {
                throw new SyncAbortedError();
              }
              return res;
            });

            totals.pushedOps += batch.entries.length;
            this.unreportedRejectedOps += outcome.rejectedCount;
            for (const notice of outcome.notices) {
              this.emit(notice);
            }
            this.emit({ type: "push_progress" });
            if (this.isAborted(gen)) {
              return this.abortResult();
            }
            batchDone = true;
          }
        }
      }

      // Step 2: Pull pages until hasMore is false.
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
          version,
        );
        if (this.isAborted(gen)) {
          return this.abortResult();
        }

        if (!pullRes.ok) {
          this.pullFailedInStreak = true;
          return this.handleRequestFailure(
            pullRes,
            version,
            restart === null,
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
            { kind: "server_error", status: pullRes.status },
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
            protocolVersion: version,
            nowMs: this.now(),
            generateId: this.generateId,
          });
          if (this.isAborted(gen)) {
            throw new SyncAbortedError();
          }
          return pageCounts;
        });

        totals.pulledPages += 1;
        totals.pulledRows += counts.rows;
        this.unreportedPulledRows += counts.rows;
        totals.pulledSets += counts.sets;

        this.emit({
          type: "pull_progress",
          progress: {
            pagesApplied: totals.pulledPages,
            rowsApplied: totals.pulledRows,
            setsApplied: totals.pulledSets,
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
            totals.prRecomputed = true;
            this.emit({ type: "pr_recomputed" });
          }
          if (await this.runRepairs(gen)) this.emit({ type: "rows_repaired" });
          if (this.isAborted(gen)) {
            return this.abortResult();
          }

          // If ops accumulated during pull or recompute (or were deferred during full resync),
          // mark dirty so the background loop pushes them on the next cycle.
          const pendingOutbox = await this.store.transaction((tx) =>
            tx.listSendableOutbox(version, 1),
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
      this.failure = null;
      this.emit({
        type: "cycle_succeeded",
        pushedOps: totals.pushedOps,
        pulledPages: totals.pulledPages,
        ...this.takeUnreported(),
      });

      return {
        status: "ok",
        pushedOps: totals.pushedOps,
        pulledPages: totals.pulledPages,
        pulledRows: totals.pulledRows,
        prRecomputed: totals.prRecomputed,
      };
    } catch (error) {
      if (error instanceof SyncAbortedError || this.isAborted(gen)) {
        return this.abortResult();
      }
      const message =
        error instanceof Error ? error.message : "Unexpected sync error";
      return this.enterBackoff(message, null, scheduleBackoffTimer, {
        kind: "local",
        storage: storageFault(message),
      });
    }
  }
}
