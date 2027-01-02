import { PROTOCOL_VERSION } from "@lite/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  acceptFriendInvite,
  createFriendInvite,
  createServerInvite,
  type FriendsApiErrorKind,
  getFriendInvite,
  unfriendUser,
} from "./client";

interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  signal?: unknown;
  body?: string | undefined;
}

interface Reply {
  status: number;
  body?: unknown;
  rawBody?: string;
  headers?: Record<string, string>;
}

const SESSION = {
  serverUrl: "https://lite.example.test",
  token: "secret-bearer-token",
};

const FRIEND_ID = "0193c8a1-0000-7000-8000-000000000002";
const VALID_TOKEN = "k3Jd9aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789_-";

function fakeServer(replies: Record<string, Reply | Error>) {
  const calls: Call[] = [];
  const fetch = async (
    url: string,
    init?: {
      method?: string;
      headers?: Record<string, string>;
      signal?: unknown;
      body?: string;
    },
  ) => {
    const path = new URL(url).pathname;
    calls.push({
      url,
      method: init?.method ?? "GET",
      headers: init?.headers ?? {},
      signal: init?.signal,
      body: init?.body,
    });
    const key = `${init?.method ?? "GET"} ${path}`;
    const reply = replies[key] ?? replies[path];
    if (reply === undefined) throw new Error(`unexpected ${key}`);
    if (reply instanceof Error) throw reply;
    const headers = reply.headers ?? {};
    return {
      status: reply.status,
      headers: { get: (name: string) => headers[name.toLowerCase()] ?? null },
      text: async () =>
        reply.rawBody !== undefined
          ? reply.rawBody
          : reply.body === undefined
            ? ""
            : JSON.stringify(reply.body),
    };
  };
  return { fetch, calls };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("createFriendInvite", () => {
  it("posts to /v1/invites with auth and protocol headers and returns the invite", async () => {
    const invite = {
      token: VALID_TOKEN,
      url: `https://lite.example.test/i/${VALID_TOKEN}`,
      expiresAt: "2026-12-27T09:00:00.000Z",
    };
    const server = fakeServer({
      "POST /v1/invites": { status: 201, body: invite },
    });

    const result = await createFriendInvite({
      session: { ...SESSION, serverUrl: " https://lite.example.test/// " },
      fetch: server.fetch,
    });

    expect(result).toEqual({ ok: true, invite });
    expect(server.calls).toHaveLength(1);
    expect(server.calls[0]).toMatchObject({
      url: "https://lite.example.test/v1/invites",
      method: "POST",
      headers: {
        Authorization: "Bearer secret-bearer-token",
        "X-Lite-Protocol": String(PROTOCOL_VERSION),
      },
    });
  });

  it.each<[string, unknown]>([
    ["missing token", { url: "https://a/i/x", expiresAt: "2026-12-27T00:00Z" }],
    [
      "empty token",
      { token: "", url: "https://a/i/x", expiresAt: "2026-12-27T00:00Z" },
    ],
    ["missing url", { token: VALID_TOKEN, expiresAt: "2026-12-27T00:00Z" }],
    ["missing expiresAt", { token: VALID_TOKEN, url: "https://a/i/x" }],
    ["non-object", "not json"],
  ])("returns server_error when 201 body has %s", async (_label, body) => {
    const server = fakeServer({
      "POST /v1/invites": { status: 201, body },
    });
    const result = await createFriendInvite({
      session: SESSION,
      fetch: server.fetch,
    });
    expect(result).toEqual({
      ok: false,
      kind: "server_error",
      message: "The server had a problem. Try again, or tell whoever runs it.",
    });
  });
});

describe("getFriendInvite", () => {
  it("GETs /v1/invites/{token} with auth and returns the inviter", async () => {
    const server = fakeServer({
      [`GET /v1/invites/${VALID_TOKEN}`]: {
        status: 200,
        body: { inviter: { userId: FRIEND_ID, displayName: "Ria" } },
      },
    });

    const result = await getFriendInvite({
      session: SESSION,
      token: ` ${VALID_TOKEN} `,
      fetch: server.fetch,
    });

    expect(result).toEqual({
      ok: true,
      inviter: { userId: FRIEND_ID, displayName: "Ria" },
    });
    expect(server.calls[0]).toMatchObject({
      method: "GET",
      headers: {
        Authorization: "Bearer secret-bearer-token",
        "X-Lite-Protocol": String(PROTOCOL_VERSION),
      },
    });
  });

  it("maps 410 invite_expired and a malformed 200", async () => {
    const gone = await getFriendInvite({
      session: SESSION,
      token: VALID_TOKEN,
      fetch: fakeServer({
        [`GET /v1/invites/${VALID_TOKEN}`]: {
          status: 410,
          body: { error: "invite_expired" },
        },
      }).fetch,
    });
    expect(gone.ok).toBe(false);
    if (!gone.ok) expect(gone.kind).toBe("invite_expired");

    const bad = await getFriendInvite({
      session: SESSION,
      token: VALID_TOKEN,
      fetch: fakeServer({
        [`GET /v1/invites/${VALID_TOKEN}`]: { status: 200, body: {} },
      }).fetch,
    });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.kind).toBe("server_error");
  });

  it("rejects an empty token without fetching", async () => {
    const server = fakeServer({});
    const result = await getFriendInvite({
      session: SESSION,
      token: "  ",
      fetch: server.fetch,
    });
    expect(result.ok).toBe(false);
    expect(server.calls).toHaveLength(0);
  });
});

