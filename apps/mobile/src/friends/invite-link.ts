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

const SIGNUP_INVITE_MESSAGE =
  "That's a sign-up invite. It's for creating an account, not for adding a friend. Ask for a friend invite link.";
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

  if (
    SIGNUP_CODE_RE.test(input) ||
    parseSignupInvite(input).kind === "invite"
  ) {
    return { ok: false, reason: "invalid", message: SIGNUP_INVITE_MESSAGE };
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

export type ParsedSignupInvite =
  /** A server and a code. `code` is in the server's own format. */
  | { kind: "invite"; serverOrigin: string; code: string }
  /** Something else, like a code on its own. The server is still missing. */
  | { kind: "code" }
  /** A link that can't make an account. */
  | { kind: "wrong"; message: string };

const FRIEND_INVITE_MESSAGE =
  "That's a friend invite. You need an account first. Ask for a sign-up invite.";
const BROKEN_SIGNUP_MESSAGE =
  "That sign-up invite doesn't look right. Copy the whole link again, or ask for a new one.";

const JOIN_DEEP_LINK_RE = /^lite:\/\/join\/?(?:\?([^#]*))?(?:#.*)?$/i;
const JOIN_WEB_RE =
  /^(https?:\/\/[^/\s?#]+)\/join(?:\/([^/\s?#]*))?\/?(?:[?#].*)?$/i;
const FRIEND_DEEP_LINK_RE = /(?:^|\s)lite:\/\/invite(?:[/?#\s]|$)/i;
const URL_IN_TEXT_RE = /https?:\/\/[^\s<>"“”‘’`]+/gi;
// Browsers copy an address without its scheme. A bare IP address is a home
// server, and those are on plain HTTP.
const BARE_LINK_RE =
  /((?:^|[\s([*"'“‘<`])_*)((?:\d+(?:\.\d+){3}(?=[:/]))?)(?=[a-z0-9._-]*(?::\d+)?\/(?:join\/[0-9a-z]{5}(?:-?[0-9a-z]{5}){3}|i\/[a-z0-9_-]{43})(?![a-z0-9-]))/gi;
// Only with dashes, because four ordinary words can look like a spaced code.
const CODE_IN_TEXT_RE = /\b[0-9a-z]{5}(?:-[0-9a-z]{5}){3}\b/gi;
const FRIEND_TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
// The app shows this host before it sends a password there. A backslash, a
// text-direction mark or a lookalike letter could make it read as another one.
const PLAIN_HOST_RE = /^https?:\/\/(?:[a-z0-9._-]+|\[[0-9a-f:.]+\])(?::\d+)?$/;

/** A code on its own, in the server's own format. Null if it isn't one. */
export function signupCode(text: string): string | null {
  if (!SIGNUP_CODE_RE.test(text.trim())) return null;
  const groups = text.toUpperCase().match(/[0-9A-Z]/g) ?? [];
  return groups.join("").replace(/(.{5})(?=.)/g, "$1-");
}

function signupInvite(
  server: string | null,
  codeText: string | null,
): ParsedSignupInvite {
  const code = codeText === null ? null : signupCode(codeText);
  const serverOrigin = server === null ? null : normalizeServerOrigin(server);
  if (
    serverOrigin === null ||
    !PLAIN_HOST_RE.test(serverOrigin) ||
    code === null
  )
    return { kind: "wrong", message: BROKEN_SIGNUP_MESSAGE };
  return { kind: "invite", serverOrigin, code };
}

/**
 * Reads what someone puts in the sign-up invite field, or a link they opened:
 * - `https://<host>/join/<code>`
 * - `lite://join?server=<encodedOrigin>&code=<code>`
 * - a message with that link in it, or with one server URL and one code, which
 *   is what apps on a server without a /join page share
 */
export function parseSignupInvite(raw: string): ParsedSignupInvite {
  const input = raw.trim();
  const deep = JOIN_DEEP_LINK_RE.exec(input);
  if (deep) {
    const params = new Map<string, string | null>();
    for (const part of (deep[1] ?? "").split("&")) {
      const [key = "", ...value] = part.split("=");
      if (params.has(key))
        return { kind: "wrong", message: BROKEN_SIGNUP_MESSAGE };
      params.set(key, safeDecode(value.join("="), true));
    }
    return signupInvite(
      params.get("server") ?? null,
      params.get("code") ?? null,
    );
  }

  if (/^lite:\/\/join(?:[/?#]|$)/i.test(input))
    return { kind: "wrong", message: BROKEN_SIGNUP_MESSAGE };

  // Some apps copy a link as Markdown, [link](link).
  const text = input
    .replaceAll("](", " ")
    .replace(
      BARE_LINK_RE,
      (_, before: string, ip: string) =>
        `${before}${ip ? "http" : "https"}://${ip}`,
    );
  // A link at the end of a sentence brings the full stop along.
  const urls = (text.match(URL_IN_TEXT_RE) ?? []).map((u) =>
    u.replace(/[.,;:!?)\]}'*_]+$/, ""),
  );
  const joins = urls.flatMap((u) => {
    const m = JOIN_WEB_RE.exec(u);
    return m
      ? [signupInvite(m[1] as string, safeDecode(m[2] ?? "", false))]
      : [];
  });
  const [first] = joins;
  if (first) {
    const same = joins.every(
      (j) => JSON.stringify(j) === JSON.stringify(first),
    );
    return same ? first : { kind: "wrong", message: BROKEN_SIGNUP_MESSAGE };
  }

  if (
    FRIEND_DEEP_LINK_RE.test(input) ||
    FRIEND_TOKEN_RE.test(input) ||
    urls.some((u) => WEB_INVITE_RE.test(u))
  )
    return { kind: "wrong", message: FRIEND_INVITE_MESSAGE };

  if (urls.length === 0) return { kind: "code" };
  const servers = new Set(urls.map((u) => normalizeServerOrigin(u) ?? u));
  const codes = new Set(
    (input.match(CODE_IN_TEXT_RE) ?? []).map((c) => c.toUpperCase()),
  );
  const [server] = servers;
  const [code] = codes;
  return servers.size === 1 && codes.size === 1
    ? signupInvite(server ?? null, code ?? null)
    : { kind: "wrong", message: BROKEN_SIGNUP_MESSAGE };
}

/** The server as people read it. Plain HTTP keeps its scheme, so it shows. */
export const serverLabel = (origin: string) =>
  origin.replace(/^https:\/\//, "");

/**
 * What to share for a new sign-up code. `url` is the server's own /join link.
 * A server from before that page (0.3.0) sends none, and a link would only
 * open a 404 there, so the text names the server and the code. Both forms can
 * be pasted whole into the invite field. `addFriend` is whether signing up with
 * this code makes the two of you friends.
 */
export function signupInviteMessage({
  serverUrl,
  code,
  url,
  addFriend = true,
}: {
  serverUrl: string;
  code: string;
  url?: string | undefined;
  addFriend?: boolean;
}): string {
  const friends = addFriend ? " and we'll be friends" : "";
  const link = url === undefined ? null : parseSignupInvite(url);
  if (link?.kind !== "invite")
    return `Join me on lite. Sign up on ${serverUrl} with the invite code ${code}${friends}.`;
  const own = normalizeServerOrigin(serverUrl);
  // Behind a proxy that doesn't say it's HTTPS, the server thinks it's on HTTP.
  const origin =
    own?.startsWith("https:") && link.serverOrigin.startsWith("http:")
      ? own
      : link.serverOrigin;
  return `Join me on lite${friends}: ${origin}/join/${link.code}`;
}
