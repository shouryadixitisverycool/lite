import type { NewAchievement } from "../achievements/index.ts";
import type { Timestamp, Uuid } from "../protocol/types.ts";
import { readAchievementsEarnedByWorkout } from "../sqlite/achievements.ts";
import type { SqlDatabase } from "../sqlite/driver.ts";
import type { LocalWriter, SyncStoreTx } from "../sync/store.ts";

/**
 * Finishes a workout (decision 11): deletes every incomplete set, then writes
 * `finishedAt`. Returns false, and writes nothing, when it already was
 * finished (a double tap, a retry).
 */
export async function finishWorkout(
  tx: SyncStoreTx,
  writer: LocalWriter,
  workoutId: Uuid,
  finishedAt: Timestamp,
): Promise<boolean> {
  const workout = await tx.getWorkout(workoutId);
  if (workout?.finishedAt) return false;
  for (const set of await tx.listSetsByWorkout(workoutId)) {
    if (set.completedAt === null) await writer.deleteRow(tx, "set", set.id);
  }
  await writer.patchWorkout(tx, workoutId, { finishedAt });
  return true;
}

export interface FinishWorkoutOptions {
  ownerId: Uuid;
  workoutId: Uuid;
  finishedAt: Timestamp;
  /** Device clock in ms. */
  nowMs: number;
}

export interface FinishWorkoutResult {
  /** False when the workout was already finished. Then nothing is new either. */
  finished: boolean;
  newAchievements: NewAchievement[];
}

/**
 * Finishes a workout and returns what it newly earned, for the finish screen
 * to celebrate. This is the only call that reports an achievement as new.
 *
 * `db` must be the connection behind `tx`, so the read sees the finish.
 */
export async function finishWorkoutReturningAchievements(
  tx: SyncStoreTx,
  writer: LocalWriter,
  db: SqlDatabase,
  options: FinishWorkoutOptions,
): Promise<FinishWorkoutResult> {
  const { ownerId, workoutId, finishedAt, nowMs } = options;
  if (!(await finishWorkout(tx, writer, workoutId, finishedAt))) {
    return { finished: false, newAchievements: [] };
  }
  return {
    finished: true,
    newAchievements: await readAchievementsEarnedByWorkout(db, {
      ownerId,
      workoutId,
      nowMs,
    }),
  };
}
