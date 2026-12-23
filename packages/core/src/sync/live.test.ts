import { describe, expect, it } from "vitest";
import {
  buildLiveWebSocketUrl,
  CLIENT_CONNECT_TIMEOUT_MS,
  LIVE_DEBOUNCE_MS,
  LIVE_HEARTBEAT_TIMEOUT_MS,
  LIVE_PING_INTERVAL_MS,
  LiveClient,
  type LiveNudgeEvent,
  type LiveSocket,
  type LiveSocketConnectRequest,
  type LiveTerminalReason,
  PROTOCOL_HEADER,
  PROTOCOL_VERSION,
  type SyncScheduler,
  WS_CLOSE_PROTOCOL_TOO_NEW,
  WS_CLOSE_PROTOCOL_TOO_OLD,
  WS_CLOSE_UNAUTHORIZED,
} from "../index.ts";

class FakeScheduler implements SyncScheduler {
  nowMs = 0;
  private nextId = 1;
  private timers = new Map<number, { dueAt: number; cb: () => void }>();

  setTimeout(callback: () => void, delayMs: number): number {
    const id = this.nextId++;
    this.timers.set(id, {
      dueAt: this.nowMs + Math.max(0, delayMs),
      cb: callback,
    });
    return id;
  }

  clearTimeout(handle: unknown): void {
    if (typeof handle === "number") {
      this.timers.delete(handle);
    }
  }

  advanceBy(ms: number): void {
    const target = this.nowMs + ms;
    for (;;) {
      let nextEntry: [number, { dueAt: number; cb: () => void }] | null = null;
      for (const entry of this.timers.entries()) {
        if (entry[1].dueAt <= target) {
          if (!nextEntry || entry[1].dueAt < nextEntry[1].dueAt) {
            nextEntry = entry;
          }
        }
      }
      if (!nextEntry) {
        this.nowMs = target;
        return;
      }
      const [id, timer] = nextEntry;
      this.timers.delete(id);
      this.nowMs = timer.dueAt;
      timer.cb();
    }
  }

  pendingCount(): number {
    return this.timers.size;
  }
}

