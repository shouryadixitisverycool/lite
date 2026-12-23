import {
  CLIENT_CONNECT_TIMEOUT_MS,
  LIVE_BACKOFF_BASE_MS,
  LIVE_BACKOFF_MAX_MS,
  LIVE_DEBOUNCE_MS,
  LIVE_HEARTBEAT_TIMEOUT_MS,
  PROTOCOL_HEADER,
  PROTOCOL_VERSION,
  WS_CLOSE_PROTOCOL_TOO_NEW,
  WS_CLOSE_PROTOCOL_TOO_OLD,
  WS_CLOSE_UNAUTHORIZED,
} from "../protocol/constants.ts";
import type { LiveMessage, Uuid } from "../protocol/types.ts";
import { computeBackoffDelayMs } from "./backoff.ts";
import {
  createDefaultScheduler,
  type SyncScheduler,
  type TimerHandle,
} from "./engine.ts";

export interface LiveSocket {
  onopen: (() => void) | null;
  onmessage: ((event: { data: string }) => void) | null;
  onclose: ((event: { code: number; reason?: string }) => void) | null;
  onerror: ((event: unknown) => void) | null;
  /**
   * Optional hook for transports that expose WebSocket ping/pong frames to JS.
   */
  onping?: (() => void) | null;
  close(code?: number, reason?: string): void;
}

export interface LiveSocketConnectRequest {
  url: string;
  headers: Record<string, string>;
}

export type LiveSocketFactory = (
  request: LiveSocketConnectRequest,
) => LiveSocket;

export type LiveNudgeEvent =
  | { reason: "live_hello"; owners: Uuid[] }
  | { reason: "live_changed"; owners: Uuid[] };

export type LiveTerminalReason =
  "unauthorized" | "protocol_too_old" | "protocol_too_new";

export type LiveClientStatus =
  | "disconnected"
  | "connecting"
  | "connected"
  | "reconnecting"
  | "stopped_terminal";

export interface LiveClientOptions {
  /** Base HTTP(S) or WS(S) server URL (e.g. "https://lite.example.com"). */
  baseUrl: string;
  getToken: () => string | null | Promise<string | null>;
  createSocket: LiveSocketFactory;
  /** Sent when `getProtocolVersion` is absent. Defaults to PROTOCOL_VERSION. */
  protocolVersion?: number;
  /** Read on each connect. Wire it to `SyncEngine.getLiveProtocolVersion()`. */
  getProtocolVersion?: () => number | Promise<number>;
  connectTimeoutMs?: number;
  heartbeatTimeoutMs?: number;
  backoffBaseMs?: number;
  backoffMaxMs?: number;
  /**
   * Quiet window after a nudge's cycle ends. Messages that arrive while the
   * cycle runs, or within this window after it, collapse into one follow-up
   * nudge at the end of the window. Defaults to LIVE_DEBOUNCE_MS.
   */
  debounceMs?: number;
  random?: () => number;
  scheduler?: SyncScheduler;
  /**
   * Called on the leading edge of `hello`/`changed`. Return the promise from
   * `SyncEngine.requestCycle()` so the client knows when the cycle has ended.
   * Any other return value makes the window start when the nudge is sent.
   * The promise must settle (resolve or reject). Until it does, later
   * messages are held, so one that never settles stops live nudges until
   * disconnect().
   */
  onNudge: (event: LiveNudgeEvent) => unknown;
  /**
   * Called for live traffic that doesn't nudge: `ping` messages, unknown
   * types, and ping frames where the platform exposes them. It proves the
   * server is reachable. Wire it to `SyncEngine.noteServerReachable()`.
   */
  onAlive?: () => void;
  /**
   * Called with `v` from each `hello`, before its nudge. Wire it to
   * `SyncEngine.noteServerVersion()`.
   */
  onHelloVersion?: (version: number) => void;
  /**
   * Called when the server refuses the version sent (4400 or 4426). Return a
   * promise to reconnect, with backoff, once it settles. Return null to stop.
   * Without this callback both codes stop the client. Wire it to
   * `SyncEngine.handleLiveVersionRefused()`.
   */
  onVersionRefused?: (
    code: number,
    sentVersion: number,
  ) => Promise<unknown> | null;
  onTerminalClose?: (reason: LiveTerminalReason, code: number) => void;
  onStatusChange?: (status: LiveClientStatus) => void;
}

