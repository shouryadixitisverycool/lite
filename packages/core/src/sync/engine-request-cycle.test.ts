import { describe, expect, it } from "vitest";
import {
  type HttpResult,
  LiveClient,
  type LiveSocket,
  MemorySyncStore,
  type MetaResponse,
  type PullResponse,
  SyncEngine,
  type SyncEngineOptions,
  type SyncScheduler,
  type SyncTransport,
  type Uuid,
} from "../index.ts";

const SAM: Uuid = "0193c8a1-0000-7000-8000-000000000001";

class TestScheduler implements SyncScheduler {
  nowMs = Date.parse("2026-12-15T09:00:00.000Z");
  private nextId = 1;
  timers = new Map<number, { dueAt: number; cb: () => void }>();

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

  async advanceBy(ms: number): Promise<void> {
    const target = this.nowMs + ms;
    for (;;) {
      let next: [number, { dueAt: number; cb: () => void }] | null = null;
      for (const entry of this.timers.entries()) {
        if (
          entry[1].dueAt <= target &&
          (!next || entry[1].dueAt < next[1].dueAt)
        ) {
          next = entry;
        }
      }
      if (!next) {
        this.nowMs = target;
        return;
      }
      this.timers.delete(next[0]);
      this.nowMs = next[1].dueAt;
      next[1].cb();
      await flushMicrotasks();
    }
  }
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 50; i++) {
    await Promise.resolve();
  }
}

function makeEmptyPull(overrides: Partial<PullResponse> = {}): PullResponse {
  return {
    serverTime: "2026-12-15T09:40:00.000Z",
    owners: [
      { userId: SAM, self: true, displayName: "Sam", friendsSince: null },
    ],
    profile: null,
    workouts: [],
    customExercises: [],
    routines: [],
    routineFolders: [],
    bodyWeights: [],
    reactions: [],
    deleted: [],
    cursor: "cursor-1",
    hasMore: false,
    reset: false,
    ...overrides,
  };
}

function makeDefaultMeta(): MetaResponse {
  return {
    version: "0.1.0",
    commit: "deadbeef",
    protocolVersion: 1,
    minProtocolVersion: 1,
  };
}

function createTestEngine(
  options: Omit<SyncEngineOptions, "recomputePrs">,
): SyncEngine {
  return new SyncEngine({ recomputePrs: async () => {}, ...options });
}

function gatedEngine(scheduler: TestScheduler) {
  const gates: Array<(res: HttpResult<PullResponse>) => void> = [];
  let pulls = 0;
  const engine = createTestEngine({
    store: new MemorySyncStore(),
    scheduler,
    now: () => scheduler.nowMs,
    random: () => 0.5,
    transport: {
      getMeta: async () => ({
        ok: true,
        status: 200,
        data: makeDefaultMeta(),
      }),
      push: async () => {
        throw new Error("outbox is empty, no push expected");
      },
      pull: () => {
        pulls += 1;
        return new Promise((resolve) => gates.push(resolve));
      },
    } as SyncTransport,
    selfUserId: SAM,
  });
  const ok = (cursor: string): HttpResult<PullResponse> => ({
    ok: true,
    status: 200,
    data: makeEmptyPull({ cursor }),
  });
  return {
    engine,
    gates,
    ok,
    get pulls() {
      return pulls;
    },
  };
}

describe("SyncEngine.requestCycle", () => {
  it("resolves when the cycle it started finishes, and requests during it share one follow-up", async () => {
    const scheduler = new TestScheduler();
    const t = gatedEngine(scheduler);
    const done: string[] = [];

    void t.engine.requestCycle("live_hello").then(() => done.push("first"));
    await flushMicrotasks();
    expect(t.pulls).toBe(1);
    expect(t.engine.getState().status).toBe("syncing");

    void t.engine.requestCycle("live_changed").then(() => done.push("a"));
    void t.engine.requestCycle("live_changed").then(() => done.push("b"));
    await flushMicrotasks();
    expect(done).toEqual([]);

    t.gates.shift()?.(t.ok("c-1"));
    await flushMicrotasks();
    expect(done).toEqual(["first"]);
    // One follow-up for both requests, already running.
    expect(t.pulls).toBe(2);

    t.gates.shift()?.(t.ok("c-2"));
    await flushMicrotasks();
    expect(done).toEqual(["first", "a", "b"]);
    expect(t.pulls).toBe(2);
    expect(t.engine.getState().status).toBe("idle");
    expect(scheduler.timers.size).toBe(0);
  });

  it("resolves at once when the engine is stopped", async () => {
    const scheduler = new TestScheduler();
    const t = gatedEngine(scheduler);
    t.engine.stop();
    let resolved = false;
    void t.engine.requestCycle("live_changed").then(() => {
      resolved = true;
    });
    await flushMicrotasks();
    expect(resolved).toBe(true);
    expect(t.pulls).toBe(0);
  });

  it("releases waiters queued behind a cycle when stop() is called", async () => {
    const scheduler = new TestScheduler();
    const t = gatedEngine(scheduler);
    void t.engine.requestCycle("live_hello");
    await flushMicrotasks();
    let resolved = false;
    void t.engine.requestCycle("live_changed").then(() => {
      resolved = true;
    });
    t.engine.stop();
    await flushMicrotasks();
    expect(resolved).toBe(true);
    t.gates.shift()?.(t.ok("c-1"));
    await flushMicrotasks();
    expect(t.pulls).toBe(1);
  });

  it("resolves while parked in backoff and keeps the dirty flag for the retry", async () => {
    const scheduler = new TestScheduler();
    const t = gatedEngine(scheduler);
    void t.engine.requestCycle("live_hello");
    await flushMicrotasks();
    t.gates.shift()?.({ ok: false, kind: "network", message: "offline" });
    await flushMicrotasks();
    expect(t.engine.getState().status).toBe("backoff");

    let resolved = false;
    void t.engine.requestCycle("live_changed").then(() => {
      resolved = true;
    });
    await flushMicrotasks();
    expect(resolved).toBe(true);
    expect(t.pulls).toBe(1);

    // The retry timer still runs the cycle that covers the change.
    await scheduler.advanceBy(10 * 60_000);
    expect(t.pulls).toBe(2);
    t.gates.shift()?.(t.ok("c-2"));
    await flushMicrotasks();
    expect(t.engine.getState().status).toBe("idle");
  });
});

