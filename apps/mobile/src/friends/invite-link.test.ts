import { describe, expect, it } from "vitest";
import {
  normalizeServerOrigin,
  parseFriendInviteInput,
  parseInviteParams,
  parseSignupInvite,
  serverLabel,
  signupInviteMessage,
} from "./invite-link";

const TOKEN = "k3Jd9aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789_-";
const CURRENT_SERVER = "https://lite.example.com";

describe("normalizeServerOrigin", () => {
  it("lowercases scheme and host and strips trailing slashes", () => {
    expect(normalizeServerOrigin("  HTTPS://Lite.Example.COM///  ")).toBe(
      "https://lite.example.com",
    );
    expect(normalizeServerOrigin("HTTP://LocalHost/")).toBe("http://localhost");
  });

  it("strips default ports (:80 for http, :443 for https) and keeps non-default ports", () => {
    expect(normalizeServerOrigin("http://lite.example.com:80/")).toBe(
      "http://lite.example.com",
    );
    expect(normalizeServerOrigin("https://lite.example.com:443")).toBe(
      "https://lite.example.com",
    );
    expect(normalizeServerOrigin("http://lite.example.com:443")).toBe(
      "http://lite.example.com:443",
    );
    expect(normalizeServerOrigin("https://lite.example.com:80")).toBe(
      "https://lite.example.com:80",
    );
    expect(normalizeServerOrigin("http://127.0.0.1:18080/")).toBe(
      "http://127.0.0.1:18080",
    );
  });

  it("handles IPv6 literal hosts with default and custom ports", () => {
    expect(normalizeServerOrigin("http://[::1]:80/")).toBe("http://[::1]");
    expect(normalizeServerOrigin("https://[2001:DB8::1]:443")).toBe(
      "https://[2001:db8::1]",
    );
    expect(normalizeServerOrigin("https://[2001:DB8::1]:8443/")).toBe(
      "https://[2001:db8::1]:8443",
    );
  });

  it.each([
    "",
    "   ",
    "lite.example.com",
    "ftp://lite.example.com",
    "https://lite.example.com/path",
    "https://lite.example.com?a=1",
    "https://lite.example.com#hash",
    "https://user:pass@lite.example.com",
    "https://lite.example.com:0",
    "https://lite.example.com:65536",
    "https://lite.example.com:abc",
    "https://",
    "http://[]",
    "http://[::1",
  ])("returns null for invalid origin %j", (input) => {
    expect(normalizeServerOrigin(input)).toBeNull();
  });
});

