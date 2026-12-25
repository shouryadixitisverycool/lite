import {
  CLIENT_IDLE_TIMEOUT_MS,
  CLIENT_RESPONSE_START_TIMEOUT_MS,
  type FetchLike,
  type FetchResponseLike,
  MIN_SERVER_PROTOCOL_VERSION,
  type OpenString,
  PROTOCOL_HEADER,
  PROTOCOL_VERSION,
  parseRetryAfterMs,
  type Uuid,
} from "@lite/core";
import { DEMO } from "../demo";
import { sendVersioned } from "./protocol";

export interface DeviceInfo {
  name: string;
  platform: "android" | "ios" | "other";
}

/** What sign-up and sign-in return, plus the server it came from. The token is shown once. */
export interface Session {
  serverUrl: string;
  user: { id: Uuid; username: string; createdAt: string };
  deviceId: Uuid;
  token: string;
}

export type SignInResult =
  { ok: true; session: Session } | { ok: false; message: string };

export interface AccountDevice {
  id: Uuid;
  name: string;
  platform: OpenString<DeviceInfo["platform"]>;
  createdAt: string;
  lastSeenAt: string;
  current: boolean;
}

/** The alerts a user can turn off, in the order Settings lists them. */
export const PUSH_CATEGORIES = [
  "friendStarted",
  "friendFinished",
  "friendPr",
  "reaction",
  "comment",
] as const;
export type PushCategory = (typeof PUSH_CATEGORIES)[number];

/** The public half of the server owner's Firebase project. */
export interface FirebaseClientConfig {
  projectId: string;
  appId: string;
  apiKey: string;
  senderId: string;
}

export interface PushSettings {
  /** False when whoever runs the server hasn't set up push. */
  enabled: boolean;
  firebase: FirebaseClientConfig | null;
  /** On or off per category. A newer server may list more than this app knows. */
  categories: Partial<Record<PushCategory, boolean>>;
}

export type AccountApiErrorKind =
  | "unauthorized"
  | "protocol_too_old"
  | "protocol_too_new"
  | "not_found"
  | "too_many_invites"
  | "rate_limited"
  | "unavailable"
  | "unreachable"
  | "server_error";

export type AccountApiResult<T = Record<never, never>> =
  | ({ ok: true } & T)
  | { ok: false; kind: AccountApiErrorKind; message: string };

export interface AuthenticatedAccountParams {
  serverUrl: string;
  token: string;
  fetch?: FetchLike;
}

interface SignInParams {
  serverUrl: string;
  username: string;
  password: string;
  device: DeviceInfo;
  fetch?: FetchLike;
}

export function signIn(params: SignInParams): Promise<SignInResult> {
  const { username, password, device } = params;
  return post(params, "/v1/login", { username, password, device });
}

/** Creates the account with a server invite code. */
export function signUp(
  params: SignInParams & { inviteCode: string },
): Promise<SignInResult> {
  const { username, password, device } = params;
  const inviteCode = params.inviteCode.trim();
  // Asked here, because the server would answer "wrong invite code" to an empty one.
  if (!inviteCode)
    return Promise.resolve({ ok: false, message: "Enter the invite code." });
  return post(params, "/v1/register", {
    inviteCode,
    username,
    password,
    device,
  });
}

/**
 * Revokes the current device session (`POST /v1/logout`).
 *
 * Note: an `unauthorized` failure means the token is already revoked or expired
 * on the server, so callers signing out should still clear the local session.
 */
export async function signOut(
  params: AuthenticatedAccountParams,
): Promise<AccountApiResult<Record<never, never>>> {
  const res = await sendAuthenticated(params, "POST", "/v1/logout");
  if (!res.ok) return res;
  if (res.reply.status >= 200 && res.reply.status < 300) {
    return { ok: true };
  }
  return mapAuthenticatedError(res.reply);
}

/** Lists all active signed-in devices for the current account (`GET /v1/devices`). */
export async function listDevices(
  params: AuthenticatedAccountParams,
): Promise<AccountApiResult<{ devices: AccountDevice[] }>> {
  const res = await sendAuthenticated(params, "GET", "/v1/devices");
  if (!res.ok) return res;
  if (res.reply.status >= 200 && res.reply.status < 300) {
    if (!isRecord(res.reply.json) || !Array.isArray(res.reply.json.devices)) {
      return {
        ok: false,
        kind: "server_error",
        message: SERVER_ERROR,
      };
    }
    const devices: AccountDevice[] = [];
    for (const raw of res.reply.json.devices) {
      if (!isAccountDevice(raw)) {
        return {
          ok: false,
          kind: "server_error",
          message: SERVER_ERROR,
        };
      }
      devices.push({
        id: raw.id,
        name: raw.name,
        platform: raw.platform,
        createdAt: raw.createdAt,
        lastSeenAt: raw.lastSeenAt,
        current: raw.current,
      });
    }
    return { ok: true, devices };
  }
  return mapAuthenticatedError(res.reply);
}

