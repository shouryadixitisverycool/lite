import type { SyncBlockState } from "@lite/core";
import { describe, expect, it } from "vitest";
import type { ConnectionId, ConnectionState } from "../sync/connection";
import { accountStatus, syncSummary } from "./sync-summary";

const NOW = Date.parse("2026-12-21T12:00:00.000Z");
const idle = { status: "idle" as const, block: null, nextRetryAtMs: null };
const diag = (pending = 0, held = 0, firstSyncDone = true) => ({
  firstSyncDone,
  pendingOutboxCount: pending,
  heldOutboxCount: held,
});
const shows = (id: ConnectionId): ConnectionState => ({
  id,
  network: false,
  waiting: 0,
  refused: 0,
  since: 0,
  askedAt: null,
});

describe("syncSummary", () => {
  it("waits for the first sync before it counts changes", () => {
    expect(syncSummary(diag(4, 0, false), idle, null, NOW)).toMatchObject({
      title: "Waiting for first sync",
      tone: "waiting",
    });
  });

  it("counts pending changes, then says synced", () => {
    const of = (...d: Parameters<typeof diag>) =>
      syncSummary(diag(...d), idle, null, NOW);
    expect(of(1).title).toBe("1 pending change");
    expect(of(12).title).toBe("12 pending changes");
    expect(of(2, 2).detail).toBe("Waiting for a server update.");
    expect(of(2, 1).detail).toBe("1 waiting for a server update.");
    expect(of()).toEqual({
      title: "Synced",
      detail: null,
      tone: "ok",
      icon: null,
    });
  });

  it("says nothing of a retry until the connection does", () => {
    const retrying = {
      status: "backoff" as const,
      block: null,
      nextRetryAtMs: NOW + 8_200,
    };
    for (const id of [null, "waiting", "back"] as const)
      expect(syncSummary(diag(2), retrying, id && shows(id), NOW).title).toBe(
        "2 pending changes",
      );
    // It wins over the first sync's wait too.
    expect(
      syncSummary(diag(2, 0, false), retrying, shows("silent"), NOW),
    ).toEqual({
      title: "Your server isn't answering",
      detail:
        "If you use a VPN to reach your server, check that it's on. Retrying in 9s. 2 changes waiting.",
      tone: "trouble",
      icon: "cloud_off",
    });
  });

  it("doesn't say synced while it's connecting, and keeps the reason while it tries again", () => {
    for (const done of [true, false])
      expect(
        syncSummary(diag(0, 0, done), idle, shows("connecting"), NOW),
      ).toMatchObject({ title: "Connecting", tone: "waiting", icon: null });
    expect(
      syncSummary(
        diag(3),
        { ...idle, status: "syncing" },
        shows("silent"),
        NOW,
      ),
    ).toMatchObject({
      title: "Your server isn't answering",
      detail: expect.stringContaining("Retrying now. 3 changes waiting."),
    });
  });

  it("is an error only when it needs someone, and repeats what the server said", () => {
    const blocked = (block: SyncBlockState) => ({
      status: "blocked" as const,
      block,
      nextRetryAtMs: null,
    });
    expect(
      syncSummary(
        diag(3, 0, false),
        blocked({ kind: "protocol_too_new" }),
        shows("serverold"),
        NOW,
      ),
    ).toMatchObject({
      title: "Your server needs an update",
      detail:
        "It's older than this app. Ask whoever runs it to update it. 3 changes waiting.",
      tone: "error",
    });
    expect(
      syncSummary(
        diag(),
        blocked({
          kind: "client_error",
          status: 400,
          code: null,
          message: "No cursor",
        }),
        shows("refused"),
        NOW,
      ).detail,
    ).toBe(
      "Trying again may help. If it doesn't, tell whoever runs the server. It said: No cursor",
    );
  });
});

it("puts refused changes first in Settings", () => {
  const synced = syncSummary(diag(), idle, null, NOW);
  expect(accountStatus({ totalErrorCount: 0 }, synced)).toBe("Synced");
  expect(accountStatus({ totalErrorCount: 1 }, synced)).toBe(
    "Your server refused 1 change",
  );
});
