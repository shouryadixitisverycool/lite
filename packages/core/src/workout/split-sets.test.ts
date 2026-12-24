import { describe, expect, it } from "vitest";
import { setVolumeG } from "../library/sides.ts";
import type { SetPatch } from "../protocol/types.ts";
import { EVEN_SET } from "../sync/store.ts";
import {
  applySidePatch,
  betterLift,
  chooseSides,
  closeOpenSide,
  editSide,
  fillSide,
  isSetDone,
  lastLoggedAt,
  lastLoggedSide,
  logSide,
  openSides,
  readSide,
  SideLoggedError,
  SideNotFoundError,
  type SplitFields,
  setReps,
  settleSides,
  sidesToShow,
  sideUpNext,
  unlogSide,
} from "./split-sets.ts";

const at = (minute: number) =>
  `2026-07-01T10:${String(minute).padStart(2, "0")}:00.000Z`;

const even = (over: Partial<SplitFields> = {}): SplitFields => ({
  weightG: 20_000,
  reps: 8,
  completedAt: null,
  ...EVEN_SET,
  ...over,
});

const split = (over: Partial<SplitFields> = {}): SplitFields =>
  even({ side: "left", otherWeightG: 18_000, otherReps: 7, ...over });

/** Applies each step to the set the step before left behind. */
function run(
  set: SplitFields,
  ...steps: Array<(s: SplitFields) => SetPatch>
): SplitFields {
  return steps.reduce((s, step) => applySidePatch(s, step(s)), set);
}

const log = (side: "left" | "right", minute: number) => (s: SplitFields) => {
  const { weightG, reps } = fillSide(s, side);
  return logSide(s, side, { weightG, reps, completedAt: at(minute) });
};

describe("logging a side", () => {
  it("keeps the left first when it's logged first, and writes the whole row", () => {
    const patch = log("left", 1)(split());
    expect(patch).toEqual({
      side: "left",
      weightG: 20_000,
      reps: 8,
      completedAt: at(1),
      otherWeightG: 18_000,
      otherReps: 7,
      otherCompletedAt: null,
    });
  });

  it("swaps when the right is logged first", () => {
    const set = run(split(), log("right", 1));
    expect(set).toEqual({
      side: "right",
      weightG: 18_000,
      reps: 7,
      completedAt: at(1),
      otherWeightG: 20_000,
      otherReps: 8,
      otherCompletedAt: null,
    });
    expect(openSides(set)).toEqual(["left"]);
    expect(isSetDone(set)).toBe(false);
  });

  it("writes only the other side's fields for the second one", () => {
    const set = run(split(), log("left", 1));
    expect(log("right", 2)(set)).toEqual({ otherCompletedAt: at(2) });
    expect(isSetDone(run(set, log("right", 2)))).toBe(true);
  });

  it("moves a logged side's time", () => {
    const set = run(split(), log("left", 1));
    expect(log("left", 3)(set)).toEqual({ completedAt: at(3) });
  });

  it("refuses a side the set doesn't have", () => {
    expect(() => log("left", 1)(even())).toThrow(SideNotFoundError);
    const only = even({ side: "leftOnly" });
    expect(() => log("right", 1)(only)).toThrow(SideNotFoundError);
    expect(isSetDone(run(only, log("left", 1)))).toBe(true);
  });
});

describe("unticking a side", () => {
  const both = run(split(), log("left", 1), log("right", 2));

  it("swaps when the first side goes and the other is done", () => {
    const set = run(both, (s) => unlogSide(s, "left"));
    expect(set).toMatchObject({
      side: "right",
      weightG: 18_000,
      completedAt: at(2),
      otherWeightG: 20_000,
      otherCompletedAt: null,
    });
  });

  it("clears one field for the second side", () => {
    expect(unlogSide(both, "right")).toEqual({ otherCompletedAt: null });
  });

  it("puts the left first again when nothing is logged", () => {
    const set = run(split(), log("right", 1), (s) => unlogSide(s, "right"));
    expect(set).toEqual(split());
  });
});

describe("a row where only the other side is logged", () => {
  const broken = split({ otherCompletedAt: at(2) });

  it("reads as that side done", () => {
    expect(settleSides(broken)).toMatchObject({
      side: "right",
      weightG: 18_000,
      completedAt: at(2),
    });
    expect(openSides(broken)).toEqual(["left"]);
    expect(lastLoggedAt(broken)).toBe(at(2));
    expect(lastLoggedSide(broken)).toBe("right");
  });

  it("is stored swapped by the next write", () => {
    expect(editSide(broken, "left", { reps: 9 })).toEqual({
      side: "right",
      weightG: 18_000,
      reps: 7,
      completedAt: at(2),
      otherWeightG: 20_000,
      otherReps: 9,
      otherCompletedAt: null,
    });
    expect(closeOpenSide(broken)).toMatchObject({
      side: "rightOnly",
      weightG: 18_000,
      completedAt: at(2),
      otherWeightG: null,
    });
  });
});

describe("editing a side", () => {
  it("writes the field that holds it", () => {
    const set = run(split(), log("right", 1));
    expect(editSide(set, "right", { reps: 6 })).toEqual({ reps: 6 });
    expect(editSide(set, "left", { weightG: 22_000 })).toEqual({
      otherWeightG: 22_000,
    });
  });
});

