// Test-side wiring around the real @lite/core client: one Device is one app
// install with its own MemorySyncStore, SyncEngine, LocalWriter and LiveClient,
// all talking to the real server over fetch and the Node WebSocket.

import {
  createFetchSyncTransport,
  createLocalWriter,
  type FetchLike,
  LiveClient,
  type LiveClientStatus,
  type LiveNudgeEvent,
  type LiveSocket,
  type LiveTerminalReason,
  type LocalWriter,
  MemorySyncStore,
  PROTOCOL_HEADER,
  PROTOCOL_VERSION,
  type PullResponse,
  type PushRequest,
  SyncEngine,
  type SyncEngineEvent,
  type SyncStoreTx,
  type Uuid,
} from "../../packages/core/src/index.ts";

/** One HTTP exchange seen on the wire. */
export interface WireRecord {
  device: string;
  method: string;
  path: string;
  status: number;
  ms: number;
  /** performance.now() when the response body had been read. */
  endMs: number;
  contentEncoding: string | null;
  contentType: string | null;
  /** Number of ops in a push request body. */
  pushOps: number | null;
  /** Parsed JSON request body, for replaying a push. */
  requestBody: unknown;
  /** Parsed JSON response body, when it parsed. */
  body: unknown;
  /** Request URL with query string, for checking which cursor a pull sent. */
  url: string;
  /** Network error message when the exchange failed before a full response. */
  error: string | null;
}

export class WireLog {
  readonly records: WireRecord[] = [];
  readonly liveLatencyMs: number[] = [];

  /** Wraps globalThis.fetch so every request the transport makes is recorded. */
  fetchFor(device: string): FetchLike {
    return async (input, init) => {
      const started = performance.now();
      let requestBody: unknown;
      let pushOps: number | null = null;
      if (typeof init?.body === "string") {
        requestBody = JSON.parse(init.body);
        pushOps = (requestBody as PushRequest).ops?.length ?? null;
      }
      const url = new URL(input);
      const base = {
        device,
        method: init?.method ?? "GET",
        path: url.pathname,
        url: `${url.pathname}${url.search}`,
        pushOps,
        requestBody,
      };
      const fail = (error: unknown) => {
        // Record failed exchanges too, so chaos tests can see what was retried.
        this.records.push({
          ...base,
          status: 0,
          ms: performance.now() - started,
          endMs: performance.now(),
          contentEncoding: null,
          contentType: null,
          body: undefined,
          error: error instanceof Error ? error.message : String(error),
        });
      };
      let res: Response;
      try {
        res = await fetch(input, init as RequestInit);
      } catch (error) {
        fail(error);
        throw error;
      }
      const succeed = (text: string) => {
        const endMs = performance.now();
        let body: unknown;
        try {
          body = text.length > 0 ? JSON.parse(text) : undefined;
        } catch {
          body = undefined;
        }
        this.records.push({
          ...base,
          status: res.status,
          ms: endMs - started,
          endMs,
          contentEncoding: res.headers.get("content-encoding"),
          contentType: res.headers.get("content-type"),
          body,
          error: null,
        });
      };
      const source = res.body?.getReader();
      if (!source) {
        try {
          const text = await res.text();
          succeed(text);
          return new Response(text, {
            status: res.status,
            headers: res.headers,
          });
        } catch (error) {
          fail(error);
          throw error;
        }
      }
      // Pass the body through chunk by chunk, so the client's idle timer sees
      // the real arrival times. The record lands when the body ends, before
      // the client's read of the last chunk returns.
      const chunks: Uint8Array[] = [];
      let settled = false;
      const stream = new ReadableStream<Uint8Array>({
        async pull(controller) {
          try {
            const { done, value } = await source.read();
            if (done) {
              settled = true;
              succeed(Buffer.concat(chunks).toString("utf8"));
              controller.close();
              return;
            }
            chunks.push(value);
            controller.enqueue(value);
          } catch (error) {
            if (!settled) {
              settled = true;
              fail(error);
            }
            controller.error(error);
          }
        },
        async cancel(reason) {
          if (!settled) {
            settled = true;
            fail(reason ?? new Error("body cancelled"));
          }
          await source.cancel(reason).catch(() => {});
        },
      });
      return new Response(stream, { status: res.status, headers: res.headers });
    };
  }

  since(mark: number, device?: string, path?: string): WireRecord[] {
    return this.records
      .slice(mark)
      .filter(
        (r) =>
          (device === undefined || r.device === device) &&
          (path === undefined || r.path === path),
      );
  }

  mark(): number {
    return this.records.length;
  }
}

export interface Session {
  user: { id: Uuid; username: string; createdAt: string };
  deviceId: Uuid;
  token: string;
}

