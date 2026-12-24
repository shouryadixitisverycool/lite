import { PROTOCOL_VERSION } from "@lite/core";
import { describe, expect, it } from "vitest";
import {
  createServerInvite,
  getPushSettings,
  listDevices,
  revokeDevice,
  setPushCategory,
  setPushToken,
  signIn,
  signOut,
  signUp,
} from "./client";

interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: unknown;
}

type Reply = {
  status: number;
  body?: unknown;
  headers?: Record<string, string>;
};

const META: Reply = {
  status: 200,
  body: {
    version: "0.1.0",
    commit: "abc",
    protocolVersion: PROTOCOL_VERSION,
    minProtocolVersion: 1,
  },
};

const SESSION = {
  user: {
    id: "0190a000-0000-7000-8000-00000000000a",
    username: "test_lifter",
    createdAt: "2026-12-16T00:00:00Z",
  },
  deviceId: "0190a000-0000-7000-8000-00000000000b",
  token: "made-up-token",
};

/** A fake fetch that answers each path from a table and records every call. */
function fakeServer(replies: Record<string, Reply | Error>) {
  const calls: Call[] = [];
  const fetch = async (
    url: string,
    init?: { method?: string; headers?: Record<string, string>; body?: string },
  ) => {
    const path = new URL(url).pathname;
    calls.push({
      url,
      method: init?.method ?? "GET",
      headers: init?.headers ?? {},
      ...(init?.body !== undefined ? { body: JSON.parse(init.body) } : {}),
    });
    const reply = replies[path];
    if (reply === undefined) throw new Error(`unexpected ${path}`);
    if (reply instanceof Error) throw reply;
    const headers = reply.headers ?? {};
    return {
      status: reply.status,
      headers: { get: (name: string) => headers[name.toLowerCase()] ?? null },
      text: async () =>
        reply.body === undefined ? "" : JSON.stringify(reply.body),
    };
  };
  return { fetch, calls };
}

const DEVICE = { name: "Test phone", platform: "android" } as const;

describe("signIn", () => {
  it("checks /v1/meta, then logs in with the protocol header and returns the session", async () => {
    const server = fakeServer({
      "/v1/meta": META,
      "/v1/login": { status: 200, body: SESSION },
    });

    const result = await signIn({
      serverUrl: " https://lite.example.test/ ",
      username: "test_lifter",
      password: "correct horse",
      device: DEVICE,
      fetch: server.fetch,
    });

    expect(result).toEqual({
      ok: true,
      session: { serverUrl: "https://lite.example.test", ...SESSION },
    });
    expect(server.calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      "GET https://lite.example.test/v1/meta",
      "POST https://lite.example.test/v1/login",
    ]);
    expect(server.calls[1]?.headers["X-Lite-Protocol"]).toBe(
      String(PROTOCOL_VERSION),
    );
    expect(server.calls[1]?.body).toEqual({
      username: "test_lifter",
      password: "correct horse",
      device: DEVICE,
    });
  });

  it("signs in to a server one version older at that version", async () => {
    const server = fakeServer({
      "/v1/meta": {
        status: 200,
        body: {
          ...(META.body as object),
          protocolVersion: PROTOCOL_VERSION - 1,
        },
      },
      "/v1/login": { status: 200, body: SESSION },
    });
    expect(await login(server.fetch)).toMatchObject({ ok: true });
    expect(server.calls[1]?.headers["X-Lite-Protocol"]).toBe(
      String(PROTOCOL_VERSION - 1),
    );
  });

  it("says the username or password is wrong on 401", async () => {
    const server = fakeServer({
      "/v1/meta": META,
      "/v1/login": {
        status: 401,
        body: {
          error: "invalid_credentials",
          message: "Wrong username or password.",
        },
      },
    });
    expect(await login(server.fetch)).toEqual({
      ok: false,
      message: "Wrong username or password.",
    });
  });

  it("asks for an app update on 426", async () => {
    const server = fakeServer({
      "/v1/meta": META,
      "/v1/login": {
        status: 426,
        body: { error: "protocol_too_old", minProtocolVersion: 2 },
      },
    });
    expect(await login(server.fetch)).toEqual({
      ok: false,
      message: "This server needs a newer version of lite. Update the app.",
    });
  });

  it("says the server is older than the app on protocol_too_new", async () => {
    const server = fakeServer({
      "/v1/meta": META,
      "/v1/login": {
        status: 400,
        body: { error: "protocol_too_new", protocolVersion: 0 },
      },
    });
    expect(await login(server.fetch)).toEqual({
      ok: false,
      message:
        "This server runs an older lite than the app. Ask whoever runs it to update.",
    });
  });
});

