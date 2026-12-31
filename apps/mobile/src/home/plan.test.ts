import type { RoutineSummary, Weekday } from "@lite/core";
import { describe, expect, it } from "vitest";
import { dayName, homePlan } from "./plan";

// Local time on purpose: Monday 15 June 2026, 18:00.
const NOW = new Date(2026, 5, 15, 18).getTime();
const DAY = 86_400_000;

const routine = (id: string, ...weekdays: Weekday[]): RoutineSummary => ({
  id,
  name: id,
  folderId: null,
  position: 0,
  notes: null,
  updatedAt: null,
  exerciseCount: 0,
  setCount: 0,
  exerciseIds: [],
  weekdays,
  syncError: false,
});
const plan = (
  routines: RoutineSummary[],
  finished: Record<string, number> = {},
) => {
  const { today, next } = homePlan(
    {
      list: { folders: [], routines },
      finishedMs: new Map(Object.entries(finished)),
    },
    NOW,
  );
  return {
    today: today.map((r) => r.id),
    next: next && { ...next, routine: next.routine.id },
  };
};

describe("homePlan", () => {
  it("has today's, and the first one on the next planned day", () => {
    expect(
      plan([routine("legs", 5), routine("push", 1), routine("pull", 3)]),
    ).toEqual({
      today: ["push"],
      next: { routine: "pull", day: 3, upNext: true },
    });
  });

  it("goes past Sunday, up to the same day next week", () => {
    expect(plan([routine("push", 1)], { push: NOW - 1000 })).toEqual({
      today: [],
      next: { routine: "push", day: 1, upNext: true },
    });
  });

  it("names the drawer's Up next when no routine has a day", () => {
    expect(
      plan([routine("push"), routine("pull"), routine("legs")], {
        push: NOW - DAY,
        pull: NOW - 3 * DAY,
        legs: NOW - 2 * DAY,
      }).next,
    ).toEqual({ routine: "pull", day: null, upNext: true });
  });

  it("only has the first on the list when none was ever finished", () => {
    expect(plan([routine("push"), routine("pull")]).next).toEqual({
      routine: "push",
      day: null,
      upNext: false,
    });
  });

  it("has nothing without routines", () => {
    expect(plan([])).toEqual({ today: [], next: null });
  });
});

it("names a weekday from its ISO number", () => {
  expect([dayName(1), dayName(6), dayName(7)]).toEqual([
    "Monday",
    "Saturday",
    "Sunday",
  ]);
});
