import { beforeEach, expect, it, vi } from "vitest";
import { PUSH_CATEGORIES } from "../account/client";
import {
  ABOUT_YOU,
  choicesFor,
  FRIENDS_TRAINING,
  foundMix,
  keepMix,
  levelOf,
  loadMix,
} from "./levels";

const kv = vi.hoisted(() => new Map<string, string>());
vi.mock("expo-sqlite/kv-store", () => ({
  default: {
    getItem: async (key: string) => kv.get(key) ?? null,
    setItem: async (key: string, value: string) => void kv.set(key, value),
    removeItem: async (key: string) => void kv.delete(key),
  },
}));

const KEY = "push-mix";
const all = {
  friendStarted: true,
  friendFinished: true,
  friendPr: true,
  reaction: true,
  comment: true,
  answer: true,
  joined: true,
};
const mix = { ...all, friendStarted: false };
/** What's on the phone after the queued saves. */
const saved = async () => {
  await loadMix("me");
  return JSON.parse(kv.get(KEY) ?? "null");
};

beforeEach(async () => {
  kv.clear();
  await loadMix("me");
});

it("has every alert in one of the two groups, or it would have no chip", () => {
  expect([...FRIENDS_TRAINING, ...ABOUT_YOU].sort()).toEqual(
    [...PUSH_CATEGORIES].sort(),
  );
});

it("names a level, also on a server with fewer kinds", () => {
  const { answer: _, joined: __, ...older } = all;
  const you = choicesFor("you", older, null);
  expect(you).toEqual({
    friendStarted: false,
    friendFinished: false,
    friendPr: false,
    reaction: true,
    comment: true,
  });
  expect(levelOf(older)).toBe("everything");
  expect(levelOf(you)).toBe("you");
  expect(levelOf(choicesFor("nothing", all, null))).toBe("nothing");
  expect(levelOf(mix)).toBe("mix");
});

it("leaves a kind alone that your mix has never heard of", () => {
  const { joined: _, ...older } = mix;
  expect(choicesFor("mix", all, older)).not.toHaveProperty("joined");
});

it("keeps your last mix, and not a level", async () => {
  keepMix("me", mix);
  keepMix("me", all);
  expect(await saved()).toMatchObject({ ownerId: "me", mix });
});

it("takes a mix from another phone after an update, and not the new kinds alone", async () => {
  const { answer: _, joined: __, ...older } = { ...all, comment: false };
  keepMix("me", older);
  foundMix("me", all);
  foundMix("me", { ...choicesFor("nothing", older, null), answer: true });
  expect(await saved()).toMatchObject({ ownerId: "me", mix: older });
  // Everything but a new one, which starts on, so someone turned it off.
  const theirs = { ...all, joined: false };
  foundMix("me", theirs);
  expect(await saved()).toMatchObject({ ownerId: "me", mix: theirs });
});

it("keeps your mix through two updates with a level in between", async () => {
  const { answer: _, joined: __, ...older } = { ...all, comment: false };
  keepMix("me", older);
  const { joined: ___, ...newer } = all;
  const nothing = choicesFor("nothing", newer, null);
  keepMix("me", nothing);
  await saved();
  foundMix("me", { ...nothing, joined: true });
  expect((await saved()).mix).toEqual(older);
});

it("doesn't show another account's mix", async () => {
  keepMix("me", mix);
  await loadMix("someone else");
  // Only a mix may replace one, so the first account's is still there.
  keepMix("someone else", all);
  expect(await saved()).toMatchObject({ ownerId: "me", mix });
});

it("keeps nothing from an account that has signed out", async () => {
  keepMix("someone else", mix);
  expect(await saved()).toBeNull();
});