describe("parseFriendInviteInput", () => {
  describe("deep links (lite://invite?...)", () => {
    it("parses server and token in either query parameter order", () => {
      const encoded = encodeURIComponent("https://lite.example.com");
      expect(
        parseFriendInviteInput(
          `lite://invite?server=${encoded}&token=${TOKEN}`,
          CURRENT_SERVER,
        ),
      ).toEqual({
        ok: true,
        token: TOKEN,
        serverOrigin: "https://lite.example.com",
      });

      expect(
        parseFriendInviteInput(
          `  lite://invite?token=${TOKEN}&server=${encoded}&extra=1#frag  `,
          CURRENT_SERVER,
        ),
      ).toEqual({
        ok: true,
        token: TOKEN,
        serverOrigin: "https://lite.example.com",
      });
    });

    it("normalizes origins before comparing (case, trailing slash, default port)", () => {
      const encoded = encodeURIComponent("HTTPS://Lite.Example.COM:443/");
      expect(
        parseFriendInviteInput(
          `LITE://INVITE/?server=${encoded}&token=${TOKEN}`,
          "https://lite.example.com/",
        ),
      ).toEqual({
        ok: true,
        token: TOKEN,
        serverOrigin: "https://lite.example.com",
      });
    });

    it("allows deep links without a server query parameter", () => {
      expect(
        parseFriendInviteInput(`lite://invite?token=${TOKEN}`, CURRENT_SERVER),
      ).toEqual({
        ok: true,
        token: TOKEN,
        serverOrigin: null,
      });
    });

    it("reports different_server when the deep link server differs", () => {
      const other = encodeURIComponent("https://other.example.com:443/");
      expect(
        parseFriendInviteInput(
          `lite://invite?server=${other}&token=${TOKEN}`,
          CURRENT_SERVER,
        ),
      ).toEqual({
        ok: false,
        reason: "different_server",
        inviteServer: "https://other.example.com",
        message:
          "This invite is for https://other.example.com, not your current server.",
      });
    });

    it.each([
      `lite://invite?server=%E0%A4%A&token=${TOKEN}`,
      "lite://invite?token=%ZZaaaaaaaaaaaaaaaa",
      `lite://invite?%ZZ=1&token=${TOKEN}`,
      `lite://invite?server=&token=${TOKEN}`,
      `lite://invite?server=not-a-url&token=${TOKEN}`,
      "lite://invite?server=https%3A%2F%2Flite.example.com&token=short",
      "lite://invite?server=https%3A%2F%2Flite.example.com",
      "lite://invite",
    ])("returns invalid without throwing for malformed deep link %j", (raw) => {
      const result = parseFriendInviteInput(raw, CURRENT_SERVER);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.reason).toBe("invalid");
    });
  });

  describe("web redirect URLs (https://<host>/i/<token>)", () => {
    it("parses https and http invite URLs with optional trailing slash, query, or hash", () => {
      expect(
        parseFriendInviteInput(
          `https://lite.example.com/i/${TOKEN}`,
          CURRENT_SERVER,
        ),
      ).toEqual({
        ok: true,
        token: TOKEN,
        serverOrigin: "https://lite.example.com",
      });

      expect(
        parseFriendInviteInput(
          `HTTPS://Lite.Example.COM:443/i/${TOKEN}/?utm=share#top`,
          "https://lite.example.com/",
        ),
      ).toEqual({
        ok: true,
        token: TOKEN,
        serverOrigin: "https://lite.example.com",
      });

      expect(
        parseFriendInviteInput(
          `http://127.0.0.1:18080/i/${TOKEN}`,
          "http://127.0.0.1:18080/",
        ),
      ).toEqual({
        ok: true,
        token: TOKEN,
        serverOrigin: "http://127.0.0.1:18080",
      });
    });

    it("reports different_server for a different host, scheme, or port", () => {
      expect(
        parseFriendInviteInput(
          `https://other.example.com/i/${TOKEN}`,
          CURRENT_SERVER,
        ),
      ).toEqual({
        ok: false,
        reason: "different_server",
        inviteServer: "https://other.example.com",
        message:
          "This invite is for https://other.example.com, not your current server.",
      });

      expect(
        parseFriendInviteInput(
          `http://lite.example.com/i/${TOKEN}`,
          CURRENT_SERVER,
        ),
      ).toMatchObject({
        ok: false,
        reason: "different_server",
        inviteServer: "http://lite.example.com",
      });

      expect(
        parseFriendInviteInput(
          `https://lite.example.com:8443/i/${TOKEN}`,
          CURRENT_SERVER,
        ),
      ).toMatchObject({
        ok: false,
        reason: "different_server",
        inviteServer: "https://lite.example.com:8443",
      });
    });

    it.each([
      `https://lite.example.com/i/${TOKEN}/extra`,
      `https://lite.example.com/invites/${TOKEN}`,
      "https://lite.example.com/i/",
      "https://lite.example.com/i/too-short",
      "https://lite.example.com/i/%ZZaaaaaaaaaaaaaaaa",
      `https://user@lite.example.com/i/${TOKEN}`,
    ])("returns invalid for malformed web invite URL %j", (raw) => {
      const result = parseFriendInviteInput(raw, CURRENT_SERVER);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.reason).toBe("invalid");
    });
  });

  describe("bare tokens", () => {
    it("accepts valid trimmed base64url tokens (16..128 chars)", () => {
      expect(parseFriendInviteInput(`  ${TOKEN}  `, CURRENT_SERVER)).toEqual({
        ok: true,
        token: TOKEN,
        serverOrigin: null,
      });

      const minToken = "a".repeat(16);
      expect(parseFriendInviteInput(minToken, CURRENT_SERVER)).toEqual({
        ok: true,
        token: minToken,
        serverOrigin: null,
      });

      const maxToken = "A".repeat(128);
      expect(parseFriendInviteInput(maxToken, CURRENT_SERVER)).toEqual({
        ok: true,
        token: maxToken,
        serverOrigin: null,
      });
    });

    it.each([
      "",
      "   ",
      "a".repeat(15),
      "a".repeat(129),
      "contains spaces in token",
      "has+plus+and/slash==",
      "invalid!character_token",
    ])("returns invalid for %j", (raw) => {
      const result = parseFriendInviteInput(raw, CURRENT_SERVER);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.reason).toBe("invalid");
    });
  });
});

