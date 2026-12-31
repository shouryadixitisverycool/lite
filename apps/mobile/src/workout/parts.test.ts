import type { SideName } from "@lite/core";
import { describe, expect, it } from "vitest";
import {
  bestSide,
  isDone,
  isLogged,
  loggedAt,
  nextLayout,
  nextPart,
  onSide,
  parsePartKey,
  partKey,
  partsOf,
  sideToShow,
} from "./parts";

const even = (id: string, completedAt: string | null = null) => ({
  id,
  completedAt,
});
/** A split set whose left side was logged at `l` and its right side at `r`. */
const split = (
  id: string,
  l: string | null = null,
  r: string | null = null,
) => {
  const leftFirst = l !== null && (r === null || l <= r);
  const first = leftFirst || (l === null && r === null) ? "left" : "right";
  return {
    id,
    side: first as SideName,
    weightG: first === "left" ? 20_000 : 18_000,
    reps: first === "left" ? 8 : 7,
    completedAt: first === "left" ? l : r,
    otherWeightG: first === "left" ? 18_000 : 20_000,
    otherReps: first === "left" ? 7 : 8,
    otherCompletedAt: first === "left" ? r : l,
  };
};

describe("the parts of a set", () => {
  it("has one for an even set and one per side, left first", () => {
    expect(partsOf(even("a"))).toEqual([null]);
    expect(partsOf(split("a"))).toEqual(["left", "right"]);
    // The right side was first, so it's the one in the set's own fields.
    expect(partsOf(split("a", null, "1"))).toEqual(["left", "right"]);
    expect(partsOf({ completedAt: null, side: "rightOnly" })).toEqual([
      "right",
    ]);
  });

  it("is done with every side logged, and logged with one", () => {
    const half = split("a", null, "1");
    expect([isDone(half), isLogged(half)]).toEqual([false, true]);
    const whole = split("a", "2", "1");
    expect([isDone(whole), loggedAt(whole)]).toEqual([true, "2"]);
    expect(isLogged(split("a"))).toBe(false);
    expect(isDone({ completedAt: "1", side: "leftOnly" })).toBe(true);
  });

  it("reads one side's numbers and time", () => {
    const set = split("a", null, "1");
    expect(onSide(set, "right")).toMatchObject({
      weightG: 18_000,
      reps: 7,
      completedAt: "1",
    });
    expect(onSide(set, "left")).toMatchObject({
      weightG: 20_000,
      reps: 8,
      completedAt: null,
    });
    expect(onSide(set, null)).toBe(set);
  });

  it("names a part and reads the name back", () => {
    for (const side of [null, "left", "right"] as const) {
      const part = { setId: "0193c8a1-0000", side };
      expect(parsePartKey(partKey(part))).toEqual(part);
    }
  });

  it("shows a record on the side with the better lift", () => {
    expect(bestSide(split("a", "1", "2"))).toBe("left");
    expect(bestSide(split("a", "2", "1"))).toBe("left");
    expect(bestSide(split("a", null, "1"))).toBe("right");
    expect(bestSide(even("a", "1"))).toBeNull();
  });
});

describe("nextPart", () => {
  it("goes back and forth between the sides, whichever you start with", () => {
    expect(nextPart([split("a"), split("b")])).toEqual({
      setId: "a",
      side: "left",
    });
    expect(nextPart([split("a", null, "1"), split("b")])).toEqual({
      setId: "a",
      side: "left",
    });
    // You did the right side first, so it's first in the next set too.
    expect(nextPart([split("a", "2", "1"), split("b")])).toEqual({
      setId: "b",
      side: "right",
    });
  });

  it("finishes a set's other side before a warm-up you skipped", () => {
    expect(nextPart([even("w"), split("a", "1")])).toEqual({
      setId: "a",
      side: "right",
    });
    expect(nextPart([even("w"), split("a", "1", "2")])).toEqual({
      setId: "w",
      side: null,
    });
  });

  it("offers the side that's next when a drop was logged before its set", () => {
    const b = split("b");
    const sets = [split("a", "1"), b, { ...even("d", "2"), type: "drop" }];
    expect(nextPart(sets)).toEqual({ setId: "b", side: "right" });
    // The deck shows the same side when you pick the set.
    expect(sideToShow(sets, b)).toBe("right");
  });

  it("goes to a drop once its set is done, also with an earlier set open", () => {
    const drop = { ...even("d"), type: "drop" };
    expect(nextPart([split("a"), split("b", "1", "2"), drop])).toEqual({
      setId: "d",
      side: null,
    });
    expect(nextPart([split("a"), split("b", "1"), drop])).toEqual({
      setId: "a",
      side: "right",
    });
    // The drop went first, so its set is what's left of the two.
    const done = { ...even("d", "1"), type: "drop" };
    expect(nextPart([even("a"), split("b"), done])).toEqual({
      setId: "b",
      side: "left",
    });
  });

  it("takes even sets in order and ends with nothing", () => {
    expect(nextPart([even("a", "1"), even("b"), split("c")])).toEqual({
      setId: "b",
      side: null,
    });
    expect(nextPart([even("a", "1"), split("b", "2", "3")])).toBeNull();
    expect(nextPart([])).toBeNull();
  });
});

describe("sideToShow", () => {
  it("shows the side you picked, else the open one", () => {
    const half = split("a", "1");
    expect(sideToShow([half], half)).toBe("right");
    expect(sideToShow([half], half, "left")).toBe("left");
  });

  it("shows the side logged last once both are", () => {
    const whole = split("a", "1", "2");
    expect(sideToShow([whole], whole)).toBe("right");
  });

  it("shows the only side, even after the other one was picked", () => {
    const one = { completedAt: null, side: "rightOnly" as const };
    expect(sideToShow([one], one, "left")).toBe("right");
    expect(sideToShow([even("a")], even("a"), "left")).toBeNull();
  });
});

describe("nextLayout", () => {
  const start = (
    layout: "even" | "both" | "leftOnly",
    saved = true,
  ): { layout: typeof layout; saved: boolean } => ({ layout, saved });
  const logged = <S extends object>(set: S) => ({ ...set, completedAt: "1" });
  const one = { completedAt: null, side: "leftOnly" as const };
  const drop = { ...even("d"), type: "drop" };

  it("is like the open set before it, whatever the exercise says", () => {
    expect(nextLayout([split("a")], start("even"))).toBe("both");
    expect(nextLayout([even("a")], start("both"))).toBe("even");
    expect(nextLayout([one, drop], start("even"))).toBe("leftOnly");
  });

  it("goes back to what you set once that one is logged", () => {
    expect(nextLayout([logged(split("a"))], start("even"))).toBe("even");
    expect(nextLayout([logged(even("a"))], start("leftOnly"))).toBe("leftOnly");
    expect(nextLayout([], start("both"))).toBe("both");
  });

  it("follows the last set that says something when nothing is set", () => {
    const done = [logged(split("a")), logged(one), logged(drop)];
    expect(nextLayout(done, start("even", false))).toBe("both");
    expect(nextLayout([logged(even("a"))], start("both", false))).toBe("even");
    expect(nextLayout([logged(one)], start("both", false))).toBe("both");
  });
});
