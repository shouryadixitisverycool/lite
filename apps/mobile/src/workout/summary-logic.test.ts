import { emptyExercisePrBests } from "@lite/core";
import { describe, expect, it } from "vitest";
import {
  bestsOf,
  clockTime,
  dateLabel,
  dialLaps,
  groupByWeek,
  minutesBetween,
  recordRows,
  sinceLabel,
  thousands,
  volumeG,
  weekLabel,
  weekStart,
  weightRange,
} from "./summary-logic";

// Local times, like the screens.
const at = (y: number, m: number, d: number, h = 0, min = 0) =>
  new Date(y, m - 1, d, h, min).getTime();

describe("labels", () => {
  it("formats the date, clock time, thousands and minutes", () => {
    expect(dateLabel(at(2026, 12, 16, 19))).toBe("Wednesday 16 December");
    expect(clockTime(at(2026, 12, 16, 9, 5))).toBe("9:05");
    expect(thousands(4720)).toBe("4,720");
    expect(thousands(1_234_567)).toBe("1,234,567");
    expect(thousands(980)).toBe("980");
    expect(minutesBetween(at(2026, 12, 16, 19), at(2026, 12, 16, 19, 41))).toBe(
      41,
    );
    expect(minutesBetween(at(2026, 12, 16, 19), at(2026, 12, 16, 18))).toBe(0);
    expect(sinceLabel(at(2026, 12, 12, 9), at(2026, 12, 16, 19))).toBe(
      "Saturday",
    );
    expect(sinceLabel(at(2026, 12, 1, 9), at(2026, 12, 16, 19))).toBe("1 Dec");
  });

  it("lights the outer ring for the first hour and the inner ring for the second", () => {
    expect(dialLaps(41)).toEqual([41, 0]);
    expect(dialLaps(72)).toEqual([60, 12]);
    expect(dialLaps(200)).toEqual([60, 60]);
  });

  it("shows one weight or a range", () => {
    const s = (weightG: number | null) => ({ weightG, reps: 8 });
    expect(weightRange([s(80_000), s(80_000)], "kg")).toBe("80 kg");
    expect(weightRange([s(60_000), s(null), s(80_000)], "kg")).toBe(
      "60 to 80 kg",
    );
    expect(weightRange([s(null)], "kg")).toBeNull();
    expect(volumeG([s(80_000), { weightG: 50_000, reps: null }])).toBe(640_000);
  });
});

describe("weeks", () => {
  it("starts weeks on Monday", () => {
    expect(weekStart(at(2026, 12, 16, 19))).toBe(at(2026, 12, 14));
    expect(weekStart(at(2026, 12, 20, 23))).toBe(at(2026, 12, 14));
    expect(weekStart(at(2026, 12, 14))).toBe(at(2026, 12, 14));
  });

  it("names this week, a week in one month, across months and in another year", () => {
    const now = at(2026, 12, 16, 19);
    expect(weekLabel(at(2026, 12, 14), now)).toBe("This week");
    expect(weekLabel(at(2026, 12, 7), now)).toBe("7 to 13 December");
    expect(weekLabel(at(2026, 11, 30), now)).toBe("30 November to 6 December");
    expect(weekLabel(at(2025, 12, 29), now)).toBe(
      "29 December 2025 to 4 January",
    );
    expect(weekLabel(at(2025, 12, 1), now)).toBe("1 to 7 December 2025");
  });

  it("groups newest-first rows by week", () => {
    const rows = [at(2026, 12, 16), at(2026, 12, 14), at(2026, 12, 12)].map(
      (startedAtMs) => ({ startedAtMs }),
    );
    expect(
      groupByWeek(rows, at(2026, 12, 16)).map((g) => [g.title, g.data.length]),
    ).toEqual([
      ["This week", 2],
      ["7 to 13 December", 1],
    ]);
  });
});

describe("records", () => {
  it("computes bests the way core's detector does", () => {
    expect(
      bestsOf([
        { weightG: 80_000, reps: 8 },
        { weightG: 85_000, reps: 1 },
        { weightG: null, reps: 12 },
      ]),
    ).toEqual({
      weight: 85_000,
      oneRm: 80_000 * 38,
      volume: 640_000,
      reps: 12,
      duration: null,
      distance: null,
    });
  });

  it("gives one before/after row per record kind, in core's order", () => {
    const before = {
      ...emptyExercisePrBests(),
      weight: 77_500,
      oneRm: 77_500 * 38,
    };
    const after = bestsOf([{ weightG: 80_000, reps: 8 }]);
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
        after: "101",
        unit: "kg",
      },
    ]);
    expect(recordRows(["reps"], before, after, "kg")).toEqual([
      { kind: "reps", label: "Reps", before: null, after: "8", unit: "reps" },
    ]);
  });
});
