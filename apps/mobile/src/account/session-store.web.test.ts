import { afterEach, describe, expect, it, vi } from "vitest";
import type { Session } from "./client";

const SAMPLE_SESSION: Session = {
  serverUrl: "https://lite.example.test",
  user: {
    id: "0193c8a1-0000-7000-8000-000000000001",
    username: "alex",
    createdAt: "2026-01-01T00:00:00.000Z",
  },
  deviceId: "0193c8a1-0000-7000-8000-000000000002",
  token: "test-token",
};

describe("session-store.web", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it("reads from in-memory fallback when localStorage allows reads but throws on writes and removals", async () => {
    const backed = new Map<string, string>([
      ["lite:session", JSON.stringify(SAMPLE_SESSION)],
    ]);
    vi.stubGlobal("window", {
      localStorage: {
        getItem: (key: string) => backed.get(key) ?? null,
        setItem: () => {
          throw new Error("QuotaExceededError");
        },
        removeItem: () => {
          throw new Error("SecurityError");
        },
      },
    });

    const store = await import("./session-store.web");

    // Initial read still sees persisted storage before any write/removal.
    expect(await store.loadSession()).toEqual(SAMPLE_SESSION);
    expect(await store.splashSeen()).toBe(false);

    // Failed write falls back to memory and is visible to subsequent reads.
    await store.markSplashSeen();
    expect(await store.splashSeen()).toBe(true);

    // Failed removal overrides stale storage value for subsequent reads.
    await store.clearSession();
    expect(await store.loadSession()).toBeNull();
  });
});