export interface ApiResponse<T = unknown> {
  status: number;
  body: T;
  headers: Headers;
}

/** Plain REST calls for the account and social routes, which core doesn't wrap. */
export async function api<T = unknown>(
  baseUrl: string,
  method: string,
  path: string,
  options: {
    token?: string;
    body?: unknown;
    protocol?: string | null;
  } = {},
): Promise<ApiResponse<T>> {
  const headers: Record<string, string> = { Accept: "application/json" };
  const protocol =
    options.protocol === undefined
      ? String(PROTOCOL_VERSION)
      : options.protocol;
  if (protocol !== null) {
    headers[PROTOCOL_HEADER] = protocol;
  }
  if (options.token) {
    headers.Authorization = `Bearer ${options.token}`;
  }
  let body: string | undefined;
  if (options.body !== undefined) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(options.body);
  }
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    ...(body !== undefined ? { body } : {}),
  });
  const text = await res.text();
  return {
    status: res.status,
    body: (text.length > 0 ? JSON.parse(text) : null) as T,
    headers: res.headers,
  };
}

export async function waitFor<T>(
  what: string,
  check: () =>
    | T
    | null
    | undefined
    | false
    | Promise<T | null | undefined | false>,
  timeoutMs = 5_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value !== null && value !== undefined && value !== false) {
      return value;
    }
    if (Date.now() > deadline) {
      throw new Error(`timed out after ${timeoutMs}ms waiting for ${what}`);
    }
    await new Promise((r) => setTimeout(r, 10));
  }
}

/** Adapts Node's built-in WebSocket (undici) to core's LiveSocket. */
function nodeLiveSocket(
  url: string,
  headers: Record<string, string>,
  onFrame: (data: string, atMs: number) => void,
): LiveSocket {
  // Node's WebSocket accepts undici's non-standard `headers` init option,
  // which is how a native app sends Authorization on the upgrade.
  const Ctor = WebSocket as unknown as new (
    url: string,
    init: { headers: Record<string, string> },
  ) => WebSocket;
  const ws = new Ctor(url, { headers });
  const socket: LiveSocket = {
    onopen: null,
    onmessage: null,
    onclose: null,
    onerror: null,
    onping: null,
    close(code, reason) {
      ws.close(code, reason);
    },
  };
  ws.onopen = () => socket.onopen?.();
  ws.onmessage = (event) => {
    if (typeof event.data === "string") {
      onFrame(event.data, performance.now());
      socket.onmessage?.({ data: event.data });
    }
  };
  ws.onclose = (event) =>
    socket.onclose?.({ code: event.code, reason: event.reason });
  ws.onerror = (event) => socket.onerror?.(event);
  return socket;
}

export interface DeviceOptions {
  pullLimit?: number;
  protocolVersion?: number;
  /**
   * Origin for HTTP and the live socket. Defaults to the server's own URL;
   * the chaos suite points it at a fault-injecting proxy.
   */
  url?: string;
  /** Seeded random for backoff jitter. Defaults to a fixed 0.5. */
  random?: () => number;
  /** Sync engine backoff. Defaults to 50 ms base, 200 ms cap. */
  backoffBaseMs?: number;
  backoffMaxMs?: number;
  /** Live socket reconnect backoff. Defaults to 50 ms base, 200 ms cap. */
  liveBackoffBaseMs?: number;
  liveBackoffMaxMs?: number;
  /** Live silence timeout. Defaults to core's 50 s. */
  heartbeatTimeoutMs?: number;
}

export class Device {
  readonly name: string;
  readonly session: Session;
  readonly store = new MemorySyncStore();
  readonly writer: LocalWriter;
  readonly engine: SyncEngine;
  /** Engine events, stamped with performance.now(). */
  readonly events: Array<SyncEngineEvent & { atMs: number }> = [];
  readonly nudges: Array<LiveNudgeEvent & { atMs: number }> = [];
  /** Every live text frame as it came off the socket, before LiveClient sees it. */
  readonly frames: Array<{ data: string; atMs: number }> = [];
  readonly terminal: Array<{ reason: LiveTerminalReason; code: number }> = [];
  readonly liveStatuses: LiveClientStatus[] = [];
  /** Every live status change with performance.now(), for recovery timing. */
  readonly liveStatusLog: Array<{ status: LiveClientStatus; atMs: number }> =
    [];
  recomputeCount = 0;
  live: LiveClient | null = null;
  token: string | null;
  private readonly baseUrl: string;
  private readonly wire: WireLog;
  private readonly options: DeviceOptions;

