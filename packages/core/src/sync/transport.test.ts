import { describe, expect, it } from "vitest";
import {
  createFetchSyncTransport,
  type FetchLike,
  type FetchRequestInitLike,
  type FetchResponseLike,
  PROTOCOL_HEADER,
} from "../index.ts";

function makeResponse(
  status: number,
  body: string,
  headers: Record<string, string> = {},
): FetchResponseLike {
  const lower = new Map<string, string>();
  for (const [k, v] of Object.entries(headers)) {
    lower.set(k.toLowerCase(), v);
  }
  return {
    status,
    headers: {
      get(name: string) {
        return lower.get(name.toLowerCase()) ?? null;
      },
    },
    async text() {
      return body;
    },
  };
}

describe("createFetchSyncTransport", () => {
  it("omits X-Lite-Protocol and Authorization on /v1/meta and includes them on push/pull", async () => {
    const calls: Array<{ url: string; init?: FetchRequestInitLike }> = [];
    const fakeFetch: FetchLike = async (url, init) => {
      calls.push({ url, ...(init ? { init } : {}) });
      if (url.endsWith("/v1/meta")) {
        return makeResponse(
          200,
          JSON.stringify({
            version: "0.1.0",
            commit: "abc",
            protocolVersion: 1,
            minProtocolVersion: 1,
          }),
        );
      }
      if (url.includes("/v1/sync/push")) {
        return makeResponse(200, JSON.stringify({ rev: 1, results: [] }));
      }
      return makeResponse(
        200,
        JSON.stringify({
          serverTime: "2026-12-15T10:00:00.000Z",
          owners: [],
          profile: null,
          workouts: [],
          customExercises: [],
          routines: [],
          routineFolders: [],
          bodyWeights: [],
          reactions: [],
          deleted: [],
          cursor: "c1",
          hasMore: false,
          reset: false,
        }),
      );
    };

    const transport = createFetchSyncTransport({
      baseUrl: "https://lite.example.com/",
      getToken: () => "secret-token",
      fetch: fakeFetch,
    });

    const meta = await transport.getMeta();
    expect(meta.ok).toBe(true);
    expect(calls[0]?.url).toBe("https://lite.example.com/v1/meta");
    expect(calls[0]?.init?.headers?.[PROTOCOL_HEADER]).toBeUndefined();
    expect(calls[0]?.init?.headers?.Authorization).toBeUndefined();

    const push = await transport.push({ ops: [] }, 1);
    expect(push.ok).toBe(true);
    expect(calls[1]?.url).toBe("https://lite.example.com/v1/sync/push");
    expect(calls[1]?.init?.headers?.[PROTOCOL_HEADER]).toBe("1");
    expect(calls[1]?.init?.headers?.Authorization).toBe("Bearer secret-token");
    expect(calls[1]?.init?.headers?.["Content-Type"]).toBe("application/json");

    await transport.pull({ cursor: null, limit: 1000 }, 1);
    expect(calls[2]?.url).toBe(
      "https://lite.example.com/v1/sync/pull?limit=1000",
    );
    expect(calls[2]?.init?.headers?.[PROTOCOL_HEADER]).toBe("1");

    await transport.pull({ cursor: "a+b/c=", limit: 500 }, 1);
    expect(calls[3]?.url).toBe(
      "https://lite.example.com/v1/sync/pull?cursor=a%2Bb%2Fc%3D&limit=500",
    );
  });

  it("returns 401 without invoking fetch when token is missing", async () => {
    let called = false;
    const transport = createFetchSyncTransport({
      baseUrl: "https://lite.example.com",
      getToken: () => null,
      fetch: async () => {
        called = true;
        return makeResponse(200, "{}");
      },
    });

    const res = await transport.pull({ cursor: null }, 1);
    expect(called).toBe(false);
    expect(res).toEqual({
      ok: false,
      kind: "http",
      status: 401,
      errorBody: { error: "unauthorized", message: "Missing auth token." },
      retryAfterMs: null,
    });
  });

  it("parses Retry-After, non-JSON proxy errors, invalid 200 JSON, and network throws", async () => {
    const responses: Array<() => Promise<FetchResponseLike>> = [
      async () =>
        makeResponse(
          429,
          JSON.stringify({ error: "rate_limited", message: "Slow down" }),
          { "Retry-After": "12" },
        ),
      async () => makeResponse(502, "<html>Bad Gateway</html>"),
      async () => makeResponse(200, "not json"),
      async () => {
        throw new Error("ECONNREFUSED");
      },
    ];

    let idx = 0;
    const transport = createFetchSyncTransport({
      baseUrl: "https://lite.example.com",
      getToken: () => "tok",
      fetch: async () => {
        const fn = responses[idx++];
        if (!fn) throw new Error("unexpected");
        return fn();
      },
    });

    const r1 = await transport.getMeta();
    expect(r1).toEqual({
      ok: false,
      kind: "http",
      status: 429,
      errorBody: { error: "rate_limited", message: "Slow down" },
      retryAfterMs: 12_000,
    });

    const r2 = await transport.getMeta();
    expect(r2).toEqual({
      ok: false,
      kind: "http",
      status: 502,
      errorBody: null,
      retryAfterMs: null,
    });

    const r3 = await transport.getMeta();
    expect(r3.ok).toBe(false);
    if (!r3.ok && r3.kind === "http") {
      expect(r3.status).toBe(500);
    }

    const r4 = await transport.getMeta();
    expect(r4.ok).toBe(false);
    if (!r4.ok && r4.kind === "network") {
      expect(r4.message).toBe("ECONNREFUSED");
    }
  });
});

