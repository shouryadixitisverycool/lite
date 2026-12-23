import {
  ACHIEVEMENTS,
  type Achievement,
  type AchievementTier,
  unitToGrams,
  type WeightUnit,
} from "@lite/core";
import { describe, expect, it } from "vitest";
import {
  amountSoFar,
  biggestFirst,
  collection,
  nameOf,
  nextText,
  plateOf,
  progressText,
  type Reached,
  reachedBy,
  reachedLabel,
  tierDetail,
  tierTitle,
  toGo,
} from "./logic";

const WORKOUT = "0193c8a1-0000-7000-8000-0000000000a0";
const OTHER = "0193c8a1-0000-7000-8000-0000000000b0";

/** An achievement at `value`, as core returns it. Every tier reached is from `workoutId`. */
function at(
  id: string,
  value: number,
  plates: WeightUnit = "kg",
  workoutId = OTHER,
): Achievement {
  const def = ACHIEVEMENTS.find((a) => a.id === id);
  if (!def) throw new Error(`no achievement ${id}`);
  const tiers: AchievementTier[] = def.tiers.map((t) => {
    const threshold =
      plates === "lb" && t.thresholdLb !== null
        ? unitToGrams(t.thresholdLb, "lb")
        : t.threshold;
    return {
      id: t.id,
      threshold,
      unit: def.metric === "weight" ? plates : null,
      label: t.label,
      earned:
        value >= threshold
          ? { workoutId, earnedAt: "2026-06-01T10:00:00.000Z" }
          : null,
    };
  });
  const next = tiers.find((t) => !t.earned);
  return {
    id: def.id,
    category: def.category,
    name: def.name,
    metric: def.metric,
    value,
    tiersEarned: tiers.filter((t) => t.earned).length,
    tiers,
    next: next
      ? {
          tierId: next.id,
          threshold: next.threshold,
          unit: next.unit,
          remaining: next.threshold - value,
          fraction: value / next.threshold,
        }
      : null,
  };
}

const tierOf = (a: Achievement, amount: number): AchievementTier => {
  const tier = a.tiers.find((t) => t.id === `${a.id}.${amount}`);
  if (!tier) throw new Error(`no tier ${a.id}.${amount}`);
  return tier;
};

describe("plates and titles", () => {
  it.each([
    ["workouts", 1000, "kg", "1,000", null, "1,000 workouts"],
    ["workouts", 1, "kg", "1", null, "1 workout"],
    ["volume", 10100, "kg", "10,100", "t", "The Eiffel Tower"],
    ["distance", 42.195, "kg", "42.2", "km", "A marathon"],
    ["distance", 10, "lb", "10", "km", "10 km covered"],
    ["squat", 100, "kg", "100", "kg", "100 kg squat"],
    ["squat", 100, "lb", "225", "lb", "225 lb squat"],
    ["deadlift", 260, "lb", "585", "lb", "585 lb deadlift"],
    ["pull_ups", 10, "kg", "10", null, "10 pull-ups in a set"],
    ["weeks_trained", 10, "kg", "10", null, "10 weeks trained"],
    ["week_streak", 4, "kg", "4", null, "4 weeks in a row"],
    ["comeback", 1, "kg", "28", "days", "Welcome back"],
    ["triple_record", 1, "kg", "1", null, "Three records in one workout"],
    ["whole_body_week", 10, "kg", "10", null, "10 whole body weeks"],
    ["trained_together", 1, "kg", "1", null, "1 workout with a friend"],
    ["cheers_received", 50, "kg", "50", null, "50 cheers received"],
  ] as const)("%s %d in %s plates", (id, tier, plates, number, unit, title) => {
    const a = at(id, 0, plates);
    const t = tierOf(a, tier);
    expect(plateOf(a, t)).toEqual({ number, unit });
    expect(tierTitle(a, t)).toBe(title);
  });

  it("gives every tier a number of at most six characters", () => {
    for (const def of ACHIEVEMENTS)
      for (const plates of ["kg", "lb"] as const)
        for (const tier of at(def.id, 0, plates).tiers)
          expect(plateOf(def, tier).number.length).toBeLessThanOrEqual(6);
  });

  it("adds the amount behind a named tier, with pounds in a pound app", () => {
    const volume = at("volume", 0);
    const bus = tierOf(volume, 12);
    expect(tierDetail(volume, bus, "kg")).toBe("12 t");
    expect(tierDetail(volume, bus, "lb")).toBe("12 t, 26,455 lb");
    const distance = at("distance", 0);
    expect(tierDetail(distance, tierOf(distance, 42.195), "lb")).toBe(
      "42.2 km",
    );
    expect(tierDetail(distance, tierOf(distance, 10), "kg")).toBeNull();
  });
});

