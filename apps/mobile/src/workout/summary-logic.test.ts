import { EVEN_SET, emptyExercisePrBests, epley1RM } from "@lite/core";
import { describe, expect, it } from "vitest";
import { oneRmLabel } from "../friends/stats";
import {
  bestsOf,
  dialCentre,
  dialLaps,
  earnedReps,
  minutesBetween,
  recordRows,
  timeRange,
} from "./summary-logic";

// Local times, like the screens.
const at = (y: number, m: number, d: number, h = 0, min = 0) =>
  new Date(y, m - 1, d, h, min).getTime();

describe("labels", () => {
  it("counts whole minutes, never below 0", () => {
    expect(minutesBetween(at(2026, 12, 16, 19), at(2026, 12, 16, 19, 41))).toBe(
      41,
    );
    expect(minutesBetween(at(2026, 12, 16, 19), at(2026, 12, 16, 18))).toBe(0);
  });

  it("names the days when a workout runs past midnight", () => {
    expect(timeRange(at(2026, 12, 16, 19), at(2026, 12, 16, 19, 41))).toBe(
      "19:00 to 19:41",
    );
    expect(timeRange(at(2026, 12, 16, 9, 5), at(2026, 12, 16, 9, 50))).toBe(
      "09:05 to 09:50",
    );
    // The phone test's workout: opened one evening, finished the next.
    expect(timeRange(at(2026, 12, 21, 1, 13), at(2026, 12, 22, 1, 30))).toBe(
      "21 Dec 01:13 to 22 Dec 01:30",
    );
  });

  it("lights the outer ring for the first hour and the inner ring for the second", () => {
    expect(dialLaps(41)).toEqual([41, 0]);
    expect(dialLaps(72)).toEqual([60, 12]);
    expect(dialLaps(200)).toEqual([60, 60]);
  });

  it("shows hours in the dial from an hour up", () => {
    expect(dialCentre(41)).toEqual({ value: "41", unit: "min" });
    expect(dialCentre(60)).toEqual({ value: "1:00", unit: "hours" });
    expect(dialCentre(1458)).toEqual({ value: "24:18", unit: "hours" });
  });
});

const lift = (weightG: number | null, reps: number | null) => ({
  ...EVEN_SET,
  completedAt: "2026-12-20T09:00:00.000Z",
  weightG,
  reps,
  durationS: null,
  distanceM: null,
});
const time = (durationS: number) => ({ ...lift(null, null), durationS });