describe("parseInviteParams", () => {
  const server = "https://lite.example.com";
  const token = "abcdefghijklmnop_-12";
  it("accepts decoded params for the current server", () => {
    expect(parseInviteParams({ server, token }, `${server}/`)).toEqual({
      ok: true,
      token,
      serverOrigin: server,
    });
  });
  it("takes the first value of repeated params", () => {
    expect(
      parseInviteParams({ server: [server, "x"], token: [token] }, server),
    ).toMatchObject({ ok: true, token });
  });
  it("accepts a token without a server", () => {
    expect(parseInviteParams({ token }, server)).toEqual({
      ok: true,
      token,
      serverOrigin: null,
    });
  });
  it("flags another server", () => {
    expect(
      parseInviteParams({ server: "https://other.example", token }, server),
    ).toMatchObject({ ok: false, reason: "different_server" });
  });
  it("rejects a missing or malformed token", () => {
    expect(parseInviteParams({ server }, server)).toMatchObject({
      ok: false,
      reason: "invalid",
    });
    expect(parseInviteParams({ server, token: "short" }, server)).toMatchObject(
      { ok: false, reason: "invalid" },
    );
  });
});

describe("sign-up codes pasted as friend invites", () => {
  it("explains that a sign-up code isn't a friend invite", () => {
    for (const code of [
      "7KQ2M-XW9PD-0F3RT-HB8NC",
      "7kq2m xw9pd 0f3rt hb8nc",
      "7KQ2MXW9PD0F3RTHB8NC",
    ]) {
      expect(parseFriendInviteInput(code, CURRENT_SERVER)).toMatchObject({
        ok: false,
        reason: "invalid",
        message: expect.stringContaining("sign-up invite"),
      });
    }
  });
  it("still accepts a real friend token", () => {
    expect(parseFriendInviteInput(TOKEN, CURRENT_SERVER)).toMatchObject({
      ok: true,
      token: TOKEN,
    });
  });
});

const CODE = "7KQ2M-XW9PD-0F3RT-HB8NC";
const SERVER = "https://lite.example.com";
const INVITE = { kind: "invite", serverOrigin: SERVER, code: CODE };