class FakeLiveSocket implements LiveSocket {
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: ((event: { code: number; reason?: string }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  onping: (() => void) | null = null;
  closedWith: { code?: number; reason?: string } | null = null;

  close(code?: number, reason?: string): void {
    this.closedWith = {
      ...(code !== undefined ? { code } : {}),
      ...(reason !== undefined ? { reason } : {}),
    };
  }

  emitOpen(): void {
    this.onopen?.();
  }

  emitMessage(payload: unknown): void {
    const data =
      typeof payload === "string" ? payload : JSON.stringify(payload);
    this.onmessage?.({ data });
  }

  emitClose(code: number, reason?: string): void {
    this.onclose?.(reason !== undefined ? { code, reason } : { code });
  }
}

const flushPromises = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

describe("LiveClient", () => {
  it("converts http/https base URLs to ws/wss /v1/live", () => {
    expect(buildLiveWebSocketUrl("https://lite.example.com/")).toBe(
      "wss://lite.example.com/v1/live",
    );
    expect(buildLiveWebSocketUrl("http://localhost:8080")).toBe(
      "ws://localhost:8080/v1/live",
    );
  });

  it("sends auth and protocol headers, nudges on the leading edge, coalesces the window after it, and ignores unknown types", async () => {
    const scheduler = new FakeScheduler();
    const requests: LiveSocketConnectRequest[] = [];
    const sockets: FakeLiveSocket[] = [];
    const nudges: LiveNudgeEvent[] = [];

    const client = new LiveClient({
      baseUrl: "https://lite.example.com",
      getToken: () => "tok-123",
      scheduler,
      createSocket: (req) => {
        requests.push(req);
        const ws = new FakeLiveSocket();
        sockets.push(ws);
        return ws;
      },
      onNudge: (ev) => nudges.push(ev),
    });

    client.connect();
    await Promise.resolve();

    expect(requests).toHaveLength(1);
    expect(requests[0]?.url).toBe("wss://lite.example.com/v1/live");
    expect(requests[0]?.headers.Authorization).toBe("Bearer tok-123");
    expect(requests[0]?.headers[PROTOCOL_HEADER]).toBe(
      String(PROTOCOL_VERSION),
    );

    const ws = sockets[0];
    expect(ws).toBeDefined();
    ws?.emitOpen();
    expect(client.getStatus()).toBe("connected");

    // Leading edge: the first message nudges at once.
    ws?.emitMessage({ t: "hello", v: 1 });
    expect(nudges).toEqual([{ reason: "live_hello", owners: [] }]);

    // onNudge returned no promise, so the window started with the nudge.
    scheduler.advanceBy(10);
    ws?.emitMessage({ t: "changed", owner: "owner-a" });
    ws?.emitMessage({ t: "changed", owner: "owner-b" });
    ws?.emitMessage({ t: "future_message_type", foo: "bar" });
    ws?.emitMessage("not-valid-json");
    expect(nudges).toHaveLength(1);

    scheduler.advanceBy(LIVE_DEBOUNCE_MS - 10);
    expect(nudges).toHaveLength(2);
    expect(nudges[1]).toEqual({
      reason: "live_changed",
      owners: ["owner-a", "owner-b"],
    });

    // A quiet window closes, and the next message is a leading edge again.
    scheduler.advanceBy(LIVE_DEBOUNCE_MS);
    ws?.emitMessage({ t: "changed", owner: "owner-a" });
    expect(nudges).toHaveLength(3);
    expect(nudges[2]).toEqual({ reason: "live_changed", owners: ["owner-a"] });

    client.disconnect();
    expect(client.getStatus()).toBe("disconnected");
    expect(scheduler.pendingCount()).toBe(0);
  });

  it("closes and reconnects after 50s of silence and resets timer on ping", async () => {
    const scheduler = new FakeScheduler();
    const sockets: FakeLiveSocket[] = [];

    const client = new LiveClient({
      baseUrl: "https://lite.example.com",
      getToken: () => "tok-123",
      scheduler,
      random: () => 1,
      createSocket: () => {
        const ws = new FakeLiveSocket();
        sockets.push(ws);
        return ws;
      },
      onNudge: () => {},
    });

    client.connect();
    await Promise.resolve();
    sockets[0]?.emitOpen();

    // Keepalives every 30 s keep an idle socket up indefinitely.
    for (let i = 0; i < 4; i += 1) {
      scheduler.advanceBy(LIVE_PING_INTERVAL_MS);
      sockets[0]?.emitMessage({ t: "ping" });
    }
    // A ping delayed by 19 s past the 30 s interval (49 s total) keeps the
    // socket alive under the 50 s timeout.
    scheduler.advanceBy(LIVE_PING_INTERVAL_MS + 19_000);
    sockets[0]?.emitMessage({ t: "ping" });
    expect(sockets).toHaveLength(1);
    expect(sockets[0]?.closedWith).toBeNull();

    // A ping frame counts too.
    scheduler.advanceBy(LIVE_PING_INTERVAL_MS);
    sockets[0]?.onping?.();
    scheduler.advanceBy(LIVE_HEARTBEAT_TIMEOUT_MS - 1);
    expect(sockets).toHaveLength(1);
    expect(sockets[0]?.closedWith).toBeNull();

    // 50 s since the last keepalive: close and schedule a reconnect (attempt 0 => 1000ms).
    scheduler.advanceBy(1);
    expect(sockets[0]?.closedWith).toEqual({
      code: 4000,
      reason: "heartbeat timeout",
    });
    expect(client.getStatus()).toBe("reconnecting");

    scheduler.advanceBy(1_000);
    await Promise.resolve();
    expect(sockets).toHaveLength(2);

    client.disconnect();
  });

  it("leaves 20 s between the ping interval and the silence timeout", () => {
    expect(LIVE_HEARTBEAT_TIMEOUT_MS - LIVE_PING_INTERVAL_MS).toBe(20_000);
  });

  it("ignores notifyActivity() while the socket is still connecting", async () => {
    const scheduler = new FakeScheduler();
    const sockets: FakeLiveSocket[] = [];
    let alive = 0;

    const client = new LiveClient({
      baseUrl: "https://lite.example.com",
      getToken: () => "tok-123",
      scheduler,
      createSocket: () => {
        const ws = new FakeLiveSocket();
        sockets.push(ws);
        return ws;
      },
      onNudge: () => {},
      onAlive: () => {
        alive += 1;
      },
    });

    client.connect();
    await Promise.resolve();
    expect(client.getStatus()).toBe("connecting");
    client.notifyActivity();
    expect(alive).toBe(0);

    sockets[0]?.emitOpen();
    client.notifyActivity();
    expect(alive).toBe(1);
    client.disconnect();
  });

  it("stops without reconnecting on 4401, 4426, and 4400", async () => {
    const cases: Array<{ code: number; expected: LiveTerminalReason }> = [
      { code: WS_CLOSE_UNAUTHORIZED, expected: "unauthorized" },
      { code: WS_CLOSE_PROTOCOL_TOO_OLD, expected: "protocol_too_old" },
      { code: WS_CLOSE_PROTOCOL_TOO_NEW, expected: "protocol_too_new" },
    ];

    for (const { code, expected } of cases) {
      const scheduler = new FakeScheduler();
      const sockets: FakeLiveSocket[] = [];
      const terminals: Array<{ reason: LiveTerminalReason; code: number }> = [];

      const client = new LiveClient({
        baseUrl: "https://lite.example.com",
        getToken: () => "tok-123",
        scheduler,
        createSocket: () => {
          const ws = new FakeLiveSocket();
          sockets.push(ws);
          return ws;
        },
        onNudge: () => {},
        onTerminalClose: (reason, c) => terminals.push({ reason, code: c }),
      });

      client.connect();
      await Promise.resolve();
      sockets[0]?.emitOpen();
      sockets[0]?.emitClose(code);

      expect(client.getStatus()).toBe("stopped_terminal");
      expect(terminals).toEqual([{ reason: expected, code }]);

      scheduler.advanceBy(120_000);
      await Promise.resolve();
      expect(sockets).toHaveLength(1);
    }
  });

  it("reads the version on each connect and reports hello.v before the nudge", async () => {
    const scheduler = new FakeScheduler();
    const sockets: FakeLiveSocket[] = [];
    const sent: (string | undefined)[] = [];
    const calls: string[] = [];
    let version = 2;
    const client = new LiveClient({
      baseUrl: "https://lite.example.com",
      getToken: () => "tok-123",
      getProtocolVersion: async () => version,
      scheduler,
      createSocket: (req) => {
        sent.push(req.headers["X-Lite-Protocol"]);
        const ws = new FakeLiveSocket();
        sockets.push(ws);
        return ws;
      },
      onHelloVersion: (v) => calls.push(`version ${v}`),
      onNudge: () => calls.push("nudge"),
    });
    client.connect();
    await flushPromises();
    sockets[0]?.emitOpen();
    sockets[0]?.emitMessage({ t: "hello", v: 3 });
    expect(calls).toEqual(["version 3", "nudge"]);

    version = 3;
    sockets[0]?.emitClose(1006);
    scheduler.advanceBy(60_000);
    await flushPromises();
    expect(sent).toEqual(["2", "3"]);
    client.disconnect();
  });

  it("reconnects after a refused version only once the re-check settles", async () => {
    for (const code of [WS_CLOSE_PROTOCOL_TOO_NEW, WS_CLOSE_PROTOCOL_TOO_OLD]) {
      const scheduler = new FakeScheduler();
      const sockets: FakeLiveSocket[] = [];
      const refused: number[][] = [];
      const terminals: number[] = [];
      let settle = () => {};
      let final = false;
      const client = new LiveClient({
        baseUrl: "https://lite.example.com",
        getToken: () => "tok-123",
        protocolVersion: 3,
        scheduler,
        createSocket: () => {
          const ws = new FakeLiveSocket();
          sockets.push(ws);
          return ws;
        },
        onNudge: () => {},
        onVersionRefused: (c, v) => {
          refused.push([c, v]);
          if (final) return null;
          return new Promise<void>((resolve) => {
            settle = resolve;
          });
        },
        onTerminalClose: (_reason, c) => terminals.push(c),
      });
      client.connect();
      await flushPromises();
      sockets[0]?.emitClose(code);
      expect(refused).toEqual([[code, 3]]);
      scheduler.advanceBy(120_000);
      await flushPromises();
      expect(sockets).toHaveLength(1);

      settle();
      await flushPromises();
      expect(sockets).toHaveLength(1);
      scheduler.advanceBy(60_000);
      await flushPromises();
      expect(sockets).toHaveLength(2);

      final = true;
      sockets[1]?.emitClose(code);
      expect(client.getStatus()).toBe("stopped_terminal");
      expect(terminals).toEqual([code]);
    }
  });

  it("reconnects with exponential backoff capped at 60s and resets attempt on hello", async () => {
    const scheduler = new FakeScheduler();
    const sockets: FakeLiveSocket[] = [];

    const client = new LiveClient({
      baseUrl: "https://lite.example.com",
      getToken: () => "tok-123",
      scheduler,
      random: () => 1,
      createSocket: () => {
        const ws = new FakeLiveSocket();
        sockets.push(ws);
        return ws;
      },
      onNudge: () => {},
    });

    client.connect();
    await Promise.resolve();

    // Fail 7 times: delays should be 1s, 2s, 4s, 8s, 16s, 32s, 60s.
    const expectedDelays = [1_000, 2_000, 4_000, 8_000, 16_000, 32_000, 60_000];
    for (let i = 0; i < expectedDelays.length; i++) {
      sockets[i]?.emitClose(1006);
      const delay = expectedDelays[i] ?? 0;
      scheduler.advanceBy(delay - 1);
      await Promise.resolve();
      expect(sockets).toHaveLength(i + 1);
      scheduler.advanceBy(1);
      await Promise.resolve();
      expect(sockets).toHaveLength(i + 2);
    }

    // Receiving hello resets attempt back to 0.
    const latest = sockets[sockets.length - 1];
    latest?.emitOpen();
    latest?.emitMessage({ t: "hello", v: 1 });
    expect(client.getAttempt()).toBe(0);

    client.disconnect();
  });

  it("isolates throwing onStatusChange so terminal 4401 close still reaches onTerminalClose", async () => {
    const scheduler = new FakeScheduler();
    const sockets: FakeLiveSocket[] = [];
    const terminals: Array<{ reason: LiveTerminalReason; code: number }> = [];

    const client = new LiveClient({
      baseUrl: "https://lite.example.com",
      getToken: () => "tok-123",
      scheduler,
      createSocket: () => {
        const ws = new FakeLiveSocket();
        sockets.push(ws);
        return ws;
      },
      onNudge: () => {},
      onStatusChange: () => {
        throw new Error("status listener exploded");
      },
      onTerminalClose: (reason, code) => terminals.push({ reason, code }),
    });

    client.connect();
    await Promise.resolve();
    sockets[0]?.emitClose(WS_CLOSE_UNAUTHORIZED);

    expect(client.getStatus()).toBe("stopped_terminal");
    expect(terminals).toEqual([
      { reason: "unauthorized", code: WS_CLOSE_UNAUTHORIZED },
    ]);
  });

  it("retries stalled connections that never fire onopen or onclose after connectTimeoutMs", async () => {
    const scheduler = new FakeScheduler();
    const sockets: FakeLiveSocket[] = [];

    const client = new LiveClient({
      baseUrl: "https://lite.example.com",
      getToken: () => "tok-123",
      scheduler,
      random: () => 1,
      createSocket: () => {
        const ws = new FakeLiveSocket();
        sockets.push(ws);
        return ws;
      },
      onNudge: () => {},
    });

    client.connect();
    await Promise.resolve();
    expect(client.getStatus()).toBe("connecting");
    expect(sockets).toHaveLength(1);

    // Advance past connect timeout (5s) without onopen or onclose firing.
    scheduler.advanceBy(CLIENT_CONNECT_TIMEOUT_MS);
    expect(sockets[0]?.closedWith).toEqual({
      code: 4000,
      reason: "connect timeout",
    });
    expect(client.getStatus()).toBe("reconnecting");

    // Reconnect backoff (attempt 0 => 1000ms) opens a second socket.
    scheduler.advanceBy(1_000);
    await Promise.resolve();
    expect(sockets).toHaveLength(2);
    sockets[1]?.emitOpen();
    expect(client.getStatus()).toBe("connected");

    client.disconnect();
  });

  describe("nudge coalescing against an in-flight cycle", () => {
    const W = 75;

    function setup() {
      const scheduler = new FakeScheduler();
      const sockets: FakeLiveSocket[] = [];
      const nudges: LiveNudgeEvent[] = [];
      const cycles: Array<{
        resolve: () => void;
        reject: (e: unknown) => void;
      }> = [];
      const client = new LiveClient({
        baseUrl: "https://lite.example.com",
        getToken: () => "tok",
        scheduler,
        debounceMs: W,
        heartbeatTimeoutMs: 0,
        connectTimeoutMs: 0,
        random: () => 0,
        createSocket: () => {
          const ws = new FakeLiveSocket();
          sockets.push(ws);
          return ws;
        },
        onNudge: (ev) => {
          nudges.push(ev);
          return new Promise<void>((resolve, reject) => {
            cycles.push({ resolve, reject });
          });
        },
      });
      const open = async () => {
        client.connect();
        await Promise.resolve();
        const ws = sockets[sockets.length - 1] as FakeLiveSocket;
        ws.emitOpen();
        return ws;
      };
      /** Ends the oldest running cycle and lets its settle callback run. */
      const finishCycle = async () => {
        cycles.shift()?.resolve();
        await Promise.resolve();
        await Promise.resolve();
      };
      return { scheduler, sockets, nudges, cycles, client, open, finishCycle };
    }

    it("starts the first cycle immediately", async () => {
      const t = setup();
      const ws = await t.open();
      ws.emitMessage({ t: "changed", owner: "a" });
      expect(t.nudges).toEqual([{ reason: "live_changed", owners: ["a"] }]);
      expect(t.cycles).toHaveLength(1);
    });

    it("holds messages during the cycle and sends one follow-up when the window after it ends", async () => {
      const t = setup();
      const ws = await t.open();
      ws.emitMessage({ t: "hello", v: 1 });
      expect(t.nudges).toHaveLength(1);

      // The cycle runs longer than the window. Nothing fires early.
      ws.emitMessage({ t: "changed", owner: "a" });
      t.scheduler.advanceBy(W * 4);
      ws.emitMessage({ t: "changed", owner: "b" });
      expect(t.nudges).toHaveLength(1);

      await t.finishCycle();
      t.scheduler.advanceBy(W - 1);
      // Arrives inside the window after the cycle: joins the same follow-up.
      ws.emitMessage({ t: "changed", owner: "c" });
      expect(t.nudges).toHaveLength(1);
      t.scheduler.advanceBy(1);
      expect(t.nudges).toHaveLength(2);
      expect(t.nudges[1]).toEqual({
        reason: "live_changed",
        owners: ["a", "b", "c"],
      });

      // Nothing pending: the follow-up's window closes without another nudge.
      await t.finishCycle();
      t.scheduler.advanceBy(W * 10);
      expect(t.nudges).toHaveLength(2);
      expect(t.scheduler.pendingCount()).toBe(0);
    });

    it("collapses a burst into exactly one follow-up", async () => {
      const t = setup();
      const ws = await t.open();
      for (let i = 0; i < 20; i += 1) {
        ws.emitMessage({ t: "changed", owner: `o${i % 3}` });
      }
      expect(t.nudges).toHaveLength(1);
      await t.finishCycle();
      t.scheduler.advanceBy(W);
      expect(t.nudges).toHaveLength(2);
      expect(t.nudges[1]?.owners.sort()).toEqual(["o0", "o1", "o2"]);
      await t.finishCycle();
      t.scheduler.advanceBy(W * 10);
      expect(t.nudges).toHaveLength(2);
      expect(t.cycles).toHaveLength(0);
    });

    it("never has two cycles in flight", async () => {
      const t = setup();
      const ws = await t.open();
      let inFlightMax = 0;
      for (let step = 0; step < 200; step += 1) {
        if (step % 3 === 0) ws.emitMessage({ t: "changed", owner: `o${step}` });
        if (step % 7 === 0) await t.finishCycle();
        t.scheduler.advanceBy(13);
        inFlightMax = Math.max(inFlightMax, t.cycles.length);
      }
      expect(inFlightMax).toBe(1);
    });

    it("never loses the last change", async () => {
      const t = setup();
      const ws = await t.open();
      const seen = new Set<string>();
      let sent = 0;
      for (let step = 0; step < 300; step += 1) {
        if (step % 2 === 0) {
          ws.emitMessage({ t: "changed", owner: `o${step}` });
          sent += 1;
        }
        if (step % 5 === 0) await t.finishCycle();
        t.scheduler.advanceBy(17);
      }
      // Drain: finish whatever runs, let every window close.
      for (let i = 0; i < 10; i += 1) {
        await t.finishCycle();
        t.scheduler.advanceBy(W);
      }
      for (const n of t.nudges) for (const o of n.owners) seen.add(o);
      expect(seen.size).toBe(sent);
      expect(t.cycles).toHaveLength(0);
      expect(t.scheduler.pendingCount()).toBe(0);
    });

    it("treats a rejected or throwing onNudge as a finished cycle", async () => {
      const t = setup();
      const ws = await t.open();
      ws.emitMessage({ t: "changed", owner: "a" });
      ws.emitMessage({ t: "changed", owner: "b" });
      t.cycles.shift()?.reject(new Error("boom"));
      await Promise.resolve();
      await Promise.resolve();
      t.scheduler.advanceBy(W);
      expect(t.nudges.map((n) => n.owners)).toEqual([["a"], ["b"]]);

      const scheduler = new FakeScheduler();
      const sockets: FakeLiveSocket[] = [];
      let calls = 0;
      const client = new LiveClient({
        baseUrl: "https://lite.example.com",
        getToken: () => "tok",
        scheduler,
        debounceMs: W,
        heartbeatTimeoutMs: 0,
        createSocket: () => {
          const s = new FakeLiveSocket();
          sockets.push(s);
          return s;
        },
        onNudge: () => {
          calls += 1;
          throw new Error("observer bug");
        },
      });
      client.connect();
      await Promise.resolve();
      sockets[0]?.emitOpen();
      sockets[0]?.emitMessage({ t: "hello", v: 1 });
      sockets[0]?.emitMessage({ t: "changed", owner: "a" });
      scheduler.advanceBy(W);
      expect(calls).toBe(2);
      client.disconnect();
      expect(scheduler.pendingCount()).toBe(0);
    });

    it("drops nudge state on a terminal close so a late cycle can't nudge again", async () => {
      for (const code of [4401, 4426, 4400]) {
        const t = setup();
        const ws = await t.open();
        ws.emitMessage({ t: "changed", owner: "a" });
        ws.emitMessage({ t: "changed", owner: "b" });
        ws.emitClose(code);
        expect(t.client.getStatus()).toBe("stopped_terminal");
        expect(t.scheduler.pendingCount()).toBe(0);

        await t.finishCycle();
        t.scheduler.advanceBy(W * 10);
        expect(t.scheduler.pendingCount()).toBe(0);
        expect(t.nudges).toHaveLength(1);
      }
    });

    it("drops nudge state when a reconnect finds no token", async () => {
      let token: string | null = "tok";
      const scheduler = new FakeScheduler();
      const sockets: FakeLiveSocket[] = [];
      const nudges: LiveNudgeEvent[] = [];
      const cycles: Array<() => void> = [];
      const client = new LiveClient({
        baseUrl: "https://lite.example.com",
        getToken: () => token,
        scheduler,
        debounceMs: W,
        heartbeatTimeoutMs: 0,
        connectTimeoutMs: 0,
        random: () => 0,
        createSocket: () => {
          const s = new FakeLiveSocket();
          sockets.push(s);
          return s;
        },
        onNudge: (ev) => {
          nudges.push(ev);
          return new Promise<void>((resolve) => cycles.push(resolve));
        },
      });
      client.connect();
      await Promise.resolve();
      sockets[0]?.emitOpen();
      sockets[0]?.emitMessage({ t: "changed", owner: "a" });
      sockets[0]?.emitMessage({ t: "changed", owner: "b" });
      token = null;
      sockets[0]?.emitClose(1006);
      scheduler.advanceBy(1);
      await Promise.resolve();
      expect(client.getStatus()).toBe("stopped_terminal");

      cycles.shift()?.();
      await Promise.resolve();
      await Promise.resolve();
      scheduler.advanceBy(W * 10);
      expect(scheduler.pendingCount()).toBe(0);
      expect(nudges).toHaveLength(1);
    });

    it("survives a thenable whose then() throws or that settles twice", async () => {
      const scheduler = new FakeScheduler();
      const sockets: FakeLiveSocket[] = [];
      const nudges: LiveNudgeEvent[] = [];
      let mode: "throws" | "twice" = "throws";
      const client = new LiveClient({
        baseUrl: "https://lite.example.com",
        getToken: () => "tok",
        scheduler,
        debounceMs: W,
        heartbeatTimeoutMs: 0,
        createSocket: () => {
          const s = new FakeLiveSocket();
          sockets.push(s);
          return s;
        },
        onNudge: (ev) => {
          nudges.push(ev);
          if (mode === "throws") {
            return {
              // biome-ignore lint/suspicious/noThenProperty: a broken thenable is what this test feeds in.
              then() {
                throw new Error("broken thenable");
              },
            };
          }
          return {
            // biome-ignore lint/suspicious/noThenProperty: a thenable that settles twice is what this test feeds in.
            then(ok: () => void) {
              ok();
              ok();
            },
          };
        },
      });
      client.connect();
      await Promise.resolve();
      const ws = sockets[0] as FakeLiveSocket;
      ws.emitOpen();

      ws.emitMessage({ t: "changed", owner: "a" });
      ws.emitMessage({ t: "changed", owner: "b" });
      scheduler.advanceBy(W);
      expect(nudges.map((n) => n.owners)).toEqual([["a"], ["b"]]);

      scheduler.advanceBy(W * 2);
      mode = "twice";
      ws.emitMessage({ t: "changed", owner: "c" });
      // One window timer, not two.
      expect(scheduler.pendingCount()).toBe(1);
      scheduler.advanceBy(W);
      expect(scheduler.pendingCount()).toBe(0);
      client.disconnect();
    });

    it("ignores a cycle that settles after disconnect and starts fresh on reconnect", async () => {
      const t = setup();
      const ws = await t.open();
      ws.emitMessage({ t: "hello", v: 1 });
      ws.emitMessage({ t: "changed", owner: "a" });
      t.client.disconnect();
      expect(t.scheduler.pendingCount()).toBe(0);

      // The old cycle settles late: no window, no timer, no nudge.
      await t.finishCycle();
      expect(t.scheduler.pendingCount()).toBe(0);
      expect(t.nudges).toHaveLength(1);

      const ws2 = await t.open();
      ws2.emitMessage({ t: "hello", v: 1 });
      expect(t.nudges).toHaveLength(2);
      expect(t.nudges[1]).toEqual({ reason: "live_hello", owners: [] });
    });

    it("keeps the in-flight cycle across a reconnect and folds the new hello into the follow-up", async () => {
      const t = setup();
      const ws = await t.open();
      ws.emitMessage({ t: "changed", owner: "a" });
      expect(t.nudges).toHaveLength(1);

      ws.emitClose(1006);
      expect(t.client.getStatus()).toBe("reconnecting");
      t.scheduler.advanceBy(1);
      await Promise.resolve();
      const ws2 = t.sockets[t.sockets.length - 1] as FakeLiveSocket;
      expect(ws2).not.toBe(ws);
      ws2.emitOpen();
      ws2.emitMessage({ t: "hello", v: 1 });
      expect(t.nudges).toHaveLength(1);

      await t.finishCycle();
      t.scheduler.advanceBy(W);
      expect(t.nudges[1]).toEqual({ reason: "live_hello", owners: [] });
    });
  });
});
