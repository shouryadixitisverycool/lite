import { libraryExerciseId } from "../protocol/ids.ts";
import type { Uuid } from "../protocol/types.ts";

export type AchievementCategory =
  "consistency" | "totals" | "records" | "strength" | "variety" | "social";

/**
 * What an achievement counts, and the unit of its `value` and thresholds:
 * `weight` and `volume` are grams, `distance` is meters, the rest are counts.
 */
export type AchievementMetric =
  | "workouts"
  | "weeks"
  | "times"
  | "volume"
  | "records"
  | "weight"
  | "reps"
  | "exercises"
  | "distance"
  | "cheers"
  | "shared_workouts";

export interface AchievementTierDefinition {
  /** Stable forever. Ends in the threshold, so adding a tier renames nothing. */
  readonly id: string;
  readonly threshold: number;
  /** `strength` lifts only: the pound loading that earns this tier, in lb. */
  readonly thresholdLb: number | null;
  /** What the amount compares to, when a bare number says little. */
  readonly label: string | null;
}

export interface AchievementDefinition {
  readonly id: string;
  readonly category: AchievementCategory;
  readonly name: string;
  readonly metric: AchievementMetric;
  /**
   * `self` achievements need data that syncs to one person only (reactions go
   * to the workout's owner, and your friends' friends aren't on your phone),
   * so they are never computed for a friend.
   */
  readonly scope: "everyone" | "self";
  readonly tiers: readonly AchievementTierDefinition[];
}

const TONNE_G = 1_000_000;

function counted(
  id: string,
  category: AchievementCategory,
  name: string,
  metric: AchievementMetric,
  thresholds: readonly number[],
  scope: "everyone" | "self" = "everyone",
): AchievementDefinition {
  return {
    id,
    category,
    name,
    metric,
    scope,
    tiers: thresholds.map((threshold) => ({
      id: `${id}.${threshold}`,
      threshold,
      thresholdLb: null,
      label: null,
    })),
  };
}

function labelled(
  id: string,
  name: string,
  metric: "volume" | "distance",
  scale: number,
  tiers: ReadonlyArray<readonly [amount: number, label: string | null]>,
): AchievementDefinition {
  return {
    id,
    category: "totals",
    name,
    metric,
    scope: "everyone",
    tiers: tiers.map(([amount, label]) => ({
      id: `${id}.${amount}`,
      threshold: Math.round(amount * scale),
      thresholdLb: null,
      label,
    })),
  };
}

/** Tiers are the same bar in a kilo gym and a pound gym: 100 kg or 225 lb. */
function lift(
  id: string,
  name: string,
  tiers: ReadonlyArray<readonly [kg: number, lb: number]>,
): AchievementDefinition {
  return {
    id,
    category: "strength",
    name,
    metric: "weight",
    scope: "everyone",
    tiers: tiers.map(([kg, lb]) => ({
      id: `${id}.${kg}`,
      threshold: kg * 1000,
      thresholdLb: lb,
      label: null,
    })),
  };
}

/**
 * Every achievement, in display order. IDs are stable: never rename or reuse
 * one, and never change what an existing tier asks for. The reasons behind
 * the set are in docs/achievements.md.
 */
export const ACHIEVEMENTS: readonly AchievementDefinition[] = [
  counted(
    "weeks_trained",
    "consistency",
    "Weeks trained",
    "weeks",
    [10, 25, 50, 100, 200],
  ),
  // Stops at 12, so nobody trains hurt to protect a year-long run.
  counted("week_streak", "consistency", "Weeks in a row", "weeks", [4, 8, 12]),
  counted("comeback", "consistency", "Welcome back", "times", [1]),

  counted(
    "workouts",
    "totals",
    "Workouts",
    "workouts",
    [1, 10, 25, 50, 100, 250, 500, 1000],
  ),
  labelled("volume", "Total lifted", "volume", TONNE_G, [
    [12, "A city bus"],
    [80, "A loaded Boeing 737"],
    [420, "The International Space Station"],
    [2800, "A fuelled Saturn V"],
    [10100, "The Eiffel Tower"],
  ]),
  labelled("distance", "Distance covered", "distance", 1000, [
    [10, null],
    [42.195, "A marathon"],
    [100, null],
    [500, null],
    [1000, null],
  ]),

  counted(
    "records",
    "records",
    "Records",
    "records",
    [1, 10, 25, 50, 100, 250],
  ),
  counted(
    "triple_record",
    "records",
    "Three records in one workout",
    "times",
    [1, 5, 10],
  ),

  lift("bench_press", "Bench press", [
    [40, 95],
    [60, 135],
    [80, 185],
    [100, 225],
    [120, 275],
    [140, 315],
  ]),
  lift("squat", "Squat", [
    [60, 135],
    [100, 225],
    [140, 315],
    [180, 405],
    [220, 495],
  ]),
  lift("deadlift", "Deadlift", [
    [60, 135],
    [100, 225],
    [140, 315],
    [180, 405],
    [220, 495],
    [260, 585],
  ]),
  lift("overhead_press", "Overhead press", [
    [40, 95],
    [60, 135],
    [80, 185],
    [100, 225],
  ]),
  counted(
    "pull_ups",
    "strength",
    "Pull-ups in a set",
    "reps",
    [1, 5, 10, 15, 20],
  ),

  counted(
    "exercises_tried",
    "variety",
    "Exercises tried",
    "exercises",
    [10, 25, 50, 100],
  ),
  counted(
    "whole_body_week",
    "variety",
    "Whole body in a week",
    "times",
    [1, 10, 25, 50],
  ),

  counted(
    "trained_together",
    "social",
    "Trained at the same time as a friend",
    "shared_workouts",
    [1, 10, 25, 50],
    "self",
  ),
  counted(
    "cheers_given",
    "social",
    "Cheers given",
    "cheers",
    [1, 10, 50, 100],
    "self",
  ),
  counted(
    "cheers_received",
    "social",
    "Cheers received",
    "cheers",
    [1, 10, 50, 100],
    "self",
  ),
];

/** The exercises each strength achievement counts. */
export const STRENGTH_EXERCISE_IDS: ReadonlyMap<Uuid, string> = new Map(
  (
    [
      ["Barbell_Bench_Press_-_Medium_Grip", "bench_press"],
      ["Wide-Grip_Barbell_Bench_Press", "bench_press"],
      ["Barbell_Squat", "squat"],
      ["Barbell_Full_Squat", "squat"],
      ["Wide_Stance_Barbell_Squat", "squat"],
      ["Barbell_Deadlift", "deadlift"],
      ["Sumo_Deadlift", "deadlift"],
      ["Standing_Military_Press", "overhead_press"],
      ["Seated_Barbell_Military_Press", "overhead_press"],
      ["Barbell_Shoulder_Press", "overhead_press"],
      ["Pullups", "pull_ups"],
      ["Chin-Up", "pull_ups"],
      ["Weighted_Pull_Ups", "pull_ups"],
    ] as const
  ).map(([sourceId, achievementId]) => [
    libraryExerciseId(sourceId),
    achievementId,
  ]),
);
