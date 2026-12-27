import type { GroupRecap, Recap } from "@lite/core";
import { describe, expect, it } from "vitest";
import {
  comparedWith,
  daysPerMonth,
  groupSummary,
  groupTitle,
  monthWeeks,
  mostOf,
  periodFromParams,
  recapStats,
  recapTime,
  recapTitle,
  shiftPeriod,
} from "./logic";

const NOW = new Date(2026, 11, 23, 12).getTime();
const december = { kind: "month", year: 2026, month: 12 } as const;
const november = { kind: "month", year: 2026, month: 11 } as const;
const MIN = 60_000;

const totals = (over: Partial<Recap["totals"]> = {}): Recap["totals"] => ({
  workouts: 10,
  durationMs: 580 * MIN,
  volumeG: 38_400_000,
  sets: 100,
  records: 6,
  ...over,
});
const previous = (
  over: Partial<Record<keyof Recap["totals"], [number, number | null]>> = {},
  bounds: Partial<NonNullable<Recap["previous"]>> = {},
): NonNullable<Recap["previous"]> => {
  const of = (key: keyof Recap["totals"], or: [number, number | null]) => {
    const [delta, percent] = over[key] ?? or;
    return { delta, percent };
  };
  return {
    period: november,
    startMs: new Date(2026, 10, 1).getTime(),
    endMs: new Date(2026, 10, 23, 12).getTime(),
    totals: totals(),
    change: {
      workouts: of("workouts", [2, 25]),
      durationMs: of("durationMs", [65 * MIN, 12.6]),
      volumeG: of("volumeG", [4_100_000, 12]),
      sets: of("sets", [0, 0]),
      records: of("records", [-1, -14]),
    },
    ...bounds,
  };
};
const labels = (recap: Pick<Recap, "totals" | "previous">) =>
  recapStats(recap, "kg").map((s) => s.label);

describe("periods", () => {
  it("reads a link, and falls back to this month for a bad one", () => {
    const from = (year?: string, month?: string) =>
      periodFromParams({ ...(year && { year }), ...(month && { month }) }, NOW);
    expect(from()).toEqual(december);
    expect(from("2026", "11")).toEqual(november);
    expect(from("2025")).toEqual({ kind: "year", year: 2025 });
    // The server's clock can already be in January.
    expect(from("2027", "1")).toEqual({ kind: "month", year: 2027, month: 1 });
    for (const [y, m] of [
      ["2028"],
      ["2026", "13"],
      ["2026", "x"],
      ["nope", "3"],
      ["3", "3"],
    ])
      expect(from(y, m)).toEqual(december);
  });

  it("steps over the new year", () => {
    expect(shiftPeriod(december, 1)).toEqual({
      kind: "month",
      year: 2027,
      month: 1,
    });
    expect(shiftPeriod({ kind: "month", year: 2026, month: 1 }, -1)).toEqual({
      kind: "month",
      year: 2025,
      month: 12,
    });
    expect(shiftPeriod({ kind: "year", year: 2026 }, -1).year).toBe(2025);
  });

  it("titles a period by whether it's over", () => {
    expect(recapTitle({ period: december, status: "partial" }, NOW)).toBe(
      "December so far",
    );
    const january = { kind: "month", year: 2027, month: 1 } as const;
    expect(recapTitle({ period: january, status: "upcoming" }, NOW)).toBe(
      "January 2027",
    );
    expect(recapTitle({ period: november, status: "complete" }, NOW)).toBe(
      "November",
    );
    const old = { kind: "month", year: 2025, month: 12 } as const;
    expect(recapTitle({ period: old, status: "complete" }, NOW)).toBe(
      "December 2025",
    );
    expect(groupTitle(december, NOW)).toBe("December, all of you");
    expect(groupTitle(old, NOW)).toBe("Dec 2025, all of you");
  });
});

describe("recapStats", () => {
  it("shows the numbers with their change", () => {
    expect(
      recapStats({ totals: totals(), previous: previous() }, "kg"),
    ).toEqual([
      { value: "10", label: "workouts, 2 more" },
      { value: "9 h 40 min", label: "1 h 5 min more" },
      { value: "38.4k kg", label: "12% more" },
      { value: "6", label: "records, 1 fewer" },
    ]);
    expect(
      recapStats({ totals: totals(), previous: null }, "lb")[2]?.value,
    ).toContain("lb");
  });

  it("has nothing to compare in a first month", () => {
    expect(
      labels({ totals: totals({ workouts: 1, records: 1 }), previous: null }),
    ).toEqual(["workout", "trained", "lifted", "record"]);
  });

  it("says when nothing changed, and skips percentages of nearly nothing", () => {
    const same = previous({
      workouts: [0, 0],
      durationMs: [20_000, 0.1],
      volumeG: [10_000, 0.2],
      records: [0, null],
    });
    expect(labels({ totals: totals(), previous: same })).toEqual([
      "workouts, same",
      "about the same time",
      "about the same weight",
      "records, same",
    ]);
    for (const percent of [null, 4000])
      expect(
        labels({
          totals: totals(),
          previous: previous({ volumeG: [2_000_000, percent] }),
        })[2],
      ).toBe("2,000 kg more");
  });

  it("drops the minutes from 100 hours on", () => {
    expect(recapTime(99 * 60 * MIN + 5 * MIN)).toBe("99 h 5 min");
    expect(recapTime(142 * 60 * MIN + 20 * MIN)).toBe("142 h");
    expect(recapTime(0)).toBe("0 min");
  });
});

