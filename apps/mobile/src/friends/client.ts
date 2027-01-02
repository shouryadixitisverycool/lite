import {
  type AcceptInviteResponse,
  CLIENT_IDLE_TIMEOUT_MS,
  CLIENT_RESPONSE_START_TIMEOUT_MS,
  type CreateInviteResponse,
  type FetchLike,
  type FetchResponseLike,
  type InvitePreviewResponse,
  PROTOCOL_HEADER,
  PROTOCOL_VERSION,
  parseRetryAfterMs,
  type Uuid,
} from "@lite/core";
import type { Session } from "../account/client";
import { sendVersioned } from "../account/protocol";
import { DEMO } from "../demo";

export type FriendsApiErrorKind =
  | "unauthorized"
  | "protocol_too_old"
  | "protocol_too_new"
  | "invite_not_found"
  | "invite_expired"
  | "already_friends"
  | "friend_limit_reached"
  | "self_invite"
  | "not_friends"
  | "too_many_invites"
  | "rate_limited"
  | "cannot_skip_friend"
  | "unreachable"
  | "server_error";

export type FriendsApiResult<T = Record<never, never>> =
  | ({ ok: true } & T)
  | { ok: false; kind: FriendsApiErrorKind; message: string };

export interface FriendsApiOptions {
  session: Pick<Session, "serverUrl" | "token">;
  fetch?: FetchLike;
}

const UNREACHABLE_MESSAGE = DEMO
  ? "The demo has no server."
  : "Couldn't reach the server. Check your connection and try again.";
const INVITE_NOT_FOUND_MESSAGE =
  "That invite link wasn't found. Check the link and try again.";
const CANNOT_SKIP_FRIEND_MESSAGE =
  "This server always adds a friend. Ask whoever runs it to update, or turn Add as friend on.";
const NOT_FRIENDS_MESSAGE = "You aren't friends with this person.";

// Matches account/client.ts: small JSON replies share one timeout covering
// response start plus one idle gap.
const FRIENDS_REQUEST_TIMEOUT_MS =
  CLIENT_RESPONSE_START_TIMEOUT_MS + CLIENT_IDLE_TIMEOUT_MS;

/** Creates a single-use friend invite link (`POST /v1/invites`). */
export async function createFriendInvite(
  opts: FriendsApiOptions,
): Promise<FriendsApiResult<{ invite: CreateInviteResponse }>> {
  const res = await send(opts, "POST", "/v1/invites");
  if (!res) return unreachableError();
  if (
    res.status >= 200 &&
    res.status < 300 &&
    isRecord(res.json) &&
    isNonEmptyString(res.json.token) &&
    isNonEmptyString(res.json.url) &&
    isNonEmptyString(res.json.expiresAt)
  ) {
    return {
      ok: true,
      invite: {
        token: res.json.token,
        url: res.json.url,
        expiresAt: res.json.expiresAt,
      },
    };
  }
  return mapError(res);
}

/** Looks up who made a friend invite, without accepting it (`GET /v1/invites/{token}`). */
export async function getFriendInvite(
  opts: FriendsApiOptions & { token: string },
): Promise<FriendsApiResult<InvitePreviewResponse>> {
  const token = opts.token.trim();
  if (!token) {
    return {
      ok: false,
      kind: "invite_not_found",
      message: INVITE_NOT_FOUND_MESSAGE,
    };
  }
  const res = await send(
    opts,
    "GET",
    `/v1/invites/${encodeURIComponent(token)}`,
  );
  if (!res) return unreachableError();
  const inviter = isRecord(res.json)
    ? parseFriend(res.json.inviter)
    : undefined;
  if (res.status >= 200 && res.status < 300 && inviter) {
    return { ok: true, inviter };
  }
  return mapError(res);
}

/** Redeems a friend invite token (`POST /v1/invites/{token}/accept`). */
export async function acceptFriendInvite(
  opts: FriendsApiOptions & { token: string },
): Promise<FriendsApiResult<{ friend: AcceptInviteResponse["friend"] }>> {
  const token = opts.token.trim();
  if (!token) {
    return {
      ok: false,
      kind: "invite_not_found",
      message: INVITE_NOT_FOUND_MESSAGE,
    };
  }
  const res = await send(
    opts,
    "POST",
    `/v1/invites/${encodeURIComponent(token)}/accept`,
  );
  if (!res) return unreachableError();
  const friend = isRecord(res.json) ? parseFriend(res.json.friend) : undefined;
  if (res.status >= 200 && res.status < 300 && friend) {
    return { ok: true, friend };
  }
  return mapError(res);
}

/** Removes a friendship (`DELETE /v1/friends/{userId}`). */
export async function unfriendUser(
  opts: FriendsApiOptions & { userId: Uuid },
): Promise<FriendsApiResult<Record<never, never>>> {
  const userId = opts.userId.trim();
  if (!userId) {
    return {
      ok: false,
      kind: "not_friends",
      message: NOT_FRIENDS_MESSAGE,
    };
  }
  const res = await send(
    opts,
    "DELETE",
    `/v1/friends/${encodeURIComponent(userId)}`,
  );
  if (!res) return unreachableError();
  if (res.status >= 200 && res.status < 300) {
    return { ok: true };
  }
  return mapError(res);
}

/**
 * Creates a server invite code for someone without an account yet (`POST /v1/server-invites`).
 * `addFriend` is whether signing up with it makes the two of you friends.
 *
 * Servers up to 0.5.3 ignore `addFriend: false` and make you friends. They
 * don't send the choice back, so the code they made is dropped here, unseen.
 */
export async function createServerInvite(
  opts: FriendsApiOptions & { addFriend: boolean },
): Promise<
  FriendsApiResult<{ code: string; expiresAt: string; url?: string }>
