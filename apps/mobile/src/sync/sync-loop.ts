import {
  createFetchSyncTransport,
  createLocalWriter,
  type FetchLike,
  LiveClient,
  type LiveSocketFactory,
  recomputeAllPrs,
  repairFinishTimes,
  type SyncBlockState,
  SyncEngine,
  type SyncEngineEvent,
  type SyncStore,
  type SyncTriggerReason,
  type Uuid,
} from "@lite/core";
import type { Session } from "@/account/client";
import {
  type Connection,
  type ConnectionCounts,
  trackConnection,
} from "./connection";
import { type LiveData, trackLiveData } from "./live-data";
import type { Network } from "./network";

/**
 * Whether a cycle changed local rows: a pull brought some, the server
 * rejected a push and its row reverted, a first-sync PR recompute updated
 * local `prKinds` (even on a 0-row recovery page), or a repair changed some.
 * Push-only cycles, one per logged set, change nothing on screen, so readers
 * skip them.
 */
export const cycleChangedRows = (e: SyncEngineEvent) =>
  e.type === "pr_recomputed" ||
  e.type === "rows_repaired" ||
  (e.type === "cycle_succeeded" && (e.pulledRows > 0 || e.rejectedOps > 0));

/**
 * The banner for a block that needs an update on one side
 * (docs/sync-protocol.md, "Protocol version"). Logging keeps working and the
 * outbox waits. Null for the other blocks.
 */
export function updateBanner(block: SyncBlockState): string | null {
  if (block.kind === "protocol_too_old") return "Update lite to keep syncing.";
  if (block.kind === "protocol_too_new")
    return "Your lite server is older than this app. Ask whoever runs it to update.";
  return null;
}

export interface SyncLoop {
  engine: SyncEngine;
  /** Whether friends' rows are current, for "Training now". */
  liveData: LiveData;
  /** What to tell the person about sync, if anything. */
  connection: Connection;
  /** Call after refused changes were dismissed, so `connection` counts them again. */
  recount(): void;
  /** Marks the loop dirty (docs/sync/push-pull.md, "The sync loop"). */
  trigger(reason: SyncTriggerReason): void;
  /**
   * /v1/live stays open only in the foreground. Coming back also runs a cycle.
   * Background sync during a workout (spec-review finding 2) waits on dixit's spec change.
   */
  setForeground(active: boolean): void;
  stop(): void;
}

/** "https://lite.example.com:8080" is "lite.example.com". A regex, because React Native's URL lacks most getters. */
const hostOf = (serverUrl: string) =>
  /^\w+:\/\/(?:\[([^\]]+)\]|([^:/]+))/
    .exec(serverUrl)
    ?.slice(1)
    .find(Boolean) ?? serverUrl;