describe("a bad server URL fails at /v1/meta, before any password is sent", () => {
  it.each<[string, Reply | Error, string]>([
    [
      "unreachable",
      new TypeError("Network request failed"),
      "Couldn't reach lite.example.test. Check the server URL and your connection.",
    ],
    [
      "not a lite server",
      { status: 404, body: "<html>not here</html>" },
      "lite.example.test isn't a lite server. Check the URL.",
    ],
    [
      "a 200 that isn't meta",
      { status: 200, body: { hello: "world" } },
      "lite.example.test isn't a lite server. Check the URL.",
    ],
    [
      "a server that requires a newer app",
      {
        status: 200,
        body: {
          ...(META.body as object),
          minProtocolVersion: PROTOCOL_VERSION + 1,
          protocolVersion: PROTOCOL_VERSION + 1,
        },
      },
      "This server needs a newer version of lite. Update the app.",
    ],
    [
      "a server older than the app",
      {
        status: 200,
        body: {
          ...(META.body as object),
          minProtocolVersion: 0,
          protocolVersion: 0,
        },
      },
      "This server runs an older lite than the app. Ask whoever runs it to update.",
    ],
  ])("%s", async (_name, metaReply, message) => {
    const server = fakeServer({ "/v1/meta": metaReply });
    expect(await login(server.fetch)).toEqual({ ok: false, message });
    expect(server.calls).toHaveLength(1);
  });

  it.each(["", "not a url", "ftp://lite.example.test"])(
    "rejects %j without a request",
    async (serverUrl) => {
      const server = fakeServer({});
      expect(await login(server.fetch, serverUrl)).toEqual({
        ok: false,
        message: "Enter the server URL, like https://lite.example.com.",
      });
      expect(server.calls).toHaveLength(0);
    },
  );

  it("adds https:// when the URL has no scheme", async () => {
    const server = fakeServer({
      "/v1/meta": META,
      "/v1/login": { status: 200, body: SESSION },
    });
    const result = await login(server.fetch, "lite.example.test");
    expect(result.ok && result.session.serverUrl).toBe(
      "https://lite.example.test",
    );
  });
});

function login(
  fetch: ReturnType<typeof fakeServer>["fetch"],
  serverUrl = "https://lite.example.test",
) {
  return signIn({
    serverUrl,
    username: "test_lifter",
    password: "correct horse",
    device: DEVICE,
    fetch,
  });
}

