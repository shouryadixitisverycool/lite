import { describe, expect, it } from "vitest";
import {
  fillFromHint,
  hintFor,
  progress,
  setLabels,
  suggestionFor,
} from "./logic";

const done = (weightG: number | null, reps: number | null) => ({
  weightG,
  reps,
});

describe("hintFor", () => {
  const lastTime = [done(60_000, 8), done(62_500, 6), done(65_000, 5)];

  it("hints the set at the same index last time", () => {
    expect(hintFor(0, lastTime)).toEqual({ weightG: 60_000, reps: 8 });
    expect(hintFor(2, lastTime)).toEqual({ weightG: 65_000, reps: 5 });
  });

  it("gives no hint past last time's set count, or with no last time", () => {
    expect(hintFor(3, lastTime)).toBeNull();
    expect(hintFor(0, [])).toBeNull();
  });
});

describe("suggestionFor", () => {
  const set = (weightG: number | null, type = "normal", done = true) => ({
    weightG,
    reps: weightG === null ? null : 5,
    type,
    completedAt: done ? "2026-12-16T10:00:00.000Z" : null,
  });

  it("goes by last time first", () => {
    const lastTime = [{ weightG: 60_000, reps: 8 }];
    expect(suggestionFor(0, [set(null, "normal", false)], lastTime)).toEqual({
      weightG: 60_000,
      reps: 8,
      from: { weight: "last time", reps: "last time" },
    });
  });

  it("repeats the nearest set of the same type you did, past last time's count", () => {
    const sets = [
      set(40_000, "warmup"),
      set(80_000),
      set(82_500),
      set(90_000, "normal", false),
      set(60_000, "drop"),
      set(null, "normal", false),
    ];
    expect(suggestionFor(5, sets, [])).toEqual({
      weightG: 82_500,
      reps: 5,
      from: { weight: "your last set", reps: "your last set" },
    });
  });

  it("fills a weight last time didn't have from your last set", () => {
    const sets = [set(20_000), set(null, "normal", false)];
    const lastTime = [
      { weightG: null, reps: 8 },
      { weightG: null, reps: 7 },
    ];
    expect(suggestionFor(1, sets, lastTime)).toEqual({
      weightG: 20_000,
      reps: 7,
      from: { weight: "your last set", reps: "last time" },
    });
  });

  it("has nothing to go by on a first set, or after only warm-ups", () => {
    const sets = [set(40_000, "warmup"), set(null, "normal", false)];
    expect(suggestionFor(1, sets, [])).toBeNull();
    expect(suggestionFor(0, [set(null, "normal", false)], [])).toBeNull();
  });
});

describe("fillFromHint", () => {
  const hint = { weightG: 60_000, reps: 8 };

  it("fills both empty fields from the hint", () => {
    expect(fillFromHint(done(null, null), hint)).toEqual(hint);
  });

  it("keeps a value the user entered and fills only the empty one", () => {
    expect(fillFromHint(done(70_000, null), hint)).toEqual({ reps: 8 });
    expect(fillFromHint(done(null, 3), hint)).toEqual({ weightG: 60_000 });
  });

  it("changes nothing when both are set or there's no hint", () => {
    expect(fillFromHint(done(70_000, 3), hint)).toEqual({});
    expect(fillFromHint(done(null, null), null)).toEqual({});
  });
});

const row = (id: string, completed: boolean) => ({
  id,
  completedAt: completed ? "2026-12-16T09:00:00.000Z" : null,
});

describe("progress", () => {
  it("makes the first incomplete set, in entry then set order, the current row", () => {
    const entries = [
      { sets: [row("a1", true), row("a2", true)] },
      { sets: [row("b1", true), row("b2", false), row("b3", false)] },
    ];
    expect(progress(entries).currentSetId).toBe("b2");
  });

  it("skips a set left incomplete earlier, so the current row is the first one still open", () => {
    const entries = [{ sets: [row("a1", false), row("a2", true)] }];
    expect(progress(entries).currentSetId).toBe("a1");
  });

  it("has no current row when every set is done or there are none", () => {
    expect(progress([{ sets: [row("a1", true)] }]).currentSetId).toBeNull();
    expect(progress([]).currentSetId).toBeNull();
  });

  it("counts done sets, all sets, and the incomplete sets finishing drops", () => {
    const entries = [
      { sets: [row("a1", true), row("a2", false)] },
      { sets: [] },
      { sets: [row("b1", true), row("b2", false), row("b3", false)] },
    ];
    expect(progress(entries)).toMatchObject({ done: 2, total: 5, toDrop: 3 });
  });
});

describe("setLabels", () => {
  it("numbers normal sets and letters warm-up, drop and failure sets", () => {
    expect(
      setLabels([
        "warmup",
        "warmup",
        "normal",
        "normal",
        "drop",
        "failure",
        "normal",
      ]),
    ).toEqual(["W", "W", "1", "2", "D", "F", "3"]);
  });

  it("shows a set type this app doesn't know as Set", () => {
    expect(setLabels(["normal", "cluster", "normal"])).toEqual([
      "1",
      "Set",
      "2",
    ]);
  });
});