/** Starts push-then-pull for a signed-in session and opens /v1/live. Call stop() on sign-out. */
export function startSync(options: {
  session: Session;
  store: SyncStore;
  createSocket: LiveSocketFactory;
  /** The app's id generator. Core's default needs crypto.getRandomValues, which React Native lacks. */
  generateId: () => Uuid;
  /** The server refused a comment of yours and core dropped it. The text is only here. */
  onCommentNotPosted: (comment: { workoutId: Uuid; text: string }) => void;
  /** Without it the app never says it's offline or that the address is wrong. */
  network?: Network;
  /** How many changes wait, and how many the server refused. */
  readCounts?: () => Promise<ConnectionCounts>;
  fetch?: FetchLike;
}): SyncLoop {
  const { session, store } = options;
  const writer = createLocalWriter({
    ownerId: session.user.id,
    generateId: options.generateId,
  });
  const getToken = () => session.token;
  const engine = new SyncEngine({
    store,
    transport: createFetchSyncTransport({
      baseUrl: session.serverUrl,
      getToken,
      // React Native's fetch resolves only once the whole body is in, so with
      // streaming on, the response-start timer would also cap a slow pull's
      // download and keep timing it out.
      streaming: false,
      ...(options.fetch && { fetch: options.fetch }),
    }),
    selfUserId: session.user.id,
    generateId: options.generateId,
    recomputePrs: async (tx) => {
      await recomputeAllPrs(tx, writer, session.user.id);
    },
    repairRows: (tx) => repairFinishTimes(tx, writer, session.user.id),
  });
  const tracker = trackLiveData();
  const host = hostOf(session.serverUrl);
  const connection = trackConnection({
    // A sync that runs finds out too, and a failed one has its next try. Sockets
    // that keep dropping mustn't pull that forward.
    probe: () => {
      if (engine.getState().status === "idle") engine.trigger("online");
    },
    lookUp: () => options.network?.lookUp(host) ?? Promise.resolve(null),
  });
  const live = new LiveClient({
    baseUrl: session.serverUrl,
    getToken,
    createSocket: options.createSocket,
    getProtocolVersion: () => engine.getLiveProtocolVersion(),
    onHelloVersion: (v) => engine.noteServerVersion(v),
    onVersionRefused: (code, sent) =>
      engine.handleLiveVersionRefused(code, sent),
    onNudge: (e) => {
      connection.onAlive();
      return engine.requestCycle(e.reason);
    },
    // A ping proves the server is up, so a retry waiting out an offline backoff runs now.
    onAlive: () => {
      engine.noteServerReachable();
      connection.onAlive();
    },
    onStatusChange: (status) => {
      tracker.onSocketStatus(status);
      connection.onSocketStatus(status);
    },
    onTerminalClose: (_reason, code) => engine.handleLiveCloseCode(code),
  });
  let stopped = false;
  let foreground = true;
  let counting = 0;
  const count = () => {
    const mine = ++counting;
    options.readCounts?.().then(
      (counts) => {
        if (!stopped && mine === counting) connection.onCounts(counts);
      },
      // The next cycle reads them again.
      () => {},
    );
  };
  // First to subscribe, so a screen that reads after a cycle already sees the new state.
  const unsubscribe = engine.subscribe((e) => {
    tracker.onSyncEvent(e);
    connection.onSyncEvent(e);
    if (
      e.type === "push_progress" ||
      e.type === "cycle_succeeded" ||
      e.type === "cycle_backoff" ||
      e.type === "blocked"
    )
      count();
    // A successful cycle proves the server is up, so a socket waiting out its reconnect backoff retries now.
    if (e.type === "cycle_succeeded") live.noteServerReachable();
    // Nothing can act on a nudge while sync is blocked.
    if (e.type === "blocked") live.disconnect();
    if (e.type === "unblocked" && foreground && !stopped) live.connect();
    if (e.type === "commentNotPosted") options.onCommentNotPosted(e);
  });
  // The phone's word only starts a sync. It never holds one back: a server at
  // home can answer on a network that Android calls useless. Moving from one
  // network to another, like a VPN coming on, says true again. The request
  // that runs then may hang on the old one, and the engine tries again after it.
  let watching = false;
  const unwatch = options.network?.watch((has) => {
    connection.onNetwork(has);
    if (has && foreground && watching) engine.trigger("online");
  });
  watching = true;
  connection.start();
  count();
  engine.start();
  live.connect();
  return {
    engine,
    liveData: tracker.data,
    connection: connection.connection,
    recount: count,
    trigger(reason) {
      if (reason === "local_write") count();
      return engine.trigger(reason);
    },
    setForeground(active) {
      if (stopped) return;
      foreground = active;
      connection.setForeground(active);
      if (!active) return live.disconnect();
      tracker.recheck();
      if (engine.getState().block === null) live.connect();
      engine.trigger("foreground");
    },
    stop() {
      stopped = true;
      unsubscribe();
      unwatch?.();
      connection.stop();
      live.disconnect();
      tracker.stop();
      engine.stop();
    },
  };
}
