import { describe, expect, it } from "vitest";
import {
  type HttpResult,
  LiveClient,
  type LiveSocket,
  MemorySyncStore,
  type MetaResponse,
  PROTOCOL_VERSION,
  type PullResponse,
  SyncEngine,
  type SyncEngineOptions,
  type SyncScheduler,
  type SyncTransport,
  type Uuid,
  WS_CLOSE_PROTOCOL_TOO_NEW,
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
    people: [],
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
    protocolVersion: PROTOCOL_VERSION,
    minProtocolVersion: 1,
  };
}

function createTestEngine(
  options: Omit<SyncEngineOptions, "recomputePrs">,
): SyncEngine {
  return new SyncEngine({ recomputePrs: async () => {}, ...options });
}

function gatedEngine(scheduler: TestScheduler, random = 0.5) {
  const gates: Array<(res: HttpResult<PullResponse>) => void> = [];
  let pulls = 0;
  const engine = createTestEngine({
    store: new MemorySyncStore(),
    scheduler,
    now: () => scheduler.nowMs,
    random: () => random,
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
    // An HTTP error: the server answered, so a live message proves nothing new.
    t.gates.shift()?.({
      ok: false,
      kind: "http",
      status: 500,
      errorBody: null,
      retryAfterMs: null,
    });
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

const OFFLINE: HttpResult<PullResponse> = {
  ok: false,
  kind: "network",
  message: "offline",
};
const HTTP_500: HttpResult<PullResponse> = {
  ok: false,
  kind: "http",
  status: 500,
  errorBody: null,
  retryAfterMs: null,
};

/** Fails the first cycle with `failure` and leaves the engine backing off. */
async function backingOff(failure: HttpResult<PullResponse>) {
  const scheduler = new TestScheduler();
  const t = gatedEngine(scheduler);
  void t.engine.requestCycle("launch");
  await flushMicrotasks();
  t.gates.shift()?.(failure);
  await flushMicrotasks();
  expect(t.engine.getState().status).toBe("backoff");
  expect(t.pulls).toBe(1);
  return { scheduler, t };
}

describe("SyncEngine cuts backoff short on good news", () => {
  it("a live hello runs the retry now, a second one right after it does not, and requestCycle waits for it", async () => {
    const { scheduler, t } = await backingOff(HTTP_500);
    let resolved = false;
    void t.engine.requestCycle("live_hello").then(() => {
      resolved = true;
    });
    await flushMicrotasks();
    expect(t.pulls).toBe(2);
    expect(resolved).toBe(false);
    expect(scheduler.timers.size).toBe(0);
    t.gates.shift()?.(HTTP_500);
    await flushMicrotasks();
    expect(resolved).toBe(true);
    expect(t.engine.getState().status).toBe("backoff");

    // A second hello right after it leaves the timer alone: it's due before the
    // gap ends.
    let secondResolved = false;
    void t.engine.requestCycle("live_hello").then(() => {
      secondResolved = true;
    });
    await flushMicrotasks();
    expect(t.pulls).toBe(2);
    expect(secondResolved).toBe(true);

    // After a retry succeeds, hello can cut a fresh failure streak short again.
    await scheduler.advanceBy(10 * 60_000);
    expect(t.pulls).toBe(3);
    t.gates.shift()?.(t.ok("c-1"));
    await flushMicrotasks();
    expect(t.engine.getState()).toMatchObject({ status: "idle", attempt: 0 });
  });

  it("a live hello still waits out a Retry-After floor, including on 502 and 504", async () => {
    for (const status of [502, 503, 504]) {
      const { scheduler, t } = await backingOff({
        ok: false,
        kind: "http",
        status,
        errorBody: null,
        retryAfterMs: 5_000,
      });
      t.engine.trigger("live_hello");
      await flushMicrotasks();
      expect(t.pulls).toBe(1);
      await scheduler.advanceBy(4_999);
      expect(t.pulls).toBe(1);
      await scheduler.advanceBy(1);
      expect(t.pulls).toBe(2);

      // Because Retry-After (5 s) already exceeded jitter (500 ms), live_hello
      // did not spend the first bypass: a later network error can still use it.
      t.gates.shift()?.(OFFLINE);
      await flushMicrotasks();
      t.engine.trigger("live_hello");
      await flushMicrotasks();
      expect(t.pulls).toBe(3);
    }
  });

  it("a bypassed retry that fails keeps growing the backoff", async () => {
    const { scheduler, t } = await backingOff(OFFLINE);
    expect(t.engine.getState().attempt).toBe(1);
    for (const reason of ["online", "live_hello", "foreground"] as const) {
      t.engine.trigger(reason);
      await flushMicrotasks();
      t.gates.shift()?.(OFFLINE);
      await flushMicrotasks();
    }
    // Only a success resets the counter, so a down server isn't hammered
    // faster than the full schedule once the good news stops.
    expect(t.pulls).toBe(4);
    expect(t.engine.getState().attempt).toBe(4);
    const state = t.engine.getState();
    // attempt 3 with random 0.5: half of min(300 s, 8 s).
    expect((state.nextRetryAtMs ?? 0) - scheduler.nowMs).toBe(4_000);
  });

  it("a hello during a running cycle adds one follow-up, not a second cycle in flight", async () => {
    const scheduler = new TestScheduler();
    const t = gatedEngine(scheduler);
    void t.engine.requestCycle("launch");
    await flushMicrotasks();
    t.engine.trigger("live_hello");
    t.engine.noteServerReachable();
    t.engine.trigger("online");
    await flushMicrotasks();
    expect(t.pulls).toBe(1);
    t.gates.shift()?.(t.ok("c-1"));
    await flushMicrotasks();
    expect(t.pulls).toBe(2);
    t.gates.shift()?.(t.ok("c-2"));
    await flushMicrotasks();
    expect(t.pulls).toBe(2);
    expect(scheduler.timers.size).toBe(0);
  });

  it("noteServerReachable runs the retry now after a network error, once per streak", async () => {
    const { scheduler, t } = await backingOff(OFFLINE);
    t.engine.noteServerReachable();
    await flushMicrotasks();
    expect(t.pulls).toBe(2);
    t.gates.shift()?.(OFFLINE);
    await flushMicrotasks();
    expect(t.engine.getState().status).toBe("backoff");

    // Same streak: further keepalives leave the timer alone.
    const retryAt = t.engine.getState().nextRetryAtMs;
    t.engine.noteServerReachable();
    t.engine.trigger("live_changed");
    await flushMicrotasks();
    expect(t.pulls).toBe(2);
    expect(t.engine.getState().nextRetryAtMs).toBe(retryAt);

    // The timer retries; a success starts a fresh streak.
    await scheduler.advanceBy(10 * 60_000);
    expect(t.pulls).toBe(3);
    t.gates.shift()?.(t.ok("c-1"));
    await flushMicrotasks();
    t.engine.trigger("local_write");
    await flushMicrotasks();
    t.gates.shift()?.(OFFLINE);
    await flushMicrotasks();
    expect(t.pulls).toBe(4);
    t.engine.noteServerReachable();
    await flushMicrotasks();
    expect(t.pulls).toBe(5);
  });

  it("a live changed after a network error bypasses once per streak", async () => {
    const { t } = await backingOff(OFFLINE);
    t.engine.trigger("live_changed");
    await flushMicrotasks();
    expect(t.pulls).toBe(2);
    t.gates.shift()?.(OFFLINE);
    await flushMicrotasks();
    t.engine.trigger("live_changed");
    t.engine.noteServerReachable();
    await flushMicrotasks();
    expect(t.pulls).toBe(2);
    expect(t.engine.getState().status).toBe("backoff");
  });

  it("noteServerReachable leaves a backoff after an HTTP error alone", async () => {
    const { scheduler, t } = await backingOff(HTTP_500);
    const retryAt = t.engine.getState().nextRetryAtMs;
    for (let i = 0; i < 5; i += 1) {
      t.engine.noteServerReachable();
      await scheduler.advanceBy(10);
    }
    expect(t.pulls).toBe(1);
    expect(t.engine.getState().nextRetryAtMs).toBe(retryAt);
  });

  it("a good-news signal arriving while a stale cycle is in flight runs its follow-up on backoff", async () => {
    // live_hello during a cycle that fails into backoff runs the follow-up right
    // away, and requestCycle("live_hello") waits for that follow-up to finish.
    const scheduler = new TestScheduler();
    const t = gatedEngine(scheduler);
    void t.engine.requestCycle("launch");
    await flushMicrotasks();
    expect(t.pulls).toBe(1);

    let helloResolved = false;
    void t.engine.requestCycle("live_hello").then(() => {
      helloResolved = true;
    });
    await flushMicrotasks();
    expect(t.pulls).toBe(1);
    expect(helloResolved).toBe(false);

    // The stale request times out: the follow-up starts at once instead of backing off.
    t.gates.shift()?.(OFFLINE);
    await flushMicrotasks();
    expect(t.pulls).toBe(2);
    expect(helloResolved).toBe(false);
    expect(scheduler.timers.size).toBe(0);

    t.gates.shift()?.(t.ok("c-1"));
    await flushMicrotasks();
    expect(helloResolved).toBe(true);
    expect(t.engine.getState()).toMatchObject({ status: "idle", attempt: 0 });
  });

  it("noteServerReachable during a failing cycle runs once on network failure, not on 500", async () => {
    const scheduler1 = new TestScheduler();
    const t1 = gatedEngine(scheduler1);
    void t1.engine.requestCycle("launch");
    await flushMicrotasks();
    t1.engine.noteServerReachable();
    t1.gates.shift()?.(OFFLINE);
    await flushMicrotasks();
    expect(t1.pulls).toBe(2);
    t1.gates.shift()?.(OFFLINE);
    await flushMicrotasks();
    expect(t1.engine.getState().status).toBe("backoff");

    const scheduler2 = new TestScheduler();
    const t2 = gatedEngine(scheduler2);
    void t2.engine.requestCycle("launch");
    await flushMicrotasks();
    t2.engine.noteServerReachable();
    t2.gates.shift()?.(HTTP_500);
    await flushMicrotasks();
    expect(t2.pulls).toBe(1);
    expect(t2.engine.getState().status).toBe("backoff");
  });

  it("a mixed failure streak (network -> 500 -> network) gets one live bypass, not one per kind of failure", async () => {
    const { t } = await backingOff(OFFLINE);
    t.engine.noteServerReachable();
    await flushMicrotasks();
    expect(t.pulls).toBe(2);
    t.gates.shift()?.(HTTP_500);
    await flushMicrotasks();

    t.engine.trigger("online");
    await flushMicrotasks();
    expect(t.pulls).toBe(3);
    t.gates.shift()?.(OFFLINE);
    await flushMicrotasks();

    t.engine.noteServerReachable();
    t.engine.trigger("live_hello");
    await flushMicrotasks();
    expect(t.pulls).toBe(3);
  });

  it("checkMeta() does not reset backoff or re-arm the live bypass", async () => {
    const { t } = await backingOff(OFFLINE);
    t.engine.noteServerReachable();
    await flushMicrotasks();
    expect(t.pulls).toBe(2);
    t.gates.shift()?.(OFFLINE);
    await flushMicrotasks();
    expect(t.engine.getState().attempt).toBe(2);

    const meta = await t.engine.checkMeta();
    expect(meta.ok).toBe(true);
    expect(t.engine.getState().attempt).toBe(2);
    t.engine.noteServerReachable();
    await flushMicrotasks();
    expect(t.pulls).toBe(2);
  });

  it("a successful push does not reset backoff when pulls are failing", async () => {
    const scheduler = new TestScheduler();
    const store = new MemorySyncStore();
    let pushes = 0;
    let pulls = 0;
    const engine = new SyncEngine({
      store,
      protocolVersion: PROTOCOL_VERSION,
      selfUserId: null,
      scheduler,
      now: () => scheduler.nowMs,
      random: () => 0.5,
      recomputePrs: async () => {},
      transport: {
        getMeta: async () => ({
          ok: true,
          status: 200,
          data: makeDefaultMeta(),
        }),
        push: async (req) => {
          pushes += 1;
          return {
            ok: true,
            status: 200,
            data: {
              rev: pushes,
              results: req.ops.map((op) => ({
                opId: op.opId,
                status: "applied" as const,
                rev: pushes,
              })),
            },
          };
        },
        pull: async () => {
          pulls += 1;
          return HTTP_500;
        },
      },
    });

    await store.transaction(async (tx) => {
      await tx.setMetadata({
        firstSyncDone: true,
        cursor: "c-0",
        lastProtocolVersion: PROTOCOL_VERSION,
      });
      await tx.appendOutbox({
        opId: "0193c8a1-0000-7000-8000-000000000001",
        entity: "profile",
        rowId: "0193c8a1-0000-7000-8000-000000000002",
        kind: "upsert",
        fields: {
          displayName: "A",
          unitPref: "kg",
          defaultRestSeconds: 90,
          updatedAt: "2026-12-15T10:00:00.000Z",
        },
        createdAt: scheduler.nowMs,
      });
    });
    engine.trigger("launch");
    await flushMicrotasks();
    expect(pushes).toBe(1);
    expect(pulls).toBe(1);
    expect(engine.getState().attempt).toBe(1);

    // Enqueue another op and retry: push succeeds, pull fails again; attempt must keep growing.
    await store.transaction(async (tx) => {
      await tx.setMetadata({
        firstSyncDone: true,
        cursor: "c-0",
        lastProtocolVersion: PROTOCOL_VERSION,
      });
      await tx.appendOutbox({
        opId: "0193c8a1-0000-7000-8000-000000000003",
        entity: "profile",
        rowId: "0193c8a1-0000-7000-8000-000000000002",
        kind: "upsert",
        fields: {
          displayName: "B",
          unitPref: "kg",
          defaultRestSeconds: 90,
          updatedAt: "2026-12-15T10:01:00.000Z",
        },
        createdAt: scheduler.nowMs,
      });
    });
    await scheduler.advanceBy(1_000);
    expect(pushes).toBe(2);
    expect(pulls).toBe(2);
    expect(engine.getState().attempt).toBe(2);
  });

  it("a live hello trims grown client backoff down to a Retry-After floor, then only to the bypass gap", async () => {
    const { scheduler, t } = await backingOff(HTTP_500);
    // Grow backoff to attempt 4 (jitter with random=0.5 is 8 s), then return
    // a 502 with a 1 s Retry-After floor.
    for (let i = 0; i < 3; i += 1) {
      t.engine.trigger("online");
      await flushMicrotasks();
      t.gates.shift()?.(
        i === 2
          ? {
              ok: false,
              kind: "http",
              status: 502,
              errorBody: null,
              retryAfterMs: 1_000,
            }
          : HTTP_500,
      );
      await flushMicrotasks();
    }
    expect(t.pulls).toBe(4);
    expect((t.engine.getState().nextRetryAtMs ?? 0) - scheduler.nowMs).toBe(
      4_000,
    );

    // First live_hello trims the 4 s timer down to the 1 s Retry-After floor.
    t.engine.trigger("live_hello");
    await flushMicrotasks();
    expect(t.pulls).toBe(4);
    expect((t.engine.getState().nextRetryAtMs ?? 0) - scheduler.nowMs).toBe(
      1_000,
    );
    await scheduler.advanceBy(1_000);
    expect(t.pulls).toBe(5);
    t.gates.shift()?.({
      ok: false,
      kind: "http",
      status: 502,
      errorBody: null,
      retryAfterMs: 1_000,
    });
    await flushMicrotasks();
    // The next wait is 8 s. A second live_hello in the same streak can't go
    // down to the 1 s floor, only to 2 s after the first one's retry.
    expect((t.engine.getState().nextRetryAtMs ?? 0) - scheduler.nowMs).toBe(
      8_000,
    );
    t.engine.trigger("live_hello");
    await flushMicrotasks();
    expect(t.pulls).toBe(5);
    expect((t.engine.getState().nextRetryAtMs ?? 0) - scheduler.nowMs).toBe(
      2_000,
    );
  });

  it("a second hello in a streak moves the retry to the end of the gap, also when it lands mid-cycle", async () => {
    for (const midCycle of [false, true]) {
      const { scheduler, t } = await backingOff(HTTP_500);
      t.engine.trigger("live_hello");
      await flushMicrotasks();
      const bypassAt = scheduler.nowMs;
      t.gates.shift()?.(HTTP_500);
      await flushMicrotasks();
      // Grow the wait well past the gap.
      for (let i = 0; i < 3; i += 1) {
        t.engine.trigger("online");
        await flushMicrotasks();
        if (midCycle && i === 2) t.engine.trigger("live_hello");
        t.gates.shift()?.(HTTP_500);
        await flushMicrotasks();
      }
      expect(t.pulls).toBe(5);
      if (!midCycle) t.engine.trigger("live_hello");
      await flushMicrotasks();
      expect(t.pulls).toBe(5);
      expect(t.engine.getState().nextRetryAtMs).toBe(bypassAt + 2_000);

      // More hellos before that retry change nothing and don't use up a bypass.
      t.engine.trigger("live_hello");
      t.engine.trigger("live_hello");
      expect(t.engine.getState().nextRetryAtMs).toBe(bypassAt + 2_000);
      await scheduler.advanceBy(2_000);
      expect(t.pulls).toBe(6);
      t.gates.shift()?.(HTTP_500);
      await flushMicrotasks();
      t.engine.trigger("live_hello");
      expect(t.engine.getState().nextRetryAtMs).toBe(bypassAt + 6_000);
    }
  });

  it("a moved retry counts as a bypass only when it runs", async () => {
    const { scheduler, t } = await backingOff(HTTP_500);
    const failOnline = async () => {
      t.engine.trigger("online");
      await flushMicrotasks();
      t.gates.shift()?.(HTTP_500);
      await flushMicrotasks();
    };
    t.engine.trigger("live_hello");
    await flushMicrotasks();
    const bypassAt = scheduler.nowMs;
    t.gates.shift()?.(HTTP_500);
    await flushMicrotasks();
    for (let i = 0; i < 3; i += 1) await failOnline();

    // Each time, a foreground-style retry overtakes the one hello moved. The
    // gap stays at 2 s instead of doubling.
    for (let i = 0; i < 3; i += 1) {
      t.engine.trigger("live_hello");
      expect(t.engine.getState().nextRetryAtMs).toBe(bypassAt + 2_000);
      await failOnline();
    }

    // The phone sleeps through the moved retry, which then runs 1 s late. The
    // next gap counts from when it ran.
    t.engine.trigger("live_hello");
    const pulls = t.pulls;
    for (const timer of scheduler.timers.values()) timer.dueAt += 1_000;
    await scheduler.advanceBy(3_000);
    expect(t.pulls).toBe(pulls + 1);
    t.gates.shift()?.(HTTP_500);
    await flushMicrotasks();
    t.engine.trigger("live_hello");
    expect(t.engine.getState().nextRetryAtMs).toBe(bypassAt + 3_000 + 4_000);
  });

  it("a foreground trigger during Retry-After doesn't hide the bypass a hello used", async () => {
    const floored: HttpResult<PullResponse> = {
      ok: false,
      kind: "http",
      status: 503,
      errorBody: null,
      retryAfterMs: 1_000,
    };
    const { scheduler, t } = await backingOff(HTTP_500);
    for (let i = 0; i < 3; i += 1) {
      t.engine.trigger("online");
      await flushMicrotasks();
      t.gates.shift()?.(i === 2 ? floored : HTTP_500);
      await flushMicrotasks();
    }
    const wait = () =>
      (t.engine.getState().nextRetryAtMs ?? 0) - scheduler.nowMs;
    expect(wait()).toBe(4_000);
    t.engine.trigger("live_hello");
    t.engine.trigger("foreground");
    expect(wait()).toBe(1_000);
    await scheduler.advanceBy(1_000);
    t.gates.shift()?.(floored);
    await flushMicrotasks();
    expect(wait()).toBe(8_000);
    // The retry counted, so the next hello waits out the 2 s gap, not the floor.
    t.engine.trigger("live_hello");
    expect(wait()).toBe(2_000);
  });

  it("a server that says hello and then fails every request isn't hammered", async () => {
    const hour = 60 * 60_000;
    async function pullTimes(
      failure: HttpResult<PullResponse>,
      random: number,
      hellos: boolean,
    ): Promise<number[]> {
      const scheduler = new TestScheduler();
      const t = gatedEngine(scheduler, random);
      const start = scheduler.nowMs;
      const times: number[] = [];
      const fail = async () => {
        while (t.gates.length > 0) {
          times.push(scheduler.nowMs - start);
          t.gates.shift()?.(failure);
          await flushMicrotasks();
        }
      };
      void t.engine.requestCycle("launch");
      await flushMicrotasks();
      await fail();
      for (let ms = 0; ms < hour; ms += 1_000) {
        await scheduler.advanceBy(1_000);
        await fail();
        if (hellos) {
          t.engine.trigger("live_hello");
          await flushMicrotasks();
          await fail();
        }
      }
      return times;
    }

    const floored: HttpResult<PullResponse> = {
      ok: false,
      kind: "http",
      status: 503,
      errorBody: null,
      retryAfterMs: 30_000,
    };
    const failures: Array<HttpResult<PullResponse>> = [
      HTTP_500,
      OFFLINE,
      floored,
    ];
    for (const random of [0.5, 1]) {
      for (const failure of failures) {
        const alone = await pullTimes(failure, random, false);
        const withHellos = await pullTimes(failure, random, true);
        // Gaps of 2, 4, 8... 256 s take 8.5 minutes, then one every 5 minutes.
        expect(withHellos.length).toBeLessThanOrEqual(alone.length + 20);
        const lateOn = (times: number[]) =>
          times.filter((ms) => ms > hour / 2).length;
        expect(lateOn(withHellos)).toBeLessThanOrEqual(lateOn(alone) + 7);
        if (failure === floored) {
          for (let i = 1; i < withHellos.length; i += 1) {
            expect(
              (withHellos[i] ?? 0) - (withHellos[i - 1] ?? 0),
            ).toBeGreaterThanOrEqual(30_000);
          }
        }
      }
    }
  });

  it("a live socket that keeps refusing the version doesn't hammer the server", async () => {
    const hour = 60 * 60_000;
    async function requestTimes(
      failure: HttpResult<PullResponse>,
      refusals: boolean,
    ): Promise<{ metas: number[]; pulls: number[] }> {
      const scheduler = new TestScheduler();
      const start = scheduler.nowMs;
      const metas: number[] = [];
      const pulls: number[] = [];
      const engine = createTestEngine({
        store: new MemorySyncStore(),
        scheduler,
        now: () => scheduler.nowMs,
        random: () => 1,
        transport: {
          // Meta keeps naming a version that pull and the socket refuse.
          getMeta: async () => {
            metas.push(scheduler.nowMs - start);
            return { ok: true, status: 200, data: makeDefaultMeta() };
          },
          push: async () => {
            throw new Error("outbox is empty, no push expected");
          },
          pull: async () => {
            pulls.push(scheduler.nowMs - start);
            return failure;
          },
        } as SyncTransport,
        selfUserId: SAM,
      });
      void engine.requestCycle("launch");
      await flushMicrotasks();
      for (let ms = 0; ms < hour; ms += 1_000) {
        await scheduler.advanceBy(1_000);
        if (refusals) {
          // Must settle each time, or the socket would never reconnect.
          await engine.handleLiveVersionRefused(
            WS_CLOSE_PROTOCOL_TOO_NEW,
            PROTOCOL_VERSION,
          );
        }
      }
      engine.stop();
      return { metas, pulls };
    }

    const refused: HttpResult<PullResponse> = {
      ok: false,
      kind: "http",
      status: 400,
      errorBody: {
        error: "protocol_too_new",
        protocolVersion: PROTOCOL_VERSION,
        minProtocolVersion: 1,
      },
      retryAfterMs: null,
    };
    const floored: HttpResult<PullResponse> = {
      ok: false,
      kind: "http",
      status: 503,
      errorBody: null,
      retryAfterMs: 30_000,
    };
    for (const failure of [refused, floored]) {
      const alone = await requestTimes(failure, false);
      const withRefusals = await requestTimes(failure, true);
      // At most 20 extra cycles, and a refused cycle restarts once.
      const extra = failure === refused ? 40 : 20;
      expect(withRefusals.pulls.length).toBeGreaterThan(alone.pulls.length);
      expect(withRefusals.pulls.length).toBeLessThanOrEqual(
        alone.pulls.length + extra,
      );
      expect(withRefusals.metas.length).toBeLessThanOrEqual(
        withRefusals.pulls.length,
      );
      if (failure === floored) {
        for (const times of [withRefusals.metas, withRefusals.pulls]) {
          for (let i = 1; i < times.length; i += 1) {
            expect(
              (times[i] ?? 0) - (times[i - 1] ?? 0),
            ).toBeGreaterThanOrEqual(30_000);
          }
        }
      }
    }
  });

  it("runCycle() failing into backoff honors the same bypass gap and non-bypass rules", async () => {
    // 1. live_hello during a failing runCycle() spends the streak's first bypass.
    const s1 = new TestScheduler();
    const t1 = gatedEngine(s1);
    const manual1 = t1.engine.runCycle();
    await flushMicrotasks();
    t1.engine.trigger("live_hello");
    t1.gates.shift()?.(HTTP_500);
    await flushMicrotasks();
    expect((await manual1).status).toBe("backoff");
    expect(t1.pulls).toBe(2);
    t1.gates.shift()?.(HTTP_500);
    await flushMicrotasks();
    // A second hello right after it must NOT bypass.
    t1.engine.trigger("live_hello");
    await flushMicrotasks();
    expect(t1.pulls).toBe(2);

    // 2. noteServerReachable() during a failing runCycle() runs its follow-up on network error.
    const s2 = new TestScheduler();
    const t2 = gatedEngine(s2);
    const manual2 = t2.engine.runCycle();
    await flushMicrotasks();
    t2.engine.noteServerReachable();
    t2.gates.shift()?.(OFFLINE);
    await flushMicrotasks();
    expect((await manual2).status).toBe("backoff");
    expect(t2.pulls).toBe(2);

    // 3. local_write during a failing runCycle() waits out backoff without being stranded.
    const s3 = new TestScheduler();
    const t3 = gatedEngine(s3);
    const manual3 = t3.engine.runCycle();
    await flushMicrotasks();
    t3.engine.trigger("local_write");
    t3.gates.shift()?.(OFFLINE);
    await flushMicrotasks();
    expect((await manual3).status).toBe("backoff");
    expect(t3.pulls).toBe(1);
    expect(s3.timers.size).toBe(1);
    await s3.advanceBy(1_000);
    expect(t3.pulls).toBe(2);
  });

  it("a push failure in the middle of a pull failure streak does not let the next push reset backoff", async () => {
    const scheduler = new TestScheduler();
    const store = new MemorySyncStore();
    let pushes = 0;
    let pulls = 0;
    let failPush = false;
    const engine = new SyncEngine({
      store,
      protocolVersion: PROTOCOL_VERSION,
      selfUserId: null,
      scheduler,
      now: () => scheduler.nowMs,
      random: () => 0.5,
      recomputePrs: async () => {},
      transport: {
        getMeta: async () => ({
          ok: true,
          status: 200,
          data: makeDefaultMeta(),
        }),
        push: async (req) => {
          pushes += 1;
          if (failPush) {
            return HTTP_500;
          }
          return {
            ok: true,
            status: 200,
            data: {
              rev: pushes,
              results: req.ops.map((op) => ({
                opId: op.opId,
                status: "applied" as const,
                rev: pushes,
              })),
            },
          };
        },
        pull: async () => {
          pulls += 1;
          return HTTP_500;
        },
      },
    });

    await store.transaction(async (tx) => {
      await tx.setMetadata({
        firstSyncDone: true,
        cursor: "c-0",
        lastProtocolVersion: PROTOCOL_VERSION,
      });
      await tx.appendOutbox({
        opId: "0193c8a1-0000-7000-8000-000000000011",
        entity: "profile",
        rowId: "0193c8a1-0000-7000-8000-000000000012",
        kind: "upsert",
        fields: {
          displayName: "A",
          unitPref: "kg",
          defaultRestSeconds: 90,
          updatedAt: "2026-12-15T10:00:00.000Z",
        },
        createdAt: scheduler.nowMs,
      });
    });

    // Cycle 1: push succeeds, pull fails -> pullFailedInStreak = true, attempt = 1.
    engine.trigger("launch");
    await flushMicrotasks();
    expect(engine.getState().attempt).toBe(1);

    // Cycle 2: enqueue op, push fails -> pullFailedInStreak stays true, attempt = 2.
    await store.transaction(async (tx) => {
      await tx.appendOutbox({
        opId: "0193c8a1-0000-7000-8000-000000000013",
        entity: "profile",
        rowId: "0193c8a1-0000-7000-8000-000000000012",
        kind: "upsert",
        fields: {
          displayName: "B",
          unitPref: "kg",
          defaultRestSeconds: 90,
          updatedAt: "2026-12-15T10:01:00.000Z",
        },
        createdAt: scheduler.nowMs,
      });
    });
    failPush = true;
    await scheduler.advanceBy(1_000);
    expect(engine.getState().attempt).toBe(2);

    // Cycle 3: push succeeds, pull still fails -> attempt must be 3 (not reset to 1).
    failPush = false;
    await scheduler.advanceBy(2_000);
    expect(pushes).toBe(3);
    expect(pulls).toBe(2);
    expect(engine.getState().attempt).toBe(3);
  });

  it("noteServerReachable does nothing when idle, stopped or blocked, and never overlaps a running cycle", async () => {
    const scheduler = new TestScheduler();
    const t = gatedEngine(scheduler);
    t.engine.noteServerReachable();
    await flushMicrotasks();
    expect(t.pulls).toBe(0);
    void t.engine.requestCycle("launch");
    await flushMicrotasks();
    t.engine.noteServerReachable();
    await flushMicrotasks();
    expect(t.pulls).toBe(1);
    t.gates.shift()?.(t.ok("c-1"));
    await flushMicrotasks();
    t.engine.stop();
    t.engine.noteServerReachable();
    await flushMicrotasks();
    expect(t.pulls).toBe(1);
    expect(scheduler.timers.size).toBe(0);
  });
});

describe("LiveClient and SyncEngine tell each other the server is back", () => {
  function wired() {
    const scheduler = new TestScheduler();
    const t = gatedEngine(scheduler);
    const sockets: LiveSocket[] = [];
    let alive = 0;
    const live = new LiveClient({
      baseUrl: "https://lite.example.com",
      getToken: () => "tok",
      scheduler,
      random: () => 0.5,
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
      onNudge: (ev) => t.engine.requestCycle(ev.reason),
      onAlive: () => {
        alive += 1;
        t.engine.noteServerReachable();
      },
    });
    t.engine.subscribe((ev) => {
      if (ev.type === "cycle_succeeded") {
        live.noteServerReachable();
      }
    });
    const send = (i: number, msg: unknown) =>
      sockets[i]?.onmessage?.({ data: JSON.stringify(msg) });
    return {
      scheduler,
      t,
      live,
      sockets,
      send,
      get alive() {
        return alive;
      },
    };
  }

  it("onAlive fires for ping, unknown types and ping frames, not for hello or changed", async () => {
    const w = wired();
    w.live.connect();
    await flushMicrotasks();
    w.sockets[0]?.onopen?.();
    w.send(0, { t: "hello", v: 1 });
    w.send(0, { t: "changed", owner: "ria" });
    expect(w.alive).toBe(0);
    w.send(0, { t: "ping" });
    w.send(0, { t: "future_thing" });
    w.sockets[0]?.onping?.();
    w.live.notifyActivity();
    expect(w.alive).toBe(4);
    w.live.disconnect();
  });

  it("a keepalive on a live socket runs the engine's pending retry", async () => {
    const w = wired();
    w.live.connect();
    await flushMicrotasks();
    w.sockets[0]?.onopen?.();
    w.send(0, { t: "hello", v: 1 });
    await flushMicrotasks();
    w.t.gates.shift()?.(OFFLINE);
    await flushMicrotasks();
    expect(w.t.engine.getState().status).toBe("backoff");
    w.send(0, { t: "ping" });
    await flushMicrotasks();
    expect(w.t.pulls).toBe(2);
    w.t.gates.shift()?.(w.t.ok("c-1"));
    await flushMicrotasks();
    expect(w.t.engine.getState().status).toBe("idle");
    w.live.disconnect();
  });

  it("a successful cycle skips the live reconnect wait, once between hellos", async () => {
    const w = wired();
    w.live.connect();
    await flushMicrotasks();
    w.sockets[0]?.onclose?.({ code: 1006 });
    expect(w.live.getStatus()).toBe("reconnecting");
    expect(w.sockets).toHaveLength(1);

    void w.t.engine.requestCycle("online");
    await flushMicrotasks();
    w.t.gates.shift()?.(w.t.ok("c-1"));
    await flushMicrotasks();
    expect(w.sockets).toHaveLength(2);

    // That socket fails too: the next success doesn't skip the wait again.
    w.sockets[1]?.onclose?.({ code: 1006 });
    expect(w.live.getStatus()).toBe("reconnecting");
    void w.t.engine.requestCycle("online");
    await flushMicrotasks();
    w.t.gates.shift()?.(w.t.ok("c-2"));
    await flushMicrotasks();
    expect(w.sockets).toHaveLength(2);

    // The backoff timer reconnects; a hello re-arms the shortcut.
    await w.scheduler.advanceBy(60_000);
    expect(w.sockets).toHaveLength(3);
    w.sockets[2]?.onopen?.();
    w.send(2, { t: "hello", v: 1 });
    await flushMicrotasks();
    w.t.gates.shift()?.(w.t.ok("c-3"));
    await flushMicrotasks();
    w.sockets[2]?.onclose?.({ code: 1006 });
    void w.t.engine.requestCycle("online");
    await flushMicrotasks();
    w.t.gates.shift()?.(w.t.ok("c-4"));
    await flushMicrotasks();
    expect(w.sockets).toHaveLength(4);
    w.live.disconnect();
  });

  it("noteServerReachable while connecting retries once immediately when that attempt fails", async () => {
    const w = wired();
    w.live.connect();
    await flushMicrotasks();
    expect(w.live.getStatus()).toBe("connecting");
    expect(w.sockets).toHaveLength(1);

    // HTTP succeeds while the stale socket connect attempt is still in flight.
    void w.t.engine.requestCycle("online");
    await flushMicrotasks();
    w.t.gates.shift()?.(w.t.ok("c-1"));
    await flushMicrotasks();
    expect(w.sockets).toHaveLength(1);

    // That stale socket fails: LiveClient opens a fresh socket at once instead
    // of sitting on reconnect backoff, and spends the once-per-streak kick.
    w.sockets[0]?.onclose?.({ code: 1006 });
    await flushMicrotasks();
    expect(w.sockets).toHaveLength(2);

    // If that second attempt fails too, normal backoff applies.
    w.sockets[1]?.onclose?.({ code: 1006 });
    await flushMicrotasks();
    expect(w.live.getStatus()).toBe("reconnecting");
    expect(w.sockets).toHaveLength(2);
    w.live.disconnect();
  });

  it("the hello after a restart ends the backoff even if the dying server already cut it short", async () => {
    for (const stale of ["hello", "ping"] as const) {
      const w = wired();
      w.live.connect();
      await flushMicrotasks();
      w.sockets[0]?.onopen?.();
      if (stale === "ping") {
        w.send(0, { t: "hello", v: 1 });
        await flushMicrotasks();
        w.t.gates.shift()?.(w.t.ok("c-1"));
        await flushMicrotasks();
      }

      // The server goes down under a pull. Its last message is still on the
      // way and arrives before the pull fails, so the follow-up runs into the
      // outage too.
      const before = w.t.pulls;
      w.t.engine.trigger("local_write");
      await flushMicrotasks();
      w.send(0, { t: stale, v: 1 });
      w.t.gates.shift()?.(OFFLINE);
      await flushMicrotasks();
      expect(w.t.pulls).toBe(before + 2);
      w.t.gates.shift()?.(OFFLINE);
      await flushMicrotasks();
      w.sockets[0]?.onclose?.({ code: 1006 });

      // 15 s of refused connections, on both channels.
      for (let ms = 0; ms < 15_000; ms += 100) {
        await w.scheduler.advanceBy(100);
        w.t.gates.shift()?.(OFFLINE);
        if (w.live.getStatus() === "connecting") {
          w.sockets.at(-1)?.onclose?.({ code: 1006 });
        }
        await flushMicrotasks();
      }
      const waiting = w.t.engine.getState();
      expect(waiting.status).toBe("backoff");
      expect((waiting.nextRetryAtMs ?? 0) - w.scheduler.nowMs).toBeGreaterThan(
        5_000,
      );

      // The server is back and the socket's own timer gets through first.
      const during = w.t.pulls;
      await w.scheduler.advanceBy(1_000);
      expect(w.live.getStatus()).toBe("connecting");
      expect(w.t.pulls).toBe(during);
      const last = w.sockets.length - 1;
      w.sockets[last]?.onopen?.();
      w.send(last, { t: "hello", v: 1 });
      await flushMicrotasks();
      expect(w.t.pulls, `after a stale ${stale}`).toBe(during + 1);
      w.t.gates.shift()?.(w.t.ok("c-2"));
      await flushMicrotasks();
      expect(w.t.engine.getState()).toMatchObject({
        status: "idle",
        attempt: 0,
      });
      w.live.disconnect();
    }
  });

  it("noteServerReachable on a connected or disconnected client does nothing", async () => {
    const w = wired();
    w.live.noteServerReachable();
    await flushMicrotasks();
    expect(w.sockets).toHaveLength(0);
    w.live.connect();
    await flushMicrotasks();
    w.sockets[0]?.onopen?.();
    w.live.noteServerReachable();
    await flushMicrotasks();
    expect(w.sockets).toHaveLength(1);
    w.live.disconnect();
  });
});
