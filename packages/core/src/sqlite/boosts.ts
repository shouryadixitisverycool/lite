import {
  type Achievement,
  type AchievementMetric,
  type AchievementProgress,
  type Cheer,
  evaluateAchievements,
  STRENGTH_EXERCISE_IDS,
  type TrainingWorkout,
} from "../achievements/index.ts";
import { resolveExerciseName } from "../library/catalog.ts";
import type { PullOwner, Uuid } from "../protocol/types.ts";
import type { SqlDatabase } from "./driver.ts";
import { computeWeeklyStreak } from "./friend-profile.ts";
import {
  readCustomExerciseInfo,
  readServerClockOffsetMs,
} from "./friends-internal.ts";
import {
  oneRmG,
  readAchievementFacts,
  readFirstSyncDone,
  readOwner,
  readTrainingWorkouts,
} from "./training-facts.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_BOOSTS_LIMIT = 3;
/** A lift counts as current when it was done this recently. */
const RECENT_LIFT_MS = 28 * DAY_MS;
const NEAR_RECORD_RATIO = 0.97;
const RECENT_CHEERS_MS = 7 * DAY_MS;
const MIN_WEEKS_FOR_BEST = 8;
const MIN_STREAK_WEEKS = 4;
/** Workouts averaged to tell whether one more would cross a volume tier. */
const TYPICAL_WORKOUTS = 10;

/** One workout away from an achievement tier, or as good as. */
export interface MilestoneNearBoost {
  kind: "milestone_near";
  achievementId: string;
  achievementName: string;
  metric: AchievementMetric;
  value: number;
  next: AchievementProgress;
}

/** A recent best within 3% of the all-time best, by estimated one-rep max. */
export interface LiftNearRecordBoost {
  kind: "lift_near_record";
  exerciseId: Uuid;
  exerciseName: string | null;
  recent: BoostLift;
  record: BoostLift;
  /** `record.oneRmG - recent.oneRmG`, always above 0. */
  gapG: number;
}

export interface BoostLift {
  weightG: number;
  reps: number;
  oneRmG: number;
  workoutId: Uuid;
  startedAtMs: number;
}

/** This calendar week already has more volume than any week in a while. */
export interface BestWeekBoost {
  kind: "best_week";
  volumeG: number;
  workouts: number;
  /** Weeks since one was this good, or since the first workout. At least 8. */
  sinceWeeks: number;
  /** No earlier week was this good. */
  isBestEver: boolean;
}

/** The current run of weeks is the longest one yet. */
export interface LongestStreakBoost {
  kind: "longest_streak";
  weeks: number;
}

/** Friends who already finished a workout today. */
export interface FriendsTrainedTodayBoost {
  kind: "friends_trained_today";
  friends: Array<{ ownerId: Uuid; displayName: string }>;
}

/** Reactions to your workouts in the last 7 days. */
export interface RecentCheersBoost {
  kind: "recent_cheers";
  count: number;
  /** Most recent first, without repeats. */
  fromIds: Uuid[];
  /** The workout with the newest reaction. */
  latestWorkoutId: Uuid;
}

export type Boost =
  | MilestoneNearBoost
  | LiftNearRecordBoost
  | BestWeekBoost
  | LongestStreakBoost
  | FriendsTrainedTodayBoost
  | RecentCheersBoost;

export interface ReadBoostsOptions {
  /** The signed-in user. */
  ownerId: Uuid;
  /** Device clock in ms. `serverClockOffsetMs` is added. */
  nowMs: number;
  /** Defaults to 3. At most one of each kind comes back. */
  limit?: number | undefined;
}

/**
 * How close counts as "one more would do it", in the metric's own unit.
 * Volume uses a typical workout. Metrics left out never show: nobody should
 * be told they are one long layoff away from "Welcome back".
 */
const NEAR: Partial<Record<AchievementMetric, number>> = {
  workouts: 1,
  weeks: 1,
  records: 1,
  exercises: 1,
  shared_workouts: 1,
  reps: 1,
  weight: 5_000,
  distance: 5_000,
};