describe("parseSignupInvite", () => {
  it.each([
    `${SERVER}/join/${CODE}`,
    `  HTTPS://Lite.Example.com:443/join/${CODE.toLowerCase()}/?a=1#b `,
    `${SERVER}/join/${CODE.replaceAll("-", "")}`,
    `lite://join?server=${encodeURIComponent(SERVER)}&code=${CODE}`,
    `lite://join/?code=${CODE}&server=${encodeURIComponent(SERVER)}#x`,
    // What the app shares now, and what 1.1.0 shares from its two screens.
    `Join me on lite and we'll be friends: ${SERVER}/join/${CODE}`,
    `Join me on lite. Sign up on ${SERVER} with the invite code ${CODE} and we'll be friends.`,
    // The same two for an invite that doesn't add a friend.
    `Join me on lite: ${SERVER}/join/${CODE}`,
    `Join me on lite. Sign up on ${SERVER} with the invite code ${CODE}.`,
    `Join me on lite. Open the app, choose "Create account", and enter the server ${SERVER} with the invite code ${CODE}.`,
    // Sentences, chat formatting, line breaks and the CLI's output.
    `Here you go (${SERVER}/join/${CODE}).`,
    `*${SERVER}/join/${CODE}*`,
    `${CODE}\n${SERVER}/join/${CODE}\nvalid until 2026-12-31T12:00:00Z, single use`,
    `${SERVER}/join/${CODE} ${SERVER}/join/${CODE}`,
  ])("reads the server and the code from %j", (raw) => {
    expect(parseSignupInvite(raw)).toEqual(INVITE);
  });

  it("keeps a port and plain HTTP, and shows them", () => {
    const r = parseSignupInvite(`http://192.168.1.20:8080/join/${CODE}`);
    expect(r).toMatchObject({ serverOrigin: "http://192.168.1.20:8080" });
    expect(serverLabel("http://192.168.1.20:8080")).toBe(
      "http://192.168.1.20:8080",
    );
    expect(serverLabel("https://lite.example.com:8443")).toBe(
      "lite.example.com:8443",
    );
  });

  it.each(["", CODE, CODE.toLowerCase(), "7KQ2M XW9PD 0F3RT HB8NC", "hello"])(
    "leaves %j as a code that still needs a server",
    (raw) => {
      expect(parseSignupInvite(raw)).toEqual({ kind: "code" });
    },
  );

  it.each([
    `${SERVER}/i/${TOKEN}`,
    `Add me as a friend on lite: ${SERVER}/i/${TOKEN}`,
    `lite://invite?server=${encodeURIComponent(SERVER)}&token=${TOKEN}`,
    TOKEN,
  ])("says that %j is a friend invite", (raw) => {
    const r = parseSignupInvite(raw);
    expect(r).toMatchObject({
      kind: "wrong",
      message: expect.stringContaining("friend invite"),
    });
  });

  it.each([
    SERVER,
    `${SERVER}/join`,
    `${SERVER}/join/`,
    `${SERVER}/join/7KQ2M-XW9PD`,
    `${SERVER}/join/%ZZ`,
    `lite://join`,
    `lite://join?code=${CODE}`,
    `lite://join?server=${encodeURIComponent(SERVER)}`,
    `lite://join?server=%ZZ&code=${CODE}`,
    // Which server or code is meant isn't clear.
    `${SERVER}/join/${CODE} https://other.example.com/join/${CODE}`,
    `Sign up on ${SERVER} or https://other.example.com with ${CODE}`,
    `${SERVER} ${CODE} AAAAA-BBBBB-CCCCC-DDDDD`,
  ])("refuses %j", (raw) => {
    expect(parseSignupInvite(raw).kind).toBe("wrong");
  });

  it.each([
    "https://lite.example.com@evil.example",
    "https://evil.example\\.lite.example.com",
    "https://lite.example.com\u202e.evil.example",
    "https://lite.ex\u0430mple.com",
    "https://evil.example%2f.lite.example.com",
    "https://evil.example/lite.example.com",
    "javascript:alert(1)",
  ])("refuses a server that could read as another one: %j", (server) => {
    expect(
      parseSignupInvite(
        `lite://join?server=${encodeURIComponent(server)}&code=${CODE}`,
      ).kind,
    ).toBe("wrong");
    expect(parseSignupInvite(`${server}/join/${CODE}`).kind).not.toBe("invite");
  });
});

