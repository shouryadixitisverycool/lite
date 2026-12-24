import type { Timestamp, Uuid, WeightUnit } from "../protocol/types.ts";
import { loadedWeight, unitToGrams } from "../weight.ts";
import {
  ACHIEVEMENTS,
  type AchievementCategory,
  type AchievementDefinition,
  type AchievementMetric,
  type AchievementTierDefinition,
  STRENGTH_EXERCISE_IDS,
} from "./definitions.ts";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
/** A gap this long before a workout earns "Welcome back". */
const COMEBACK_GAP_MS = 28 * DAY_MS;
const TRIPLE_RECORD_EXERCISES = 3;
const SHARED_WORKOUT_MIN_MS = 10 * MINUTE_MS;
/** Longer than this and someone forgot to press finish. */
const SHARED_WORKOUT_MAX_SPAN_MS = 6 * HOUR_MS;

/** One exercise in one finished workout, over its completed sets. */
export interface TrainingExercise {
  exerciseId: Uuid;
  /** Warm-ups included, each set with its drops as one. */
  sets: number;
  /** Completed sets that aren't warm-ups. */
  workingSets: number;
  /** Weight x reps x sides, like every volume in `core`. */
  volumeG: number;
  recordSets: number;
  distanceM: number;
  /** The working set with the best estimated one-rep max, or `null` without a weighted one. */
  bestSet: { weightG: number; reps: number } | null;
  /** Heaviest working set of at least one rep. */
  heaviestG: number | null;
  /** Most reps in a working set without assistance (weight empty or not negative). */
  mostReps: number | null;
}

/** A finished workout with at least one completed set. */
export interface TrainingWorkout {
  id: Uuid;
  startedAt: Timestamp;
  startedAtMs: number;
  /** `null` when `finishedAt` doesn't parse. */
  finishedAtMs: number | null;
  exercises: TrainingExercise[];
}

/** A reaction that isn't removed, on a finished workout. */
export interface Cheer {
  workoutId: Uuid;
  fromId: Uuid;
  at: Timestamp;
  atMs: number;
}

export interface SocialFacts {
  cheersReceived: readonly Cheer[];
  cheersGiven: readonly Cheer[];
  /** Friends' finished workouts, by start time. */
  friendSpans: ReadonlyArray<{ startedAtMs: number; finishedAtMs: number }>;
}

export interface AchievementFacts {
  /** Oldest first, ties by ID. */
  workouts: readonly TrainingWorkout[];
  primaryMuscles: (exerciseId: Uuid) => readonly string[];
  /** `null` for a friend: `self` achievements are then left out. */
  social: SocialFacts | null;
}

export interface AchievementEarned {
  /** The workout that reached the tier. For cheers, the workout that was cheered. */
  workoutId: Uuid;
  /** When that workout started. For cheers, when the reaction was made. */
  earnedAt: Timestamp;
}

export interface AchievementTier {
  id: string;
  /** In the achievement's metric. For a lift, grams in the unit below. */
  threshold: number;
  /** Lifts only: whether the plates that count here are kilos or pounds. */
  unit: WeightUnit | null;
  label: string | null;
  earned: AchievementEarned | null;
}

export interface AchievementProgress {
  tierId: string;
  threshold: number;
  unit: WeightUnit | null;
  remaining: number;
  /** `value / threshold`, from 0 up to but not including 1. */
  fraction: number;
}

export interface Achievement {
  id: string;
  category: AchievementCategory;
  name: string;
  metric: AchievementMetric;
  /**
   * The total or best so far. `week_streak` holds the run still going, because
   * that is what the next tier builds on, so it can be below an earned tier.
   */
  value: number;
  tiersEarned: number;
  tiers: AchievementTier[];
  /** The next tier to earn, or `null` once every tier is. */
  next: AchievementProgress | null;
}

/** The highest tier of one achievement that a finished workout added. */
export interface NewAchievement {
  id: string;
  category: AchievementCategory;
  name: string;
  metric: AchievementMetric;
  tier: AchievementTier & { earned: AchievementEarned };
}

interface EarnedTier extends AchievementEarned {
  unit: WeightUnit | null;
}

/** One achievement being counted. Tiers are earned by the first event that reaches them. */
class Track {
  value = 0;
  /** For lifts, the unit of the best weight so far. */
  unit: WeightUnit = "kg";
  readonly earned = new Map<string, EarnedTier>();
  readonly definition: AchievementDefinition;

  constructor(definition: AchievementDefinition) {
    this.definition = definition;
  }

  add(amount: number, by: AchievementEarned): void {
    if (amount > 0) this.reach(this.value + amount, by);
  }

  reach(value: number, by: AchievementEarned): void {
    this.value = Math.max(this.value, value);
    for (const tier of this.definition.tiers) {
      if (value >= tier.threshold && !this.earned.has(tier.id)) {
        this.earned.set(tier.id, { ...by, unit: null });
      }
    }
  }