export function buildLiveWebSocketUrl(baseUrl: string): string {
  const trimmed = baseUrl.replace(/\/+$/, "");
  if (trimmed.startsWith("https://")) {
    return `wss://${trimmed.slice("https://".length)}/v1/live`;
  }
  if (trimmed.startsWith("http://")) {
    return `ws://${trimmed.slice("http://".length)}/v1/live`;
  }
  return `${trimmed}/v1/live`;
}

function parseLiveMessage(raw: string): LiveMessage | null {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      typeof (parsed as { t?: unknown }).t !== "string"
    ) {
      return null;
    }
    return parsed as LiveMessage;
  } catch {
    return null;
  }
}

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return (
    (typeof value === "object" || typeof value === "function") &&
    value !== null &&
    typeof (value as { then?: unknown }).then === "function"
  );
}

function terminalReasonForCloseCode(code: number): LiveTerminalReason | null {
  if (code === WS_CLOSE_UNAUTHORIZED) return "unauthorized";
  if (code === WS_CLOSE_PROTOCOL_TOO_OLD) return "protocol_too_old";
  if (code === WS_CLOSE_PROTOCOL_TOO_NEW) return "protocol_too_new";
  return null;
}

/**
 * State machine for the GET /v1/live nudge WebSocket.
 * Nudges on the leading edge of `hello` and `changed`, folds messages that arrive
 * during the nudge's cycle or the short window after it into one follow-up, enforces
 * the 50s silence timeout, and reconnects with jittered backoff up to 60s. It
 * stops on 4401, and on 4426 or 4400 unless `onVersionRefused` says to go on.
 */
export class LiveClient {
  private readonly url: string;
  private readonly getToken: () => string | null | Promise<string | null>;
  private readonly createSocket: LiveSocketFactory;
  private readonly protocolVersion: number;
  private readonly getProtocolVersion: LiveClientOptions["getProtocolVersion"];
  private readonly onHelloVersion: LiveClientOptions["onHelloVersion"];
  private readonly onVersionRefused: LiveClientOptions["onVersionRefused"];
  private readonly debounceMs: number;
  private readonly connectTimeoutMs: number;
  private readonly heartbeatTimeoutMs: number;
  private readonly backoffBaseMs: number;
  private readonly backoffMaxMs: number;
  private readonly random: () => number;
  private readonly scheduler: SyncScheduler;
  private readonly onNudge: (event: LiveNudgeEvent) => unknown;
  private readonly onAlive: (() => void) | undefined;
  private readonly onTerminalClose:
    | ((reason: LiveTerminalReason, code: number) => void)
    | undefined;
  private readonly onStatusChange:
    | ((status: LiveClientStatus) => void)
    | undefined;

  private status: LiveClientStatus = "disconnected";
  private desiredConnected = false;
  private socket: LiveSocket | null = null;
  private generation = 0;
  private attempt = 0;
  /** noteServerReachable() already skipped a reconnect wait since the last hello. */
  private reachableKickUsed = false;
  /** noteServerReachable() arrived while a connect attempt was already in flight. */
  private pendingReachableKick = false;

  private reconnectTimer: TimerHandle | null = null;
  private connectTimer: TimerHandle | null = null;
  private heartbeatTimer: TimerHandle | null = null;
  private debounceTimer: TimerHandle | null = null;
  /** True from a nudge until its cycle settles. */
  private nudgeInFlight = false;
  /** Bumped by resetNudgeState() so a cycle that settles afterwards is ignored. */
  private nudgeEpoch = 0;
  private pendingHello = false;
  private pendingOwners = new Set<Uuid>();

