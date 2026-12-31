import { describe, expect, it } from "vitest";
import {
  addIndex,
  deckTarget,
  dropIndex,
  dropTarget,
  fillFromHint,
  groupSets,
  type Hint,
  hintOn as hintOnWithOther,
  hintReps,
  hintFor as hintWithOther,
  lastFor,
  progress,
  repStart,
  setLabels,
  setNumber,
  shownWeightG,
  timeHint,
} from "./logic";

const done = (weightG: number | null, reps: number | null) => ({
  weightG,
  reps,
});

/** What an empty set shows. Only `hintReps` needs the reps for another weight. */
const numbers = (hint: Hint | null) =>
  hint && { weightG: hint.weightG, reps: hint.reps };
const hintFor = (...args: Parameters<typeof hintWithOther>) =>
  numbers(hintWithOther(...args));
const hintOn = (...args: Parameters<typeof hintOnWithOther>) =>
  numbers(hintOnWithOther(...args));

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

  it("gives each set last time's at its place while the weights match", () => {
    const same = [done(5000, 7), done(5000, 10), done(5000, 7)];
    const sets = [done(5000, 10), done(5000, 10), empty];
    expect(hintFor(2, same, sets)).toEqual(done(5000, 7));
    expect(hintFor(1, same, [done(5000, 12), empty])).toEqual(done(5000, 10));
  });

  it("follows last time's changes of weight through empty sets", () => {
    const sets = [empty, empty, empty];
    expect(sets.map((_, i) => hintFor(i, lastTime, sets))).toEqual(lastTime);
  });

  it("repeats the set above after a change of weight, up or down", () => {
    const same = [done(5000, 7), done(5000, 10), done(5000, 7)];
    for (const weightG of [7500, 2500]) {
      const sets = [done(weightG, 6), empty, empty];
      expect(hintFor(1, same, sets)).toEqual(done(weightG, 6));
      expect(hintFor(2, same, sets)).toEqual(done(weightG, 6));
    }
    // Only the set above counts, so going back to last time's weight follows last time again.
    const back = [done(7500, 6), done(5000, 9), empty];
    expect(hintFor(2, same, back)).toEqual(done(5000, 7));
  });

  it("doesn't go back down when the set above matches last time by chance", () => {
    const top = [done(60_000, 8), done(65_000, 6), done(60_000, 10)];
    const up = done(65_000, 6);
    expect(hintFor(2, top, [up, empty, empty])).toEqual(up);
    expect(hintFor(2, top, [up, up, empty])).toEqual(up);
    // Starting at last time's second weight doesn't bring its third one.
    const ahead = [done(62_500, 8), empty, empty];
    expect(ahead.map((_, i) => hintFor(i, lastTime, ahead)?.weightG)).toEqual([
      60_000, 62_500, 62_500,
    ]);
  });

  it("keeps last time's reps off another weight", () => {
    const top = [done(60_000, 5), done(100_000, 1)];
    const typed = (weightG: number) => [done(60_000, 5), done(weightG, null)];
    const hint = hintWithOther(1, top, [done(60_000, 5), empty]);
    expect(hintReps(hint, null)).toBe(1);
    expect(hintReps(hint, 100_000)).toBe(1);
    expect(hintReps(hint, 60_000)).toBe(5);
    expect(fillFromHint(done(60_000, null), hint)).toEqual({ reps: 5 });
    // The set after it goes by the same reps.
    expect(hintFor(2, top, [...typed(60_000), empty])).toEqual(done(60_000, 5));
  });

  it("takes a weight a pound's rounding away as the same one", () => {
    // 60 kg reads 132.28 lb, and typing that gives 60,001 g.
    const same = [done(60_000, 8), done(60_000, 5)];
    const hint = hintWithOther(1, same, [done(60_001, 10), empty]);
    expect(hintReps(hint, null)).toBe(5);
    expect(hintReps(hint, 60_001)).toBe(5);
    expect(hintReps(hint, 61_000)).toBe(10);
    // The set above can have no reps either.
    const none = hintWithOther(1, same, [done(60_000, null), empty]);
    expect(hintReps(none, 61_000)).toBe(8);
    expect(
      hintReps({ ...done(60_000, 5), otherReps: null }, 61_000),
    ).toBeNull();
  });

  it("repeats the set above when last time had fewer sets", () => {
    const sets = [done(60_000, 8), empty, empty];
    expect(hintFor(2, lastTime.slice(0, 2), sets)).toEqual(done(62_500, 6));
  });

  it("follows last time's reps without a weight", () => {
    const pushUps = [done(null, 20), done(null, 15)];
    expect(hintFor(1, pushUps, [done(null, 22), empty])).toEqual(
      done(null, 15),
    );
  });

  it("fills one empty field", () => {
    expect(hintFor(1, lastTime, [done(70_000, null), empty])).toEqual({
      weightG: 70_000,
      reps: 8,
    });
    expect(hintFor(1, [], [empty, empty])).toBeNull();
  });
});