> {
  const res = await send(opts, "POST", "/v1/server-invites", {
    addFriend: opts.addFriend,
  });
  if (!res) return unreachableError();
  if (
    res.status >= 200 &&
    res.status < 300 &&
    isRecord(res.json) &&
    isNonEmptyString(res.json.code) &&
    isNonEmptyString(res.json.expiresAt)
  ) {
    if (!opts.addFriend && res.json.addFriend !== false)
      return {
        ok: false,
        kind: "cannot_skip_friend",
        message: CANNOT_SKIP_FRIEND_MESSAGE,
      };
    return {
      ok: true,
      code: res.json.code,
      expiresAt: res.json.expiresAt,
      // From before the /join page, a server sends no url.
      ...(isNonEmptyString(res.json.url) && { url: res.json.url }),
    };
  }
  return mapError(res);
}

interface Reply {
  status: number;
  json: unknown;
  retryAfterMs: number | null;
}

const SERVER_URL_RE = /^https?:\/\/[^/\s?#]+$/i;

function send(
  opts: FriendsApiOptions,
  method: "GET" | "POST" | "DELETE",
  path: string,
  body?: unknown,
): Promise<Reply | undefined> {
  return sendVersioned(PROTOCOL_VERSION, (version) =>
    sendAt(version, opts, method, path, body),
  );
}

async function sendAt(
  version: number,
  opts: FriendsApiOptions,
  method: "GET" | "POST" | "DELETE",
  path: string,
  body?: unknown,
): Promise<Reply | undefined> {
  if (DEMO) return undefined;
  const base = opts.session.serverUrl.trim().replace(/\/+$/, "");
  if (!SERVER_URL_RE.test(base)) return undefined;
  const fetchImpl = opts.fetch ?? (globalThis.fetch as unknown as FetchLike);
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(),
    FRIENDS_REQUEST_TIMEOUT_MS,
  );
  let res: FetchResponseLike;
  let text: string;
  try {
    res = await fetchImpl(`${base}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${opts.session.token}`,
        [PROTOCOL_HEADER]: String(version),
        ...(body !== undefined && { "Content-Type": "application/json" }),
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
      signal: controller.signal,
    });
    text = await res.text();
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
  const retryAfterMs = parseRetryAfterMs(
    res.headers.get("retry-after"),
    Date.now(),
  );
  try {
    return {
      status: res.status,
      json: text ? (JSON.parse(text) as unknown) : undefined,
      retryAfterMs,
    };
  } catch {
    return { status: res.status, json: undefined, retryAfterMs };
  }
}

function unreachableError(): {
  ok: false;
  kind: "unreachable";
  message: string;
} {
  return { ok: false, kind: "unreachable", message: UNREACHABLE_MESSAGE };
}

function mapError(res: Reply): {
  ok: false;
  kind: FriendsApiErrorKind;
  message: string;
} {
  const body = isRecord(res.json) ? res.json : undefined;
  const code = typeof body?.error === "string" ? body.error : undefined;

  if (res.status === 401 || code === "unauthorized") {
    return {
      ok: false,
      kind: "unauthorized",
      message: "This phone is signed out. Sign in again.",
    };
  }
  if (res.status === 426 || code === "protocol_too_old") {
    return {
      ok: false,
      kind: "protocol_too_old",
      message: "This server needs a newer version of lite. Update the app.",
    };
  }
  if (code === "protocol_too_new") {
    return {
      ok: false,
      kind: "protocol_too_new",
      message:
        "This server runs an older lite than the app. Ask whoever runs it to update.",
    };
  }
  if (code === "invite_not_found") {
    return {
      ok: false,
      kind: "invite_not_found",
      message: INVITE_NOT_FOUND_MESSAGE,
    };
  }
  if (code === "invite_expired" || res.status === 410) {
    return {
      ok: false,
      kind: "invite_expired",
      message: "That invite has expired or was already used.",
    };
  }
  if (code === "already_friends") {
    return {
      ok: false,
      kind: "already_friends",
      message: "You're already friends.",
    };
  }
  if (code === "friend_limit_reached") {
    return {
      ok: false,
      kind: "friend_limit_reached",
      message: "Maximum number of friends reached.",
    };
  }
  if (code === "self_invite") {
    return {
      ok: false,
      kind: "self_invite",
      message: "You can't accept your own invite.",
    };
  }
  if (code === "not_friends") {
    return {
      ok: false,
      kind: "not_friends",
      message: NOT_FRIENDS_MESSAGE,
    };
  }
  if (code === "too_many_invites") {
    return {
      ok: false,
      kind: "too_many_invites",
      message:
        "You've created too many invite codes this week. Try again later.",
    };
  }
  if (code === "rate_limited" || res.status === 429) {
    return {
      ok: false,
      kind: "rate_limited",
      message: rateLimitedMessage(res.retryAfterMs),
    };
  }
  return {
    ok: false,
    kind: "server_error",
    message: "The server had a problem. Try again, or tell whoever runs it.",
  };
}

function rateLimitedMessage(retryAfterMs: number | null): string {
  if (retryAfterMs === null || retryAfterMs <= 0) {
    return "Too many attempts. Try again later.";
  }
  const minutes = Math.max(1, Math.ceil(retryAfterMs / 60_000));
  return `Too many attempts. Try again in ${minutes} minute${minutes === 1 ? "" : "s"}.`;
}

function parseFriend(
  value: unknown,
): AcceptInviteResponse["friend"] | undefined {
  if (
    isRecord(value) &&
    isNonEmptyString(value.userId) &&
    typeof value.displayName === "string"
  ) {
    return { userId: value.userId, displayName: value.displayName };
  }
  return undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}
