import type { FetchLike } from "@lite/core";
import { expect, it } from "vitest";
import { signUp } from "../account/client";
import {
  acceptFriendInvite,
  createFriendInvite,
  createServerInvite,
  getFriendInvite,
  unfriendUser,
} from "./client";

// Opt-in: runs against a real server. With the verify-lite-server skill, `verify.sh up`, then set
// LITE_E2E_URL=http://127.0.0.1:18080 and a fresh code from `verify.sh invite` in LITE_E2E_INVITE
// (and optionally a second in LITE_E2E_INVITE2).
const url = process.env.LITE_E2E_URL;
const invite1 = process.env.LITE_E2E_INVITE;
const invite2 = process.env.LITE_E2E_INVITE2;

const redactJson = (raw: string) =>
  raw
    .replace(/"(password|inviteCode|token|code)":"[^"]*"/g, '"$1":"***"')
    .replace(/\/i\/[^"\s]+/g, "/i/***");

/** Real fetch that prints each request and response, with credentials and invites hidden. */
const recordingFetch: FetchLike = async (input, init) => {
  const res = await fetch(input, init as RequestInit);
  const text = await res.text();
  const pathname = new URL(input).pathname.replace(
    /\/v1\/invites\/[^/]+(\/accept)?$/,
    "/v1/invites/***$1",
  );
  const body = init?.body ? ` ${redactJson(init.body)}` : "";
  console.log(
    `${init?.method ?? "GET"} ${pathname}${body}\n  -> ${res.status} ${redactJson(text)}`,
  );
  return { status: res.status, headers: res.headers, text: async () => text };
};

it.skipIf(!url)(
  "creates/accepts friend invites, handles errors, unfriends, and creates server invites against a real server",
  async () => {
    const serverUrl = url as string;
    const suffix = Date.now().toString(36);
    const device = { name: "e2e friends test", platform: "android" } as const;

    const userA = await signUp({
      serverUrl,
      inviteCode: invite1 as string,
      username: `e2e_fa_${suffix}`,
      password: "made up password 1",
      device,
      fetch: recordingFetch,
    });
    expect(userA.ok).toBe(true);
    if (!userA.ok) return;

    // Exercise createServerInvite; reuse it to register userB if LITE_E2E_INVITE2 isn't set.
    const serverInvite = await createServerInvite({
      session: userA.session,
      fetch: recordingFetch,
      addFriend: true,
    });
    expect(serverInvite.ok).toBe(true);
    if (!serverInvite.ok) return;
    expect(serverInvite.code.length).toBeGreaterThan(0);
    expect(serverInvite.expiresAt.length).toBeGreaterThan(0);

    const usedUserInvite = !invite2;
    const userB = await signUp({
      serverUrl,
      inviteCode: invite2 ?? serverInvite.code,
      username: `e2e_fb_${suffix}`,
      password: "made up password 2",
      device,
      fetch: recordingFetch,
    });
    expect(userB.ok).toBe(true);
    if (!userB.ok) return;

    // Registering with a user-created server invite auto-friends the pair; unfriend first so
    // the friend invite acceptance flow below starts from a non-friend state.
    if (usedUserInvite) {
      expect(
        await unfriendUser({
          session: userA.session,
          userId: userB.session.user.id,
          fetch: recordingFetch,
        }),
      ).toEqual({ ok: true });
    }

    const created = await createFriendInvite({
      session: userA.session,
      fetch: recordingFetch,
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    expect(created.invite.url).toContain(`/i/${created.invite.token}`);

    // Accepting your own invite returns self_invite.
    const selfAccept = await acceptFriendInvite({
      session: userA.session,
      token: created.invite.token,
      fetch: recordingFetch,
    });
    expect(selfAccept).toMatchObject({ ok: false, kind: "self_invite" });

    // User B sees who made the invite before accepting it.
    const preview = await getFriendInvite({
      session: userB.session,
      token: created.invite.token,
      fetch: recordingFetch,
    });
    expect(preview).toEqual({
      ok: true,
      inviter: {
        userId: userA.session.user.id,
        displayName: userA.session.user.username,
      },
    });

    // User B accepts User A's invite.
    const accepted = await acceptFriendInvite({
      session: userB.session,
      token: created.invite.token,
      fetch: recordingFetch,
    });
    expect(accepted).toEqual({
      ok: true,
      friend: {
        userId: userA.session.user.id,
        displayName: userA.session.user.username,
      },
    });

    // A second friend invite while already friends returns already_friends.
    const secondInvite = await createFriendInvite({
      session: userA.session,
      fetch: recordingFetch,
    });
    expect(secondInvite.ok).toBe(true);
    if (!secondInvite.ok) return;

    const dup = await acceptFriendInvite({
      session: userB.session,
      token: secondInvite.invite.token,
      fetch: recordingFetch,
    });
    expect(dup).toMatchObject({ ok: false, kind: "already_friends" });

    // Unfriend succeeds once, then returns not_friends.
    expect(
      await unfriendUser({
        session: userA.session,
        userId: userB.session.user.id,
        fetch: recordingFetch,
      }),
    ).toEqual({ ok: true });

    expect(
      await unfriendUser({
        session: userA.session,
        userId: userB.session.user.id,
        fetch: recordingFetch,
      }),
    ).toMatchObject({ ok: false, kind: "not_friends" });
  },
);