describe("hintOn", () => {
  /** Left 20 kg × 8, right 18 kg × 7. */
  const split = {
    weightG: 20_000,
    reps: 8,
    completedAt: "1",
    side: "left" as const,
    otherWeightG: 18_000,
    otherReps: 7,
    otherCompletedAt: "2",
  };
  const open = {
    ...done(null, null),
    completedAt: null,
    side: "left" as const,
    otherWeightG: null,
    otherReps: null,
    otherCompletedAt: null,
  };
  const even = { ...done(16_000, 10), completedAt: "1" };

  it("follows the same side of the set above", () => {
    expect(hintOn("left", 1, [], [split, open])).toEqual(done(20_000, 8));
    expect(hintOn("right", 1, [], [split, open])).toEqual(done(18_000, 7));
  });

  it("follows the same side last time, or an even set for both", () => {
    expect(hintOn("right", 0, [split], [open])).toEqual(done(18_000, 7));
    expect(hintOn("left", 0, [even], [open])).toEqual(done(16_000, 10));
    expect(hintOn("right", 0, [even], [open])).toEqual(done(16_000, 10));
  });

  it("compares each side with its own weight last time", () => {
    const second = { ...split, reps: 6, otherReps: 5 };
    const heavierLeft = { ...split, weightG: 22_500 };
    const last = [split, second];
    expect(hintOn("left", 1, last, [split, open])).toEqual(done(20_000, 6));
    expect(hintOn("right", 1, last, [split, open])).toEqual(done(18_000, 5));
    expect(hintOn("left", 1, last, [heavierLeft, open])).toEqual(
      done(22_500, 8),
    );
    expect(hintOn("right", 1, last, [heavierLeft, open])).toEqual(
      done(18_000, 5),
    );
  });

  it("is hintFor for an even set", () => {
    const next = { ...done(null, null), completedAt: null };
    expect(hintOn(null, 1, [], [even, next])).toEqual(done(16_000, 10));
  });
});

describe("hintFor with warm-ups", () => {
  const w = (weightG: number | null, reps: number | null = 10) => ({
    ...done(weightG, reps),
    type: "warmup",
  });
  const n = (weightG: number | null, reps: number | null = 5) => ({
    ...done(weightG, reps),
    type: "normal",
  });
  const last = [w(40_000), w(60_000), n(100_000), n(105_000)];

  it("gives the first working set last time's first working set, not the warm-up above", () => {
    expect(hintFor(1, last, [w(45_000), n(null, null)])).toEqual({
      weightG: 100_000,
      reps: 5,
    });
    expect(hintFor(0, last, [n(null, null)])?.weightG).toBe(100_000);
  });

  it("gives a warm-up last time's at its place, or the warm-up above after a change", () => {
    expect(hintFor(0, last, [w(null, null)])?.weightG).toBe(40_000);
    expect(hintFor(1, last, [w(40_000), w(null, null)])?.weightG).toBe(60_000);
    expect(hintFor(1, last, [w(45_000), w(null, null)])?.weightG).toBe(45_000);
  });

  it("lines working sets up with working sets, however many warm-ups", () => {
    const sets = [w(40_000), n(100_000), n(null, null)];
    expect(hintFor(2, last, sets)?.weightG).toBe(105_000);
  });

  it("lets a working set fall back on a warm-up", () => {
    expect(hintFor(1, [], [w(40_000), n(null, null)])?.weightG).toBe(40_000);
    expect(hintFor(0, [w(40_000)], [n(null, null)])?.weightG).toBe(40_000);
  });

  it("never gives a warm-up a working set's weight", () => {
    expect(hintFor(1, [n(90_000)], [n(80_000), w(null, null)])).toBeNull();
    expect(hintFor(0, [n(90_000)], [w(null, null)])).toBeNull();
  });

  it("compares each set with last time's set of its kind", () => {
    const sets = [w(null), n(null), n(null), n(null)];
    expect(sets.map((_, i) => lastFor(i, last, sets)?.weightG ?? null)).toEqual(
      [40_000, 100_000, 105_000, null],
    );
  });
});

