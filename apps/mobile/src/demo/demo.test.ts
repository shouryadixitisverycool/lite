import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  getPushSettings,
  listDevices,
  type Session,
  signIn,
  signUp,
} from "../account/client";
import {
  acceptFriendInvite,
  createFriendInvite,
  createServerInvite,
  getFriendInvite,
  unfriendUser,
} from "../friends/client";

vi.mock("./index", () => ({ DEMO: true }));

const fetch = vi.fn();
beforeEach(() => vi.stubGlobal("fetch", fetch));
afterEach(() => vi.unstubAllGlobals());

it("never calls a server, not even one you name", async () => {
  const auth = { serverUrl: "https://lite.example.com", token: "t" };
  const session = auth as Session;
  const account = {
    serverUrl: auth.serverUrl,
    username: "sam",
    password: "correct horse",
    device: { name: "Phone", platform: "other" as const },
  };
  const results = await Promise.all([
    signIn(account),
    signUp({ ...account, inviteCode: "7KQ2M-XW9PD-0F3RT-HB8NC" }),
    getPushSettings(auth),
    listDevices(auth),
    createFriendInvite({ session }),
    createServerInvite({ session, addFriend: true }),
    getFriendInvite({ session, token: "a" }),
    acceptFriendInvite({ session, token: "a" }),
    unfriendUser({ session, userId: "00000000-0000-7000-8000-00000000f002" }),
  ]);
  expect(results.map((r) => r.ok)).toEqual(results.map(() => false));
  expect(fetch).not.toHaveBeenCalled();
});
