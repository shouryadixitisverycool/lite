// A fault-injecting TCP proxy for the chaos suite. It sits between one
// device and lite-server and carries both the HTTP sync traffic and the
// /v1/live WebSocket, since both use the same origin.
//
// Why not Toxiproxy: the scenarios need faults tied to HTTP request
// boundaries ("reset after the server answered this push, before the client
// reads it", "cut the upload halfway through the body"). Toxiproxy works on
// byte streams and timers only, so those would race. Doing it in-process also
// means CI needs no extra container, and every random choice comes from one
// seeded PRNG so a failing run can be replayed with the same seed.
//
// What it can do:
// - latency with jitter, per chunk, in order (setLink)
// - a bandwidth cap (setLink)
// - random stalls that look like packet loss and TCP retransmits (setLink)
// - random connection resets (setLink)
// - one-shot resets at an HTTP phase: mid-upload, after-commit, mid-response
//   (armHttp)
// - half-open sockets: freeze a connection without closing it (freezeAll,
//   armHttp with "stall-response")
// - offline periods: refuse new connections and reset open ones, or
//   blackhole everything without closing (setOffline)

import { createServer, type Server, Socket } from "node:net";

/** mulberry32: small, fast, and good enough for picking faults. */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface LinkProfile {
  /** Base one-way delay added to every chunk, in ms. */
  latencyMs: number;
  /** Uniform jitter: each chunk gets latency ± jitter (never below 0). */
  jitterMs: number;
  /** Bytes per second in each direction. 0 means unlimited. */
  bandwidthBps: number;
  /** Chance per chunk of an extra stall, like a lost packet being resent. */
  stallChance: number;
  /** Length of one stall in ms. */
  stallMs: number;
  /** Chance per request that its connection gets reset within its first 4 KiB. */
  resetChance: number;
}

export const CLEAN_LINK: LinkProfile = {
  latencyMs: 0,
  jitterMs: 0,
  bandwidthBps: 0,
  stallChance: 0,
  stallMs: 0,
  resetChance: 0,
};

/**
 * Where a one-shot HTTP fault fires.
 * - observe: change nothing; just report when the request starts, so a test
 *   can do something (restart the server) while it's in flight.
 * - mid-upload: forward the headers and half the body, then reset. The server
 *   never sees a whole request.
 * - after-commit: forward the whole request, wait for the server's response
 *   to start, drop it and reset. The server has committed.
 * - mid-response: forward the headers and part of the body, then reset.
 * - stall-response: forward the headers and part of the body, then go silent
 *   without closing (a half-open socket). The client's timeout has to fire.
 */
export type HttpFaultPhase =
  "observe" | "mid-upload" | "after-commit" | "mid-response" | "stall-response";

export interface HttpFault {
  method: string;
  /** Matches when the request path starts with this. */
  path: string;
  phase: HttpFaultPhase;
  /** Fire on the nth matching request from now, 1-based. Default 1. */
  nth?: number;
}

export interface FiredFault {
  fault: HttpFault;
  /** performance.now() when the fault fired. */
  atMs: number;
  /** Request line, for the report. */
  request: string;
}

type OfflineMode = "refuse" | "blackhole";

interface Pending {
  armed: HttpFault;
  remaining: number;
  resolve: (f: FiredFault) => void;
}

const HEADER_END = Buffer.from("\r\n\r\n");

interface QueueItem {
  at: number;
  data: Buffer | null;
  action: (() => void) | undefined;
}

/**
 * One direction of one connection: a FIFO of delayed chunks drained by a
 * single timer, so bytes never overtake each other.
 */
class Pipe {
  private nextFreeAt = 0;
  private frozen = false;
  private closed = false;
  private readonly queue: QueueItem[] = [];
  private timer: NodeJS.Timeout | null = null;

  private readonly out: Socket;
  private readonly proxy: ChaosProxy;

  constructor(out: Socket, proxy: ChaosProxy) {
    this.out = out;
    this.proxy = proxy;
  }

  freeze(): void {
    this.frozen = true;
    this.clear();
  }

  get isFrozen(): boolean {
    return this.frozen;
  }