describe("adding a set of a type", () => {
  const s = (type: string, isDone = false) => ({
    type,
    completedAt: isDone ? "2026-12-16T09:00:00.000Z" : null,
  });

  it("puts a warm-up before the first working set that isn't done", () => {
    const sets = [s("warmup"), s("normal", true), s("normal"), s("normal")];
    expect(addIndex(sets, "warmup")).toBe(2);
    expect(addIndex(sets, "normal")).toBe(4);
    expect(addIndex([s("normal", true)], "warmup")).toBe(1);
    expect(addIndex([], "warmup")).toBe(0);
    // A drop belongs to the set above it, so a warm-up goes after an open one.
    const dropping = [s("normal", true), s("drop"), s("normal")];
    expect(addIndex(dropping, "warmup")).toBe(2);
  });

  it("numbers a set as if it were normal", () => {
    expect(setNumber(["warmup", "normal", "failure"], 2)).toBe("2");
    expect(setNumber([], 0)).toBe("1");
  });
});

describe("shownWeightG", () => {
  const warmup = (kg: number | null) => ({
    ...done(kg === null ? null : kg * 1000, 10),
    completedAt: null,
    type: "warmup",
  });
  const normal = (kg: number | null) => ({
    ...done(kg === null ? null : kg * 1000, 5),
    completedAt: null,
    type: "normal",
  });
  const last = { ...done(60_000, 8), completedAt: "1" };

  it("is the first working set's, not the warm-up's", () => {
    expect(shownWeightG([], [warmup(40), warmup(60), normal(100)])).toBe(
      100_000,
    );
    expect(shownWeightG([], [normal(80), normal(90)])).toBe(80_000);
  });

  it("is what a tick would log when the working set is empty", () => {
    expect(shownWeightG([last], [normal(null)])).toBe(60_000);
    expect(shownWeightG([], [warmup(40), normal(null)])).toBe(40_000);
  });

  it("is the warm-up's when there's nothing else, and null without sets", () => {
    expect(shownWeightG([], [warmup(40), warmup(60)])).toBe(40_000);
    expect(shownWeightG([], [normal(null)])).toBeNull();
    expect(shownWeightG([last], [])).toBeNull();
  });

  it("is the left side's, whichever side was logged first", () => {
    const right = {
      ...last,
      side: "right" as const,
      otherWeightG: 62_500,
      otherReps: 8,
      otherCompletedAt: "2",
    };
    const today = { ...normal(null), side: "left" as const };
    expect(shownWeightG([right], [today])).toBe(62_500);
  });
});