describe("signUp", () => {
  const register = (reply: Reply) => {
    const server = fakeServer({ "/v1/meta": META, "/v1/register": reply });
    const result = signUp({
      serverUrl: "https://lite.example.test",
      inviteCode: " ABCD-EFGH ",
      username: "test_lifter",
      password: "correct horse",
      device: DEVICE,
      fetch: server.fetch,
    });
    return { server, result };
  };

  it("asks for an empty invite code without a request", async () => {
    const server = fakeServer({});
    expect(
      await signUp({
        serverUrl: "https://lite.example.test",
        inviteCode: "  ",
        username: "test_lifter",
        password: "correct horse",
        device: DEVICE,
        fetch: server.fetch,
      }),
    ).toEqual({ ok: false, message: "Enter the invite code." });
    expect(server.calls).toHaveLength(0);
  });

  it("registers with the trimmed invite code and returns the session", async () => {
    const { server, result } = register({ status: 201, body: SESSION });
    expect(await result).toEqual({
      ok: true,
      session: { serverUrl: "https://lite.example.test", ...SESSION },
    });
    expect(server.calls[1]?.headers["X-Lite-Protocol"]).toBe(
      String(PROTOCOL_VERSION),
    );
    expect(server.calls[1]?.body).toEqual({
      inviteCode: "ABCD-EFGH",
      username: "test_lifter",
      password: "correct horse",
      device: DEVICE,
    });
  });

  it.each<[string, Reply, string]>([
    [
      "an invalid invite",
      {
        status: 403,
        body: {
          error: "invalid_invite",
          message: "This invite code is wrong, expired or already used.",
        },
      },
      "That invite code is wrong, expired or already used.",
    ],
    [
      "a taken username",
      {
        status: 409,
        body: { error: "username_taken", message: "That username is taken." },
      },
      "That username is taken. Try another.",
    ],
    [
      "a field the server rejects",
      {
        status: 400,
        body: {
          error: "invalid_request",
          message: "username must be 3 to 32 characters",
        },
      },
      "Username must be 3 to 32 characters.",
    ],
    [
      "too many attempts",
      {
        status: 429,
        body: { error: "rate_limited" },
        headers: { "retry-after": "120" },
      },
      "Too many attempts. Try again in 2 minutes.",
    ],
    [
      "a server error",
      { status: 500, body: { error: "internal" } },
      "Something went wrong on the server. Try again.",
    ],
  ])("maps %s", async (_name, reply, message) => {
    expect(await register(reply).result).toEqual({ ok: false, message });
  });
});

const AUTH_BASE = {
  serverUrl: "https://lite.example.test/",
  token: "secret-bearer-token",
};

describe("signOut", () => {
  it("posts to /v1/logout with Bearer auth and protocol header and handles 204", async () => {
    const server = fakeServer({
      "/v1/logout": { status: 204 },
    });

    const result = await signOut({ ...AUTH_BASE, fetch: server.fetch });
    expect(result).toEqual({ ok: true });
    expect(server.calls).toEqual([
      {
        url: "https://lite.example.test/v1/logout",
        method: "POST",
        headers: {
          Authorization: "Bearer secret-bearer-token",
          "X-Lite-Protocol": String(PROTOCOL_VERSION),
        },
      },
    ]);
  });

  it("maps unauthorized, unreachable, and server errors", async () => {
    const unauth = fakeServer({
      "/v1/logout": { status: 401, body: { error: "unauthorized" } },
    });
    expect(await signOut({ ...AUTH_BASE, fetch: unauth.fetch })).toEqual({
      ok: false,
      kind: "unauthorized",
      message: "Your session expired. Sign in again.",
    });

    const offline = fakeServer({
      "/v1/logout": new TypeError("Network request failed"),
    });
    expect(await signOut({ ...AUTH_BASE, fetch: offline.fetch })).toEqual({
      ok: false,
      kind: "unreachable",
      message:
        "Couldn't reach the server. Check your connection and try again.",
    });

    const emptyToken = fakeServer({});
    expect(
      await signOut({
        serverUrl: AUTH_BASE.serverUrl,
        token: "   ",
        fetch: emptyToken.fetch,
      }),
    ).toEqual({
      ok: false,
      kind: "unauthorized",
      message: "Your session expired. Sign in again.",
    });
    expect(emptyToken.calls).toHaveLength(0);
  });
});