describe("records", () => {
  it("computes bests the way core's detector does", () => {
    expect(
      bestsOf(
        [lift(80_000, 8), lift(85_000, 1), lift(null, 12), time(72), time(65)],
        1,
        false,
      ),
    ).toEqual({
      weight: 85_000,
      oneRm: 80_000 * 38,
      volume: 640_000,
      reps: 12,
      duration: 72,
      distance: null,
      bothSidesVolume: 1_280_000,
      hasSplitSet: false,
      helpedReps: [],
    });
  });

  it("takes the better side of a split set and adds both in volume", () => {
    const split = {
      ...lift(20_000, 8),
      side: "left" as const,
      otherWeightG: 17_500,
      otherReps: 10,
      otherCompletedAt: "2026-12-20T10:01:00.000Z",
    };
    expect(bestsOf([split], 1, false)).toMatchObject({
      weight: 20_000,
      reps: 10,
      volume: 335_000,
      hasSplitSet: true,
    });
  });

  it("counts both sides in volume only", () => {
    const sets = [lift(20_000, 10)];
    const one = bestsOf(sets, 1, false);
    expect(one.volume).toBe(200_000);
    expect(bestsOf(sets, 2, false)).toEqual({ ...one, volume: 400_000 });
  });

  it("gives one before/after row per record kind, in core's order", () => {
    const before = {
      ...emptyExercisePrBests(),
      weight: 77_500,
      oneRm: 77_500 * 38,
    };
    const after = bestsOf([lift(80_000, 8)], 1, false);
    expect(recordRows(["oneRm", "weight"], before, after, "kg")).toEqual([
      {
        kind: "weight",
        label: "Weight",
        before: "77.5",
        after: "80",
        unit: "kg",
      },
      {
        kind: "oneRm",
        label: "Estimated max",
        before: "98",
        after: "101.5",
        unit: "kg",
      },
    ]);
    expect(recordRows(["reps"], before, after, "kg")).toEqual([
      { kind: "reps", label: "Reps", before: null, after: "8", unit: "reps" },
    ]);
    expect(recordRows(["reps"], before, { ...after, reps: 1 }, "kg")).toEqual([
      { kind: "reps", label: "Reps", before: null, after: "1", unit: "rep" },
    ]);
  });

  it("rounds an estimated max like every other screen", () => {
    const after = bestsOf([lift(100_000, 5)], 1, false);
    const row = (unit: "kg" | "lb") =>
      recordRows(["oneRm"], emptyExercisePrBests(), after, unit)[0]?.after;
    for (const unit of ["kg", "lb"] as const)
      expect(`Estimated max ${row(unit)}\u00a0${unit}`).toBe(
        oneRmLabel(epley1RM(100_000, 5), unit),
      );
    expect(row("kg")).toBe("116.5");
    expect(row("lb")).toBe("257");
  });

  it("compares both sides in a volume row once a split set is involved", () => {
    const even = (weightG: number) => bestsOf([lift(weightG, 8)], 1, false);
    const split = (weightG: number) =>
      bestsOf(
        [
          {
            ...lift(weightG, 8),
            side: "left" as const,
            otherWeightG: weightG,
            otherReps: 8,
            otherCompletedAt: "2026-12-20T10:01:00.000Z",
          },
        ],
        1,
        false,
      );
    const row = (before: typeof even, after: typeof even) =>
      recordRows(["volume"], before(20_000), after(22_000), "kg")[0];
    expect(row(even, split)).toMatchObject({ before: "320", after: "352" });
    expect(row(split, even)).toMatchObject({ before: "320", after: "352" });
    expect(row(even, even)).toMatchObject({ before: "160", after: "176" });
  });

  it("shows a time record as clock times with no unit", () => {
    const before = { ...emptyExercisePrBests(), duration: 45 };
    const after = bestsOf([time(72)], 1, false);
    expect(recordRows(["duration"], before, after, "kg")).toEqual([
      {
        kind: "duration",
        label: "Time",
        before: "0:45",
        after: "1:12",
        unit: "",
      },
    ]);
  });

  // Kilos and reps in the order they were logged, with help below 0. "reps" marks a reps record.
  type Logged = [kg: number, reps: number, record?: "reps"];
  const repsRow = (earlier: Logged[], today: Logged[]) => {
    const logged = (sets: Logged[]) =>
      sets.map(([kg, reps, record], i) => ({
        ...lift(kg * 1000, reps),
        completedAt: `2026-12-20T09:0${i}:00.000Z`,
        prKinds: record ? [record] : [],
      }));
    const before = bestsOf(logged(earlier), 1, true);
    // The list on the screen isn't always in the order they were logged.
    const sets = logged(today).reverse();
    return recordRows(
      ["reps"],
      before,
      bestsOf(sets, 1, true),
      "kg",
      earnedReps(sets, before),
    ).map((r) => [r.label, r.before, r.after]);
  };

  it("names the help of a reps record, and the old best before today", () => {
    expect(
      repsRow(
        [[-20, 8]],
        [
          [-20, 9, "reps"],
          [-20, 10, "reps"],
        ],
      ),
    ).toEqual([["Reps, 20 kg\u00a0help", "8", "10"]]);
  });

  it("shows a reps record that beat a set from the same workout", () => {
    expect(
      repsRow(
        [[-20, 8]],
        [
          [-30, 12],
          [-30, 13, "reps"],
        ],
      ),
    ).toEqual([["Reps, 30 kg\u00a0help", "12", "13"]]);
    expect(
      repsRow(
        [],
        [
          [-20, 8],
          [-20, 9, "reps"],
        ],
      ),
    ).toEqual([["Reps, 20 kg\u00a0help", "8", "9"]]);
  });

  it("never shows a reps record as a drop", () => {
    expect(
      repsRow(
        [[0, 10]],
        [
          [-20, 15],
          [-20, 16, "reps"],
          [0, 5],
        ],
      ),
    ).toEqual([["Reps, 20 kg\u00a0help", "15", "16"]]);
  });

  it("beats a set from another entry of the exercise, and leaves that entry's records to it", () => {
    const set = (minute: number, reps: number, ...prKinds: string[]) => ({
      ...lift(-20_000, reps),
      completedAt: `2026-12-20T09:0${minute}:00.000Z`,
      prKinds,
    });
    const first = [set(1, 8), set(2, 9, "reps")];
    const second = [set(3, 10, "reps")];
    const all = [...first, ...second];
    const none = emptyExercisePrBests();
    expect(earnedReps(all, none, first)).toMatchObject({ before: 8, reps: 9 });
    expect(earnedReps(all, none, second)).toMatchObject({
      before: 9,
      reps: 10,
    });
  });

  it("shows the side with more reps when both had the same help", () => {
    const before = bestsOf([lift(-20_000, 8)], 1, true);
    const split = {
      ...lift(-20_000, 9),
      side: "left" as const,
      otherWeightG: -20_000,
      otherReps: 10,
      otherCompletedAt: "2026-12-20T09:00:00.000Z",
      prKinds: ["reps"],
    };
    expect(earnedReps([split], before)).toMatchObject({ before: 8, reps: 10 });
  });
});