  constructor(options: LiveClientOptions) {
    this.url = buildLiveWebSocketUrl(options.baseUrl);
    this.getToken = options.getToken;
    this.createSocket = options.createSocket;
    this.protocolVersion = options.protocolVersion ?? PROTOCOL_VERSION;
    this.getProtocolVersion = options.getProtocolVersion;
    this.onHelloVersion = options.onHelloVersion;
    this.onVersionRefused = options.onVersionRefused;
    this.debounceMs = options.debounceMs ?? LIVE_DEBOUNCE_MS;
    this.connectTimeoutMs =
      options.connectTimeoutMs ?? CLIENT_CONNECT_TIMEOUT_MS;
    this.heartbeatTimeoutMs =
      options.heartbeatTimeoutMs ?? LIVE_HEARTBEAT_TIMEOUT_MS;
    this.backoffBaseMs = options.backoffBaseMs ?? LIVE_BACKOFF_BASE_MS;
    this.backoffMaxMs = options.backoffMaxMs ?? LIVE_BACKOFF_MAX_MS;
    this.random = options.random ?? Math.random;
    this.scheduler = options.scheduler ?? createDefaultScheduler();
    this.onNudge = options.onNudge;
    this.onAlive = options.onAlive;
    this.onTerminalClose = options.onTerminalClose;
    this.onStatusChange = options.onStatusChange;
  }

  getStatus(): LiveClientStatus {
    return this.status;
  }

  getAttempt(): number {
    return this.attempt;
  }

  /**
   * Opens the live socket (typically when the app enters foreground).
   */
  connect(): void {
    if (this.desiredConnected && this.socket !== null) {
      return;
    }
    this.desiredConnected = true;
    this.clearReconnectTimer();
    void this.openSocket();
  }

  /**
   * Closes the live socket and cancels all timers (typically when the app enters background).
   */
  disconnect(): void {
    this.desiredConnected = false;
    this.generation += 1;
    this.attempt = 0;
    this.reachableKickUsed = false;
    this.pendingReachableKick = false;
    this.clearAllTimers();
    this.resetNudgeState();

    const active = this.socket;
    this.socket = null;
    if (active) {
      active.onopen = null;
      active.onmessage = null;
      active.onclose = null;
      active.onerror = null;
      active.onping = null;
      active.close(1000, "client disconnect");
    }

    this.setStatus("disconnected");
  }

  /**
   * Call when the transport receives a ping frame if the underlying WebSocket does not fire `onping`.
   */
  notifyActivity(): void {
    if (
      this.status === "connected" &&
      this.socket !== null &&
      this.desiredConnected
    ) {
      this.resetHeartbeatTimer();
      this.emitAlive();
    }
  }

  /**
   * Call when an HTTP request to the server succeeded, e.g. on the engine's
   * `cycle_succeeded` event. If the socket is waiting to reconnect, it
   * reconnects now. If a connect attempt is already in flight and fails, the
   * retry runs immediately instead of backing off. This happens at most once
   * between two `hello`s, so a network that lets HTTP through and blocks
   * WebSockets costs one extra attempt per streak, not one per sync.
   */
  noteServerReachable(): void {
    if (!this.desiredConnected || this.reachableKickUsed) {
      return;
    }
    if (this.reconnectTimer !== null) {
      this.reachableKickUsed = true;
      this.pendingReachableKick = false;
      this.clearReconnectTimer();
      void this.openSocket();
      return;
    }
    if (this.status === "connecting") {
      this.pendingReachableKick = true;
    }
  }

  private emitAlive(): void {
    try {
      this.onAlive?.();
    } catch {
      // Isolate observer exceptions.
    }
  }

  private emitHelloVersion(version: unknown): void {
    if (typeof version !== "number") {
      return;
    }
    try {
      this.onHelloVersion?.(version);
    } catch {
      // Isolate observer exceptions.
    }
  }

  private askAboutRefusal(
    code: number,
    sentVersion: number,
  ): Promise<unknown> | null {
    try {
      return this.onVersionRefused?.(code, sentVersion) ?? null;
    } catch {
      return null;
    }
  }

  private setStatus(next: LiveClientStatus): void {
    if (this.status !== next) {
      this.status = next;
      try {
        this.onStatusChange?.(next);
      } catch {
        // Isolate observer exceptions so terminal close handling always runs.
      }
    }
  }

  private emitTerminalClose(reason: LiveTerminalReason, code: number): void {
    try {
      this.onTerminalClose?.(reason, code);
    } catch {
      // Isolate observer exceptions.
    }
  }