  /** Judges a lift by the plates on the bar, so 221 lb doesn't pass for 225. */
  lift(weightG: number, by: AchievementEarned): void {
    const loaded = loadedWeight(weightG);
    if (weightG > this.value) {
      this.value = weightG;
      this.unit = loaded.unit;
    }
    for (const tier of this.definition.tiers) {
      const needed =
        loaded.unit === "lb" ? tier.thresholdLb : tier.threshold / 1000;
      if (
        needed !== null &&
        loaded.value >= needed &&
        !this.earned.has(tier.id)
      ) {
        this.earned.set(tier.id, { ...by, unit: loaded.unit });
      }
    }
  }

  finish(value = this.value): Achievement {
    const { id, category, name, metric } = this.definition;
    const tiers = this.definition.tiers.map((tier): AchievementTier => {
      const earned = this.earned.get(tier.id);
      const unit =
        tier.thresholdLb === null ? null : (earned?.unit ?? this.unit);
      return {
        id: tier.id,
        threshold: tierThreshold(tier, unit),
        unit,
        label: tier.label,
        earned: earned
          ? { workoutId: earned.workoutId, earnedAt: earned.earnedAt }
          : null,
      };
    });
    const nextTier = tiers.find((tier) => tier.earned === null);
    return {
      id,
      category,
      name,
      metric,
      value,
      tiersEarned: this.earned.size,
      tiers,
      next: nextTier
        ? {
            tierId: nextTier.id,
            threshold: nextTier.threshold,
            unit: nextTier.unit,
            remaining: Math.max(0, nextTier.threshold - value),
            fraction: Math.min(value / nextTier.threshold, 0.999),
          }
        : null,
    };
  }
}

function tierThreshold(
  tier: AchievementTierDefinition,
  unit: WeightUnit | null,
): number {
  return unit === "lb" && tier.thresholdLb !== null
    ? unitToGrams(tier.thresholdLb, "lb")
    : tier.threshold;
}

/**
 * Monday-to-Sunday week number in UTC. Achievements can't use the phone's own
 * calendar: two friends in different time zones would see different dates and
 * different streaks for the same workouts.
 */
function utcWeek(ms: number): number {
  // 1970-01-05, day 4, was a Monday.
  return Math.floor((Math.floor(ms / DAY_MS) - 4) / 7);
}

type BodyArea = "chest" | "back" | "shoulders" | "arms" | "legs";

const BODY_AREAS: Readonly<Record<string, BodyArea>> = {
  chest: "chest",
  lats: "back",
  middle_back: "back",
  lower_back: "back",
  traps: "back",
  shoulders: "shoulders",
  biceps: "arms",
  triceps: "arms",
  forearms: "arms",
  quadriceps: "legs",
  hamstrings: "legs",
  glutes: "legs",
  calves: "legs",
  abductors: "legs",
  adductors: "legs",
};
const BODY_AREA_COUNT = new Set(Object.values(BODY_AREAS)).size;

function bodyAreas(muscles: readonly string[]): BodyArea[] {
  return muscles
    .map((muscle) => BODY_AREAS[muscle.trim().toLowerCase()])
    .filter((area) => area !== undefined);
}

/**
 * Works out every achievement from training history. Which tiers are earned,
 * and by which workout, depends only on `facts`. `nowMs` decides whether the
 * current week streak is still going, and nothing else.
 *
 * `excludeWorkoutId` answers "what would this be without that workout", which
 * is how a finish finds what it newly earned.
 */