  constructor(
    baseUrl: string,
    wire: WireLog,
    name: string,
    session: Session,
    options: DeviceOptions = {},
  ) {
    this.baseUrl = options.url ?? baseUrl;
    this.options = options;
    this.wire = wire;
    this.name = name;
    this.session = session;
    this.token = session.token;
    this.writer = createLocalWriter({ ownerId: session.user.id });
    const transport = createFetchSyncTransport({
      baseUrl: this.baseUrl,
      getToken: () => this.token,
      fetch: wire.fetchFor(name),
    });
    this.engine = new SyncEngine({
      store: this.store,
      transport,
      selfUserId: session.user.id,
      ...(options.pullLimit !== undefined
        ? { pullLimit: options.pullLimit }
        : {}),
      ...(options.protocolVersion !== undefined
        ? { protocolVersion: options.protocolVersion }
        : {}),
      // Keep retry timers short and deterministic so a failed cycle
      // never stalls the suite.
      backoffBaseMs: options.backoffBaseMs ?? 50,
      backoffMaxMs: options.backoffMaxMs ?? 200,
      random: options.random ?? (() => 0.5),
      recomputePrs: async (_tx: SyncStoreTx) => {
        this.recomputeCount += 1;
      },
      onEvent: (event) => {
        this.events.push({ ...event, atMs: performance.now() });
        // Wired like the app: a sync that got through means the live socket
        // can stop waiting to reconnect.
        if (event.type === "cycle_succeeded") {
          this.live?.noteServerReachable();
        }
      },
    });
  }

  get userId(): Uuid {
    return this.session.user.id;
  }

  get deviceId(): Uuid {
    return this.session.deviceId;
  }

  /** Runs one push-then-pull cycle and fails the test unless it succeeded. */
  async sync(): Promise<{ pushedOps: number; pulledPages: number }> {
    const result = await this.engine.runCycle();
    if (result.status !== "ok") {
      throw new Error(`${this.name} sync failed: ${JSON.stringify(result)}`);
    }
    return result;
  }

  write<T>(fn: (tx: SyncStoreTx, w: LocalWriter) => Promise<T>): Promise<T> {
    return this.store.transaction((tx) => fn(tx, this.writer));
  }

  /**
   * Opens GET /v1/live. Nudges trigger the engine like the app does; terminal
   * closes are only recorded, so tests can check what HTTP says on its own.
   * An explicit version is sent as is, and a refusal is then terminal.
   */
  connectLive(protocolVersion?: number): LiveClient {
    const live = new LiveClient({
      baseUrl: this.baseUrl,
      getToken: () => this.token,
      createSocket: ({ url, headers }) =>
        nodeLiveSocket(url, headers, (data, atMs) =>
          this.frames.push({ data, atMs }),
        ),
      ...(protocolVersion !== undefined
        ? { protocolVersion }
        : {
            getProtocolVersion: () => this.engine.getLiveProtocolVersion(),
            onHelloVersion: (v: number) => this.engine.noteServerVersion(v),
            onVersionRefused: (code: number, sent: number) =>
              this.engine.handleLiveVersionRefused(code, sent),
          }),
      backoffBaseMs: this.options.liveBackoffBaseMs ?? 50,
      backoffMaxMs: this.options.liveBackoffMaxMs ?? 200,
      ...(this.options.random !== undefined
        ? { random: this.options.random }
        : {}),
      ...(this.options.heartbeatTimeoutMs !== undefined
        ? { heartbeatTimeoutMs: this.options.heartbeatTimeoutMs }
        : {}),
      onNudge: (event) => {
        this.nudges.push({ ...event, atMs: performance.now() });
        return this.engine.requestCycle(event.reason);
      },
      onAlive: () => this.engine.noteServerReachable(),
      onTerminalClose: (reason, code) => this.terminal.push({ reason, code }),
      onStatusChange: (status) => {
        this.liveStatuses.push(status);
        this.liveStatusLog.push({ status, atMs: performance.now() });
      },
    });
    this.live = live;
    live.connect();
    return live;
  }

  disconnectLive(): void {
    this.live?.disconnect();
    this.live = null;
  }

  /** Resolves once the engine has gone idle after any triggered cycles. */
  async settle(timeoutMs = 5_000): Promise<void> {
    await waitFor(
      `${this.name} engine idle`,
      () => this.engine.getState().status !== "syncing",
      timeoutMs,
    );
    // A cycle may have queued another; run one more to drain it.
    const result = await this.engine.runCycle();
    if (result.status !== "ok") {
      throw new Error(`${this.name} settle failed: ${JSON.stringify(result)}`);
    }
  }

  lastPull(): PullResponse | null {
    for (let i = this.wire.records.length - 1; i >= 0; i -= 1) {
      const r = this.wire.records[i];
      if (r && r.device === this.name && r.path === "/v1/sync/pull") {
        return r.body as PullResponse;
      }
    }
    return null;
  }
}
