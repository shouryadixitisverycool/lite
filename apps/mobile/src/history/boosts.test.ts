import {
  ACHIEVEMENTS,
  type Boost,
  type MilestoneNearBoost,
  unitToGrams,
  type WeightUnit,
} from "@lite/core";
import { describe, expect, it } from "vitest";
import { boostNames, boostText } from "./boosts";

/** A milestone as core returns it, `remaining` short of one tier. */
function near(
  achievementId: string,
  tier: number,
  remaining: number,
  plates: WeightUnit = "kg",
): MilestoneNearBoost {
  const a = ACHIEVEMENTS.find((x) => x.id === achievementId);
  const t = a?.tiers.find((x) => x.id === `${achievementId}.${tier}`);
  if (!a || !t) throw new Error(`no tier ${achievementId}.${tier}`);
  const threshold =
    plates === "lb" && t.thresholdLb !== null
      ? unitToGrams(t.thresholdLb, "lb")
      : t.threshold;
  return {
    kind: "milestone_near",
    achievementId,
    achievementName: a.name,
    metric: a.metric,
    value: threshold - remaining,
    next: {
      tierId: t.id,
      threshold,
      unit: a.metric === "weight" ? plates : null,
      remaining,
      fraction: 0.99,
    },
  };
}
const kg = (boost: Boost) => boostText(boost, "kg");
const person = (displayName: string | null) => ({
  ownerId: displayName ?? "?",
  displayName,
});
const cheers = (count: number, ...names: (string | null)[]): Boost => ({
  kind: "recent_cheers",
  count,
  from: names.map(person),
  latestWorkoutId: "w",
});
const trained = (...names: string[]): Boost => ({
  kind: "friends_trained_today",
  friends: names.map((n) => ({ ownerId: n, displayName: n })),
});

describe("boostText", () => {
  it.each([
    [near("workouts", 50, 1), "One more workout makes 50"],
    [near("workouts", 1000, 1), "One more workout makes 1,000"],
    [near("weeks_trained", 25, 1), "One more week of training makes 25"],
    [near("week_streak", 8, 1), "One more week makes 8 in a row"],
    [near("records", 25, 1), "One more record makes 25"],
    [near("exercises_tried", 25, 1), "One new exercise makes 25 you've tried"],
    [
      near("trained_together", 10, 1),
      "One more workout with a friend makes 10",
    ],
    [near("pull_ups", 10, 1), "One more pull-up than your best makes 10"],
    [
      near("volume", 12, 1_239_200),
      "Your total is 1,240 kg short of a city bus",
    ],
    [
      near("volume", 420, 3_000_000),
      "Your total is 3,000 kg short of the International Space Station",
    ],
    [near("distance", 10, 3_204), "3.21 km more makes 10 km in total"],
    [near("distance", 42.195, 795), "800 m more makes a marathon in total"],
    [
      near("bench_press", 100, 2_500),
      "2.5 kg over your best is a 100 kg bench press",
    ],
    [
      near("overhead_press", 80, 5_000),
      "5 kg over your best is an 80 kg overhead press",
    ],
    [
      near("squat", 100, unitToGrams(10, "lb"), "lb"),
      "10 lb over your best is a 225 lb squat",
    ],
    [
      near("bench_press", 80, unitToGrams(5, "lb"), "lb"),
      "5 lb over your best is a 185 lb bench press",
    ],
  ])("%#: %s", (boost, text) => {
    // A lift reads in the unit of its plates, whatever the app is set to.
    expect(boostText(boost as Boost, "kg")).toBe(text);
  });

  it("has words for every achievement core can call near", () => {
    for (const a of ACHIEVEMENTS)
      for (const t of a.tiers) {
        const text = kg(
          near(a.id, Number(t.id.split(".").slice(1).join(".")), 1),
        );
        if (a.metric === "times" || a.metric === "cheers")
          expect(text).toBeNull();
        else expect(text).not.toMatch(/undefined|null|NaN/);
      }
  });

  it("counts the total in your own unit, rounded up", () => {
    expect(boostText(near("volume", 80, 1_000_000), "lb")).toBe(
      "Your total is 2,205 lb short of a loaded Boeing 737",
    );
  });

  it("says a best week, a lift near its best and a streak", () => {
    const week = { kind: "best_week", volumeG: 1, workouts: 1 } as const;
    expect(kg({ ...week, sinceWeeks: 9, isBestEver: false })).toBe(
      "Your biggest week in 9 weeks by weight lifted",
    );
    expect(kg({ ...week, sinceWeeks: 30, isBestEver: true })).toBe(
      "Your biggest week ever by weight lifted",
    );
    expect(kg({ kind: "longest_streak", weeks: 9 })).toBe(
      "9 weeks in a row is your longest yet",
    );
    const lift = {
      weightG: 1,
      reps: 1,
      oneRmG: 1,
      workoutId: "w",
      startedAtMs: 0,
    };
    const close = (exerciseName: string | null): Boost => ({
      kind: "lift_near_record",
      exerciseId: "e",
      exerciseName,
      recent: lift,
      record: lift,
      gapG: 1,
    });
    expect(kg(close("Barbell Squat"))).toBe(
      "You're close to your best Barbell Squat",
    );
    expect(kg(close(null))).toBeNull();
  });

  it("names one or two friends and counts the rest", () => {
    expect(kg(trained("Jun"))).toBe("Jun trained today");
    expect(kg(trained("Jun", "Mira"))).toBe("Jun and Mira trained today");
    expect(kg(trained("Jun", "Mira", "Noa"))).toBe(
      "Jun and 2 others trained today",
    );
    expect(kg(cheers(1, "Mira"))).toBe(
      "1 reaction from Mira in the last 7 days",
    );
    expect(kg(cheers(5, null, "Mira"))).toBe(
      "5 reactions from Mira and 1 other in the last 7 days",
    );
    expect(kg(cheers(1, null))).toBe(
      "1 reaction from someone in the last 7 days",
    );
    expect(kg(cheers(4, null, null))).toBe(
      "4 reactions from 2 people in the last 7 days",
    );
  });
});

it("knows when a line is about a friend you removed", () => {
  const gone = new Set(["Jun"]);
  expect(boostNames(trained("Mira", "Jun"), gone)).toBe(true);
  expect(boostNames(cheers(1, "Mira"), gone)).toBe(false);
  expect(boostNames(near("workouts", 50, 1), gone)).toBe(false);
});
