import { describe, expect, it } from "vitest";
import {
  deckTarget,
  fillFromHint,
  hintFor,
  lastTimeLabel,
  platesFor,
  progress,
  repWindow,
  setLabels,
  shownWeightG,
  timeHint,
} from "./logic";

const done = (weightG: number | null, reps: number | null) => ({
  weightG,
  reps,
});

describe("hintFor", () => {
  const lastTime = [done(60_000, 8), done(62_500, 6), done(65_000, 5)];
  const empty = done(null, null);

  it("hints last time's first set for the first set, or nothing", () => {
    expect(hintFor(0, lastTime, [empty])).toEqual({ weightG: 60_000, reps: 8 });
    expect(hintFor(0, [], [empty])).toBeNull();
  });

  it("hints a later set with the set above it, so Add set repeats it", () => {
    const sets = [done(80_000, 5), empty];
    expect(hintFor(1, lastTime, sets)).toEqual({ weightG: 80_000, reps: 5 });
  });

  it("carries the hint down through empty sets and fills one empty field", () => {
    expect(hintFor(2, lastTime, [empty, empty, empty])).toEqual({
      weightG: 60_000,
      reps: 8,
    });
    expect(hintFor(1, lastTime, [done(70_000, null), empty])).toEqual({
      weightG: 70_000,
      reps: 8,
    });
    expect(hintFor(1, [], [empty, empty])).toBeNull();
  });
});

describe("shownWeightG", () => {
  const warmup = (kg: number | null) => ({
    ...done(kg === null ? null : kg * 1000, 10),
    type: "warmup",
  });
  const normal = (kg: number | null) => ({
    ...done(kg === null ? null : kg * 1000, 5),
    type: "normal",
  });

  it("is the first working set's, not the warm-up's", () => {
    expect(shownWeightG([], [warmup(40), warmup(60), normal(100)])).toBe(
      100_000,
    );
    expect(shownWeightG([], [normal(80), normal(90)])).toBe(80_000);
  });

  it("is what a tick would log when the working set is empty", () => {
    expect(shownWeightG([done(60_000, 8)], [normal(null)])).toBe(60_000);
    expect(shownWeightG([], [warmup(40), normal(null)])).toBe(40_000);
  });

  it("is the warm-up's when there's nothing else, and null without sets", () => {
    expect(shownWeightG([], [warmup(40), warmup(60)])).toBe(40_000);
    expect(shownWeightG([], [normal(null)])).toBeNull();
    expect(shownWeightG([done(60_000, 8)], [])).toBeNull();
  });
});

describe("timeHint", () => {
  const t = (durationS: number | null) => ({ durationS });

  it("takes last time's first set for the first set, or nothing", () => {
    expect(timeHint(0, [t(60), t(45)], [t(null)])).toBe(60);
    expect(timeHint(0, [], [t(null)])).toBeNull();
  });

  it("takes the set above for a later set, through sets with no time", () => {
    expect(timeHint(1, [t(60), t(45)], [t(65), t(null)])).toBe(65);
    expect(timeHint(2, [t(60)], [t(65), t(null), t(null)])).toBe(65);
    expect(timeHint(2, [t(60)], [t(null), t(null), t(null)])).toBe(60);
  });

  it("never hints zero, which isn't a time that can be logged", () => {
    expect(timeHint(1, [t(60)], [t(0), t(null)])).toBe(60);
    expect(timeHint(0, [t(0)], [t(null)])).toBeNull();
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

describe("platesFor", () => {
  it("loads heaviest first", () => {
    expect(platesFor(30, "kg")).toEqual({ plates: [25, 5], rest: 0 });
    expect(platesFor(41.25, "kg")).toEqual({
      plates: [25, 15, 1.25],
      rest: 0,
    });
    expect(platesFor(92.5, "lb")).toEqual({ plates: [45, 45, 2.5], rest: 0 });
  });

  it("returns what the plates can't make", () => {
    expect(platesFor(30.5, "kg")).toEqual({ plates: [25, 5], rest: 0.5 });
    expect(platesFor(0, "kg")).toEqual({ plates: [], rest: 0 });
  });
});

describe("repWindow", () => {
  it("centres on the hint and never goes below 1", () => {
    expect(repWindow(8, null)).toEqual([6, 7, 8, 9, 10]);
    expect(repWindow(1, null)).toEqual([1, 2, 3, 4, 5]);
  });

  it("stops at the most reps a set can have", () => {
    expect(repWindow(1000, null)).toEqual([996, 997, 998, 999, 1000]);
    expect(repWindow(8, 999)).toEqual([996, 997, 998, 999, 1000]);
  });

  it("stays put while the value is inside, and follows it outside", () => {
    expect(repWindow(8, 10)).toEqual([6, 7, 8, 9, 10]);
    expect(repWindow(8, 12)).toEqual([10, 11, 12, 13, 14]);
  });
});

describe("lastTimeLabel", () => {
  const wed = new Date(2026, 11, 16, 19, 0).getTime();
  it("names the weekday inside the past six days", () => {
    expect(lastTimeLabel(new Date(2026, 11, 12, 18, 0).getTime(), wed)).toBe(
      "Sat",
    );
  });
  it("gives the date from a week back", () => {
    expect(lastTimeLabel(new Date(2026, 11, 9, 23, 0).getTime(), wed)).toBe(
      "9 Dec",
    );
  });
});

describe("deckTarget", () => {
  const set = (id: string, logged: boolean) => ({
    id,
    completedAt: logged ? "t" : null,
  });
  const entries = [
    { id: "a", sets: [set("a1", true), set("a2", false)] },
    { id: "b", sets: [set("b1", true)] },
    { id: "c", sets: [] },
  ];

  it("follows the current set with nothing picked", () => {
    expect(deckTarget(entries, null, "a2")).toEqual({
      entryId: "a",
      setId: "a2",
    });
  });

  it("keeps a picked set, even a logged one", () => {
    expect(deckTarget(entries, { entryId: "b", setId: "b1" }, "a2")).toEqual({
      entryId: "b",
      setId: "b1",
    });
  });

  it("moves on to the current set once a picked exercise is all logged", () => {
    expect(deckTarget(entries, { entryId: "b", setId: null }, "a2")).toEqual({
      entryId: "a",
      setId: "a2",
    });
  });

  it("stays on the exercise you logged last once every set is done", () => {
    const at = (id: string, completedAt: string) => ({ id, completedAt });
    const done = [
      { id: "a", sets: [at("a1", "1"), at("a2", "4")] },
      { id: "b", sets: [at("b1", "2"), at("b2", "3")] },
    ];
    expect(deckTarget(done, null, null)).toEqual({ entryId: "a", setId: null });
    expect(deckTarget(done, { entryId: "b", setId: null }, null)).toEqual({
      entryId: "b",
      setId: null,
    });
  });

  it("opens a picked exercise with no sets", () => {
    expect(deckTarget(entries, { entryId: "c", setId: null }, "a2")).toEqual({
      entryId: "c",
      setId: null,
    });
  });
});