describe("comparedWith", () => {
  it("stays in the period at midnight on its first day", () => {
    const at = (bounds: Partial<NonNullable<Recap["previous"]>>) =>
      comparedWith({ previous: previous({}, bounds), status: "partial" }, NOW);
    const november1 = new Date(2026, 10, 1).getTime();
    expect(at({ startMs: november1, endMs: november1 })).toBe(
      "Compared with 1 November",
    );
    const year = {
      period: { kind: "year", year: 2025 },
      startMs: new Date(2025, 0, 1).getTime(),
    } as const;
    for (const hour of [0, 12])
      expect(at({ ...year, endMs: new Date(2025, 0, 1, hour).getTime() })).toBe(
        "Compared with 1 January 2025",
      );
  });

  it("names the days while the period lasts", () => {
    const at = (endMs: number) =>
      comparedWith(
        { previous: previous({}, { endMs }), status: "partial" },
        NOW,
      );
    expect(at(new Date(2026, 10, 23, 12).getTime())).toBe(
      "Compared with 1 to 23 November",
    );
    expect(at(new Date(2026, 10, 1, 9).getTime())).toBe(
      "Compared with 1 November",
    );
    // Cut at midnight: the last day counted is the one before.
    expect(at(new Date(2026, 11, 1).getTime())).toBe(
      "Compared with 1 to 30 November",
    );
    expect(
      comparedWith(
        {
          previous: previous(
            {},
            {
              period: { kind: "year", year: 2025 },
              endMs: new Date(2025, 11, 23, 12).getTime(),
            },
          ),
          status: "partial",
        },
        NOW,
      ),
    ).toBe("Compared with 1 January to 23 December 2025");
  });

  it("names the whole period once it's over, and nothing without one", () => {
    expect(
      comparedWith({ previous: previous(), status: "complete" }, NOW),
    ).toBe("Compared with November");
    expect(comparedWith({ previous: null, status: "partial" }, NOW)).toBeNull();
  });
});

describe("calendars", () => {
  it("lays a month out from Monday", () => {
    const weeks = monthWeeks(2026, 12, ["2026-12-01", "2026-12-31"]);
    expect(weeks).toHaveLength(5);
    expect(weeks.every((w) => w.length === 7)).toBe(true);
    expect(weeks[0]?.slice(0, 2)).toEqual([null, { day: 1, trained: true }]);
    expect(weeks[4]?.[3]).toEqual({ day: 31, trained: true });
    expect(weeks[4]?.[4]).toBeNull();
    // February 2027 starts on a Monday and fills exactly four weeks.
    expect(monthWeeks(2027, 2, [])).toHaveLength(4);
  });

  it("counts the trained days of each month", () => {
    const counts = daysPerMonth(["2026-01-03", "2026-01-09", "2026-12-31"]);
    expect(counts).toHaveLength(12);
    expect([counts[0], counts[1], counts[11]]).toEqual([2, 0, 1]);
  });
});

describe("the group", () => {
  const member = (userId: string, displayName: string, days: string[]) => ({
    owner: { userId, displayName },
    recap: { trainedDays: days },
  });
  const group = (over: object) =>
    ({
      members: [
        member("me", "Me", ["2026-12-01"]),
        member("jun", "Jun", ["2026-12-01", "2026-12-02"]),
        member("mira", "Mira", []),
      ],
      totals: totals({ workouts: 31 }),
      highlights: [],
      ...over,
    }) as unknown as GroupRecap;

  it("counts people and different days", () => {
    expect(groupSummary(group({}))).toBe(
      "workouts between the three of you, on 2 days",
    );
  });

  it("names who had the most, with ties, and skips what nobody scored on", () => {
    expect(
      mostOf(
        group({
          highlights: [
            { kind: "workouts", value: 9, ownerIds: ["me"] },
            { kind: "volumeG", value: 47_600_000, ownerIds: ["jun"] },
            { kind: "records", value: 6, ownerIds: ["jun", "me"] },
            {
              kind: "exerciseCount",
              value: 8,
              ownerIds: ["me", "jun", "mira"],
            },
          ],
        }),
        "me",
        "kg",
      ),
    ).toEqual([
      { label: "Weight lifted", who: "Jun", value: "47.6k kg" },
      { label: "Records", who: "Jun and You", value: "6" },
      { label: "Different exercises", who: "3 of you", value: "8" },
    ]);
  });
});