describe("progress", () => {
  it.each([
    ["workouts", 31, "kg", "31 of 50", "19 workouts to go"],
    ["workouts", 9, "kg", "9 of 10", "1 workout to go"],
    ["volume", 92_400_000, "kg", "92.4 of 420 t", "328 t to go"],
    ["distance", 42_100, "kg", "42.1 of 42.2 km", "0.1 km to go"],
    ["squat", 77_500, "kg", "77.5 of 100 kg", "22.5 kg to go"],
    ["squat", unitToGrams(200, "lb"), "lb", "200 of 225 lb", "25 lb to go"],
    ["whole_body_week", 3, "kg", "3 of 10", "7 weeks to go"],
    ["pull_ups", 4, "kg", "4 of 5", "1 rep to go"],
    ["workouts", 1200, "kg", "All reached", null],
    ["comeback", 1, "kg", "Reached", null],
  ] as const)("%s at %d in %s", (id, value, plates, progress, left) => {
    const a = at(id, value, plates);
    expect(progressText(a)).toBe(progress);
    expect(toGo(a)).toBe(left);
  });

  it("never rounds up to a goal that isn't reached", () => {
    const a = at("volume", 11_999_000);
    expect(amountSoFar(a)).toEqual({ number: "11.9", unit: "t" });
    expect(progressText(a)).toBe("11.9 of 12 t");
    expect(toGo(a)).toBe("0.1 t to go");
  });

  it("names the tier after the one reached", () => {
    const workouts = at("workouts", 50);
    expect(nextText(workouts, tierOf(workouts, 50))).toBe("100 is next");
    expect(nextText(workouts, tierOf(workouts, 1000))).toBeNull();
    const volume = at("volume", 0);
    expect(nextText(volume, tierOf(volume, 2800))).toBe("10,100 t is next");
    const squat = at("squat", 0, "lb");
    expect(nextText(squat, tierOf(squat, 60))).toBe("225 is next");
  });
});

describe("the collection", () => {
  it("puts the closest one first, and leaves out Welcome back until it's reached", () => {
    const { nextUp, yours, notYet } = collection([
      at("workouts", 31),
      at("squat", 95_000),
      at("comeback", 0),
      at("records", 0),
    ]);
    expect(nextUp?.id).toBe("squat");
    expect(yours.map((a) => a.id)).toEqual(["workouts", "squat"]);
    expect(notYet.map((a) => a.id)).toEqual(["records"]);
    expect(collection([at("comeback", 1)]).yours).toHaveLength(1);
  });

  it("has nothing next up before anything is started", () => {
    expect(collection([at("workouts", 0)]).nextUp).toBeNull();
  });

  it("keeps names short enough for a plate", () => {
    for (const def of ACHIEVEMENTS)
      expect(nameOf(def).length).toBeLessThanOrEqual(21);
  });
});

describe("what a workout reached", () => {
  it("takes the highest tier of each, from that workout, without cheers", () => {
    const reached = reachedBy(
      [
        at("bench_press", 80_000, "kg", WORKOUT),
        at("workouts", 10, "kg", OTHER),
        at("cheers_received", 1, "kg", WORKOUT),
        at("records", 1, "kg", WORKOUT),
      ],
      WORKOUT,
    );
    expect(reached.map((r) => r.tier.id)).toEqual([
      "bench_press.80",
      "records.1",
    ]);
  });

  it("puts the one furthest up its ladder first and says all of them", () => {
    const pick = (id: string, amount: number): Reached => {
      const a = at(id, 0);
      return { ...a, tier: tierOf(a, amount) };
    };
    const list = biggestFirst([
      pick("records", 1),
      pick("volume", 12),
      pick("workouts", 50),
    ]);
    expect(list.map((r) => r.id)).toEqual(["workouts", "records", "volume"]);
    expect(reachedLabel(list)).toBe(
      "Reached today: 50 workouts. 1 record. A city bus, 12 t",
    );
  });
});