/** Revokes one device by ID (`DELETE /v1/devices/{id}`). */
export async function revokeDevice(
  params: AuthenticatedAccountParams & { deviceId: Uuid },
): Promise<AccountApiResult<Record<never, never>>> {
  const deviceId = params.deviceId.trim();
  if (!deviceId) {
    return {
      ok: false,
      kind: "not_found",
      message: DEVICE_NOT_FOUND,
    };
  }
  const res = await sendAuthenticated(
    params,
    "DELETE",
    `/v1/devices/${encodeURIComponent(deviceId)}`,
  );
  if (!res.ok) return res;
  if (res.reply.status >= 200 && res.reply.status < 300) {
    return { ok: true };
  }
  return mapAuthenticatedError(res.reply, {
    notFoundMessage: DEVICE_NOT_FOUND,
  });
}

/** Creates a server invite code for someone without an account yet (`POST /v1/server-invites`). */
export async function createServerInvite(
  params: AuthenticatedAccountParams,
): Promise<
  AccountApiResult<{ code: string; expiresAt: string; url?: string }>
> {
  const res = await sendAuthenticated(params, "POST", "/v1/server-invites");
  if (!res.ok) return res;
  if (res.reply.status >= 200 && res.reply.status < 300) {
    if (
      isRecord(res.reply.json) &&
      isNonEmptyString(res.reply.json.code) &&
      isNonEmptyString(res.reply.json.expiresAt)
    ) {
      return {
        ok: true,
        code: res.reply.json.code,
        expiresAt: res.reply.json.expiresAt,
        // From before the /join page, a server sends no url.
        ...(isNonEmptyString(res.reply.json.url) && {
          url: res.reply.json.url,
        }),
      };
    }
    return {
      ok: false,
      kind: "server_error",
      message: SERVER_ERROR,
    };
  }
  return mapAuthenticatedError(res.reply);
}

/**
 * Push setup and this user's categories (`GET /v1/push`). `not_found` means
 * the server is from before push notifications.
 */
export async function getPushSettings(
  params: AuthenticatedAccountParams,
): Promise<AccountApiResult<{ settings: PushSettings }>> {
  const res = await sendAuthenticated(params, "GET", "/v1/push");
  if (!res.ok) return res;
  if (res.reply.status >= 200 && res.reply.status < 300) {
    const { json } = res.reply;
    if (
      isRecord(json) &&
      typeof json.enabled === "boolean" &&
      isRecord(json.categories) &&
      (json.enabled ? isFirebaseConfig(json.firebase) : true)
    )
      return {
        ok: true,
        settings: {
          enabled: json.enabled,
          firebase: isFirebaseConfig(json.firebase) ? json.firebase : null,
          categories: json.categories,
        },
      };
    return { ok: false, kind: "server_error", message: SERVER_ERROR };
  }
  return mapAuthenticatedError(res.reply, { notFoundMessage: NO_PUSH });
}

/** Turns one category on or off for all the user's devices (`PATCH /v1/push/categories`). */
export async function setPushCategory(
  params: AuthenticatedAccountParams & { category: PushCategory; on: boolean },
): Promise<AccountApiResult> {
  const res = await sendAuthenticated(params, "PATCH", "/v1/push/categories", {
    [params.category]: params.on,
  });
  if (!res.ok) return res;
  if (res.reply.status >= 200 && res.reply.status < 300) return { ok: true };
  return mapAuthenticatedError(res.reply);
}

/** Tells the server where to reach this device (`PUT /v1/push/token`). */
export async function setPushToken(
  params: AuthenticatedAccountParams & { pushToken: string },
): Promise<AccountApiResult> {
  const res = await sendAuthenticated(params, "PUT", "/v1/push/token", {
    token: params.pushToken,
  });
  if (!res.ok) return res;
  if (res.reply.status >= 200 && res.reply.status < 300) return { ok: true };
  return mapAuthenticatedError(res.reply);
}

const NO_PUSH = "This server doesn't send notifications.";
const BAD_URL = "Enter the server URL, like https://lite.example.com.";
const APP_TOO_OLD =
  "This server needs a newer version of lite. Update the app.";
const SERVER_TOO_OLD =
  "This server runs an older lite than the app. Ask whoever runs it to update.";