describe("parseSignupInvite with links as other apps copy them", () => {
  const url = "https://lite.example.com/join/7KQ2M-XW9PD-0F3RT-HB8NC";
  it.each([
    url.replace("https://", ""),
    `Join me: ${url.replace("https://", "")}`,
    `[${url}](${url})`,
    `Join me: “${url}”`,
    `\`${url}\``,
    `\`${url.replace("https://", "")}\``,
    `(${url.replace("https://", "")})`,
    `**${url.replace("https://", "")}**`,
    `[${url.replace("https://", "")}]`,
    `_${url.replace("https://", "")}_`,
    `Join me: __${url.replace("https://", "")}__`,
    `“${url.replace("https://", "")}”`,
  ])("reads %s", (text) => {
    expect(parseSignupInvite(text)).toEqual({
      kind: "invite",
      serverOrigin: "https://lite.example.com",
      code: "7KQ2M-XW9PD-0F3RT-HB8NC",
    });
  });

  it.each([
    ["http://home_server:8080", "http://home_server:8080"],
    ["https://my_server.example.com", "https://my_server.example.com"],
    ["my_server.example.com", "https://my_server.example.com"],
  ])("keeps an underscore in the host: %s", (server, serverOrigin) => {
    expect(
      parseSignupInvite(`${server}/join/7KQ2M-XW9PD-0F3RT-HB8NC`),
    ).toMatchObject({ kind: "invite", serverOrigin });
  });

  it("reads a bare IP address as plain HTTP", () => {
    expect(
      parseSignupInvite("192.168.1.20:8080/join/7KQ2M-XW9PD-0F3RT-HB8NC"),
    ).toMatchObject({ serverOrigin: "http://192.168.1.20:8080" });
  });

  it.each([
    [`lite.example.com/i/${"a".repeat(43)}`, /friend invite/],
    ["lite://join/7KQ2M-XW9PD-0F3RT-HB8NC", /doesn't look right/],
  ])("refuses %s", (text, message) => {
    expect(parseSignupInvite(text)).toEqual({
      kind: "wrong",
      message: expect.stringMatching(message),
    });
  });

  it("refuses a link that names two servers", () => {
    expect(
      parseSignupInvite(
        "lite://join?server=https://lite.example.com&code=7KQ2M-XW9PD-0F3RT-HB8NC&server=https://other.example",
      ).kind,
    ).toBe("wrong");
  });
});

describe("signupInviteMessage", () => {
  const share = (serverUrl: string, url?: string) =>
    signupInviteMessage({ serverUrl, code: CODE, url });

  it("shares the server's link", () => {
    expect(share("http://10.0.0.5:8080", `${SERVER}/join/${CODE}`)).toBe(
      `Join me on lite and we'll be friends: ${SERVER}/join/${CODE}`,
    );
  });

  it.each([
    [`${SERVER}/join/${CODE}`, `Join me on lite: ${SERVER}/join/${CODE}`],
    [
      undefined,
      `Join me on lite. Sign up on ${SERVER} with the invite code ${CODE}.`,
    ],
  ])(
    "doesn't promise a friend when there won't be one, url %j",
    (url, text) => {
      const message = signupInviteMessage({
        serverUrl: SERVER,
        code: CODE,
        url,
        addFriend: false,
      });
      expect(message).toBe(text);
      expect(parseSignupInvite(message)).toEqual(INVITE);
    },
  );

  it("doesn't share a plain HTTP link when you're on HTTPS yourself", () => {
    expect(share(SERVER, `http://lite.example.com/join/${CODE}`)).toContain(
      `${SERVER}/join/${CODE}`,
    );
  });

  it.each([undefined, "not a link"])(
    "names the server and code when the server sends %j, and that pastes too",
    (url) => {
      const message = share(SERVER, url);
      expect(message).not.toContain("/join/");
      expect(parseSignupInvite(message)).toEqual(INVITE);
    },
  );
});

describe("a sign-up invite pasted into Add friend", () => {
  it.each([
    CODE,
    `${SERVER}/join/${CODE}`,
    `https://other.example.com/join/${CODE}`,
    signupInviteMessage({ serverUrl: SERVER, code: CODE }),
  ])("says what %j is for", (raw) => {
    expect(parseFriendInviteInput(raw, CURRENT_SERVER)).toMatchObject({
      ok: false,
      message: expect.stringContaining("sign-up invite"),
    });
  });
});