describe("listDevices", () => {
  const DEVICES = [
    {
      id: "0190a000-0000-7000-8000-00000000000b",
      name: "Pixel 9",
      platform: "android",
      createdAt: "2026-12-16T00:00:00Z",
      lastSeenAt: "2026-12-20T12:00:00Z",
      current: true,
    },
    {
      id: "0190a000-0000-7000-8000-00000000000c",
      name: "iPhone 16",
      platform: "ios",
      createdAt: "2026-12-17T00:00:00Z",
      lastSeenAt: "2026-12-19T08:00:00Z",
      current: false,
    },
  ];

  it("fetches GET /v1/devices and returns typed device rows", async () => {
    const server = fakeServer({
      "/v1/devices": { status: 200, body: { devices: DEVICES } },
    });

    const result = await listDevices({ ...AUTH_BASE, fetch: server.fetch });
    expect(result).toEqual({ ok: true, devices: DEVICES });
    expect(server.calls[0]).toEqual({
      url: "https://lite.example.test/v1/devices",
      method: "GET",
      headers: {
        Authorization: "Bearer secret-bearer-token",
        "X-Lite-Protocol": String(PROTOCOL_VERSION),
      },
    });
  });

  it("rejects malformed 200 payloads and maps protocol/rate-limit errors", async () => {
    const malformed = fakeServer({
      "/v1/devices": {
        status: 200,
        body: { devices: [{ id: "abc", current: "yes" }] },
      },
    });
    expect(await listDevices({ ...AUTH_BASE, fetch: malformed.fetch })).toEqual(
      {
        ok: false,
        kind: "server_error",
        message: "Something went wrong on the server. Try again.",
      },
    );

    const malformedProxy200 = fakeServer({
      "/v1/devices": {
        status: 200,
        body: { error: "unauthorized" },
      },
    });
    expect(
      await listDevices({ ...AUTH_BASE, fetch: malformedProxy200.fetch }),
    ).toEqual({
      ok: false,
      kind: "server_error",
      message: "Something went wrong on the server. Try again.",
    });

    const route404 = fakeServer({
      "/v1/devices": { status: 404, body: { error: "not_found" } },
    });
    expect(await listDevices({ ...AUTH_BASE, fetch: route404.fetch })).toEqual({
      ok: false,
      kind: "server_error",
      message: "Something went wrong on the server. Try again.",
    });

    const unavailable = fakeServer({
      "/v1/devices": { status: 503, body: { error: "unavailable" } },
    });
    expect(
      await listDevices({ ...AUTH_BASE, fetch: unavailable.fetch }),
    ).toEqual({
      ok: false,
      kind: "unavailable",
      message: "The server is temporarily unavailable. Try again shortly.",
    });

    const oldApp = fakeServer({
      "/v1/devices": { status: 426, body: { error: "protocol_too_old" } },
    });
    expect(await listDevices({ ...AUTH_BASE, fetch: oldApp.fetch })).toEqual({
      ok: false,
      kind: "protocol_too_old",
      message: "This server needs a newer version of lite. Update the app.",
    });

    const oldServer = fakeServer({
      "/v1/devices": { status: 400, body: { error: "protocol_too_new" } },
    });
    expect(await listDevices({ ...AUTH_BASE, fetch: oldServer.fetch })).toEqual(
      {
        ok: false,
        kind: "protocol_too_new",
        message:
          "This server runs an older lite than the app. Ask whoever runs it to update.",
      },
    );
  });
});

describe("revokeDevice", () => {
  const DEVICE_ID = "0190a000-0000-7000-8000-00000000000c";

  it("sends DELETE /v1/devices/{id} and succeeds on 204", async () => {
    const server = fakeServer({
      [`/v1/devices/${DEVICE_ID}`]: { status: 204 },
    });

    const result = await revokeDevice({
      ...AUTH_BASE,
      deviceId: ` ${DEVICE_ID} `,
      fetch: server.fetch,
    });
    expect(result).toEqual({ ok: true });
    expect(server.calls[0]).toEqual({
      url: `https://lite.example.test/v1/devices/${DEVICE_ID}`,
      method: "DELETE",
      headers: {
        Authorization: "Bearer secret-bearer-token",
        "X-Lite-Protocol": String(PROTOCOL_VERSION),
      },
    });
  });

  it("rejects empty deviceId without making a network request and maps 404 not_found", async () => {
    const empty = fakeServer({});
    expect(
      await revokeDevice({
        ...AUTH_BASE,
        deviceId: "   ",
        fetch: empty.fetch,
      }),
    ).toEqual({
      ok: false,
      kind: "not_found",
      message: "That device wasn't found.",
    });
    expect(empty.calls).toHaveLength(0);

    const missing = fakeServer({
      [`/v1/devices/${DEVICE_ID}`]: {
        status: 404,
        body: { error: "not_found", message: "Not found." },
      },
    });
    expect(
      await revokeDevice({
        ...AUTH_BASE,
        deviceId: DEVICE_ID,
        fetch: missing.fetch,
      }),
    ).toEqual({
      ok: false,
      kind: "not_found",
      message: "That device wasn't found.",
    });
  });
});

