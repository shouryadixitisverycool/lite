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
/**
 * Of those weeks, how many need volume. Otherwise one light set after a layoff
 * or a run of bodyweight weeks would be a "best week".
 */
const MIN_TRAINED_WEEKS_FOR_BEST = 4;
const MIN_STREAK_WEEKS = 4;
/** Workouts averaged to tell whether one more would cross a volume tier. */
const TYPICAL_WORKOUTS = 10;

/** One more of what the achievement counts reaches its next tier. */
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

/** The current run of weeks is longer than every earlier one. */
export interface LongestStreakBoost {
  kind: "longest_streak";
  weeks: number;
}

/** Friends with a finished workout that started today. */
export interface FriendsTrainedTodayBoost {
  kind: "friends_trained_today";
  friends: Array<{ ownerId: Uuid; displayName: string }>;
}

/** Reactions to your workouts in the last 7 days. */
export interface RecentCheersBoost {
  kind: "recent_cheers";
  count: number;
  /** Most recent first, without repeats. */
  from: Array<{ ownerId: Uuid; displayName: string | null }>;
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
    for (const { exerciseId, workingSets } of exercises) {
      if (workingSets === 0) continue;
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
  const byMonday = new Map<number, { volumeG: number; workouts: number }>();
  for (const workout of workouts) {
    const monday = localMonday(workout.startedAtMs);
    const week = byMonday.get(monday) ?? { volumeG: 0, workouts: 0 };
    byMonday.set(monday, week);
    week.volumeG += volumeOf(workout);
    week.workouts++;
  }
  const thisMonday = localMonday(nowMs);
  const current = byMonday.get(thisMonday);
  if (!current || current.volumeG <= 0) return null;
  byMonday.delete(thisMonday);

  // Rounded, because a week with a clock change isn't exactly 7 days.
  const earlier = Array.from(byMonday, ([monday, week]) => ({
    weeksAgo: Math.round((thisMonday - monday) / (7 * DAY_MS)),
    volumeG: week.volumeG,
  }));
  const trainedLately = earlier.filter(
    (week) => week.weeksAgo <= MIN_WEEKS_FOR_BEST && week.volumeG > 0,
  );
  if (trainedLately.length < MIN_TRAINED_WEEKS_FOR_BEST) return null;
  // Oldest first, so the last match is the most recent.
  const asGood = earlier.findLast((week) => week.volumeG >= current.volumeG);
  const sinceWeeks = (asGood ?? earlier[0])?.weeksAgo ?? 0;
  if (sinceWeeks < MIN_WEEKS_FOR_BEST) return null;
  return {
    kind: "best_week",
    ...current,
    sinceWeeks,
    isBestEver: asGood === undefined,
  };
}

function longestStreak(
  workouts: readonly TrainingWorkout[],
  nowMs: number,
): LongestStreakBoost | null {
  const starts = workouts.map((w) => w.startedAtMs);
  const weeks = computeWeeklyStreak(starts, nowMs).currentStreakWeeks;
  if (weeks < MIN_STREAK_WEEKS) return null;
  const trainedThisWeek = (starts.at(-1) ?? 0) >= localMonday(nowMs);
  const runStart = localMonday(nowMs, trainedThisWeek ? weeks - 1 : weeks);
  const before = computeWeeklyStreak(
    starts.filter((ms) => ms < runStart),
    nowMs,
  ).longestStreakWeeks;
  return weeks > before ? { kind: "longest_streak", weeks } : null;
}

function recentCheers(
  cheers: readonly Cheer[],
  ownerNames: Readonly<Record<Uuid, string>>,
  nowMs: number,
): RecentCheersBoost | null {
  const recent = cheers.filter((c) => c.atMs >= nowMs - RECENT_CHEERS_MS);
  const latest = recent.at(-1);
  if (!latest) return null;
  return {
    kind: "recent_cheers",
    count: recent.length,
    from: Array.from(
      new Set(recent.map((c) => c.fromId).reverse()),
      (ownerId) => ({ ownerId, displayName: ownerNames[ownerId] ?? null }),
    ),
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
  // A clock that was wrong can date a workout in the future.
  const workouts = facts.workouts.filter((w) => w.startedAtMs <= nowMs);
  const { friends, ownerNames } = await readOwner(db, ownerId);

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
    milestoneNear(
      evaluateAchievements({ ...facts, workouts }, { nowMs }),
      workouts,
      nowMs,
    ),
    namedRecord,
    await friendsTrainedToday(db, friends, nowMs),
    recentCheers(facts.social?.cheersReceived ?? [], ownerNames, nowMs),
    longestStreak(workouts, nowMs),
  ]
    .filter((boost) => boost !== null)
    .slice(0, limit);
}