describe("SyncEngine.requestCycle under Retry-After and 401", () => {
  it("resolves at once under a Retry-After floor and still pulls when it ends", async () => {
    const scheduler = new TestScheduler();
    const t = gatedEngine(scheduler);
    void t.engine.requestCycle("live_hello");
    await flushMicrotasks();
    t.gates.shift()?.({
      ok: false,
      kind: "http",
      status: 503,
      errorBody: null,
      retryAfterMs: 5_000,
    });
    await flushMicrotasks();

    let resolved = false;
    void t.engine.requestCycle("live_changed").then(() => {
      resolved = true;
    });
    await flushMicrotasks();
    expect(resolved).toBe(true);
    expect(t.pulls).toBe(1);

    await scheduler.advanceBy(4_999);
    expect(t.pulls).toBe(1);
    await scheduler.advanceBy(60_000);
    expect(t.pulls).toBe(2);
  });

  it("releases a waiter queued behind a cycle that a 401 blocks", async () => {
    const scheduler = new TestScheduler();
    const t = gatedEngine(scheduler);
    void t.engine.requestCycle("live_hello");
    await flushMicrotasks();
    let resolved = false;
    void t.engine.requestCycle("live_changed").then(() => {
      resolved = true;
    });
    await flushMicrotasks();
    expect(resolved).toBe(false);

    t.gates.shift()?.({
      ok: false,
      kind: "http",
      status: 401,
      errorBody: null,
      retryAfterMs: null,
    });
    await flushMicrotasks();
    expect(resolved).toBe(true);
    expect(t.engine.getState().status).toBe("blocked");
    expect(t.pulls).toBe(1);
    expect(scheduler.timers.size).toBe(0);
  });
});

describe("LiveClient wired to SyncEngine.requestCycle", () => {
  it("pulls again for a frame that arrives during a pull, and only once", async () => {
    const scheduler = new TestScheduler();
    const gates: Array<(res: HttpResult<PullResponse>) => void> = [];
    const pullStartedAt: number[] = [];
    const engine = createTestEngine({
      store: new MemorySyncStore(),
      scheduler,
      now: () => scheduler.nowMs,
      random: () => 0.5,
      transport: {
        getMeta: async () => ({
          ok: true,
          status: 200,
          data: makeDefaultMeta(),
        }),
        push: async () => {
          throw new Error("outbox is empty, no push expected");
        },
        pull: () => {
          pullStartedAt.push(scheduler.nowMs);
          return new Promise((resolve) => gates.push(resolve));
        },
      } as SyncTransport,
      selfUserId: SAM,
    });

    const sockets: LiveSocket[] = [];
    const live = new LiveClient({
      baseUrl: "https://lite.example.com",
      getToken: () => "tok",
      scheduler,
      debounceMs: 75,
      heartbeatTimeoutMs: 0,
      connectTimeoutMs: 0,
      createSocket: () => {
        const s: LiveSocket = {
          onopen: null,
          onmessage: null,
          onclose: null,
          onerror: null,
          close() {},
        };
        sockets.push(s);
        return s;
      },
      onNudge: (ev) => engine.requestCycle(ev.reason),
    });
    live.connect();
    await flushMicrotasks();
    const ws = sockets[0] as LiveSocket;
    ws.onopen?.();
    const frame = (owner: string) =>
      ws.onmessage?.({ data: JSON.stringify({ t: "changed", owner }) });
    const ok = (cursor: string): HttpResult<PullResponse> => ({
      ok: true,
      status: 200,
      data: makeEmptyPull({ cursor }),
    });

    frame("ria");
    await flushMicrotasks();
    expect(pullStartedAt).toHaveLength(1);

    // These land after pull 1 was sent, so pull 1 can't contain them.
    await scheduler.advanceBy(40);
    const lateFrameAt = scheduler.nowMs;
    frame("dan");
    frame("ria");
    await scheduler.advanceBy(200);
    expect(pullStartedAt).toHaveLength(1);

    gates.shift()?.(ok("c-1"));
    await flushMicrotasks();
    await scheduler.advanceBy(75);
    expect(pullStartedAt).toHaveLength(2);
    expect(pullStartedAt[1]).toBeGreaterThan(lateFrameAt);

    gates.shift()?.(ok("c-2"));
    await flushMicrotasks();
    await scheduler.advanceBy(1_000);
    expect(pullStartedAt).toHaveLength(2);
    expect(scheduler.timers.size).toBe(0);
    live.disconnect();
  });
});
