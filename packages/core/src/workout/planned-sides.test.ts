import { describe, expect, it } from "vitest";
import { MAX_OP_FIELDS_BYTES } from "../protocol/constants.ts";
import { utf8ByteLength } from "../protocol/utf8.ts";
import { EVEN_SET } from "../sync/store.ts";
import {
  buildRightSides,
  createRightSideReader,
  planFromLogged,
  routineLeftLift,
  routineRightLifts,
} from "./planned-sides.ts";
import type { SplitFields } from "./split-sets.ts";

const AT = "2026-12-20T09:01:00.000Z";
const LATER = "2026-12-20T09:02:00.000Z";
const CURL = "0193c8a1-0000-7000-8000-000000000010";
const LUNGE = "0193c8a1-0000-7000-8000-000000000011";

/** The right was logged first. */
const split: SplitFields = {
  weightG: 20_000,
  reps: 8,
  completedAt: AT,
  side: "right",
  otherWeightG: 17_500,
  otherReps: 6,
  otherCompletedAt: LATER,
};

describe("planFromLogged", () => {
  it("puts the left first with nothing logged", () => {
    expect(planFromLogged(split)).toEqual({
      weightG: 17_500,
      reps: 6,
      completedAt: null,
      side: "left",
      otherWeightG: 20_000,
      otherReps: 8,
      otherCompletedAt: null,
    });
  });

  it("gives an open side the numbers of the logged one", () => {
    const half = {
      ...split,
      otherWeightG: null,
      otherReps: null,
      otherCompletedAt: null,
    };
    expect(planFromLogged(half)).toMatchObject({
      weightG: 20_000,
      reps: 8,
      otherWeightG: 20_000,
      otherReps: 8,
    });
  });

  it("keeps a one-sided set one-sided and an even one even", () => {
    const only: SplitFields = {
      ...EVEN_SET,
      weightG: 15_000,
      reps: 10,
      completedAt: AT,
      side: "leftOnly",
    };
    expect(planFromLogged(only)).toEqual({ ...only, completedAt: null });
    const even = { ...only, side: null };
    expect(planFromLogged(even)).toEqual({ ...even, completedAt: null });
  });
});

describe("a set's sides in a routine", () => {
  it("gives left and right whichever was logged first", () => {
    expect(routineLeftLift(split)).toEqual({ weightG: 17_500, reps: 6 });
    expect(routineRightLifts([split])).toEqual([{ weightG: 20_000, reps: 8 }]);
  });

  it("plans both sides for a one-sided set only beside one with both, and never for an even one", () => {
    const only: SplitFields = {
      ...EVEN_SET,
      weightG: 15_000,
      reps: 10,
      completedAt: AT,
      side: "leftOnly",
    };
    expect(routineLeftLift(only)).toEqual({ weightG: 15_000, reps: 10 });
    const even = { ...only, side: null };
    expect(routineRightLifts([only, even])).toEqual([null, null]);
    expect(routineRightLifts([split, only, even])).toEqual([
      { weightG: 20_000, reps: 8 },
      { weightG: 15_000, reps: 10 },
      null,
    ]);
  });
});

describe("rightSides", () => {
  const left = { weightG: 20_000, reps: 8 };
  const right = { weightG: 17_500, reps: 6 };

  it("numbers sets through every entry of an exercise and reads them back", () => {
    const items = buildRightSides([
      { exerciseId: CURL, sets: [left, left], rights: [null, right] },
      { exerciseId: LUNGE, sets: [left], rights: [right] },
      { exerciseId: CURL, sets: [left], rights: [right] },
    ]);
    expect(items.map((i) => [i.exerciseId, i.setNumber])).toEqual([
      [CURL, 2],
      [LUNGE, 1],
      [CURL, 3],
    ]);
    const read = createRightSideReader(items);
    expect(read(CURL, left)).toBeNull();
    expect(read(CURL, left)).toEqual(right);
    expect(read(LUNGE, left)).toEqual(right);
    expect(read(CURL, left)).toEqual(right);
  });

  it("skips an item whose set an older app changed, and still counts the set", () => {
    const read = createRightSideReader(
      buildRightSides([
        { exerciseId: CURL, sets: [left, left], rights: [right, right] },
      ]),
    );
    expect(read(CURL, { weightG: 22_500, reps: 8 })).toBeNull();
    expect(read(CURL, left)).toEqual(right);
  });

  it("leaves out the last ones over the size of one operation", () => {
    const sets = Array.from({ length: 200 }, () => left);
    const items = buildRightSides([
      { exerciseId: CURL, sets, rights: sets.map(() => right) },
    ]);
    const size = (n: number) =>
      utf8ByteLength(
        JSON.stringify({
          rightSides: [...items, ...items.slice(0, 1)].slice(0, n),
        }),
      );
    expect(items.length).toBeGreaterThan(100);
    expect(items.at(-1)?.setNumber).toBe(items.length);
    expect(size(items.length)).toBeLessThanOrEqual(MAX_OP_FIELDS_BYTES);
    // One more of the longest item wouldn't have fit.
    expect(size(items.length + 1) + 2).toBeGreaterThan(MAX_OP_FIELDS_BYTES);
  });
});
