import {
  CLIENT_IDLE_TIMEOUT_MS,
  CLIENT_RESPONSE_START_TIMEOUT_MS,
  type FetchLike,
  type FetchResponseLike,
  PROTOCOL_HEADER,
  PROTOCOL_VERSION,
  parseRetryAfterMs,
  type Uuid,
} from "@lite/core";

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
  // The server has no sign-up without a code, so a blank one would only come back as "wrong".
  if (!inviteCode)
    return Promise.resolve({
      ok: false,
      message: "Enter the invite code from whoever runs the server.",
    });
  return post(params, "/v1/register", {
    inviteCode,
    username,
    password,
    device,
  });
}

const BAD_URL = "Enter the server URL, like https://lite.example.com.";
const APP_TOO_OLD =
  "This server needs a newer version of lite. Update the app.";
const SERVER_TOO_OLD =
  "This server runs an older lite than the app. Ask whoever runs it to update.";
const unreachable = (host: string) =>
  `Couldn't reach ${host}. Check the server URL and your connection.`;
const notLite = (host: string) => `${host} isn't a lite server. Check the URL.`;

// A regex, not `new URL`, because React Native's URL doesn't implement most getters.
const URL_RE = /^(https?):\/\/([^/\s?#]+)\/*$/i;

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
  if (PROTOCOL_VERSION > m.protocolVersion)
    return { ok: false, message: SERVER_TOO_OLD };

  const res = await request(fetch, `${base}${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      [PROTOCOL_HEADER]: String(PROTOCOL_VERSION),
    },
    body: JSON.stringify(body),
  });
  if (!res) return { ok: false, message: unreachable(host) };
  const session = res.json as Omit<Session, "serverUrl"> | undefined;
  if (
    res.status >= 200 &&
    res.status < 300 &&
    typeof session?.token === "string"
  )
    return { ok: true, session: { serverUrl: base, ...session } };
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
      json: JSON.parse(text) as unknown,
      retryAfterMs,
    };
  } catch {
    return { status: res.status, json: undefined, retryAfterMs };
  }
}
