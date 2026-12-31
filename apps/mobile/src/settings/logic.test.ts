import { HevyCsvFormatError, type HevyImportCounts } from "@lite/core";
import { describe, expect, it } from "vitest";
import {
  accountStatus,
  agoLabel,
  alertOf,
  alertSettings,
  csvErrorMessage,
  deviceSubtitle,
  entityLabel,
  friendsSummary,
  importCount,
  phaseLabel,
  plural,
  progressFraction,
  REST_ALERTS,
  serverHost,
  sortDevices,
  syncSummary,
  syncTrouble,
} from "./logic";

const NOW = Date.parse("2026-12-21T12:00:00.000Z");
const idle = { status: "idle" as const, block: null };

describe("syncSummary", () => {
  it("waits for the first sync before anything else", () => {
    const s = syncSummary(
      { firstSyncDone: false, pendingOutboxCount: 4, heldOutboxCount: 0 },
      idle,
      NOW,
    );
    expect(s.title).toBe("Waiting for first sync");
    expect(s.tone).toBe("waiting");
  });

  it("counts pending changes, then says synced", () => {
    expect(
      syncSummary(
        { firstSyncDone: true, pendingOutboxCount: 1, heldOutboxCount: 0 },
        idle,
        NOW,
      ).title,
    ).toBe("1 pending change");
    expect(
      syncSummary(
        { firstSyncDone: true, pendingOutboxCount: 12, heldOutboxCount: 0 },
        idle,
        NOW,
      ).title,
    ).toBe("12 pending changes");
    const held = (heldOutboxCount: number) =>
      syncSummary(
        { firstSyncDone: true, pendingOutboxCount: 2, heldOutboxCount },
        idle,
        NOW,
      ).detail;
    expect(held(2)).toBe("Waiting for a server update.");
    expect(held(1)).toBe("1 waiting for a server update.");
    const synced = syncSummary(
      { firstSyncDone: true, pendingOutboxCount: 0, heldOutboxCount: 0 },
      idle,
      NOW,
    );
    expect(synced).toEqual({ title: "Synced", detail: null, tone: "ok" });
  });

  it("explains a backoff with its countdown, and a block", () => {
    const s = syncSummary(
      { firstSyncDone: true, pendingOutboxCount: 2, heldOutboxCount: 0 },
      { status: "backoff", block: null },
      NOW,
      NOW + 8_200,
    );
    expect(s).toEqual({
      title: "Can't reach your server",
      detail: "Retrying in 9s. 2 changes waiting.",
      tone: "error",
    });
    // Unreachable wins over the first-sync wait too.
    expect(
      syncSummary(
        { firstSyncDone: false, pendingOutboxCount: 0, heldOutboxCount: 0 },
        { status: "backoff", block: null },
        NOW,
        null,
      ).title,
    ).toBe("Can't reach your server");
    const blocked = syncSummary(
      { firstSyncDone: true, pendingOutboxCount: 0, heldOutboxCount: 0 },
      {
        status: "blocked",
        block: { kind: "protocol_too_old", minProtocolVersion: 3 },
      },
      NOW,
    );
    expect(blocked.title).toBe("Sync paused");
    expect(blocked.detail).toBe("Update lite to keep syncing.");
    expect(blocked.tone).toBe("error");
    // Before the first sync too, with the waiting changes counted.
    const early = syncSummary(
      { firstSyncDone: false, pendingOutboxCount: 3, heldOutboxCount: 0 },
      { status: "blocked", block: { kind: "protocol_too_new" } },
      NOW,
    );
    expect(early).toEqual({
      title: "Sync paused",
      detail:
        "Your lite server is older than this app. Ask whoever runs it to update. 3 changes waiting.",
      tone: "error",
    });
  });
});

describe("syncTrouble", () => {
  it("names why sync is stuck", () => {
    expect(syncTrouble(idle)).toBeNull();
    expect(syncTrouble({ status: "syncing", block: null })).toBeNull();
    expect(syncTrouble({ status: "backoff", block: null })).toBe("unreachable");
    expect(
      syncTrouble({
        status: "blocked",
        block: { kind: "client_error", status: 422, code: null, message: null },
      }),
    ).toBe("rejected");
    expect(
      syncTrouble({ status: "blocked", block: { kind: "unauthorized" } }),
    ).toBe("stopped");
  });
});

