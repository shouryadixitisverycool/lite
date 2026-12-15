import { describe, expect, it } from "vitest";
import {
  buildLiveWebSocketUrl,
  CLIENT_CONNECT_TIMEOUT_MS,
  LIVE_DEBOUNCE_MS,
  LIVE_HEARTBEAT_TIMEOUT_MS,
  LiveClient,
  type LiveNudgeEvent,
  type LiveSocket,
  type LiveSocketConnectRequest,
  type LiveTerminalReason,
  PROTOCOL_HEADER,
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

describe("LiveClient", () => {
  it("converts http/https base URLs to ws/wss /v1/live", () => {
    expect(buildLiveWebSocketUrl("https://lite.example.com/")).toBe(
      "wss://lite.example.com/v1/live",
    );
    expect(buildLiveWebSocketUrl("http://localhost:8080")).toBe(
      "ws://localhost:8080/v1/live",
    );
  });

  it("sends auth and protocol headers, coalesces messages over 300ms, and ignores unknown types", async () => {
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
    expect(requests[0]?.headers[PROTOCOL_HEADER]).toBe("1");

    const ws = sockets[0];
    expect(ws).toBeDefined();
    ws?.emitOpen();
    expect(client.getStatus()).toBe("connected");

    ws?.emitMessage({ t: "hello", v: 1 });
    scheduler.advanceBy(100);
    ws?.emitMessage({ t: "changed", owner: "owner-a" });
    scheduler.advanceBy(100);
    ws?.emitMessage({ t: "changed", owner: "owner-b" });
    ws?.emitMessage({ t: "future_message_type", foo: "bar" });
    ws?.emitMessage("not-valid-json");

    expect(nudges).toHaveLength(0);
    scheduler.advanceBy(LIVE_DEBOUNCE_MS - 200);
    expect(nudges).toHaveLength(1);
    expect(nudges[0]).toEqual({
      reason: "live_hello",
      owners: ["owner-a", "owner-b"],
    });

    // Subsequent changed message starts a fresh 300ms window.
    ws?.emitMessage({ t: "changed", owner: "owner-a" });
    scheduler.advanceBy(LIVE_DEBOUNCE_MS);
    expect(nudges).toHaveLength(2);
    expect(nudges[1]).toEqual({
      reason: "live_changed",
      owners: ["owner-a"],
    });

    client.disconnect();
    expect(client.getStatus()).toBe("disconnected");
    expect(scheduler.pendingCount()).toBe(0);
  });

  it("closes and reconnects after 75s of silence and resets timer on ping", async () => {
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

    // Ping at 50s keeps socket alive past 75s.
    scheduler.advanceBy(50_000);
    sockets[0]?.onping?.();
    scheduler.advanceBy(50_000);
    expect(sockets).toHaveLength(1);
    expect(sockets[0]?.closedWith).toBeNull();

    // 25s more -> 75s since ping -> heartbeat timeout closes and schedules reconnect (attempt 0 => 1000ms).
    scheduler.advanceBy(LIVE_HEARTBEAT_TIMEOUT_MS - 50_000);
    expect(sockets[0]?.closedWith).not.toBeNull();
    expect(client.getStatus()).toBe("reconnecting");

    scheduler.advanceBy(1_000);
    await Promise.resolve();
    expect(sockets).toHaveLength(2);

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
});