  private async openSocket(): Promise<void> {
    const gen = ++this.generation;
    this.pendingReachableKick = false;
    this.setStatus("connecting");

    let token: string | null;
    let version = this.protocolVersion;
    try {
      token = await this.getToken();
      if (this.getProtocolVersion) {
        version = await this.getProtocolVersion();
      }
    } catch {
      if (this.desiredConnected && gen === this.generation) {
        this.scheduleReconnect();
      }
      return;
    }
    if (!this.desiredConnected || gen !== this.generation) {
      return;
    }
    if (!token) {
      this.desiredConnected = false;
      this.pendingReachableKick = false;
      this.clearAllTimers();
      this.resetNudgeState();
      this.setStatus("stopped_terminal");
      this.emitTerminalClose("unauthorized", WS_CLOSE_UNAUTHORIZED);
      return;
    }

    const headers: Record<string, string> = {
      Authorization: `Bearer ${token}`,
      [PROTOCOL_HEADER]: String(version),
    };

    let ws: LiveSocket;
    try {
      ws = this.createSocket({ url: this.url, headers });
    } catch {
      if (this.desiredConnected && gen === this.generation) {
        this.scheduleReconnect();
      }
      return;
    }
    this.socket = ws;
    this.startConnectTimer(gen);

    ws.onopen = () => {
      if (gen !== this.generation || !this.desiredConnected) {
        return;
      }
      this.clearConnectTimer();
      this.setStatus("connected");
      this.resetHeartbeatTimer();
    };

    ws.onping = () => {
      if (gen !== this.generation || !this.desiredConnected) {
        return;
      }
      this.resetHeartbeatTimer();
      this.emitAlive();
    };

    ws.onmessage = (event) => {
      if (gen !== this.generation || !this.desiredConnected) {
        return;
      }
      this.resetHeartbeatTimer();

      const msg = parseLiveMessage(event.data);
      if (!msg) {
        return;
      }

      if (msg.t === "hello") {
        this.attempt = 0;
        this.reachableKickUsed = false;
        this.pendingReachableKick = false;
        this.pendingHello = true;
        this.emitHelloVersion((msg as { v?: unknown }).v);
        this.scheduleNudge();
      } else if (
        msg.t === "changed" &&
        typeof (msg as { owner?: unknown }).owner === "string"
      ) {
        this.pendingOwners.add((msg as { owner: Uuid }).owner);
        this.scheduleNudge();
      } else {
        // `ping`, and unknown `t` values, which are otherwise ignored per spec.
        this.emitAlive();
      }
    };

    ws.onerror = () => {
      // Close event handles reconnect or terminal stop.
    };

    ws.onclose = (event) => {
      if (gen !== this.generation) {
        return;
      }
      this.socket = null;
      this.clearConnectTimer();
      this.clearHeartbeatTimer();

      const terminal = terminalReasonForCloseCode(event.code);
      const recheck =
        terminal === "protocol_too_old" || terminal === "protocol_too_new"
          ? this.askAboutRefusal(event.code, version)
          : null;
      if (gen !== this.generation) {
        // The callback disconnected.
        return;
      }
      if (recheck !== null && this.desiredConnected) {
        this.setStatus("reconnecting");
        const reconnect = () => {
          if (gen === this.generation && this.desiredConnected) {
            this.scheduleReconnect();
          }
        };
        recheck.then(reconnect, reconnect);
        return;
      }
      if (terminal !== null) {
        this.desiredConnected = false;
        this.pendingReachableKick = false;
        this.clearAllTimers();
        this.resetNudgeState();
        this.setStatus("stopped_terminal");
        this.emitTerminalClose(terminal, event.code);
        return;
      }

      if (!this.desiredConnected) {
        this.setStatus("disconnected");
        return;
      }

      this.scheduleReconnect();
    };
  }

  private scheduleNudge(): void {
    if (this.nudgeInFlight || this.debounceTimer !== null) {
      // A cycle is running or the window after it is open: the follow-up at
      // the end of the window picks this message up.
      return;
    }
    this.flushNudge();
  }