describe("labels", () => {
  it("names entities, with a fallback for ones from a newer app", () => {
    expect(entityLabel("set")).toBe("Set");
    expect(entityLabel("customExercise")).toBe("Custom exercise");
    expect(entityLabel("exerciseNote")).toBe("Exercise note");
    expect(entityLabel("exerciseSetting")).toBe("Exercise setting");
    expect(entityLabel("comment")).toBe("Comment");
    expect(entityLabel("hologram")).toBe("Change");
  });

  it("says how long ago", () => {
    expect(agoLabel(NOW - 20_000, NOW)).toBe("just now");
    expect(agoLabel(NOW - 5 * 60_000, NOW)).toBe("5 min ago");
    expect(agoLabel(NOW - 3 * 3_600_000, NOW)).toBe("3 h ago");
    expect(agoLabel(NOW - 26 * 3_600_000, NOW)).toBe("yesterday");
    expect(agoLabel(NOW - 3 * 86_400_000, NOW)).toBe("3 days ago");
    // Local times, so the tests pass in any time zone.
    const noon = new Date(2026, 11, 21, 12).getTime();
    expect(agoLabel(new Date(2026, 11, 9, 12).getTime(), noon)).toBe("9 Dec");
    expect(agoLabel(new Date(2025, 11, 18, 12).getTime(), noon)).toBe(
      "18 Dec 2025",
    );
  });

  it("describes a device", () => {
    expect(
      deviceSubtitle(
        {
          platform: "android",
          lastSeenAt: new Date(NOW - 60_000).toISOString(),
        },
        NOW,
      ),
    ).toBe("Android, active now");
    expect(
      deviceSubtitle(
        {
          platform: "ios",
          lastSeenAt: new Date(NOW - 2 * 86_400_000).toISOString(),
        },
        NOW,
      ),
    ).toBe("iOS, 2 days ago");
    expect(deviceSubtitle({ platform: "web", lastSeenAt: "?" }, NOW)).toBe(
      "Other",
    );
  });

  it("formats counts and hosts", () => {
    expect(plural(1, "workout")).toBe("1 workout");
    expect(plural(1200, "workout")).toBe("1,200 workouts");
    expect(serverHost("https://lite.example.com/")).toBe("lite.example.com");
  });
});

describe("import helpers", () => {
  const counts: HevyImportCounts = {
    workoutsInFile: 10,
    unreadable: 1,
    alreadyImported: 2,
    deletedBefore: 1,
    afterFirstLiteWorkout: 2,
    toImport: 4,
    toImportIncludingAfterFirstLiteWorkout: 6,
    firstLiteWorkoutStartedAt: null,
  };

  it("counts what the button imports with the switch off and on", () => {
    expect(importCount(counts, false)).toBe(4);
    expect(importCount(counts, true)).toBe(6);
  });

  it("fills the bar through writing, then PRs", () => {
    const p = {
      workoutsTotal: 10,
      workoutsDone: 5,
      workoutsImported: 5,
      setsImported: 50,
    };
    expect(progressFraction({ ...p, phase: "writing" })).toBeCloseTo(0.45);
    expect(progressFraction({ ...p, phase: "recomputing" })).toBe(0.95);
    expect(progressFraction({ ...p, phase: "done" })).toBe(1);
    expect(progressFraction({ ...p, workoutsTotal: 0, phase: "writing" })).toBe(
      0,
    );
    expect(phaseLabel("recomputing")).toBe("Computing PRs…");
  });

  it("turns CSV errors into something to do", () => {
    const missing = csvErrorMessage(
      new HevyCsvFormatError({
        code: "missing_columns",
        message: "missing",
        missingColumns: ["exercise_title"],
      }),
    );
    expect(missing.title).toBe("This doesn't look like a Hevy export");
    expect(missing.body).toBe(
      "It's missing exercise_title. In Hevy, open Settings, then Export & import data, then Export workouts, and pick that file.",
    );
    expect(
      csvErrorMessage(
        new HevyCsvFormatError({ code: "missing_columns", message: "missing" }),
      ).body,
    ).toBe(
      "In Hevy, open Settings, then Export & import data, then Export workouts, and pick that file.",
    );
    const quote = csvErrorMessage(
      new HevyCsvFormatError({
        code: "unterminated_quote",
        message: "Unterminated quote",
        line: 7,
      }),
    );
    expect(quote.body).toContain("(line 7)");
  });
});

describe("sortDevices", () => {
  it("puts this device first, then the most recently seen", () => {
    const d = (id: string, seenMin: number, current = false) => ({
      id,
      name: id,
      platform: "android",
      createdAt: new Date(NOW).toISOString(),
      lastSeenAt: new Date(NOW - seenMin * 60_000).toISOString(),
      current,
    });
    expect(
      sortDevices([d("old", 900), d("me", 50, true), d("new", 5)], "me").map(
        (x) => x.id,
      ),
    ).toEqual(["me", "new", "old"]);
  });
});

describe("Settings' lines", () => {
  const summary = { title: "Synced", detail: null, tone: "ok" as const };

  it("puts refused changes before how sync is doing", () => {
    expect(accountStatus({ totalErrorCount: 0 }, summary)).toEqual({
      text: "Synced",
      wrong: false,
    });
    expect(
      accountStatus({ totalErrorCount: 0 }, { ...summary, tone: "error" })
        .wrong,
    ).toBe(true);
    expect(accountStatus({ totalErrorCount: 1 }, summary)).toEqual({
      text: "1 change didn't sync",
      wrong: true,
    });
  });

  it("sums up the Friends page, without the alerts while they're unknown", () => {
    const about = { onlyMe: false, blocked: false };
    expect(friendsSummary({ ...about, alerts: null })).toBe(
      "They see new workouts",
    );
    expect(friendsSummary({ ...about, alerts: 1 })).toBe(
      "They see new workouts, 1 alert",
    );
    expect(friendsSummary({ ...about, alerts: 0 })).toBe(
      "They see new workouts, no alerts",
    );
    expect(friendsSummary({ onlyMe: true, blocked: true, alerts: 5 })).toBe(
      "Only you see new workouts, notifications are off",
    );
  });

  it("turns each rest alert into sound and vibration, and back", () => {
    for (const { value } of REST_ALERTS)
      expect(alertOf(alertSettings(value))).toBe(value);
    expect(alertSettings("sound")).toEqual({ sound: true, vibration: false });
  });
});
