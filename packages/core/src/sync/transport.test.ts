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
