import type { GroupRecap, Recap } from "@lite/core";
import { describe, expect, it } from "vitest";
import {
  bestThings,
  canStep,
  compareLine,
  groupTitle,
  heatOfRecap,
  monthIn,
  monthWeeks,
  periodFromParams,
  recapTime,
  recapTitle,
  shiftPeriod,
  togetherLine,
  totalsOf,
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
const recap = (over: object = {}): Recap =>
  ({
    period: december,
    status: "partial",
    startMs: new Date(2026, 11, 1).getTime(),
    endMs: new Date(2027, 0, 1).getTime(),
    isFirst: false,
    totals: totals(),
    previous: null,
    bestLifts: [],
    muscles: [],
    trainedDays: [],
    exerciseCount: 0,
    ...over,
  }) as unknown as Recap;
const november23 = new Date(2026, 10, 23, 12).getTime();
const earlier = (delta: number, over: object = {}) => ({
  period: november,
  endMs: november23,
  totals: totals(),
  change: { workouts: { delta, percent: null } },
  ...over,
});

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

  it("goes from a year to this month, or to its December", () => {
    expect(monthIn({ kind: "year", year: 2026 }, NOW)).toEqual(december);
    expect(monthIn({ kind: "year", year: 2025 }, NOW)).toEqual({
      kind: "month",
      year: 2025,
      month: 12,
    });
    expect(monthIn(november, NOW)).toEqual(november);
  });

  it("steps back as far as anyone's first workout, and on once it's over", () => {
    const first = recap();
    const later = recap({ previous: earlier(0), status: "complete" });
    expect([canStep(first, -1), canStep(first, 1)]).toEqual([false, false]);
    expect([canStep(later, -1), canStep(later, 1)]).toEqual([true, true]);
    const group = {
      status: "partial",
      members: [{ recap: first }, { recap: later }],
    } as unknown as GroupRecap;
    expect([canStep(group, -1), canStep(group, 1)]).toEqual([true, false]);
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

describe("the words", () => {
  it("compares with the same days, or the whole month once it's over", () => {
    const line = (over: object) => compareLine(recap(over), NOW);
    expect(line({ previous: earlier(2) })).toBe("2 more than by 23 November");
    expect(line({ previous: earlier(-1), status: "complete" })).toBe(
      "1 fewer than in November",
    );
    expect(line({ previous: earlier(0), status: "complete" })).toBe(
      "As many as in November",
    );
    expect(line({ isFirst: true })).toBe("Your first month");
  });

  it("compares nothing in the first days, or with hardly any workouts", () => {
    const second = new Date(2026, 11, 2, 12).getTime();
    expect(compareLine(recap({ previous: earlier(2) }), second)).toBeNull();
    for (const over of [
      { previous: null },
      { previous: earlier(2), totals: totals({ workouts: 2 }) },
      { previous: earlier(2, { totals: totals({ workouts: 2 }) }) },
    ])
      expect(compareLine(recap(over), NOW)).toBeNull();
  });

  it("waits a quarter of a year before it compares years", () => {
    const year = (endMs: number) =>
      recap({
        period: { kind: "year", year: 2026 },
        startMs: new Date(2026, 0, 1).getTime(),
        previous: earlier(5, { period: { kind: "year", year: 2025 }, endMs }),
      });
    const at = (month: number) => new Date(2026, month, 23, 12).getTime();
    const last = new Date(2025, 11, 23, 12).getTime();
    expect(compareLine(year(last), at(1))).toBeNull();
    expect(compareLine(year(last), at(11))).toBe(
      "5 more than by 23 December 2025",
    );
  });

  it("leaves out a total that's 0", () => {
    expect(totalsOf({ totals: totals({ records: 1 }) }, "kg")).toEqual([
      { value: "9 h 40 min", label: "trained" },
      { value: "38.4k kg", label: "lifted" },
      { value: "1", label: "record" },
    ]);
    const none = totals({ durationMs: 0, volumeG: 0, records: 0 });
    expect(totalsOf({ totals: none }, "kg")).toEqual([]);
  });

  it("drops the minutes from 100 hours on", () => {
    expect(recapTime(99 * 60 * MIN + 5 * MIN)).toBe("99 h 5 min");
    expect(recapTime(142 * 60 * MIN + 20 * MIN)).toBe("142 h");
    expect(recapTime(0)).toBe("0 min");
  });
});

it("lights the muscle you worked most the most, and the rest not at all", () => {
  const muscles = [
    { muscle: "chest", sets: 20, share: 0.8 },
    { muscle: "biceps", sets: 5, share: 0.2 },
  ] as unknown as Recap["muscles"];
  const heat = heatOfRecap({ muscles });
  const lit = heat.filter((h) => h > 0).sort((a, b) => b - a);
  expect(lit).toHaveLength(2);
  expect(lit[0]).toBeCloseTo(0.92);
  expect(lit[1]).toBeLessThan(0.3);
  expect(heatOfRecap({ muscles: [] }).every((h) => h === 0)).toBe(true);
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
});

describe("the group", () => {
  const member = (userId: string, over: object) => ({
    owner: { userId, displayName: userId },
    recap: recap(over),
  });
  const group = (
    members: ReturnType<typeof member>[],
    sharedDays: string[] = [],
  ) => ({ members, sharedDays }) as unknown as GroupRecap;
  const dec = (...days: number[]) =>
    days.map((d) => `2026-12-${String(d).padStart(2, "0")}`);

  it("counts different days, and the ones you share", () => {
    const jun = member("jun", { trainedDays: dec(1, 2) });
    const me = member("me", { trainedDays: dec(1) });
    const mira = member("mira", {});
    expect(togetherLine(group([me, jun], dec(1)))).toBe(
      "Together, on 2 days, both of you on 1",
    );
    expect(togetherLine(group([me, jun, mira], dec(1)))).toBe(
      "Together, on 2 days, two or more of you on 1",
    );
    expect(togetherLine(group([me, mira]))).toBe("Together, on 1 day");
    const away = member("away", { totals: totals({ workouts: 0 }) });
    expect(togetherLine(group([jun, away]))).toBe("On 2 days");
    expect(togetherLine(group([me, me], dec(1)))).toBe(
      "Together, on the same day",
    );
  });

  it("has a good thing for everyone who trained, and none twice", () => {
    const people = Array.from({ length: 8 }, (_, i) =>
      member(`p${i}`, {
        // The first one leads in everything.
        totals: totals({
          workouts: 20 - i,
          durationMs: (20 - i) * (90 - i) * MIN,
          volumeG: (20 - i) * 1e6,
          records: 8 - i,
        }),
        exerciseCount: 12 - i,
        bestLifts: [
          {
            weightG: (100 - i) * 1000,
            oneRmG: (120 - i) * 1000,
            reps: 5,
            exerciseName: "Barbell Squat",
          },
        ],
        muscles: [{ muscle: "chest", sets: 50 + i, share: 0.9 }],
        trainedDays: dec(i + 1),
      }),
    );
    const best = bestThings(
      group([...people, member("away", { totals: totals({ workouts: 0 }) })]),
      "kg",
    );
    expect([...best.keys()].sort()).toEqual(people.map((p) => p.owner.userId));
    expect(best.get("p0")).toMatchObject({
      title: "Strongest lift",
      detail: "100 kg × 5, Barbell Squat",
    });
    expect(best.get("p7")).toMatchObject({
      title: "Most into chest",
      detail: "57% of their sets",
    });
    const firsts = [...best.values()]
      .map((b) => b.title)
      .filter((t) => t.startsWith("Most") || t.startsWith("Strongest"));
    expect(new Set(firsts).size).toBe(firsts.length);
  });

  it("gives the strongest lift to the best set, not the most weight", () => {
    const lifted = (weight: number, reps: number, oneRm: number) => ({
      bestLifts: [
        {
          weightG: weight * 1000,
          reps,
          oneRmG: oneRm * 1000,
          exerciseName: "Deadlift",
        },
      ],
    });
    const a = member("a", lifted(140, 1, 140));
    const b = member("b", lifted(130, 8, 165));
    const best = bestThings(group([a, b]), "kg");
    expect(best.get("b")).toMatchObject({
      title: "Stronger lift",
      detail: "130 kg × 8, Deadlift",
    });
    expect(best.get("a")?.title).not.toBe("Stronger lift");
  });

  it("compares nobody when only one trained, and says nothing about 0", () => {
    const away = member("away", { totals: totals({ workouts: 0 }) });
    const lift = {
      weightG: 60_000,
      oneRmG: 70_000,
      reps: 5,
      exerciseName: "Barbell Squat",
    };
    const alone = bestThings(
      group([member("a", { bestLifts: [lift] }), away]),
      "kg",
    );
    expect(alone.get("a")).toEqual({
      title: "Best lift",
      detail: "60 kg × 5, Barbell Squat",
    });
    const short = (volumeG: number, durationMs: number) => ({
      totals: totals({ workouts: 1, durationMs, volumeG, records: 0 }),
    });
    const best = bestThings(
      group([member("a", short(400, 20_000)), member("b", short(0, 0))]),
      "kg",
    );
    for (const who of ["a", "b"])
      expect(best.get(who)).toEqual({ title: "1 workout", detail: "" });
  });

  it("says more, not most, for two", () => {
    const a = member("a", { totals: totals({ workouts: 12 }) });
    const b = member("b", { totals: totals({ records: 9 }) });
    const best = bestThings(group([a, b]), "kg");
    expect(best.get("a")?.title).toBe("More workouts");
    expect(best.get("b")?.title).not.toMatch(/^Most/);
  });
});
