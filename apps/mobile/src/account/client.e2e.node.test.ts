import type { FetchLike } from "@lite/core";
import { expect, it } from "vitest";
import {
  createServerInvite,
  listDevices,
  revokeDevice,
  signIn,
  signOut,
  signUp,
} from "./client";

// Opt-in: runs against a real server. With the verify-lite-server skill, `verify.sh up`, then set
// LITE_E2E_URL=http://127.0.0.1:18080 and two fresh codes from `verify.sh invite`
// in LITE_E2E_INVITE and LITE_E2E_INVITE2.
const url = process.env.LITE_E2E_URL;
const invites = [process.env.LITE_E2E_INVITE, process.env.LITE_E2E_INVITE2];

/** Real fetch that prints each request and response, with the token hidden. */
const recordingFetch: FetchLike = async (input, init) => {
  const res = await fetch(input, init as RequestInit);
  const text = await res.text();
  const body = init?.body
    ? ` ${init.body
        .replace(/"password":"[^"]*"/g, '"password":"***"')
        .replace(/"inviteCode":"[^"]*"/g, '"inviteCode":"***"')}`
    : "";
  const redactedText = text
    .replace(/"token":"[^"]*"/g, '"token":"***"')
    .replace(/"code":"[^"]*"/g, '"code":"***"');
  console.log(
    `${init?.method ?? "GET"} ${new URL(input).pathname}${body}\n  -> ${res.status} ${redactedText}`,
  );
  return { status: res.status, headers: res.headers, text: async () => text };
};

it.skipIf(!url)(
  "signs up, signs in and maps errors against a real server",
  async () => {
    const serverUrl = url as string;
    const username = `e2e_${Date.now().toString(36)}`;
    const device = { name: "e2e test", platform: "android" } as const;
    const base = {
      serverUrl,
      username,
      password: "made up password 1",
      device,
      fetch: recordingFetch,
    };

    const created = await signUp({ ...base, inviteCode: invites[0] as string });
    expect(created.ok && created.session.user.username).toBe(username);

    expect(await signUp({ ...base, inviteCode: "not-a-real-code" })).toEqual({
      ok: false,
      message: "That invite code is wrong, expired or already used.",
    });
    expect(await signUp({ ...base, inviteCode: invites[1] as string })).toEqual(
      {
        ok: false,
        message: "That username is taken. Try another.",
      },
    );

    const signedIn = await signIn(base);
    expect(signedIn.ok && signedIn.session.user.id).toBe(
      created.ok && created.session.user.id,
    );
    expect(await signIn({ ...base, password: "wrong password 1" })).toEqual({
      ok: false,
      message: "Wrong username or password.",
    });
    expect(await signIn({ ...base, serverUrl: "http://127.0.0.1:1" })).toEqual({
      ok: false,
      message:
        "Couldn't reach 127.0.0.1:1. Check the server URL and your connection.",
    });

    expect(created.ok && signedIn.ok).toBe(true);
    if (created.ok && signedIn.ok) {
      const devicesRes = await listDevices({
        serverUrl,
        token: created.session.token,
        fetch: recordingFetch,
      });
      expect(devicesRes.ok).toBe(true);
      if (devicesRes.ok) {
        expect(devicesRes.devices.length).toBeGreaterThanOrEqual(2);
        expect(
          devicesRes.devices.some(
            (d) => d.id === created.session.deviceId && d.current,
          ),
        ).toBe(true);
      }

      const inviteRes = await createServerInvite({
        serverUrl,
        token: created.session.token,
        fetch: recordingFetch,
      });
      expect(inviteRes.ok).toBe(true);

      const revokeRes = await revokeDevice({
        serverUrl,
        token: created.session.token,
        deviceId: signedIn.session.deviceId,
        fetch: recordingFetch,
      });
      expect(revokeRes).toEqual({ ok: true });

      const revokedCheck = await listDevices({
        serverUrl,
        token: signedIn.session.token,
        fetch: recordingFetch,
      });
      expect(revokedCheck.ok).toBe(false);
      if (!revokedCheck.ok) {
        expect(revokedCheck.kind).toBe("unauthorized");
      }

      const outRes = await signOut({
        serverUrl,
        token: created.session.token,
        fetch: recordingFetch,
      });
      expect(outRes).toEqual({ ok: true });
    }
  },
);