function milestoneNear(
  achievements: readonly Achievement[],
  workouts: readonly TrainingWorkout[],
  nowMs: number,
): MilestoneNearBoost | null {
  const recentStrength = new Set<string>();
  for (const { startedAtMs, exercises } of workouts) {
    if (startedAtMs < nowMs - RECENT_LIFT_MS) continue;
    for (const { exerciseId } of exercises) {
      const id = STRENGTH_EXERCISE_IDS.get(exerciseId);
      if (id !== undefined) recentStrength.add(id);
    }
  }
  const typical = workouts.slice(-TYPICAL_WORKOUTS);
  const typicalVolumeG =
    typical.reduce((sum, w) => sum + volumeOf(w), 0) /
    Math.max(1, typical.length);

  let best: MilestoneNearBoost | null = null;
  for (const { id, name, category, metric, value, next } of achievements) {
    if (next === null || value <= 0) continue;
    if (category === "strength" && !recentStrength.has(id)) continue;
    const near = metric === "volume" ? typicalVolumeG : NEAR[metric];
    if (near === undefined || next.remaining > near) continue;
    if (best === null || next.fraction > best.next.fraction) {
      best = {
        kind: "milestone_near",
        achievementId: id,
        achievementName: name,
        metric,
        value,
        next,
      };
    }
  }
  return best;
}

function volumeOf(workout: TrainingWorkout): number {
  return workout.exercises.reduce((sum, e) => sum + e.volumeG, 0);
}

function liftNearRecord(
  workouts: readonly TrainingWorkout[],
  nowMs: number,
): Omit<LiftNearRecordBoost, "exerciseName"> | null {
  const recordBy = new Map<Uuid, BoostLift>();
  const recentBy = new Map<Uuid, BoostLift>();
  for (const { id, startedAtMs, exercises } of workouts) {
    for (const { exerciseId, bestSet } of exercises) {
      if (!bestSet) continue;
      const lift: BoostLift = {
        ...bestSet,
        oneRmG: oneRmG(bestSet),
        workoutId: id,
        startedAtMs,
      };
      if (lift.oneRmG > (recordBy.get(exerciseId)?.oneRmG ?? 0)) {
        recordBy.set(exerciseId, lift);
      }
      if (
        startedAtMs >= nowMs - RECENT_LIFT_MS &&
        lift.oneRmG > (recentBy.get(exerciseId)?.oneRmG ?? 0)
      ) {
        recentBy.set(exerciseId, lift);
      }
    }
  }

  let best: Omit<LiftNearRecordBoost, "exerciseName"> | null = null;
  let bestRatio = 0;
  for (const [exerciseId, recent] of recentBy) {
    const record = recordBy.get(exerciseId);
    if (!record) continue;
    const ratio = recent.oneRmG / record.oneRmG;
    if (ratio < NEAR_RECORD_RATIO || ratio >= 1) continue;
    if (
      ratio > bestRatio ||
      (ratio === bestRatio && best !== null && exerciseId < best.exerciseId)
    ) {
      bestRatio = ratio;
      best = {
        kind: "lift_near_record",
        exerciseId,
        recent,
        record,
        gapG: record.oneRmG - recent.oneRmG,
      };
    }
  }
  return best;
}

/** Local midnight on the Monday `weeksAgo` weeks before the week of `ms`. */
function localMonday(ms: number, weeksAgo = 0): number {
  const d = new Date(ms);
  return new Date(
    d.getFullYear(),
    d.getMonth(),
    d.getDate() - ((d.getDay() + 6) % 7) - weeksAgo * 7,
  ).getTime();
}

