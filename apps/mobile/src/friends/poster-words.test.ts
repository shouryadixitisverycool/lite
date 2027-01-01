import type { FriendBestSet } from "@lite/core";
import { describe, expect, it } from "vitest";
import { bestWords, fitted } from "./poster-words";

const best = (set: Partial<FriendBestSet["set"]>) =>
  ({
    exerciseId: "x",
    set: {
      weightG: null,
      reps: null,
      durationS: null,
      distanceM: null,
      side: null,
      rightWeightG: null,
      rightReps: null,
      ...set,
    },
  }) as unknown as FriendBestSet;
const says = (set: Partial<FriendBestSet["set"]>, unit: "kg" | "lb" = "kg") => {
  const { big, unit: of, rest } = bestWords(best(set), unit);
  return [big, of, rest];
};

describe("bestWords", () => {
  it("puts the weight first, in your unit and without it", () => {
    expect(says({ weightG: 82_500, reps: 5 })).toEqual(["82.5", "", "5 reps"]);
    expect(says({ weightG: 100_000, reps: 1 }, "lb")).toEqual([
      "220.46",
      "",
      "1 rep",
    ]);
  });

  it("puts reps, a distance or a time first when there's no weight", () => {
    expect(says({ reps: 12 })).toEqual(["12", "reps", null]);
    expect(says({ weightG: 0, reps: 12 })).toEqual(["12", "reps", null]);
    expect(says({ durationS: 125 })).toEqual(["2:05", "", null]);
    expect(says({ durationS: 45, weightG: 10_000 })).toEqual([
      "10",
      "",
      "45 s",
    ]);
    expect(says({ distanceM: 5250, durationS: 1500 })).toEqual([
      "5.25",
      "km",
      "25:00",
    ]);
  });

  it("doesn't take help on a machine for weight lifted", () => {
    expect(says({ weightG: -20_000, reps: 8 })).toEqual([
      "8",
      "reps",
      "20 kg\u00a0help",
    ]);
  });

  it("still says something of a set without numbers", () => {
    expect(says({})).toEqual(["Done", "", null]);
  });
});

it("fits a text to its width", () => {
  expect(fitted("80", 170, 72)).toBe(72);
  expect(fitted("1:02:05", 170, 72)).toBeLessThan(50);
  expect(fitted("a".repeat(100), 170, 72)).toBe(24);
});