describe("acceptFriendInvite", () => {
  it("trims and URL-encodes the token and returns the friend", async () => {
    const server = fakeServer({
      [`POST /v1/invites/${VALID_TOKEN}/accept`]: {
        status: 200,
        body: { friend: { userId: FRIEND_ID, displayName: "Ria" } },
      },
    });

    const result = await acceptFriendInvite({
      session: SESSION,
      token: `  ${VALID_TOKEN}  `,
      fetch: server.fetch,
    });

    expect(result).toEqual({
      ok: true,
      friend: { userId: FRIEND_ID, displayName: "Ria" },
    });
    expect(server.calls[0]).toMatchObject({
      url: `https://lite.example.test/v1/invites/${VALID_TOKEN}/accept`,
      method: "POST",
      headers: {
        Authorization: "Bearer secret-bearer-token",
        "X-Lite-Protocol": String(PROTOCOL_VERSION),
      },
    });
  });

  it("encodes reserved characters in token path segment", async () => {
    const server = fakeServer({
      "POST /v1/invites/a%2Fb%3Fc/accept": {
        status: 404,
        body: { error: "invite_not_found" },
      },
    });

    const result = await acceptFriendInvite({
      session: SESSION,
      token: "a/b?c",
      fetch: server.fetch,
    });

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.kind).toBe("invite_not_found");
    expect(server.calls[0]?.url).toBe(
      "https://lite.example.test/v1/invites/a%2Fb%3Fc/accept",
    );
  });

  it.each(["", "   "])(
    "rejects empty token %j without fetching",
    async (token) => {
      const server = fakeServer({});
      const result = await acceptFriendInvite({
        session: SESSION,
        token,
        fetch: server.fetch,
      });
      expect(result).toEqual({
        ok: false,
        kind: "invite_not_found",
        message: "That invite link wasn't found. Check the link and try again.",
      });
      expect(server.calls).toHaveLength(0);
    },
  );

  it("returns server_error when 200 payload is malformed", async () => {
    const server = fakeServer({
      [`POST /v1/invites/${VALID_TOKEN}/accept`]: {
        status: 200,
        body: { friend: { userId: "", displayName: "Ria" } },
      },
    });
    const result = await acceptFriendInvite({
      session: SESSION,
      token: VALID_TOKEN,
      fetch: server.fetch,
    });
    expect(result).toEqual({
      ok: false,
      kind: "server_error",
      message: "The server had a problem. Try again, or tell whoever runs it.",
    });
  });

  it.each<[string, Reply, FriendsApiErrorKind, string]>([
    [
      "404 invite_not_found",
      { status: 404, body: { error: "invite_not_found" } },
      "invite_not_found",
      "That invite link wasn't found. Check the link and try again.",
    ],
    [
      "410 invite_expired",
      { status: 410, body: { error: "invite_expired" } },
      "invite_expired",
      "That invite has expired or was already used.",
    ],
    [
      "409 already_friends",
      { status: 409, body: { error: "already_friends" } },
      "already_friends",
      "You're already friends.",
    ],
    [
      "409 friend_limit_reached",
      { status: 409, body: { error: "friend_limit_reached" } },
      "friend_limit_reached",
      "Maximum number of friends reached.",
    ],
    [
      "400 self_invite",
      { status: 400, body: { error: "self_invite" } },
      "self_invite",
      "You can't accept your own invite.",
    ],
  ])("maps %s", async (_label, reply, kind, message) => {
    const server = fakeServer({
      [`POST /v1/invites/${VALID_TOKEN}/accept`]: reply,
    });
    expect(
      await acceptFriendInvite({
        session: SESSION,
        token: VALID_TOKEN,
        fetch: server.fetch,
      }),
    ).toEqual({ ok: false, kind, message });
  });
});

