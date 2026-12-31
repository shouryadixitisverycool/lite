import { describe, expect, it } from "vitest";
import {
  DEFAULT_REST_PREFERENCES,
  effectiveRestSecondsAfter,
  restForEntry,
  restSecondsAfter,
  restState,
  startRest,
} from "./index.ts";

const t0 = Date.UTC(2026, 11, 16, 20, 0, 0);
const at = (s: number) => t0 + s * 1000;

describe("restState", () => {
  // 90 s of rest: resting until 1:30, ready until 3:00 (LiftLog's medium rest is 90 to 180 s), then over.
  const timer = startRest(t0, 90);

  it("counts down while resting", () => {
    expect(restState(timer, at(0))).toEqual({
      phase: "resting",
      label: "1:30",
    });
    expect(restState(timer, at(29.4))).toEqual({
      phase: "resting",
      label: "1:01",
    });
  });

  it("turns ready when the rest is up and counts up from there", () => {
    expect(restState(timer, at(90))).toEqual({ phase: "ready", label: "+0:00" });
    expect(restState(timer, at(170))).toEqual({
      phase: "ready",
      label: "+1:20",
    });
  });

  it("is over after the window and keeps counting from the end of the rest", () => {
    expect(restState(timer, at(180))).toEqual({
      phase: "over",
      label: "+1:30",
    });
    expect(restState(timer, at(192))).toEqual({
      phase: "over",
      label: "+1:42",
    });
    expect(restState(timer, at(90 + 61 * 60))).toEqual({
      phase: "over",
      label: "+61:00",
    });
  });
});

describe("restState counting up", () => {
  const timer = startRest(t0, 90);
  const up = (s: number, t = timer) => restState(t, at(s), "up");

  it("shows the time since the set in every phase, from one start", () => {
    expect(up(0)).toEqual({ phase: "resting", label: "0:00" });
    expect(up(89.9)).toEqual({ phase: "resting", label: "1:29" });
    expect(up(90)).toEqual({ phase: "ready", label: "1:30" });
    expect(up(179.9)).toEqual({ phase: "ready", label: "2:59" });
    expect(up(180)).toEqual({ phase: "over", label: "3:00" });
    expect(up(61 * 60)).toEqual({ phase: "over", label: "61:00" });
  });

  it("keeps the elapsed time when the end moves", () => {
    const longer = { ...timer, endsAt: timer.endsAt + 15_000 };
    const shorter = { ...timer, endsAt: timer.endsAt - 15_000 };
    expect(up(80, longer)).toEqual({ phase: "resting", label: "1:20" });
    expect(up(95, longer)).toEqual({ phase: "resting", label: "1:35" });
    expect(up(80, shorter)).toEqual({ phase: "ready", label: "1:20" });
  });

  it("shows 0:00 when the phone's clock moves back past the start", () => {
    expect(up(-5)).toEqual({ phase: "resting", label: "0:00" });
  });
});

describe("restSecondsAfter", () => {
  it("uses the entry's rest, or 90 s when it has none", () => {
    expect(restSecondsAfter(["normal", "normal"], 0, 120)).toBe(120);
    expect(restSecondsAfter(["normal", "normal"], 0, null)).toBe(90);
    expect(restSecondsAfter(["normal", "normal"], 0, null, 135)).toBe(135);
    expect(restSecondsAfter(["normal", "normal"], 0, 120, 135)).toBe(120);
  });

  it("rests after the last set too, before the next exercise", () => {
    expect(restSecondsAfter(["normal"], 0, 60)).toBe(60);
  });

  it("treats a rest of 0 s as no rest", () => {
    expect(restSecondsAfter(["normal", "normal"], 0, 0)).toBeNull();
  });

  it("skips the rest after a warm-up", () => {
    expect(restSecondsAfter(["warmup", "normal"], 0, 120)).toBeNull();
  });

  it("skips the rest before a drop set, and rests after the last drop", () => {
    expect(restSecondsAfter(["normal", "drop", "drop"], 0, 120)).toBeNull();
    expect(restSecondsAfter(["normal", "drop", "drop"], 1, 120)).toBeNull();
    expect(restSecondsAfter(["normal", "drop", "drop"], 2, 120)).toBe(120);
  });

  it("rests before a drop set while the other side is still to do", () => {
    const rest = (sideOpen: boolean) =>
      restSecondsAfter(["normal", "drop"], 0, 120, undefined, sideOpen);
    expect(rest(true)).toBe(120);
    expect(rest(false)).toBeNull();
  });
});