const AUTH_UNREACHABLE =
  "Couldn't reach the server. Check your connection and try again.";
const SESSION_EXPIRED = "Your session expired. Sign in again.";
const DEVICE_NOT_FOUND = "That device wasn't found.";
const TOO_MANY_INVITES =
  "You've created too many invite codes this week. Try again later.";
const SERVER_UNAVAILABLE =
  "The server is temporarily unavailable. Try again shortly.";
const SERVER_ERROR = "Something went wrong on the server. Try again.";
const unreachable = (host: string) =>
  `Couldn't reach ${host}. Check the server URL and your connection.`;
const notLite = (host: string) => `${host} isn't a lite server. Check the URL.`;

// A regex, not `new URL`, because React Native's URL doesn't implement most getters.
const URL_RE = /^(https?):\/\/([^/\s?#]+)\/*$/i;
const AUTH_SERVER_URL_RE = /^https?:\/\/[^/\s?#]+$/i;

/** Checks the server URL and its /v1/meta, then posts the account request with the protocol header. */
async function post(
  params: { serverUrl: string; fetch?: FetchLike },
  path: string,
  body: unknown,
): Promise<SignInResult> {
  let input = params.serverUrl.trim();
  if (input && !input.includes("://")) input = `https://${input}`;
  const match = URL_RE.exec(input);
  if (!match) return { ok: false, message: BAD_URL };
  const host = match[2] as string;
  const base = input.replace(/\/+$/, "");
  const fetch = params.fetch ?? (globalThis.fetch as unknown as FetchLike);

  const meta = await request(fetch, `${base}/v1/meta`, { method: "GET" });
  if (!meta) return { ok: false, message: unreachable(host) };
  const m = meta.json as
    | { protocolVersion?: unknown; minProtocolVersion?: unknown }
    | undefined;
  if (
    meta.status !== 200 ||
    typeof m?.protocolVersion !== "number" ||
    typeof m.minProtocolVersion !== "number"
  )
    return { ok: false, message: notLite(host) };
  if (PROTOCOL_VERSION < m.minProtocolVersion)
    return { ok: false, message: APP_TOO_OLD };
  if (m.protocolVersion < MIN_SERVER_PROTOCOL_VERSION)
    return { ok: false, message: SERVER_TOO_OLD };

  const res = await sendVersioned(
    Math.min(PROTOCOL_VERSION, m.protocolVersion),
    (version) =>
      request(fetch, `${base}${path}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          [PROTOCOL_HEADER]: String(version),
        },
        body: JSON.stringify(body),
      }),
  );
  if (!res) return { ok: false, message: unreachable(host) };
  if (res.status >= 200 && res.status < 300 && isSessionPayload(res.json))
    return { ok: true, session: { serverUrl: base, ...res.json } };
  return { ok: false, message: errorMessage(res) };
}

function errorMessage(res: Reply): string {
  const body = res.json as { error?: unknown; message?: unknown } | undefined;
  switch (res.status === 401 || res.status === 426 ? res.status : body?.error) {
    case 401:
      return "Wrong username or password.";
    case 426:
      return APP_TOO_OLD;
    case "protocol_too_new":
      return SERVER_TOO_OLD;
    case "invalid_invite":
      return "That invite code is wrong, expired or already used.";
    case "username_taken":
      return "That username is taken. Try another.";
    case "invalid_request":
      // The server's validation messages read "username must be ...", written for people.
      if (typeof body?.message === "string" && body.message)
        return `${body.message[0]?.toUpperCase()}${body.message.slice(1)}.`;
      break;
    case "rate_limited": {
      if (res.retryAfterMs === null)
        return "Too many attempts. Try again later.";
      const minutes = Math.max(1, Math.ceil(res.retryAfterMs / 60_000));
      return `Too many attempts. Try again in ${minutes} minute${minutes === 1 ? "" : "s"}.`;
    }
  }
  return "Something went wrong on the server. Try again.";
}

interface Reply {
  status: number;
  json: unknown;
  retryAfterMs: number | null;
}

// Account replies are small JSON, so one timer covers the response start plus
// one idle gap. The sync transport's per-phase timers aren't needed here.
const ACCOUNT_REQUEST_TIMEOUT_MS =
  CLIENT_RESPONSE_START_TIMEOUT_MS + CLIENT_IDLE_TIMEOUT_MS;

/** One fetch with a timeout. Resolves undefined when the server can't be reached. */
async function request(
  fetch: FetchLike,
  url: string,
  init: { method: string; headers?: Record<string, string>; body?: string },
): Promise<Reply | undefined> {
  if (DEMO) return undefined;
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(),
    ACCOUNT_REQUEST_TIMEOUT_MS,
  );
  let res: FetchResponseLike;
  let text: string;
  try {
    res = await fetch(url, { ...init, signal: controller.signal });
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

async function sendAuthenticated(
  params: AuthenticatedAccountParams,
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
  path: string,
  body?: unknown,
): Promise<
  | { ok: true; reply: Reply }
  | { ok: false; kind: AccountApiErrorKind; message: string }
> {
  const token = params.token.trim();
  if (!token) {
    return {
      ok: false,
      kind: "unauthorized",
      message: SESSION_EXPIRED,
    };
  }
  const base = params.serverUrl.trim().replace(/\/+$/, "");
  if (!AUTH_SERVER_URL_RE.test(base)) {
    return {
      ok: false,
      kind: "unreachable",
      message: AUTH_UNREACHABLE,
    };
  }
  const fetchImpl = params.fetch ?? (globalThis.fetch as unknown as FetchLike);
  const reply = await sendVersioned(PROTOCOL_VERSION, (version) =>
    request(fetchImpl, `${base}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        [PROTOCOL_HEADER]: String(version),
        ...(body !== undefined && { "Content-Type": "application/json" }),
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    }),
  );
  if (!reply) {
    return {
      ok: false,
      kind: "unreachable",
      message: AUTH_UNREACHABLE,
    };
  }
  return { ok: true, reply };
}

function mapAuthenticatedError(
  res: Reply,
  options: { notFoundMessage?: string } = {},
): {
  ok: false;
  kind: AccountApiErrorKind;
  message: string;
} {
  const body = isRecord(res.json) ? res.json : undefined;
  const code = typeof body?.error === "string" ? body.error : undefined;

  if (res.status === 401 || code === "unauthorized") {
    return {
      ok: false,
      kind: "unauthorized",
      message: SESSION_EXPIRED,
    };
  }
  if (res.status === 426 || code === "protocol_too_old") {
    return {
      ok: false,
      kind: "protocol_too_old",
      message: APP_TOO_OLD,
    };
  }
  if (code === "protocol_too_new") {
    return {
      ok: false,
      kind: "protocol_too_new",
      message: SERVER_TOO_OLD,
    };
  }
  if (options.notFoundMessage && (res.status === 404 || code === "not_found")) {
    return {
      ok: false,
      kind: "not_found",
      message: options.notFoundMessage,
    };
  }
  if (code === "too_many_invites") {
    return {
      ok: false,
      kind: "too_many_invites",
      message: TOO_MANY_INVITES,
    };
  }
  if (res.status === 429 || code === "rate_limited") {
    return {
      ok: false,
      kind: "rate_limited",
      message: rateLimitedMessage(res.retryAfterMs),
    };
  }
  if (res.status === 503 || code === "unavailable") {
    return {
      ok: false,
      kind: "unavailable",
      message: SERVER_UNAVAILABLE,
    };
  }
  return {
    ok: false,
    kind: "server_error",
    message: SERVER_ERROR,
  };
}

function rateLimitedMessage(retryAfterMs: number | null): string {
  if (retryAfterMs === null || retryAfterMs <= 0) {
    return "Too many attempts. Try again later.";
  }
  const minutes = Math.max(1, Math.ceil(retryAfterMs / 60_000));
  return `Too many attempts. Try again in ${minutes} minute${minutes === 1 ? "" : "s"}.`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function isFirebaseConfig(value: unknown): value is FirebaseClientConfig {
  return (
    isRecord(value) &&
    isNonEmptyString(value.projectId) &&
    isNonEmptyString(value.appId) &&
    isNonEmptyString(value.apiKey) &&
    isNonEmptyString(value.senderId)
  );
}

function isAccountDevice(value: unknown): value is AccountDevice {
  return (
    isRecord(value) &&
    isNonEmptyString(value.id) &&
    typeof value.name === "string" &&
    typeof value.platform === "string" &&
    isNonEmptyString(value.createdAt) &&
    isNonEmptyString(value.lastSeenAt) &&
    typeof value.current === "boolean"
  );
}

function isSessionPayload(value: unknown): value is Omit<Session, "serverUrl"> {
  return (
    isRecord(value) &&
    isNonEmptyString(value.token) &&
    isNonEmptyString(value.deviceId) &&
    isRecord(value.user) &&
    isNonEmptyString(value.user.id) &&
    isNonEmptyString(value.user.username) &&
    isNonEmptyString(value.user.createdAt)
  );
}