export function evaluateAchievements(
  facts: AchievementFacts,
  options: { nowMs: number; excludeWorkoutId?: Uuid | undefined },
): Achievement[] {
  const tracks = new Map<string, Track>(
    ACHIEVEMENTS.map((definition) => [definition.id, new Track(definition)]),
  );
  const track = (id: string): Track => tracks.get(id) as Track;

  /** Every exercise done so far, with the body areas it trains. */
  const areasByExercise = new Map<Uuid, BodyArea[]>();
  const friendSpans = facts.social?.friendSpans ?? [];
  let firstSpan = 0;
  let lastStartedAtMs: number | null = null;
  let week: number | null = null;
  let run = 0;
  let areas = new Set<BodyArea>();

  for (const workout of facts.workouts) {
    if (workout.id === options.excludeWorkoutId) continue;
    const by: AchievementEarned = {
      workoutId: workout.id,
      earnedAt: workout.startedAt,
    };

    track("workouts").add(1, by);
    if (
      lastStartedAtMs !== null &&
      workout.startedAtMs - lastStartedAtMs >= COMEBACK_GAP_MS
    ) {
      track("comeback").add(1, by);
    }
    lastStartedAtMs = workout.startedAtMs;

    const thisWeek = utcWeek(workout.startedAtMs);
    if (thisWeek !== week) {
      run = week !== null && thisWeek === week + 1 ? run + 1 : 1;
      week = thisWeek;
      areas = new Set();
      track("weeks_trained").add(1, by);
      track("week_streak").reach(run, by);
    }

    const hadWholeBody = areas.size === BODY_AREA_COUNT;
    let volumeG = 0;
    let distanceM = 0;
    let recordSets = 0;
    let recordExercises = 0;
    for (const exercise of workout.exercises) {
      volumeG += exercise.volumeG;
      distanceM += exercise.distanceM;
      recordSets += exercise.recordSets;
      if (exercise.recordSets > 0) recordExercises++;
      if (exercise.workingSets === 0) continue;
      let exerciseAreas = areasByExercise.get(exercise.exerciseId);
      if (!exerciseAreas) {
        exerciseAreas = bodyAreas(facts.primaryMuscles(exercise.exerciseId));
        areasByExercise.set(exercise.exerciseId, exerciseAreas);
        track("exercises_tried").add(1, by);
      }
      for (const area of exerciseAreas) areas.add(area);

      const strengthId = STRENGTH_EXERCISE_IDS.get(exercise.exerciseId);
      if (strengthId === undefined) continue;
      const strength = track(strengthId);
      if (strength.definition.metric === "reps") {
        strength.reach(exercise.mostReps ?? 0, by);
      } else {
        strength.lift(exercise.heaviestG ?? 0, by);
      }
    }
    track("volume").add(volumeG, by);
    track("distance").add(distanceM, by);
    track("records").add(recordSets, by);
    if (recordExercises >= TRIPLE_RECORD_EXERCISES)
      track("triple_record").add(1, by);
    if (!hadWholeBody && areas.size === BODY_AREA_COUNT) {
      track("whole_body_week").add(1, by);
    }

    if (isPlausibleSpan(workout.startedAtMs, workout.finishedAtMs)) {
      // Spans are capped, so anything that started before this can't overlap
      // this workout or any later one.
      const earliest = workout.startedAtMs - SHARED_WORKOUT_MAX_SPAN_MS;
      while ((friendSpans[firstSpan]?.startedAtMs ?? Infinity) < earliest) {
        firstSpan++;
      }
      for (let i = firstSpan; i < friendSpans.length; i++) {
        const span = friendSpans[i];
        if (!span || span.startedAtMs >= workout.finishedAtMs) break;
        if (!isPlausibleSpan(span.startedAtMs, span.finishedAtMs)) continue;
        const overlap =
          Math.min(span.finishedAtMs, workout.finishedAtMs) -
          Math.max(span.startedAtMs, workout.startedAtMs);
        if (overlap >= SHARED_WORKOUT_MIN_MS) {
          track("trained_together").add(1, by);
          break;
        }
      }
    }
  }

  for (const [id, cheers] of [
    ["cheers_received", facts.social?.cheersReceived ?? []],
    ["cheers_given", facts.social?.cheersGiven ?? []],
  ] as const) {
    for (const cheer of cheers) {
      if (cheer.workoutId === options.excludeWorkoutId) continue;
      track(id).add(1, { workoutId: cheer.workoutId, earnedAt: cheer.at });
    }
  }

  const streakAlive = week !== null && week >= utcWeek(options.nowMs) - 1;
  return Array.from(tracks.values())
    .filter((t) => facts.social !== null || t.definition.scope === "everyone")
    .map((t) =>
      t.definition.id === "week_streak"
        ? t.finish(streakAlive ? run : 0)
        : t.finish(),
    );
}

function isPlausibleSpan(
  startedAtMs: number,
  finishedAtMs: number | null,
): finishedAtMs is number {
  return (
    finishedAtMs !== null &&
    finishedAtMs > startedAtMs &&
    finishedAtMs - startedAtMs <= SHARED_WORKOUT_MAX_SPAN_MS
  );
}

/**
 * What `workoutId` added: tiers earned with it that aren't earned without it,
 * the highest per achievement. History that arrived earlier by import or pull
 * is on both sides, so it never shows up here.
 */
export function achievementsAddedBy(
  facts: AchievementFacts,
  workoutId: Uuid,
  nowMs: number,
): NewAchievement[] {
  const without = new Map(
    evaluateAchievements(facts, { nowMs, excludeWorkoutId: workoutId }).map(
      (achievement) => [achievement.id, achievement],
    ),
  );
  const added: NewAchievement[] = [];
  for (const achievement of evaluateAchievements(facts, { nowMs })) {
    const before = without.get(achievement.id);
    const tier = achievement.tiers.findLast(
      (t, i) => t.earned !== null && before?.tiers[i]?.earned === null,
    );
    if (!tier?.earned) continue;
    const { id, category, name, metric } = achievement;
    added.push({
      id,
      category,
      name,
      metric,
      tier: { ...tier, earned: tier.earned },
    });
  }
  return added;
}
