export type ParsedFriendInvite =
  | { ok: true; token: string; serverOrigin: string | null }
  | {
      ok: false;
      reason: "different_server";
      inviteServer: string;
      message: string;
    }
  | { ok: false; reason: "invalid"; message: string };

// Regexes instead of `new URL`, because React Native's URL lacks most getters.
const ORIGIN_RE =
  /^(https?):\/\/(\[[0-9a-fA-F:.]+\]|[^/\s?#:@[\]]+)(?::(\d+))?\/*$/i;
const TOKEN_RE = /^[A-Za-z0-9_-]{16,128}$/;
const DEEP_LINK_RE = /^lite:\/\/invite\/?\?([^#]*)(?:#.*)?$/i;
const WEB_INVITE_RE =
  /^([hH][tT][tT][pP][sS]?:\/\/[^/\s?#]+)\/i\/([^/\s?#]+)\/?(?:[?#].*)?$/;

// A server sign-up code: 20 Crockford base32 characters, shown in groups of
// five (server/internal/accounts/secrets.go). Friend tokens are 43 base64url
// characters, so a code-shaped paste is never a friend token.
const SIGNUP_CODE_RE = /^[0-9a-z]{5}(?:[- ]?[0-9a-z]{5}){3}$/i;

const SIGNUP_CODE_MESSAGE =
  "That's a sign-up code. It's for creating an account, not for adding a friend. Ask for an invite link.";
const EMPTY_INPUT_MESSAGE = "Paste an invite link or code.";
const INVALID_INPUT_MESSAGE =
  "That doesn't look like a valid invite link or code.";

/**
 * Normalizes an `http(s)://host[:port]` origin: lowercased scheme and host,
 * trailing slashes stripped, and default `:80` / `:443` ports removed.
 */
export function normalizeServerOrigin(url: string): string | null {
  const match = ORIGIN_RE.exec(url.trim());
  if (!match) return null;
  const scheme = (match[1] as string).toLowerCase();
  const host = (match[2] as string).toLowerCase();
  const rawPort = match[3];
  if (rawPort === undefined) {
    return `${scheme}://${host}`;
  }
  const port = Number.parseInt(rawPort, 10);
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) return null;
  const isDefaultPort =
    (scheme === "http" && port === 80) || (scheme === "https" && port === 443);
  return isDefaultPort ? `${scheme}://${host}` : `${scheme}://${host}:${port}`;
}

/**
 * Parses a pasted or opened friend invite:
 * - `lite://invite?server=<encodedOrigin>&token=<token>`
 * - `https://<host>/i/<token>` (or `http://...`)
 * - A bare base64url invite token
 */
export function parseFriendInviteInput(
  raw: string,
  currentServerUrl: string,
): ParsedFriendInvite {
  const input = raw.trim();
  if (!input) {
    return { ok: false, reason: "invalid", message: EMPTY_INPUT_MESSAGE };
  }

  const deepMatch = DEEP_LINK_RE.exec(input);
  if (deepMatch) {
    return parseDeepLink(deepMatch[1] as string, currentServerUrl);
  }

  const webMatch = WEB_INVITE_RE.exec(input);
  if (webMatch) {
    const inviteOrigin = normalizeServerOrigin(webMatch[1] as string);
    const token = safeDecode(webMatch[2] as string, false);
    if (!inviteOrigin || token === null || !TOKEN_RE.test(token)) {
      return { ok: false, reason: "invalid", message: INVALID_INPUT_MESSAGE };
    }
    return checkOriginMatch(token, inviteOrigin, currentServerUrl);
  }

  if (SIGNUP_CODE_RE.test(input)) {
    return { ok: false, reason: "invalid", message: SIGNUP_CODE_MESSAGE };
  }

  if (TOKEN_RE.test(input)) {
    return { ok: true, token: input, serverOrigin: null };
  }

  return { ok: false, reason: "invalid", message: INVALID_INPUT_MESSAGE };
}

function parseDeepLink(
  query: string,
  currentServerUrl: string,
): ParsedFriendInvite {
  let token: string | null = null;
  let serverRaw: string | null = null;
  let sawServer = false;

  for (const part of query.split("&")) {
    if (!part) continue;
    const eq = part.indexOf("=");
    const rawKey = eq === -1 ? part : part.slice(0, eq);
    const rawVal = eq === -1 ? "" : part.slice(eq + 1);
    const key = safeDecode(rawKey, true);
    if (key === null) {
      return { ok: false, reason: "invalid", message: INVALID_INPUT_MESSAGE };
    }
    if (key === "token") {
      const decoded = safeDecode(rawVal, true);
      if (decoded === null) {
        return { ok: false, reason: "invalid", message: INVALID_INPUT_MESSAGE };
      }
      token = decoded;
    } else if (key === "server") {
      sawServer = true;
      const decoded = safeDecode(rawVal, true);
      if (decoded === null) {
        return { ok: false, reason: "invalid", message: INVALID_INPUT_MESSAGE };
      }
      serverRaw = decoded;
    }
  }

  if (token === null || !TOKEN_RE.test(token)) {
    return { ok: false, reason: "invalid", message: INVALID_INPUT_MESSAGE };
  }

  if (!sawServer) {
    return { ok: true, token, serverOrigin: null };
  }

  const inviteOrigin =
    serverRaw !== null ? normalizeServerOrigin(serverRaw) : null;
  if (!inviteOrigin) {
    return { ok: false, reason: "invalid", message: INVALID_INPUT_MESSAGE };
  }

  return checkOriginMatch(token, inviteOrigin, currentServerUrl);
}

function checkOriginMatch(
  token: string,
  inviteOrigin: string,
  currentServerUrl: string,
): ParsedFriendInvite {
  const currentOrigin = normalizeServerOrigin(currentServerUrl);
  if (inviteOrigin !== currentOrigin) {
    return {
      ok: false,
      reason: "different_server",
      inviteServer: inviteOrigin,
      message: `This invite is for ${inviteOrigin}, not your current server.`,
    };
  }
  return { ok: true, token, serverOrigin: inviteOrigin };
}

function safeDecode(value: string, queryComponent: boolean): string | null {
  try {
    return decodeURIComponent(
      queryComponent ? value.replace(/\+/g, " ") : value,
    );
  } catch {
    return null;
  }
}

/**
 * Parses the `/invite` route's search params, which Expo Router fills from a
 * `lite://invite?server=...&token=...` link. The values arrive decoded, so they
 * are encoded again and checked the same way as a pasted link.
 */
export function parseInviteParams(
  params: { server?: string | string[]; token?: string | string[] },
  currentServerUrl: string,
): ParsedFriendInvite {
  const first = (v: string | string[] | undefined) =>
    Array.isArray(v) ? v[0] : v;
  const server = first(params.server);
  const token = first(params.token);
  const query = [
    server !== undefined && `server=${encodeURIComponent(server)}`,
    token !== undefined && `token=${encodeURIComponent(token)}`,
  ]
    .filter(Boolean)
    .join("&");
  return parseFriendInviteInput(`lite://invite?${query}`, currentServerUrl);
}