describe("restForEntry", () => {
  const ex = "0193c8a1-00e0-7000-8000-000000000001";

  it("prefers the entry's own rest over a remembered pick", () => {
    expect(
      restForEntry({ exerciseId: ex, restSeconds: 120 }, { [ex]: 180 }),
    ).toBe(120);
    expect(
      restForEntry({ exerciseId: ex, restSeconds: 0 }, { [ex]: 180 }),
    ).toBe(0);
  });

  it("falls back to the remembered pick, then null for default", () => {
    expect(
      restForEntry({ exerciseId: ex, restSeconds: null }, { [ex]: 180 }),
    ).toBe(180);
    expect(
      restForEntry({ exerciseId: ex, restSeconds: null }, { [ex]: 0 }),
    ).toBe(0);
    expect(restForEntry({ exerciseId: ex, restSeconds: null }, {})).toBeNull();
  });

  it("ignores inherited prototype keys", () => {
    expect(
      restForEntry({ exerciseId: "toString", restSeconds: null }, {}),
    ).toBeNull();
  });
});

describe("effectiveRestSecondsAfter", () => {
  const ex = "0193c8a1-00e0-7000-8000-000000000001";
  const open = (type = "normal") => ({ type, completedAt: null });
  const done = (type = "normal") => ({
    type,
    completedAt: "2026-12-15T09:10:00.000Z",
  });

  it("follows routine rest, then remembered pick, then default", () => {
    const prefs = { on: true, defaultSeconds: 150, exercises: { [ex]: 180 } };
    const sets = [open(), open()];
    expect(
      effectiveRestSecondsAfter(
        { exerciseId: ex, restSeconds: 120 },
        sets,
        0,
        prefs,
      ),
    ).toBe(120);
    expect(
      effectiveRestSecondsAfter(
        { exerciseId: ex, restSeconds: null },
        sets,
        0,
        prefs,
      ),
    ).toBe(180);
    expect(
      effectiveRestSecondsAfter(
        { exerciseId: ex, restSeconds: null },
        sets,
        0,
        { ...prefs, exercises: {} },
      ),
    ).toBe(150);
    expect(
      effectiveRestSecondsAfter({ exerciseId: ex, restSeconds: null }, sets, 0),
    ).toBe(90);
  });

  it("returns null for Off on the entry or in remembered rests", () => {
    const sets = [open(), open()];
    expect(
      effectiveRestSecondsAfter({ exerciseId: ex, restSeconds: 0 }, sets, 0, {
        on: true,
        defaultSeconds: 150,
        exercises: { [ex]: 180 },
      }),
    ).toBeNull();
    expect(
      effectiveRestSecondsAfter(
        { exerciseId: ex, restSeconds: null },
        sets,
        0,
        { on: true, defaultSeconds: 150, exercises: { [ex]: 0 } },
      ),
    ).toBeNull();
  });

  it("rests after one side of a split set, and after the other only without a drop to do", () => {
    const entry = { exerciseId: ex, restSeconds: 120 };
    const at = "2026-12-15T09:10:00.000Z";
    const half = {
      type: "normal",
      side: "left" as const,
      completedAt: at,
      otherCompletedAt: null,
    };
    const whole = { ...half, otherCompletedAt: at };
    const rest = (
      sets: Parameters<typeof effectiveRestSecondsAfter>[1],
      index: number,
      sideOpen: boolean,
    ) => effectiveRestSecondsAfter(entry, sets, index, undefined, { sideOpen });
    expect(rest([half], 0, true)).toBe(120);
    expect(rest([half, open("drop")], 0, true)).toBe(120);
    expect(rest([whole, open("drop")], 0, false)).toBeNull();
    expect(rest([whole, done("drop")], 0, false)).toBe(120);
    // The drop came first. The set above it still has a side to do.
    expect(rest([half, done("drop")], 1, false)).toBeNull();
    expect(rest([whole, done("drop")], 1, false)).toBe(120);
    expect(rest([{ ...half, type: "warmup" }], 0, true)).toBeNull();
  });

  it("returns null when Start after each set is off", () => {
    expect(
      effectiveRestSecondsAfter(
        { exerciseId: ex, restSeconds: 120 },
        [open(), open()],
        0,
        { on: false, defaultSeconds: 150, exercises: { [ex]: 180 } },
      ),
    ).toBeNull();
  });

  it("rests once a set and all its drops are done in any order, and never after a warm-up group", () => {
    const entry = { exerciseId: ex, restSeconds: null };
    const prefs = { ...DEFAULT_REST_PREFERENCES, exercises: { [ex]: 180 } };
    // Neither side of an open [normal, drop] group rests yet.
    expect(
      effectiveRestSecondsAfter(
        entry,
        [open("normal"), open("drop")],
        0,
        prefs,
      ),
    ).toBeNull();
    expect(
      effectiveRestSecondsAfter(
        entry,
        [open("normal"), open("drop")],
        1,
        prefs,
      ),
    ).toBeNull();
    // Normal logged first, then drop finishes the group.
    expect(
      effectiveRestSecondsAfter(
        entry,
        [done("normal"), open("drop")],
        1,
        prefs,
      ),
    ).toBe(180);
    // Drop logged first while normal is still open: no rest yet; logging normal finishes the group.
    expect(
      effectiveRestSecondsAfter(
        entry,
        [open("normal"), done("drop")],
        1,
        prefs,
      ),
    ).toBeNull();
    expect(
      effectiveRestSecondsAfter(
        entry,
        [open("normal"), done("drop")],
        0,
        prefs,
      ),
    ).toBe(180);
    // Lookahead mode assumes earlier sets in the group are completed in order (watch upcoming).
    expect(
      effectiveRestSecondsAfter(
        entry,
        [open("normal"), open("drop")],
        0,
        prefs,
        { assumePriorDone: true },
      ),
    ).toBeNull();
    expect(
      effectiveRestSecondsAfter(
        entry,
        [open("normal"), open("drop")],
        1,
        prefs,
        { assumePriorDone: true },
      ),
    ).toBe(180);
    expect(
      effectiveRestSecondsAfter(
        entry,
        [open("normal"), done("drop")],
        0,
        prefs,
        { assumePriorDone: true },
      ),
    ).toBe(180);
    expect(
      effectiveRestSecondsAfter(
        entry,
        [open("warmup"), open("drop")],
        1,
        prefs,
        { assumePriorDone: true },
      ),
    ).toBeNull();
    // Warm-up and drops under a warm-up never rest.
    expect(
      effectiveRestSecondsAfter(
        entry,
        [open("warmup"), open("normal")],
        0,
        prefs,
      ),
    ).toBeNull();
    expect(
      effectiveRestSecondsAfter(
        entry,
        [done("warmup"), open("drop")],
        1,
        prefs,
      ),
    ).toBeNull();
    expect(
      effectiveRestSecondsAfter(
        entry,
        [done("warmup"), done("drop")],
        1,
        prefs,
      ),
    ).toBeNull();
    // Treats non-positive or non-finite defaults and out-of-bounds indices as null.
    expect(
      effectiveRestSecondsAfter(entry, [open(), open()], -1, prefs),
    ).toBeNull();
    expect(
      effectiveRestSecondsAfter(entry, [open(), open()], 0, {
        on: true,
        defaultSeconds: 0,
        exercises: {},
      }),
    ).toBeNull();
    expect(
      effectiveRestSecondsAfter(entry, [open(), open()], 0, {
        on: true,
        defaultSeconds: Number.NaN,
        exercises: {},
      }),
    ).toBeNull();
  });
});