describe("unfriendUser", () => {
  it("sends DELETE /v1/friends/{userId} and returns ok on 204", async () => {
    const server = fakeServer({
      [`DELETE /v1/friends/${FRIEND_ID}`]: { status: 204 },
    });

    const result = await unfriendUser({
      session: SESSION,
      userId: FRIEND_ID,
      fetch: server.fetch,
    });

    expect(result).toEqual({ ok: true });
    expect(server.calls[0]).toMatchObject({
      url: `https://lite.example.test/v1/friends/${FRIEND_ID}`,
      method: "DELETE",
      headers: {
        Authorization: "Bearer secret-bearer-token",
        "X-Lite-Protocol": String(PROTOCOL_VERSION),
      },
    });
  });

  it("maps 404 not_friends", async () => {
    const server = fakeServer({
      [`DELETE /v1/friends/${FRIEND_ID}`]: {
        status: 404,
        body: { error: "not_friends", message: "Not friends with that user." },
      },
    });

    expect(
      await unfriendUser({
        session: SESSION,
        userId: FRIEND_ID,
        fetch: server.fetch,
      }),
    ).toEqual({
      ok: false,
      kind: "not_friends",
      message: "You aren't friends with this person.",
    });
  });

  it("rejects empty userId without fetching", async () => {
    const server = fakeServer({});
    expect(
      await unfriendUser({
        session: SESSION,
        userId: "   ",
        fetch: server.fetch,
      }),
    ).toEqual({
      ok: false,
      kind: "not_friends",
      message: "You aren't friends with this person.",
    });
    expect(server.calls).toHaveLength(0);
  });
});

describe("createServerInvite", () => {
  it("posts to /v1/server-invites and returns code and expiresAt", async () => {
    const server = fakeServer({
      "POST /v1/server-invites": {
        status: 201,
        body: {
          code: "ABCD-EFGH-IJKL-MNOP",
          url: "https://lite.example.test/join/ABCD-EFGH-IJKL-MNOP",
          expiresAt: "2026-12-27T09:00:00.000Z",
        },
      },
    });

    const result = await createServerInvite({
      session: SESSION,
      fetch: server.fetch,
      addFriend: true,
    });

    expect(result).toEqual({
      ok: true,
      code: "ABCD-EFGH-IJKL-MNOP",
      url: "https://lite.example.test/join/ABCD-EFGH-IJKL-MNOP",
      expiresAt: "2026-12-27T09:00:00.000Z",
    });
    expect(server.calls[0]).toMatchObject({
      url: "https://lite.example.test/v1/server-invites",
      method: "POST",
      headers: {
        Authorization: "Bearer secret-bearer-token",
        "X-Lite-Protocol": String(PROTOCOL_VERSION),
      },
    });
  });

  it("maps 409 too_many_invites", async () => {
    const server = fakeServer({
      "POST /v1/server-invites": {
        status: 409,
        body: {
          error: "too_many_invites",
          message: "You can make 5 invite codes a week. Try again later.",
        },
      },
    });

    expect(
      await createServerInvite({
        session: SESSION,
        fetch: server.fetch,
        addFriend: true,
      }),
    ).toEqual({
      ok: false,
      kind: "too_many_invites",
      message:
        "You've created too many invite codes this week. Try again later.",
    });
  });

  it("returns server_error when 201 response lacks code or expiresAt", async () => {
    const server = fakeServer({
      "POST /v1/server-invites": { status: 201, body: { code: "" } },
    });
    expect(
      await createServerInvite({
        session: SESSION,
        fetch: server.fetch,
        addFriend: true,
      }),
    ).toEqual({
      ok: false,
      kind: "server_error",
      message: "The server had a problem. Try again, or tell whoever runs it.",
    });
  });

  const reply = (addFriend?: unknown) => ({
    "POST /v1/server-invites": {
      status: 201,
      body: {
        code: "ABCD-EFGH-IJKL-MNOP",
        expiresAt: "2026-12-27T09:00:00.000Z",
        ...(addFriend !== undefined && { addFriend }),
      },
    },
  });

  it.each([true, false])("sends addFriend %j", async (addFriend) => {
    const server = fakeServer(reply(addFriend));
    const result = await createServerInvite({
      session: SESSION,
      fetch: server.fetch,
      addFriend,
    });
    expect(result.ok).toBe(true);
    expect(server.calls[0]).toMatchObject({
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ addFriend }),
    });
  });

  it("takes a friend code from a server too old to repeat the choice", async () => {
    const server = fakeServer(reply());
    expect(
      await createServerInvite({
        session: SESSION,
        fetch: server.fetch,
        addFriend: true,
      }),
    ).toMatchObject({ ok: true, code: "ABCD-EFGH-IJKL-MNOP" });
  });

  it.each([undefined, true, null, "false"])(
    "gives no code when you asked for no friend and the server says %j",
    async (addFriend) => {
      const server = fakeServer(reply(addFriend));
      expect(
        await createServerInvite({
          session: SESSION,
          fetch: server.fetch,
          addFriend: false,
        }),
      ).toEqual({
        ok: false,
        kind: "cannot_skip_friend",
        message:
          "This server always adds a friend. Ask whoever runs it to update, or turn Add as friend on.",
      });
    },
  );
});