describe("createServerInvite", () => {
  it("posts to /v1/server-invites and returns code and expiresAt on 201", async () => {
    const server = fakeServer({
      "/v1/server-invites": {
        status: 201,
        body: {
          code: "WXYZ-1234",
          url: "https://lite.example.test/join/WXYZ-1234",
          expiresAt: "2026-12-28T00:00:00Z",
        },
      },
    });

    const result = await createServerInvite({
      ...AUTH_BASE,
      fetch: server.fetch,
    });
    expect(result).toEqual({
      ok: true,
      code: "WXYZ-1234",
      url: "https://lite.example.test/join/WXYZ-1234",
      expiresAt: "2026-12-28T00:00:00Z",
    });
    expect(server.calls[0]).toEqual({
      url: "https://lite.example.test/v1/server-invites",
      method: "POST",
      headers: {
        Authorization: "Bearer secret-bearer-token",
        "X-Lite-Protocol": String(PROTOCOL_VERSION),
      },
    });
  });

  it("maps too_many_invites, rate_limited, and invalid URLs", async () => {
    const tooMany = fakeServer({
      "/v1/server-invites": {
        status: 409,
        body: { error: "too_many_invites" },
      },
    });
    expect(
      await createServerInvite({ ...AUTH_BASE, fetch: tooMany.fetch }),
    ).toEqual({
      ok: false,
      kind: "too_many_invites",
      message:
        "You've created too many invite codes this week. Try again later.",
    });

    const limited = fakeServer({
      "/v1/server-invites": {
        status: 429,
        body: { error: "rate_limited" },
        headers: { "retry-after": "90" },
      },
    });
    expect(
      await createServerInvite({ ...AUTH_BASE, fetch: limited.fetch }),
    ).toEqual({
      ok: false,
      kind: "rate_limited",
      message: "Too many attempts. Try again in 2 minutes.",
    });

    const badUrl = fakeServer({});
    expect(
      await createServerInvite({
        serverUrl: "not-a-url",
        token: AUTH_BASE.token,
        fetch: badUrl.fetch,
      }),
    ).toEqual({
      ok: false,
      kind: "unreachable",
      message:
        "Couldn't reach the server. Check your connection and try again.",
    });
    expect(badUrl.calls).toHaveLength(0);
  });
});

describe("push notifications", () => {
  const firebase = {
    projectId: "lite-demo",
    appId: "1:1:android:a",
    apiKey: "key",
    senderId: "1",
  };
  const get = (reply: Reply) =>
    getPushSettings({
      ...AUTH_BASE,
      fetch: fakeServer({ "/v1/push": reply }).fetch,
    });

  it("reads the setup, on or off", async () => {
    const categories = { friendStarted: true, reaction: false };
    expect(
      await get({ status: 200, body: { enabled: true, firebase, categories } }),
    ).toEqual({ ok: true, settings: { enabled: true, firebase, categories } });
    expect(
      await get({
        status: 200,
        body: { enabled: false, firebase: null, categories },
      }),
    ).toEqual({
      ok: true,
      settings: { enabled: false, firebase: null, categories },
    });
  });

  it("tells a server without push from a broken reply", async () => {
    expect(await get({ status: 404 })).toMatchObject({ kind: "not_found" });
    expect(
      await get({
        status: 200,
        body: { enabled: true, firebase: { projectId: "x" }, categories: {} },
      }),
    ).toMatchObject({ kind: "server_error" });
  });

  it("sends the token and one category as JSON", async () => {
    const { fetch, calls } = fakeServer({
      "/v1/push/token": { status: 204 },
      "/v1/push/categories": { status: 200, body: {} },
    });
    const auth = { ...AUTH_BASE, fetch };
    expect(await setPushToken({ ...auth, pushToken: "abc" })).toEqual({
      ok: true,
    });
    expect(
      await setPushCategory({ ...auth, category: "friendPr", on: false }),
    ).toEqual({ ok: true });
    expect(
      calls.map(({ method, body, headers }) => [
        method,
        body,
        headers["Content-Type"],
      ]),
    ).toEqual([
      ["PUT", { token: "abc" }, "application/json"],
      ["PATCH", { friendPr: false }, "application/json"],
    ]);
  });
});
