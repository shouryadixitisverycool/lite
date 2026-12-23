import { beforeEach, expect, it, vi } from "vitest";
import { dismissUnposted, keepUnposted, loadUnposted } from "./unposted";

const kv = vi.hoisted(() => new Map<string, string>());
vi.mock("expo-sqlite/kv-store", () => ({
  default: {
    getItem: async (key: string) => kv.get(key) ?? null,
    setItem: async (key: string, value: string) => void kv.set(key, value),
    removeItem: async (key: string) => void kv.delete(key),
  },
}));

const KEY = "unposted-comments";
const comment = (id: string) => ({ id, workoutId: "w", text: `text ${id}` });
const saved = () => JSON.parse(kv.get(KEY) ?? "null")?.items ?? null;

beforeEach(async () => {
  kv.clear();
  await loadUnposted("me");
});

it("adds to the ones saved before the app closed", async () => {
  keepUnposted(comment("1"));
  await loadUnposted("me");
  keepUnposted(comment("2"));
  dismissUnposted("1");
  await loadUnposted("me");
  expect(saved()).toEqual([comment("2")]);
  dismissUnposted("2");
  await loadUnposted("me");
  expect(kv.has(KEY)).toBe(false);
});

it("drops another account's, and a value it can't read", async () => {
  keepUnposted(comment("1"));
  await loadUnposted("someone else");
  keepUnposted(comment("2"));
  await loadUnposted("someone else");
  expect(saved()).toEqual([comment("2")]);
  kv.set(KEY, "{");
  await loadUnposted("someone else");
  await loadUnposted("someone else");
  expect(kv.has(KEY)).toBe(false);
});