  private flushNudge(): void {
    const reason = this.pendingHello ? "live_hello" : "live_changed";
    const owners = Array.from(this.pendingOwners);
    this.pendingHello = false;
    this.pendingOwners.clear();

    const epoch = this.nudgeEpoch;
    this.nudgeInFlight = true;
    let settled = false;
    const settle = () => {
      // A thenable may call back twice, and a reset may have happened since.
      if (settled || epoch !== this.nudgeEpoch) {
        return;
      }
      settled = true;
      this.nudgeInFlight = false;
      this.openWindow();
    };

    let result: unknown;
    try {
      result = this.onNudge({ reason, owners });
    } catch {
      // Isolate observer exceptions.
      result = undefined;
    }
    try {
      // isThenable reads `then`, which may be a getter that throws.
      if (isThenable(result)) {
        result.then(settle, settle);
      } else {
        settle();
      }
    } catch {
      settle();
    }
  }

  /**
   * Forgets the nudge in flight and anything queued behind it. A cycle that
   * settles afterwards sees a stale epoch and does nothing.
   */
  private resetNudgeState(): void {
    this.clearDebounceTimer();
    this.nudgeEpoch += 1;
    this.nudgeInFlight = false;
    this.pendingHello = false;
    this.pendingOwners.clear();
  }

  private openWindow(): void {
    this.clearDebounceTimer();
    this.debounceTimer = this.scheduler.setTimeout(
      () => {
        this.debounceTimer = null;
        if (this.pendingHello || this.pendingOwners.size > 0) {
          this.flushNudge();
        }
      },
      Math.max(0, this.debounceMs),
    );
  }

  private resetHeartbeatTimer(): void {
    this.clearHeartbeatTimer();
    if (this.heartbeatTimeoutMs <= 0) {
      return;
    }
    const gen = this.generation;
    this.heartbeatTimer = this.scheduler.setTimeout(() => {
      this.heartbeatTimer = null;
      if (gen !== this.generation || !this.desiredConnected) {
        return;
      }
      const active = this.socket;
      this.socket = null;
      if (active) {
        active.onopen = null;
        active.onmessage = null;
        active.onclose = null;
        active.onerror = null;
        active.onping = null;
        active.close(4000, "heartbeat timeout");
      }
      this.scheduleReconnect();
    }, this.heartbeatTimeoutMs);
  }

  private scheduleReconnect(): void {
    this.clearReconnectTimer();
    if (this.pendingReachableKick && !this.reachableKickUsed) {
      this.pendingReachableKick = false;
      this.reachableKickUsed = true;
      this.attempt += 1;
      void this.openSocket();
      return;
    }
    const delayMs = computeBackoffDelayMs(
      this.attempt,
      this.backoffBaseMs,
      this.backoffMaxMs,
      this.random,
    );
    this.attempt += 1;
    this.setStatus("reconnecting");
    const gen = this.generation;
    this.reconnectTimer = this.scheduler.setTimeout(() => {
      this.reconnectTimer = null;
      if (gen !== this.generation || !this.desiredConnected) {
        return;
      }
      void this.openSocket();
    }, delayMs);
  }

  private startConnectTimer(gen: number): void {
    this.clearConnectTimer();
    if (this.connectTimeoutMs <= 0) {
      return;
    }
    this.connectTimer = this.scheduler.setTimeout(() => {
      this.connectTimer = null;
      if (gen !== this.generation || !this.desiredConnected) {
        return;
      }
      const active = this.socket;
      this.socket = null;
      if (active) {
        active.onopen = null;
        active.onmessage = null;
        active.onclose = null;
        active.onerror = null;
        active.onping = null;
        active.close(4000, "connect timeout");
      }
      this.scheduleReconnect();
    }, this.connectTimeoutMs);
  }

  private clearConnectTimer(): void {
    if (this.connectTimer !== null) {
      this.scheduler.clearTimeout(this.connectTimer);
      this.connectTimer = null;
    }
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      this.scheduler.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private clearHeartbeatTimer(): void {
    if (this.heartbeatTimer !== null) {
      this.scheduler.clearTimeout(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private clearDebounceTimer(): void {
    if (this.debounceTimer !== null) {
      this.scheduler.clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
  }

  private clearAllTimers(): void {
    this.clearReconnectTimer();
    this.clearConnectTimer();
    this.clearHeartbeatTimer();
    this.clearDebounceTimer();
  }
}
