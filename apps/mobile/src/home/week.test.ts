import { describe, expect, it } from "vitest";
import { perWeek, shortDate, weekDays, weekStreak } from "./week";

// Local times, like the screens.
const at = (y: number, m: number, d: number, h = 0) =>
  new Date(y, m - 1, d, h).getTime();
const row = (startedAtMs: number, sets = 10) => ({ startedAtMs, sets });
const now = at(2026, 12, 16, 19); // Wednesday

describe("weekDays", () => {
  it("adds up sets per day of this week, Monday first, and leaves rest days null", () => {
    const rows = [
      row(at(2026, 12, 16, 7), 4),
      row(at(2026, 12, 16, 18), 6),
      row(at(2026, 12, 14, 19), 14),
      row(at(2026, 12, 13, 19), 9), // last Sunday
    ];
    expect(weekDays(rows, now)).toEqual([14, null, 10, null, null, null, null]);
  });

  it("marks a day with a workout of no logged sets as 0, not rest", () => {
    expect(weekDays([row(at(2026, 12, 20, 10), 0)], now)[6]).toBe(0);
  });
});

describe("perWeek", () => {
  it("counts workouts in the last eight weeks, oldest first", () => {
    const rows = [
      row(at(2026, 12, 16)),
      row(at(2026, 12, 14)),
      row(at(2026, 12, 9)),
      row(at(2026, 10, 26)), // first week shown
      row(at(2026, 10, 25)), // too old
    ];
    const weeks = perWeek(rows, now);
    expect(weeks).toHaveLength(8);
    expect(weeks[0]).toEqual({ startMs: at(2026, 10, 26), count: 1 });
    expect(weeks.map((w) => w.count)).toEqual([1, 0, 0, 0, 0, 0, 1, 2]);
    expect(weeks[7]?.startMs).toBe(at(2026, 12, 14));
  });

  it("keeps week starts at local midnight across a DST change", () => {
    // Europe and the US change clocks in late October and early November.
    for (const w of perWeek([], at(2026, 11, 18))) {
      expect(new Date(w.startMs).getHours()).toBe(0);
      expect(new Date(w.startMs).getDay()).toBe(1);
    }
  });
});

describe("weekStreak", () => {
  it("counts weeks in a row up to this week", () => {
    const rows = [at(2026, 12, 15), at(2026, 12, 8), at(2026, 12, 1)].map((t) =>
      row(t),
    );
    expect(weekStreak(rows, now)).toBe(3);
  });

  it("doesn't break the streak on a week with nothing yet", () => {
    const rows = [at(2026, 12, 8), at(2026, 12, 1)].map((t) => row(t));
    expect(weekStreak(rows, now)).toBe(2);
  });

  it("stops at a gap", () => {
    const rows = [at(2026, 12, 15), at(2026, 12, 1)].map((t) => row(t));
    expect(weekStreak(rows, now)).toBe(1);
    expect(weekStreak([], now)).toBe(0);
  });
});

it("formats the chart's first week", () => {
  expect(shortDate(at(2026, 10, 26))).toBe("26 Oct");
});