  /** Queue bytes, or an action that runs after the bytes queued before it. */
  send(data: Buffer | null, action?: () => void): void {
    if (this.frozen || this.closed) return;
    const link = this.proxy.link;
    const rnd = this.proxy.random;
    const now = performance.now();
    let delay =
      link.latencyMs +
      (link.jitterMs > 0 ? (rnd() * 2 - 1) * link.jitterMs : 0);
    if (link.stallChance > 0 && rnd() < link.stallChance) {
      delay += link.stallMs;
    }
    delay = Math.max(0, delay);
    const size = data?.length ?? 0;
    const txMs = link.bandwidthBps > 0 ? (size / link.bandwidthBps) * 1000 : 0;
    const at = Math.max(now + delay, this.nextFreeAt) + txMs;
    this.nextFreeAt = at;
    this.queue.push({ at, data, action });
    this.arm();
  }

  private arm(): void {
    if (this.timer !== null) return;
    const head = this.queue[0];
    if (!head) return;
    this.timer = setTimeout(
      () => {
        this.timer = null;
        this.drain();
      },
      Math.max(0, head.at - performance.now()),
    );
  }

  private drain(): void {
    const now = performance.now();
    while (this.queue.length > 0) {
      const head = this.queue[0] as QueueItem;
      // Timers can fire a little early; anything within 1 ms is due.
      if (head.at > now + 1) break;
      this.queue.shift();
      if (this.frozen || this.closed) return;
      if (head.data && head.data.length > 0 && !this.out.destroyed) {
        this.out.write(head.data);
      }
      head.action?.();
    }
    this.arm();
  }

  private clear(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.queue.length = 0;
  }

  close(): void {
    this.closed = true;
    this.clear();
  }
}

/** Tracks HTTP/1.1 message boundaries in one direction, without pipelining. */
class RequestTracker {
  private buf = Buffer.alloc(0);
  private bodyLeft = 0;
  raw = false;

  /**
   * Feeds client bytes. Returns the requests whose headers completed in this
   * chunk. `bodyStart` is where the body begins in this chunk.
   */
  feed(
    chunk: Buffer,
  ): Array<{ line: string; bodyStart: number; contentLength: number }> {
    const starts: Array<{
      line: string;
      bodyStart: number;
      contentLength: number;
    }> = [];
    if (this.raw) return starts;
    let pos = 0;
    while (pos < chunk.length) {
      if (this.bodyLeft > 0) {
        const take = Math.min(this.bodyLeft, chunk.length - pos);
        this.bodyLeft -= take;
        pos += take;
        continue;
      }
      const prevLen = this.buf.length;
      const combined = Buffer.concat([this.buf, chunk.subarray(pos)]);
      const end = combined.indexOf(HEADER_END);
      if (end < 0) {
        this.buf = combined;
        return starts;
      }
      const lines = combined.subarray(0, end).toString("latin1").split("\r\n");
      const line = lines[0] ?? "";
      let contentLength = 0;
      let upgrade = false;
      for (const h of lines.slice(1)) {
        const i = h.indexOf(":");
        if (i < 0) continue;
        const name = h.slice(0, i).trim().toLowerCase();
        const value = h.slice(i + 1).trim();
        if (name === "content-length") contentLength = Number(value) || 0;
        if (name === "upgrade") upgrade = true;
      }
      this.buf = Buffer.alloc(0);
      pos += end + 4 - prevLen;
      starts.push({ line, bodyStart: pos, contentLength });
      this.bodyLeft = contentLength;
      if (upgrade) {
        this.raw = true;
        return starts;
      }
    }
    return starts;
  }
}

interface Conn {
  id: number;
  client: Socket;
  upstream: Socket;
  up: Pipe;
  down: Pipe;
  tracker: RequestTracker;
  /** Bytes after which a random reset fires, or null. */
  resetAfterBytes: number | null;
  bytesSeen: number;
  /** A fault waiting for the response phase of the current request. */
  responseFault: {
    fault: HttpFault;
    request: string;
    resolve: (f: FiredFault) => void;
    /** The cut chunk is queued; ignore further response bytes. */
    draining?: boolean;
  } | null;
  responseBuf: Buffer;
  /** Mid-upload fault in progress: client bytes still to forward, then reset. */
  uploadCut: {
    left: number;
    pending: { fault: HttpFault; resolve: (f: FiredFault) => void };
    fire: () => void;
  } | null;
  /** True once a request on this connection is a WebSocket upgrade. */
  websocket: boolean;
  /** Observe faults waiting for their request to reach the server. */
  observing: Array<{
    fault: HttpFault;
    request: string;
    resolve: (f: FiredFault) => void;
  }>;
  dead: boolean;
}