class ManualScheduler {
  nowMs = 0;
  private nextId = 1;
  timers = new Map<number, { dueAt: number; cb: () => void }>();

  setTimeout(callback: () => void, delayMs: number): number {
    const id = this.nextId++;
    this.timers.set(id, { dueAt: this.nowMs + delayMs, cb: callback });
    return id;
  }

  clearTimeout(handle: unknown): void {
    this.timers.delete(handle as number);
  }

  async advanceBy(ms: number): Promise<void> {
    const target = this.nowMs + ms;
    for (;;) {
      let next: [number, { dueAt: number; cb: () => void }] | null = null;
      for (const entry of this.timers) {
        if (
          entry[1].dueAt <= target &&
          (!next || entry[1].dueAt < next[1].dueAt)
        ) {
          next = entry;
        }
      }
      if (!next) {
        this.nowMs = target;
        await flush();
        return;
      }
      this.timers.delete(next[0]);
      this.nowMs = next[1].dueAt;
      next[1].cb();
      await flush();
    }
  }
}

async function flush(): Promise<void> {
  for (let i = 0; i < 20; i++) {
    await Promise.resolve();
  }
}

/** A response whose body arrives in chunks the test pushes by hand. */
function streamingResponse(status = 200) {
  const waiting: Array<(r: { done: boolean; value?: Uint8Array }) => void> = [];
  const queued: Array<{ done: boolean; value?: Uint8Array }> = [];
  let cancelled = false;
  const deliver = (r: { done: boolean; value?: Uint8Array }) => {
    const w = waiting.shift();
    if (w) w(r);
    else queued.push(r);
  };
  const response: FetchResponseLike = {
    status,
    headers: { get: () => null },
    async text() {
      throw new Error("text() must not be used when a stream is available");
    },
    body: {
      getReader: () => ({
        read: () =>
          new Promise((resolve) => {
            const q = queued.shift();
            if (q) resolve(q);
            else waiting.push(resolve);
          }),
        cancel: async () => {
          cancelled = true;
        },
      }),
    },
  };
  return {
    response,
    chunk: (data: string | Uint8Array) =>
      deliver({
        done: false,
        value: typeof data === "string" ? new TextEncoder().encode(data) : data,
      }),
    end: () => deliver({ done: true }),
    get cancelled() {
      return cancelled;
    },
  };
}