describe("chooseSides", () => {
  it("splits an even set with its numbers on both sides", () => {
    const set = run(even(), (s) => chooseSides(s, "both"));
    expect(set).toEqual(split({ otherWeightG: 20_000, otherReps: 8 }));
  });

  it("logs both sides when it splits a logged set", () => {
    const set = run(even({ completedAt: at(1) }), (s) =>
      chooseSides(s, "both"),
    );
    expect(isSetDone(set)).toBe(true);
  });

  it("joins only while nothing is logged", () => {
    expect(run(split(), (s) => chooseSides(s, "even"))).toEqual(even());
    const half = run(split(), log("left", 1));
    expect(() => chooseSides(half, "even")).toThrow(SideLoggedError);
  });

  it("drops an open side, and never a logged one", () => {
    const half = run(split(), log("left", 1));
    expect(run(half, (s) => chooseSides(s, "leftOnly"))).toEqual(
      even({ side: "leftOnly", completedAt: at(1) }),
    );
    expect(() => chooseSides(half, "rightOnly")).toThrow(SideLoggedError);
    expect(run(split(), (s) => chooseSides(s, "rightOnly"))).toEqual(
      even({ side: "rightOnly", weightG: 18_000, reps: 7 }),
    );
  });

  it("adds an open side to a one-sided set", () => {
    const only = even({ side: "rightOnly", completedAt: at(1) });
    const set = run(only, (s) => chooseSides(s, "both"));
    expect(openSides(set)).toEqual(["left"]);
    expect(readSide(set, "left")).toEqual({
      weightG: 20_000,
      reps: 8,
      completedAt: null,
    });
  });

  it("puts the left first when an open right only set gets a left", () => {
    const set = run(
      split(),
      (s) => chooseSides(s, "rightOnly"),
      (s) => chooseSides(s, "both"),
    );
    expect(set).toMatchObject({ side: "left", completedAt: null });
  });

  it("writes nothing when the choice is the same", () => {
    expect(chooseSides(split(), "both")).toEqual({});
    expect(chooseSides(even(), "even")).toEqual({});
  });
});

describe("closeOpenSide", () => {
  it("leaves out sets that are done, even or empty", () => {
    const both = run(split(), log("left", 1), log("right", 2));
    for (const set of [both, even(), even({ completedAt: at(1) }), split()])
      expect(closeOpenSide(set)).toBeNull();
  });

  it("keeps the done side alone", () => {
    const set = run(split(), log("right", 1), (s) => closeOpenSide(s) ?? {});
    expect(set).toEqual(
      even({
        side: "rightOnly",
        weightG: 18_000,
        reps: 7,
        completedAt: at(1),
      }),
    );
  });
});

describe("numbers of a logged set", () => {
  it("ignores an open side's plan", () => {
    const set = split({ completedAt: at(1), otherReps: 12 });
    expect(setReps(set)).toBe(8);
    expect(betterLift(set)).toEqual({ weightG: 20_000, reps: 8 });
  });

  it("ignores an open first side in a row that isn't swapped yet", () => {
    const set = split({
      weightG: 30_000,
      otherWeightG: 18_000,
      otherReps: 7,
      otherCompletedAt: at(2),
    });
    expect(betterLift(set)).toEqual({ weightG: 18_000, reps: 7 });
    expect(setReps(set)).toBe(7);
    expect(setVolumeG(set, 2)).toBe(126_000);
  });

  it("takes the better side once both are done", () => {
    const done = { completedAt: at(1), otherCompletedAt: at(2) };
    expect(setReps(split({ ...done, otherReps: 12 }))).toBe(12);
    expect(
      betterLift(split({ ...done, otherWeightG: 21_000, otherReps: 8 })),
    ).toEqual({ weightG: 21_000, reps: 8 });
    // Less assistance is better.
    expect(
      betterLift(split({ ...done, weightG: -20_000, otherWeightG: -10_000 })),
    ).toEqual({ weightG: -10_000, reps: 7 });
  });
});

describe("the side up next", () => {
  const done = (first: "left" | "right", a: number, b: number) =>
    run(split(), log(first, a), log(first === "left" ? "right" : "left", b));

  it("starts with the left", () => {
    expect(sideUpNext([split(), split()])).toBe("left");
    expect(sidesToShow([split(), split()])).toEqual(["left", "left"]);
  });

  it("alternates from the side logged last", () => {
    const half = run(split(), log("left", 1));
    expect(sideUpNext([half, split()])).toBe("right");
    expect(sidesToShow([half, split()])).toEqual(["right", "left"]);
    expect(sideUpNext([done("left", 1, 2), split()])).toBe("left");
    expect(sideUpNext([done("right", 1, 2), split()])).toBe("right");
  });

  it("stays on a side when the other has none left", () => {
    const extra = even({ side: "leftOnly" });
    expect(sideUpNext([done("right", 1, 2), extra])).toBe("left");
    expect(sideUpNext([done("left", 1, 2), extra, extra])).toBe("left");
    expect(
      sideUpNext([done("left", 1, 2), run(extra, log("left", 3)), extra]),
    ).toBe("left");
  });

  it("is null for even sets and when all is done", () => {
    expect(sideUpNext([even(), even({ completedAt: at(1) })])).toBeNull();
    expect(sideUpNext([done("left", 1, 2)])).toBeNull();
    expect(sidesToShow([even(), split()])).toEqual([null, "left"]);
  });
});

describe("fillSide", () => {
  it("reads the same side, and an even or one-sided set for either", () => {
    const right = run(split(), log("right", 1));
    expect(fillSide(right, "left")).toEqual({ weightG: 20_000, reps: 8 });
    expect(fillSide(right, "right")).toEqual({ weightG: 18_000, reps: 7 });
    const numbers = { weightG: 20_000, reps: 8 };
    expect(fillSide(even(), "right")).toEqual(numbers);
    expect(fillSide(even({ side: "leftOnly" }), "right")).toEqual(numbers);
    expect(fillSide(split(), null)).toEqual(numbers);
  });
});
