import { TRAINING_NOW_WINDOW_MS } from "../protocol/constants.ts";
import type { Timestamp, Uuid } from "../protocol/types.ts";
import { countLoggedSets } from "../workout/drops.ts";
import { lastLoggedAt } from "../workout/split-sets.ts";
import type {
  StoredExerciseEntry,
  StoredWorkout,
  StoredWorkoutSet,
} from "./store.ts";

export interface TrainingNowWorkoutLike {
  finishedAt: Timestamp | null;
  updatedAt: Timestamp | null;
}

/**
 * Returns true if the workout is in progress (`finishedAt === null`) and its
 * server `updatedAt` is within the 3-hour "training now" window, adjusted for
 * the client's stored `serverClockOffsetMs = serverTime - deviceTime`.
 */
export function isTrainingNow(
  workout: TrainingNowWorkoutLike,
  nowMs: number,
  serverClockOffsetMs: number,
  windowMs: number = TRAINING_NOW_WINDOW_MS,
): boolean {
  if (workout.finishedAt !== null || workout.updatedAt === null) {
    return false;
  }
  const updatedAtMs = Date.parse(workout.updatedAt);
  if (Number.isNaN(updatedAtMs)) {
    return false;
  }
  const adjustedNowMs = nowMs + serverClockOffsetMs;
  return adjustedNowMs - updatedAtMs < windowMs;
}

export interface FriendWorkoutWithDetails {
  workout: StoredWorkout;
  entries: readonly StoredExerciseEntry[];
  sets: readonly StoredWorkoutSet[];
}

export interface FriendTrainingNowStatus {
  kind: "training_now";
  workout: StoredWorkout;
  completedSetCount: number;
  currentExerciseId: Uuid | null;
  latestCompletedAt: Timestamp | null;
}

export interface FriendLastWorkoutStatus {
  kind: "last_workout";
  workout: StoredWorkout;
}

export interface FriendNoActivityStatus {
  kind: "none";
}

export type FriendActivityStatus =
  FriendTrainingNowStatus | FriendLastWorkoutStatus | FriendNoActivityStatus;

/** Latest first. One that doesn't parse goes after every one that does. */
function compareTimestampsDesc(
  a: Timestamp,
  aId: Uuid,
  b: Timestamp,
  bId: Uuid,
): number {
  const aMs = Date.parse(a);
  const bMs = Date.parse(b);
  if (Number.isNaN(aMs) !== Number.isNaN(bMs)) {
    return Number.isNaN(aMs) ? 1 : -1;
  }
  if (!Number.isNaN(aMs) && aMs !== bMs) {
    return bMs - aMs;
  }
  if (a !== b) {
    return b.localeCompare(a);
  }
  return bId.localeCompare(aId);
}

/**
 * Derives a friend's screen row status per docs/sync/push-pull.md ("Visibility"):
 * - Training now: latest-started in-progress workout whose updatedAt is within 3 hours.
 *   Reports completed set count and latest completed set's exerciseId (null = "Just started").
 * - Last workout: otherwise, the finished workout with the latest startedAt.
 */
export function selectFriendActivity(
  workouts: readonly FriendWorkoutWithDetails[],
  nowMs: number,
  serverClockOffsetMs: number,
  windowMs: number = TRAINING_NOW_WINDOW_MS,
): FriendActivityStatus {
  const liveWorkouts = workouts.filter((item) =>
    isTrainingNow(item.workout, nowMs, serverClockOffsetMs, windowMs),
  );

  if (liveWorkouts.length > 0) {
    liveWorkouts.sort((a, b) =>
      compareTimestampsDesc(
        a.workout.startedAt,
        a.workout.id,
        b.workout.startedAt,
        b.workout.id,
      ),
    );
    const active = liveWorkouts[0];
    if (active) {
      const entryById = new Map<Uuid, StoredExerciseEntry>();
      for (const entry of active.entries) {
        entryById.set(entry.id, entry);
      }

      const completedSets = active.sets.flatMap((set) => {
        const loggedAt = lastLoggedAt(set);
        return loggedAt === null ? [] : [{ set, loggedAt }];
      });

      if (completedSets.length === 0) {
        return {
          kind: "training_now",
          workout: active.workout,
          completedSetCount: 0,
          currentExerciseId: null,
          latestCompletedAt: null,
        };
      }

      completedSets.sort((a, b) =>
        compareTimestampsDesc(a.loggedAt, a.set.id, b.loggedAt, b.set.id),
      );
      const latest = completedSets[0];
      const latestEntry = latest
        ? entryById.get(latest.set.entryId)
        : undefined;

      return {
        kind: "training_now",
        workout: active.workout,
        completedSetCount: countLoggedSets(
          active.sets.map((s) => ({ ...s, completedAt: lastLoggedAt(s) })),
        ),
        currentExerciseId: latestEntry?.exerciseId ?? null,
        latestCompletedAt: latest?.loggedAt ?? null,
      };
    }
  }

  const finishedWorkouts = workouts.filter(
    (item) => item.workout.finishedAt !== null,
  );
  if (finishedWorkouts.length === 0) {
    return { kind: "none" };
  }

  finishedWorkouts.sort((a, b) =>
    compareTimestampsDesc(
      a.workout.startedAt,
      a.workout.id,
      b.workout.startedAt,
      b.workout.id,
    ),
  );
  const latestFinished = finishedWorkouts[0];
  if (!latestFinished) {
    return { kind: "none" };
  }
  return {
    kind: "last_workout",
    workout: latestFinished.workout,
  };
}