function bestWeek(
  workouts: readonly TrainingWorkout[],
  nowMs: number,
): BestWeekBoost | null {
  let i = workouts.length - 1;
  const takeWeek = (startMs: number) => {
    let volumeG = 0;
    let count = 0;
    for (; i >= 0; i--) {
      const workout = workouts[i] as TrainingWorkout;
      if (workout.startedAtMs < startMs) break;
      volumeG += volumeOf(workout);
      count++;
    }
    return { volumeG, count };
  };

  const current = takeWeek(localMonday(nowMs));
  if (current.volumeG <= 0) return null;
  for (let sinceWeeks = 1; ; sinceWeeks++) {
    const isBestEver = i < 0;
    if (
      isBestEver ||
      takeWeek(localMonday(nowMs, sinceWeeks)).volumeG >= current.volumeG
    ) {
      // Running out of history means the week before held the first workout.
      const weeks = isBestEver ? sinceWeeks - 1 : sinceWeeks;
      return weeks < MIN_WEEKS_FOR_BEST
        ? null
        : {
            kind: "best_week",
            volumeG: current.volumeG,
            workouts: current.count,
            sinceWeeks: weeks,
            isBestEver,
          };
    }
  }
}

function longestStreak(
  workouts: readonly TrainingWorkout[],
  nowMs: number,
): LongestStreakBoost | null {
  const { currentStreakWeeks, longestStreakWeeks } = computeWeeklyStreak(
    workouts.map((w) => w.startedAtMs),
    nowMs,
  );
  return currentStreakWeeks >= MIN_STREAK_WEEKS &&
    currentStreakWeeks === longestStreakWeeks
    ? { kind: "longest_streak", weeks: currentStreakWeeks }
    : null;
}

function recentCheers(
  cheers: readonly Cheer[],
  nowMs: number,
): RecentCheersBoost | null {
  const recent = cheers.filter((c) => c.atMs >= nowMs - RECENT_CHEERS_MS);
  const latest = recent.at(-1);
  if (!latest) return null;
  return {
    kind: "recent_cheers",
    count: recent.length,
    fromIds: Array.from(new Set(recent.map((c) => c.fromId).reverse())),
    latestWorkoutId: latest.workoutId,
  };
}

async function friendsTrainedToday(
  db: SqlDatabase,
  friends: readonly PullOwner[],
  nowMs: number,
): Promise<FriendsTrainedTodayBoost | null> {
  const now = new Date(nowMs);
  const today = {
    startMs: new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate(),
    ).getTime(),
    endMs: new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate() + 1,
    ).getTime(),
  };
  const trained: FriendsTrainedTodayBoost["friends"] = [];
  for (const { userId, displayName } of friends) {
    if ((await readTrainingWorkouts(db, userId, today)).length > 0) {
      trained.push({ ownerId: userId, displayName });
    }
  }
  return trained.length > 0
    ? { kind: "friends_trained_today", friends: trained }
    : null;
}

/**
 * A few true things worth showing right now, most worth showing first. Values
 * only: the screen picks the words, the units and the icons.
 *
 * Empty until the first sync is done, when a "best" could still be beaten by
 * a workout that hasn't arrived. Read it after Home has drawn, not with it.
 */
export async function readBoosts(
  db: SqlDatabase,
  options: ReadBoostsOptions,
): Promise<Boost[]> {
  const limit = options.limit ?? DEFAULT_BOOSTS_LIMIT;
  if (limit <= 0 || !(await readFirstSyncDone(db))) return [];
  const { ownerId } = options;
  const nowMs = options.nowMs + (await readServerClockOffsetMs(db));
  const facts = await readAchievementFacts(db, ownerId);
  const { workouts } = facts;
  const { friends } = await readOwner(db, ownerId);

  const nearRecord = liftNearRecord(workouts, nowMs);
  let namedRecord: LiftNearRecordBoost | null = null;
  if (nearRecord) {
    const { names } = await readCustomExerciseInfo(db, [nearRecord.exerciseId]);
    namedRecord = {
      ...nearRecord,
      exerciseName: resolveExerciseName(nearRecord.exerciseId, names),
    };
  }

  return [
    bestWeek(workouts, nowMs),
    milestoneNear(evaluateAchievements(facts, { nowMs }), workouts, nowMs),
    namedRecord,
    await friendsTrainedToday(db, friends, nowMs),
    recentCheers(facts.social?.cheersReceived ?? [], nowMs),
    longestStreak(workouts, nowMs),
  ]
    .filter((boost) => boost !== null)
    .slice(0, limit);
}