const EMPTY_PULL = JSON.stringify({
  serverTime: "2026-12-15T10:00:00.000Z",
  owners: [],
  profile: null,
  workouts: [],
  customExercises: [],
  routines: [],
  routineFolders: [],
  bodyWeights: [],
  reactions: [],
  deleted: [],
  cursor: "c1",
  hasMore: false,
  reset: false,
});

describe("createFetchSyncTransport timeouts", () => {
  /** A fetch whose calls hang until the test answers them. Ignores abort. */
  function setup(overrides: Record<string, number> = {}) {
    const scheduler = new ManualScheduler();
    const calls: Array<{
      url: string;
      body: string | undefined;
      signal: { aborted: boolean } | undefined;
      answer: (res: FetchResponseLike) => void;
    }> = [];
    const transport = createFetchSyncTransport({
      baseUrl: "https://lite.example.com",
      getToken: () => "tok",
      scheduler,
      fetch: (url, init) =>
        new Promise((resolve) => {
          calls.push({
            url,
            body: init?.body,
            signal: init?.signal as { aborted: boolean } | undefined,
            answer: resolve,
          });
        }),
      ...overrides,
    });
    return { scheduler, calls, transport };
  }

  it("gives up 6 s after sending when no response starts, and aborts the fetch", async () => {
    const { scheduler, calls, transport } = setup();
    let result: Awaited<ReturnType<typeof transport.pull>> | null = null;
    void transport.pull({ cursor: null }, 1).then((r) => {
      result = r;
    });
    await flush();
    await scheduler.advanceBy(5_999);
    expect(result).toBeNull();
    await scheduler.advanceBy(1);
    expect(result).toMatchObject({
      ok: false,
      kind: "network",
      timeout: "response_start",
      message: "Request timed out: no response after 6000ms",
    });
    expect(calls[0]?.signal?.aborted).toBe(true);
    expect(scheduler.timers.size).toBe(0);
  });

  it("adds 1 s of response-start time per 32 KiB of request body", async () => {
    const { scheduler, transport } = setup();
    const note = "x".repeat(64 * 1024);
    let result: unknown = null;
    void transport
      .push(
        {
          deviceId: "d",
          ops: [{ note }],
        } as unknown as Parameters<typeof transport.push>[0],
        1,
      )
      .then((r) => {
        result = r;
      });
    await flush();
    // 6 s + about 2 s for 64 KiB.
    await scheduler.advanceBy(7_900);
    expect(result).toBeNull();
    await scheduler.advanceBy(200);
    expect(result).toMatchObject({ timeout: "response_start" });
  });

  it("keeps a slow body alive while chunks keep coming, and gives up after 8 s of silence", async () => {
    const { scheduler, calls, transport } = setup();
    let result: unknown = null;
    void transport.pull({ cursor: null }, 1).then((r) => {
      result = r;
    });
    await flush();
    const s = streamingResponse();
    calls[0]?.answer(s.response);
    await flush();
    // 7 s gaps for 35 s: never 8 s of silence, so it lives past the start timer.
    for (let i = 0; i < 5; i += 1) {
      await scheduler.advanceBy(7_000);
      s.chunk(" ");
      await flush();
    }
    expect(result).toBeNull();
    await scheduler.advanceBy(7_999);
    expect(result).toBeNull();
    await scheduler.advanceBy(1);
    expect(result).toMatchObject({
      timeout: "idle",
      message: "Request timed out: response stalled for 8000ms",
    });
    expect(s.cancelled).toBe(true);
  });

  it("reads a streamed body in pieces, including split UTF-8", async () => {
    const { calls, transport } = setup();
    const pending = transport.pull({ cursor: null }, 1);
    await flush();
    const s = streamingResponse();
    calls[0]?.answer(s.response);
    const bytes = new TextEncoder().encode(
      EMPTY_PULL.replace('"c1"', '"練習"'),
    );
    // Cut inside the three bytes of 練.
    const cut = bytes.indexOf(0xe7) + 1;
    s.chunk(bytes.slice(0, cut));
    s.chunk(bytes.slice(cut));
    s.end();
    const result = await pending;
    expect(result).toMatchObject({ ok: true, data: { cursor: "練習" } });
  });

  it("caps a request that keeps moving at 60 s and cancels its stream reader", async () => {
    const { scheduler, calls, transport } = setup();
    let result: unknown = null;
    void transport.pull({ cursor: null }, 1).then((r) => {
      result = r;
    });
    await flush();
    const s = streamingResponse();
    calls[0]?.answer(s.response);
    await flush();
    for (let i = 0; i < 11; i += 1) {
      await scheduler.advanceBy(5_000);
      s.chunk(" ");
      await flush();
    }
    expect(result).toBeNull();
    await scheduler.advanceBy(5_000);
    expect(result).toMatchObject({
      timeout: "total",
      message: "Request timed out after 60000ms",
    });
    expect(s.cancelled).toBe(true);
  });

  it("scales the idle timer up to 2x after a timeout", async () => {
    const { scheduler, calls, transport } = setup();
    // First attempt times out at 8 s idle.
    let first: unknown = null;
    void transport.pull({ cursor: null }, 1).then((r) => {
      first = r;
    });
    await flush();
    const s1 = streamingResponse();
    calls[0]?.answer(s1.response);
    await flush();
    await scheduler.advanceBy(8_000);
    expect(first).toMatchObject({ timeout: "idle" });
    expect(s1.cancelled).toBe(true);

    // Second attempt gets 16 s idle.
    let second: unknown = null;
    void transport.pull({ cursor: null }, 1).then((r) => {
      second = r;
    });
    await flush();
    const s2 = streamingResponse();
    calls[1]?.answer(s2.response);
    await flush();
    await scheduler.advanceBy(15_999);
    expect(second).toBeNull();
    await scheduler.advanceBy(1);
    expect(second).toMatchObject({
      timeout: "idle",
      message: "Request timed out: response stalled for 16000ms",
    });
    expect(s2.cancelled).toBe(true);
  });

  it("cancels the stream reader on a non-timeout mid-stream error", async () => {
    const scheduler = new ManualScheduler();
    let cancelled = false;
    let reads = 0;
    const transport = createFetchSyncTransport({
      baseUrl: "https://lite.example.com",
      getToken: () => "tok",
      scheduler,
      fetch: async () => ({
        status: 200,
        headers: { get: () => null },
        text: async () => "",
        body: {
          getReader: () => ({
            read: async () => {
              reads += 1;
              if (reads === 1) {
                return {
                  done: false,
                  value: new TextEncoder().encode("{"),
                };
              }
              throw new Error("socket reset mid-body");
            },
            cancel: async () => {
              cancelled = true;
            },
          }),
        },
      }),
    });

    const result = await transport.pull({ cursor: null }, 1);
    expect(result).toMatchObject({
      ok: false,
      kind: "network",
      message: "socket reset mid-body",
    });
    expect(cancelled).toBe(true);
    expect(scheduler.timers.size).toBe(0);
  });

  it("cancels a late-resolving fetch response body after a response-start timeout", async () => {
    const { scheduler, calls, transport } = setup();
    let result: unknown = null;
    void transport.pull({ cursor: null }, 1).then((r) => {
      result = r;
    });
    await flush();
    await scheduler.advanceBy(6_000);
    expect(result).toMatchObject({ timeout: "response_start" });

    // A fetch that ignored AbortSignal later resolves with a streamed body.
    const late = streamingResponse();
    calls[0]?.answer(late.response);
    await flush();
    expect(late.cancelled).toBe(true);

    // A late-resolving body whose getReader() throws synchronously produces no unhandled rejection.
    let result2: unknown = null;
    void transport.pull({ cursor: null }, 1).then((r) => {
      result2 = r;
    });
    await flush();
    await scheduler.advanceBy(12_000);
    expect(result2).toMatchObject({ timeout: "response_start" });
    calls[1]?.answer({
      status: 200,
      headers: { get: () => null },
      text: async () => "",
      body: {
        getReader() {
          throw new TypeError("ReadableStream is locked");
        },
      },
    });
    await flush();
  });

  it("streaming: false skips response-start and enforces only the total cap", async () => {
    const scheduler = new ManualScheduler();
    let answer: (res: FetchResponseLike) => void = () => {};
    const transport = createFetchSyncTransport({
      baseUrl: "https://lite.example.com",
      getToken: () => "tok",
      scheduler,
      streaming: false,
      fetch: () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    });

    let result: unknown = null;
    void transport.pull({ cursor: null }, 1).then((r) => {
      result = r;
    });
    await flush();
    // Past both 6 s and 12 s: still waiting under the 60 s total cap.
    await scheduler.advanceBy(20_000);
    expect(result).toBeNull();
    answer({
      status: 200,
      headers: { get: () => null },
      text: async () => EMPTY_PULL,
    });
    await flush();
    expect(result).toMatchObject({ ok: true, status: 200 });
    expect(scheduler.timers.size).toBe(0);
  });

  it("doubles the start and idle timers after each consecutive timeout, up to 2x, and resets on a response", async () => {
    const { scheduler, calls, transport } = setup();
    const timedOutAfter: number[] = [];
    for (let i = 0; i < 4; i += 1) {
      const startedAt = scheduler.nowMs;
      let done = false;
      void transport.pull({ cursor: null }, 1).then(() => {
        done = true;
      });
      await flush();
      while (!done) {
        await scheduler.advanceBy(1_000);
      }
      timedOutAfter.push(scheduler.nowMs - startedAt);
    }
    expect(timedOutAfter).toEqual([6_000, 12_000, 12_000, 12_000]);

    // Any whole response, even an error, resets the scale.
    let status: unknown = null;
    void transport.pull({ cursor: null }, 1).then((r) => {
      status = r.ok ? 200 : r.kind === "http" ? r.status : "network";
    });
    await flush();
    calls[4]?.answer({
      status: 503,
      headers: { get: () => null },
      text: async () => "",
    });
    await flush();
    expect(status).toBe(503);

    let result: unknown = null;
    const startedAt = scheduler.nowMs;
    void transport.pull({ cursor: null }, 1).then((r) => {
      result = r;
    });
    await flush();
    while (result === null) {
      await scheduler.advanceBy(1_000);
    }
    expect(scheduler.nowMs - startedAt).toBe(6_000);
  });

  it("without a stream, reads the body under the total cap only", async () => {
    const { scheduler, calls, transport } = setup();
    let result: unknown = null;
    void transport.pull({ cursor: null }, 1).then((r) => {
      result = r;
    });
    await flush();
    let finish: (t: string) => void = () => {};
    calls[0]?.answer({
      status: 200,
      headers: { get: () => null },
      text: () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    });
    await flush();
    await scheduler.advanceBy(30_000);
    expect(result).toBeNull();
    finish(EMPTY_PULL);
    await flush();
    expect(result).toMatchObject({ ok: true, status: 200 });
    expect(scheduler.timers.size).toBe(0);
  });

  it("a network error that is not a timeout leaves the scale alone", async () => {
    const scheduler = new ManualScheduler();
    let n = 0;
    const transport = createFetchSyncTransport({
      baseUrl: "https://lite.example.com",
      getToken: () => "tok",
      scheduler,
      fetch: () => {
        n += 1;
        return n === 1
          ? Promise.reject(new Error("ECONNREFUSED"))
          : new Promise(() => {});
      },
    });
    const first = await transport.pull({ cursor: null }, 1);
    expect(first).toMatchObject({ ok: false, kind: "network" });
    expect((first as { timeout?: unknown }).timeout).toBeUndefined();
    let result: unknown = null;
    void transport.pull({ cursor: null }, 1).then((r) => {
      result = r;
    });
    await flush();
    await scheduler.advanceBy(6_000);
    expect(result).toMatchObject({ timeout: "response_start" });
  });
});