export interface ProxyStats {
  connections: number;
  resets: number;
  refused: number;
}

export class ChaosProxy {
  link: LinkProfile = { ...CLEAN_LINK };
  readonly random: () => number;
  readonly fired: FiredFault[] = [];
  readonly stats: ProxyStats = { connections: 0, resets: 0, refused: 0 };
  private readonly server: Server;
  private readonly conns = new Set<Conn>();
  private offline: OfflineMode | null = null;
  private pending: Pending[] = [];
  private nextId = 1;
  port = 0;
  readonly name: string;
  private readonly upstreamPort: number;

  constructor(upstreamPort: number, seed: number, name = "proxy") {
    this.upstreamPort = upstreamPort;
    this.name = name;
    this.random = seededRandom(seed);
    this.server = createServer((socket) => this.accept(socket));
  }

  get url(): string {
    return `http://127.0.0.1:${this.port}`;
  }

  async start(): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      this.server.once("error", reject);
      this.server.listen(0, "127.0.0.1", () => {
        const addr = this.server.address();
        if (addr && typeof addr !== "string") this.port = addr.port;
        resolve();
      });
    });
  }

  async stop(): Promise<void> {
    for (const c of this.conns) this.kill(c, false);
    await new Promise<void>((r) => this.server.close(() => r()));
  }

  setLink(profile: Partial<LinkProfile>): void {
    this.link = { ...CLEAN_LINK, ...profile };
  }

  /**
   * Go offline. "refuse" resets open connections and every new one, like
   * airplane mode. "blackhole" accepts and holds connections but moves no
   * bytes, like Wi-Fi that's associated but has no route.
   */
  setOffline(mode: OfflineMode): void {
    this.offline = mode;
    for (const c of this.conns) {
      if (mode === "refuse") this.kill(c, true);
      else this.freeze(c);
    }
  }

  /** Back online. Connections frozen earlier stay frozen (they're dead). */
  setOnline(): void {
    this.offline = null;
  }

  get isOffline(): boolean {
    return this.offline !== null;
  }

  /** Freeze every open connection without closing it: half-open sockets. */
  freezeAll(filter?: (c: { websocket: boolean }) => boolean): number {
    let n = 0;
    for (const c of this.conns) {
      if (filter && !filter(c)) continue;
      this.freeze(c);
      n += 1;
    }
    return n;
  }

  /**
   * Reset every open connection that still moves bytes. Frozen ones are
   * skipped: the client may hold a dead socket for a while after giving up.
   */
  resetAll(filter?: (c: { websocket: boolean }) => boolean): number {
    let n = 0;
    for (const c of this.conns) {
      if (c.up.isFrozen) continue;
      if (filter && !filter(c)) continue;
      this.kill(c, true);
      n += 1;
    }
    return n;
  }

  /** Arms a one-shot fault. Resolves when it fires. */
  armHttp(fault: HttpFault): Promise<FiredFault> {
    return new Promise((resolve) => {
      this.pending.push({ armed: fault, remaining: fault.nth ?? 1, resolve });
    });
  }

  get armedCount(): number {
    return this.pending.length;
  }

  disarmAll(): void {
    this.pending = [];
  }

  private accept(client: Socket): void {
    this.stats.connections += 1;
    if (this.offline === "refuse") {
      this.stats.refused += 1;
      client.resetAndDestroy();
      return;
    }
    const upstream = new Socket();
    const conn: Conn = {
      id: this.nextId++,
      client,
      upstream,
      up: undefined as unknown as Pipe,
      down: undefined as unknown as Pipe,
      tracker: new RequestTracker(),
      resetAfterBytes: null,
      bytesSeen: 0,
      responseFault: null,
      responseBuf: Buffer.alloc(0),
      uploadCut: null,
      observing: [],
      websocket: false,
      dead: false,
    };
    conn.up = new Pipe(upstream, this);
    conn.down = new Pipe(client, this);
    this.conns.add(conn);
    client.setNoDelay(true);
    upstream.setNoDelay(true);

    if (this.offline === "blackhole") this.freeze(conn);

    upstream.connect(this.upstreamPort, "127.0.0.1");
    client.on("data", (d) => this.onClientData(conn, d));
    upstream.on("data", (d) => this.onUpstreamData(conn, d));

    // A frozen connection is half-open: the far side going away must not
    // reach the client, which only learns through its own timeouts.
    client.on("end", () => {
      if (conn.up.isFrozen) return;
      conn.up.send(null, () => upstream.end());
    });
    upstream.on("end", () => {
      if (conn.down.isFrozen) return;
      conn.down.send(null, () => client.end());
    });
    // Let bytes still in the delay queue land before tearing down.
    client.on("close", () => {
      if (conn.dead) return;
      // A frozen pipe drops everything, so the teardown can't queue behind it.
      if (conn.up.isFrozen) this.kill(conn, false);
      else conn.up.send(null, () => this.kill(conn, false));
    });
    upstream.on("close", () => {
      if (conn.dead || conn.down.isFrozen) return;
      conn.down.send(null, () => this.kill(conn, false));
    });
    client.on("error", () => {});
    upstream.on("error", () => {
      if (!conn.down.isFrozen) this.kill(conn, true);
    });
  }

  private freeze(c: Conn): void {
    c.up.freeze();
    c.down.freeze();
  }

  private kill(c: Conn, reset: boolean): void {
    if (c.dead) return;
    c.dead = true;
    // A fault that matched but never fired (the connection died first, say
    // from a random reset) goes back in the queue for the retry.
    const unfired = [
      ...c.observing,
      ...(c.responseFault ? [c.responseFault] : []),
      ...(c.uploadCut ? [c.uploadCut.pending] : []),
    ];
    for (const u of unfired) {
      this.pending.unshift({
        armed: u.fault,
        remaining: 1,
        resolve: u.resolve,
      });
    }
    c.observing = [];
    c.responseFault = null;
    c.uploadCut = null;
    c.up.close();
    c.down.close();
    if (reset) {
      this.stats.resets += 1;
      if (!c.client.destroyed) c.client.resetAndDestroy();
      if (!c.upstream.destroyed) c.upstream.resetAndDestroy();
    } else {
      c.client.destroy();
      c.upstream.destroy();
    }
    this.conns.delete(c);
  }

  /**
   * Counts this request against every armed fault it matches, and returns
   * the first one that's due. A due fault that loses the tie fires on the
   * next matching request.
   */
  private matchPending(line: string): Pending | null {
    const [method, target] = line.split(" ");
    if (typeof target !== "string") return null;
    let due: Pending | null = null;
    for (const p of this.pending) {
      if (p.armed.method !== method || !target.startsWith(p.armed.path)) {
        continue;
      }
      p.remaining -= 1;
      if (p.remaining <= 0 && due === null) due = p;
    }
    if (due !== null) this.pending = this.pending.filter((x) => x !== due);
    return due;
  }

  private fire(
    p: { armed: HttpFault } | { fault: HttpFault },
    request: string,
    resolve: (f: FiredFault) => void,
  ): void {
    const fault = "armed" in p ? p.armed : p.fault;
    const f: FiredFault = { fault, atMs: performance.now(), request };
    this.fired.push(f);
    resolve(f);
  }

  private onClientData(c: Conn, data: Buffer): void {
    if (c.dead || c.up.isFrozen) return;
    if (c.uploadCut !== null) {
      this.continueUploadCut(c, data);
      return;
    }
    const starts = c.tracker.feed(data);
    if (c.tracker.raw) c.websocket = true;

    for (const s of starts) {
      // Each request on a kept-alive connection gets its own chance of a
      // random reset somewhere in its first 4 KiB, either direction.
      c.resetAfterBytes =
        this.link.resetChance > 0 && this.random() < this.link.resetChance
          ? c.bytesSeen + Math.floor(this.random() * 4096)
          : null;
      const p = this.matchPending(s.line);
      if (!p) continue;
      // The armed request decides this connection's fate, not a random reset.
      c.resetAfterBytes = null;
      if (p.armed.phase === "observe") {
        // Report once the request's bytes have actually gone upstream.
        c.observing.push({
          fault: p.armed,
          request: s.line,
          resolve: p.resolve,
        });
        continue;
      }
      if (p.armed.phase === "mid-upload") {
        // Half the body; with no body, half the headers. Either way the
        // server never sees a whole request.
        const keep =
          s.contentLength > 0
            ? s.bodyStart + Math.floor(s.contentLength / 2)
            : Math.floor(s.bodyStart / 2);
        c.uploadCut = {
          left: keep,
          pending: { fault: p.armed, resolve: p.resolve },
          fire: () => this.fire(p, s.line, p.resolve),
        };
        break;
      }
      c.responseFault = { fault: p.armed, request: s.line, resolve: p.resolve };
      c.responseBuf = Buffer.alloc(0);
    }

    c.bytesSeen += data.length;
    if (c.resetAfterBytes !== null && !c.websocket) {
      if (c.bytesSeen >= c.resetAfterBytes) {
        const cut = Math.max(
          0,
          data.length - (c.bytesSeen - c.resetAfterBytes),
        );
        c.resetAfterBytes = null;
        c.up.send(data.subarray(0, cut), () => this.kill(c, true));
        return;
      }
    }

    if (c.uploadCut !== null) {
      this.continueUploadCut(c, data);
      return;
    }
    c.up.send(
      data,
      c.observing.length > 0
        ? () =>
            c.upstream.write("", (err) => {
              // A failed write never reached the server; kill() re-queues.
              if (err || c.dead) return;
              for (const o of c.observing.splice(0)) {
                this.fire({ fault: o.fault }, o.request, o.resolve);
              }
            })
        : undefined,
    );
  }

  /** Forwards up to the cut point, then resets. Spans chunks. */
  private continueUploadCut(c: Conn, data: Buffer): void {
    const cut = c.uploadCut;
    if (cut === null) return;
    // Past the cut point: the reset is queued, drop everything else.
    if (cut.left === Number.POSITIVE_INFINITY) return;
    if (data.length < cut.left) {
      cut.left -= data.length;
      c.up.send(data);
      return;
    }
    c.up.send(data.subarray(0, cut.left), () => {
      c.uploadCut = null;
      cut.fire();
      this.kill(c, true);
    });
    // Anything after the cut point is dropped.
    c.uploadCut = { ...cut, left: Number.POSITIVE_INFINITY };
  }

  private onUpstreamData(c: Conn, data: Buffer): void {
    if (c.dead || c.down.isFrozen) return;
    const rf = c.responseFault;
    c.bytesSeen += data.length;
    if (rf === null) {
      if (c.resetAfterBytes !== null && !c.websocket) {
        if (c.bytesSeen >= c.resetAfterBytes) {
          const cut = Math.max(
            0,
            data.length - (c.bytesSeen - c.resetAfterBytes),
          );
          c.down.send(data.subarray(0, cut), () => this.kill(c, true));
          c.resetAfterBytes = null;
          return;
        }
      }
      c.down.send(data);
      return;
    }
    if (rf.fault.phase === "after-commit") {
      // The server answered, so it committed. The client never hears it.
      c.responseFault = null;
      this.fire(rf, rf.request, rf.resolve);
      this.kill(c, true);
      return;
    }
    if (rf.draining) return;
    // mid-response / stall-response: wait for the headers and some body.
    c.responseBuf = Buffer.concat([c.responseBuf, data]);
    const end = c.responseBuf.indexOf(HEADER_END);
    if (end < 0 || c.responseBuf.length <= end + 4) return;
    const body = c.responseBuf.length - (end + 4);
    const keep = end + 4 + Math.floor(body / 2);
    const chunk = c.responseBuf.subarray(0, keep);
    // Stay armed (and drop later bytes) until the action runs, so a
    // connection that dies first puts the fault back in the queue.
    rf.draining = true;
    c.down.send(chunk, () => {
      c.responseFault = null;
      this.fire(rf, rf.request, rf.resolve);
      if (rf.fault.phase === "stall-response") this.freeze(c);
      else this.kill(c, true);
    });
  }
}
