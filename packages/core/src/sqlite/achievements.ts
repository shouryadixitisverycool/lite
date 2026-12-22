import {
  type Achievement,
  achievementsAddedBy,
  evaluateAchievements,
  type NewAchievement,
} from "../achievements/index.ts";
import type { Uuid } from "../protocol/types.ts";
import type { SqlDatabase } from "./driver.ts";
import { readServerClockOffsetMs } from "./friends-internal.ts";
import { readAchievementFacts, readFirstSyncDone } from "./training-facts.ts";

export interface ReadAchievementsOptions {
  /** The signed-in user or a friend. A friend's list has no `social` achievements. */
  ownerId: Uuid;
  /** Device clock in ms. Only decides whether the current week streak is still going. */
  nowMs: number;
}

export interface ReadNewAchievementsOptions extends ReadAchievementsOptions {
  /** The workout that was just finished. */
  workoutId: Uuid;
}

/**
 * Every achievement for `ownerId`, in display order, worked out from the
 * workouts in the local database. Nothing is stored, so an edit, a delete or
 * an import shows up on the next read. See docs/achievements.md.
 */
export async function readAchievements(
  db: SqlDatabase,
  options: ReadAchievementsOptions,
): Promise<Achievement[]> {
  const facts = await readAchievementFacts(db, options.ownerId);
  const offsetMs = await readServerClockOffsetMs(db);
  return evaluateAchievements(facts, { nowMs: options.nowMs + offsetMs });
}

/**
 * What a finished workout newly earned. Call it once, right after a finish
 * that `WatchRelay.finishWorkout` or `SetActions` made.
 * `finishWorkoutReturningAchievements` does both in one transaction.
 *
 * Empty until the first sync is done: with half the history still on the
 * server, a hundredth workout would look like a first one.
 */
export async function readAchievementsEarnedByWorkout(
  db: SqlDatabase,
  options: ReadNewAchievementsOptions,
): Promise<NewAchievement[]> {
  if (!(await readFirstSyncDone(db))) return [];
  const facts = await readAchievementFacts(db, options.ownerId);
  const offsetMs = await readServerClockOffsetMs(db);
  return achievementsAddedBy(
    facts,
    options.workoutId,
    options.nowMs + offsetMs,
  );
}