describe("timeHint", () => {
  const t = (durationS: number | null) => ({ durationS });

  it("takes last time's first set for the first set, or nothing", () => {
    expect(timeHint(0, [t(60), t(45)], [t(null)])).toBe(60);
    expect(timeHint(0, [], [t(null)])).toBeNull();
  });

  it("takes last time's at the same place, whatever today's times are", () => {
    expect(timeHint(1, [t(60), t(45)], [t(65), t(null)])).toBe(45);
    expect(timeHint(1, [t(60), t(45)], [t(null), t(null)])).toBe(45);
  });

  it("takes the set above with none last time, through sets with no time", () => {
    expect(timeHint(1, [t(60), t(0)], [t(65), t(null)])).toBe(65);
    expect(timeHint(2, [t(60)], [t(65), t(null), t(null)])).toBe(65);
    expect(timeHint(2, [t(60)], [t(null), t(null), t(null)])).toBe(60);
  });

  it("repeats what an empty set above shows", () => {
    expect(timeHint(2, [t(60), t(45)], [t(65), t(null), t(null)])).toBe(45);
  });

  it("keeps a warm-up's time off the working sets", () => {
    const w = (durationS: number | null) => ({ durationS, type: "warmup" });
    expect(timeHint(1, [w(30), t(90)], [w(30), t(null)])).toBe(90);
    expect(timeHint(0, [w(30), t(90)], [t(null)])).toBe(90);
    expect(timeHint(1, [t(90)], [t(80), w(null)])).toBeNull();
    expect(timeHint(1, [], [w(30), t(null)])).toBe(30);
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
  it("counts done sets, all sets, and the incomplete sets finishing drops", () => {
    const entries = [
      { sets: [row("a1", true), row("a2", false)] },
      { sets: [] },
      { sets: [row("b1", true), row("b2", false), row("b3", false)] },
    ];
    expect(progress(entries)).toMatchObject({ done: 2, total: 5, toDrop: 3 });
  });
});

describe("a set and its drops", () => {
  const n = (weightG: number | null, reps: number | null, type = "normal") => ({
    weightG,
    reps,
    type,
  });
  const d = (weightG: number | null = null, reps: number | null = null) =>
    n(weightG, reps, "drop");
  const tenLess = (g: number) => g - 10_000;
  const monday = [n(80_000, 5), d(60_000, 6), d(50_000, 7), n(80_000, 4)];

  it("keeps the drops after a set with it, and a first drop on its own", () => {
    const sets = [d(), d(), n(1, 1), d(), n(2, 2)];
    expect(groupSets(sets).map((g) => g.length)).toEqual([2, 2, 1]);
  });

  it("compares drops with the same set's drops last time", () => {
    const sets = [n(80_000, 5), d(), n(80_000, 5), d()];
    expect(lastFor(1, monday, sets)).toBe(monday[1]);
    expect(lastFor(2, monday, sets)).toBe(monday[3]);
    expect(lastFor(3, monday, sets)).toBeNull();
  });

  it("starts the next set from the last set's own weight, not its drop's", () => {
    const sets = [n(82_500, 5), d(60_000, 6), n(null, null)];
    expect(hintFor(2, monday, sets, tenLess)).toEqual({
      weightG: 82_500,
      reps: 5,
    });
  });

  it("skips the drops to last time's next set after the same weight", () => {
    const sets = [n(80_000, 6), d(60_000, 6), n(null, null), d()];
    expect(hintFor(2, monday, sets, tenLess)).toEqual(done(80_000, 4));
    expect(hintFor(3, monday, sets, tenLess)).toEqual(done(70_000, 4));
  });

  it("hints last time's drop, or else the next weight down", () => {
    const sets = [n(80_000, 5), d(), d(), d()];
    const hint = (i: number) => hintFor(i, monday, sets, tenLess);
    expect(hint(1)).toEqual({ weightG: 60_000, reps: 6 });
    expect(hint(2)).toEqual({ weightG: 50_000, reps: 7 });
    expect(hint(3)).toEqual({ weightG: 40_000, reps: 7 });
  });

  it("goes down from today's weight when last time's drop was no lighter", () => {
    const sets = [n(55_000, 5), d()];
    expect(hintFor(1, monday, sets, tenLess)).toEqual({
      weightG: 45_000,
      reps: 6,
    });
  });

  it("takes more help as the next one down on an assisted machine", () => {
    const more = (g: number) => g - 5000;
    const last = [n(0, 6), d(-20_000, 6)];
    expect(hintFor(1, last, [n(0, 6), d()], more)?.weightG).toBe(-20_000);
    expect(hintFor(1, last, [n(-30_000, 6), d()], more)?.weightG).toBe(-35_000);
    // Help typed without the minus: last time's drop only after the same weight, else no change.
    const plus = [n(20_000, 6), d(30_000, 6)];
    const hint = (grams: number) =>
      hintFor(1, plus, [n(grams, 6), d()], () => null)?.weightG;
    expect(hint(20_000)).toBe(30_000);
    expect(hint(35_000)).toBe(35_000);
    const zero = [n(0, 6), d(20_000, 6)];
    expect(hintFor(1, zero, [n(0, 6), d()], more)?.weightG).toBe(20_000);
  });

  it("times a set by the one before its drops", () => {
    const t = (durationS: number | null, type = "normal") => ({
      durationS,
      type,
    });
    const sets = [t(60), t(20, "drop"), t(null, "drop"), t(null)];
    expect(timeHint(3, [], sets)).toBe(60);
    expect(timeHint(2, [], sets)).toBe(20);
  });

  it("counts as one set, done once any of it is", () => {
    const at = (id: string, done: boolean, type = "normal") => ({
      ...row(id, done),
      type,
    });
    const sets = [at("a", true), at("b", false, "drop"), at("c", false)];
    expect(progress([{ sets }])).toEqual({
      done: 1,
      total: 2,
      toDrop: 1,
      halfDone: 0,
    });
  });

  it("puts a new drop after a set's drops, on the working set logged last", () => {
    const at = (type: string, completedAt: string | null) => ({
      type,
      completedAt,
    });
    const sets = [
      at("warmup", "t9"),
      at("normal", "t1"),
      at("drop", "t2"),
      at("normal", null),
    ];
    expect(dropIndex(sets, 1)).toBe(3);
    expect(dropIndex(sets, 2)).toBe(3);
    expect(dropTarget(sets)).toBe(sets[2]);
    expect(dropTarget(sets.slice(0, 1))).toBeNull();
    expect(dropTarget([at("normal", null)])).not.toBeNull();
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

describe("repStart", () => {
  it("stays put while the count is in view", () => {
    expect(repStart(6, null)).toBe(6);
    expect(repStart(6, 6)).toBe(6);
    expect(repStart(6, 10)).toBe(6);
    // Stopped halfway between two counts.
    expect(repStart(6.5, 8)).toBe(6.5);
  });

  it("puts a count out of view in the middle", () => {
    expect(repStart(6, 11)).toBe(9);
    expect(repStart(6, 5)).toBe(3);
    expect(repStart(6.5, 6)).toBe(4);
  });

  it("stops at 1 and the most reps", () => {
    expect(repStart(-1, null)).toBe(1);
    expect(repStart(6, 0)).toBe(1);
    expect(repStart(6, 2)).toBe(1);
    expect(repStart(6, 999)).toBe(996);
    expect(repStart(998, 1000)).toBe(996);
  });
});

describe("deckTarget", () => {
  /** An exercise with a set per time, null for an unlogged one. */
  const entry = (id: string, ...times: (string | null)[]) => ({
    id,
    sets: times.map((completedAt, i) => ({
      id: `${id}${i + 1}`,
      completedAt,
    })),
  });

  it("starts at the first set", () => {
    const entries = [entry("a", null, null), entry("b", null)];
    expect(deckTarget(entries, null)).toEqual({
      entryId: "a",
      setId: "a1",
      side: null,
    });
  });

  it("keeps a picked set, even a logged one", () => {
    const entries = [entry("a", "1", null), entry("b", "2")];
    expect(deckTarget(entries, { entryId: "b", setId: "b1" })).toEqual({
      entryId: "b",
      setId: "b1",
      side: null,
    });
  });

  it("opens the first unlogged set of a picked exercise", () => {
    const entries = [entry("a", "1", null), entry("b", "2", null, null)];
    expect(deckTarget(entries, { entryId: "b", setId: null })).toEqual({
      entryId: "b",
      setId: "b2",
      side: null,
    });
  });

  it("goes on below a finished exercise, not back to a skipped one", () => {
    const entries = [
      entry("a", null, null),
      entry("b", "1", "2"),
      entry("c", null),
    ];
    const c1 = { entryId: "c", setId: "c1", side: null };
    expect(deckTarget(entries, { entryId: "b", setId: null })).toEqual(c1);
    // The same after reopening the workout, when nothing is picked.
    expect(deckTarget(entries, null)).toEqual(c1);
  });

  it("passes finished and empty exercises on the way down", () => {
    const entries = [
      entry("a", null),
      entry("b", "2"),
      entry("c", "1"),
      entry("d"),
      entry("e", null),
    ];
    expect(deckTarget(entries, { entryId: "b", setId: null })).toEqual({
      entryId: "e",
      setId: "e1",
      side: null,
    });
  });

  it("goes back to the first skipped exercise when nothing is left below", () => {
    const entries = [
      entry("a", "1"),
      entry("b", "2", null),
      entry("c", null),
      entry("d", "3"),
    ];
    const b2 = { entryId: "b", setId: "b2", side: null };
    expect(deckTarget(entries, { entryId: "d", setId: null })).toEqual(b2);
    expect(deckTarget(entries, null)).toEqual(b2);
  });

  it("stays in a half-done exercise after reopening, with one skipped above", () => {
    const entries = [entry("a", null), entry("b", "1", null), entry("c", null)];
    expect(deckTarget(entries, null)).toEqual({
      entryId: "b",
      setId: "b2",
      side: null,
    });
  });

  it("goes on from the last logged set when the picked exercise is gone", () => {
    const entries = [entry("a", null), entry("b", "1"), entry("c", null)];
    expect(deckTarget(entries, { entryId: "x", setId: null })).toEqual({
      entryId: "c",
      setId: "c1",
      side: null,
    });
  });

  it("stays on the exercise you logged last once every set is done", () => {
    const done = [entry("a", "1", "4"), entry("b", "2", "3")];
    expect(deckTarget(done, null)).toEqual({
      entryId: "a",
      setId: null,
      side: null,
    });
    expect(deckTarget(done, { entryId: "b", setId: null })).toEqual({
      entryId: "b",
      setId: null,
      side: null,
    });
  });

  it("opens a picked exercise with no sets", () => {
    const entries = [entry("a", "1", null), entry("c")];
    expect(deckTarget(entries, { entryId: "c", setId: null })).toEqual({
      entryId: "c",
      setId: null,
      side: null,
    });
  });

  it("has nothing to open in an empty workout", () => {
    expect(deckTarget([], null)).toEqual({
      entryId: null,
      setId: null,
      side: null,
    });
  });

  describe("with split sets", () => {
    const split = (id: string, left: string | null, right: string | null) => ({
      id,
      side: "left" as const,
      completedAt: left,
      otherCompletedAt: right,
    });
    const curls = (...sets: ReturnType<typeof split>[]) => ({ id: "a", sets });

    it("turns to the other side after one, then to the next set", () => {
      const at = (...sets: ReturnType<typeof split>[]) =>
        deckTarget([curls(...sets)], { entryId: "a", setId: null });
      const next = split("a2", null, null);
      expect(at(split("a1", null, null), next)).toMatchObject({
        setId: "a1",
        side: "left",
      });
      expect(at(split("a1", "1", null), next)).toMatchObject({
        setId: "a1",
        side: "right",
      });
      expect(at(split("a1", "1", "2"), next)).toMatchObject({
        setId: "a2",
        side: "left",
      });
    });

    it("keeps the side you picked", () => {
      const entries = [curls(split("a1", "1", null))];
      const focus = { entryId: "a", setId: "a1", side: "left" as const };
      expect(deckTarget(entries, focus).side).toBe("left");
      expect(deckTarget(entries, { ...focus, side: null }).side).toBe("right");
    });

    it("stays in the exercise until both sides are done", () => {
      const entries = [curls(split("a1", "1", null)), entry("b", null)];
      expect(deckTarget(entries, null).entryId).toBe("a");
      entries[0] = curls(split("a1", "1", "2"));
      expect(deckTarget(entries, null).entryId).toBe("b");
    });
  });
});

describe("progress with split sets", () => {
  it("counts a set once both sides are done, and keeps a half-done one", () => {
    const split = (left: string | null, right: string | null) => ({
      id: "a",
      type: "normal",
      side: "left" as const,
      completedAt: left,
      otherCompletedAt: right,
    });
    const sets = [split("1", "2"), split("3", null), split(null, null)];
    expect(progress([{ sets }])).toMatchObject({
      done: 1,
      total: 3,
      toDrop: 1,
      halfDone: 1,
    });
    // A drop done first doesn't finish a set with a side to do, logged or not.
    const drop = { id: "d", type: "drop", completedAt: "4" };
    expect(progress([{ sets: [split(null, null), drop] }]).done).toBe(0);
    // Nor does a drop still to do take a finished set back.
    const openDrop = { ...drop, completedAt: null };
    expect(progress([{ sets: [split("1", "2"), openDrop] }]).done).toBe(1);
    expect(progress([{ sets: [split("1", null), drop] }])).toMatchObject({
      done: 0,
      total: 1,
      toDrop: 0,
      halfDone: 1,
    });
  });
});