describe("common error mapping and transport failures", () => {
  it.each<[string, Reply | Error, FriendsApiErrorKind, string]>([
    [
      "401 unauthorized",
      {
        status: 401,
        body: { error: "unauthorized", message: "Sign in again." },
      },
      "unauthorized",
      "This phone is signed out. Sign in again.",
    ],
    [
      "426 protocol_too_old",
      {
        status: 426,
        body: { error: "protocol_too_old", minProtocolVersion: 2 },
      },
      "protocol_too_old",
      "This server needs a newer version of lite. Update the app.",
    ],
    [
      "400 protocol_too_new",
      { status: 400, body: { error: "protocol_too_new", protocolVersion: 0 } },
      "protocol_too_new",
      "This server runs an older lite than the app. Ask whoever runs it to update.",
    ],
    [
      "429 rate_limited with Retry-After seconds",
      {
        status: 429,
        body: { error: "rate_limited" },
        headers: { "retry-after": "120" },
      },
      "rate_limited",
      "Too many attempts. Try again in 2 minutes.",
    ],
    [
      "429 rate_limited with short Retry-After rounds up to 1 minute",
      {
        status: 429,
        body: { error: "rate_limited" },
        headers: { "retry-after": "15" },
      },
      "rate_limited",
      "Too many attempts. Try again in 1 minute.",
    ],
    [
      "429 rate_limited without Retry-After",
      { status: 429, body: { error: "rate_limited" } },
      "rate_limited",
      "Too many attempts. Try again later.",
    ],
    [
      "network error",
      new TypeError("Network request failed"),
      "unreachable",
      "Couldn't reach the server. Check your connection and try again.",
    ],
    [
      "503 unavailable",
      { status: 503, body: { error: "unavailable" } },
      "server_error",
      "The server had a problem. Try again, or tell whoever runs it.",
    ],
    [
      "500 non-JSON HTML error",
      { status: 500, rawBody: "<html>500</html>" },
      "server_error",
      "The server had a problem. Try again, or tell whoever runs it.",
    ],
  ])("maps %s", async (_label, reply, kind, message) => {
    const server = fakeServer({ "POST /v1/invites": reply });
    expect(
      await createFriendInvite({ session: SESSION, fetch: server.fetch }),
    ).toEqual({ ok: false, kind, message });
  });

  it("aborts and returns unreachable when a request times out", async () => {
    vi.useFakeTimers();
    let aborted = false;
    const hangingFetch = (_url: string, init?: { signal?: unknown }) =>
      new Promise<never>((_resolve, reject) => {
        const signal = init?.signal as AbortSignal | undefined;
        signal?.addEventListener("abort", () => {
          aborted = true;
          reject(new Error("aborted"));
        });
      });

    const promise = createFriendInvite({
      session: SESSION,
      fetch: hangingFetch,
    });

    await vi.advanceTimersByTimeAsync(60_000);
    const result = await promise;

    expect(aborted).toBe(true);
    expect(result).toEqual({
      ok: false,
      kind: "unreachable",
      message:
        "Couldn't reach the server. Check your connection and try again.",
    });
  });

  it("returns unreachable without fetching when session.serverUrl is invalid", async () => {
    const server = fakeServer({});
    expect(
      await createFriendInvite({
        session: { serverUrl: "", token: "tok" },
        fetch: server.fetch,
      }),
    ).toEqual({
      ok: false,
      kind: "unreachable",
      message:
        "Couldn't reach the server. Check your connection and try again.",
    });
    expect(server.calls).toHaveLength(0);
  });
});
