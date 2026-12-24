import type { NewAchievement } from "../achievements/index.ts";
import type { Timestamp, Uuid } from "../protocol/types.ts";
import { readAchievementsEarnedByWorkout } from "../sqlite/achievements.ts";
import type { SqlDatabase } from "../sqlite/driver.ts";
import type { SqliteSyncStore } from "../sqlite/sqlite-store.ts";
import type { LocalWriter, SyncStoreTx } from "../sync/store.ts";
import { recountAfterUnsplit } from "./recount.ts";
import { closeOpenSide, isAnySideLogged, isSplit } from "./split-sets.ts";

/**
 * Finishes a workout (decision 11): deletes every set with nothing logged,
 * drops the open side of a half-done one, then writes `finishedAt`. Returns
 * false, and writes nothing, when it already was finished (a double tap, a
 * retry).
 */
export async function finishWorkout(
  tx: SyncStoreTx,
  writer: LocalWriter,
  workoutId: Uuid,
  finishedAt: Timestamp,
): Promise<boolean> {
  const workout = await tx.getWorkout(workoutId);
  if (workout?.finishedAt) return false;
  await dropOpenSets(tx, writer, workoutId);
  await writer.patchWorkout(tx, workoutId, { finishedAt });
  return true;
}

/**
 * Leaves only what was logged in a workout, for a finish. Pass the connection
 * behind `tx` as `db`, if it has one, so a recount of records needn't walk the
 * whole history.
 */
export async function dropOpenSets(
  tx: SyncStoreTx,
  writer: LocalWriter,
  workoutId: Uuid,
  db?: SqlDatabase | null,
): Promise<void> {
  /** The entries that lost an open split set. */
  const unsplit = new Set<Uuid>();
  for (const set of await tx.listSetsByWorkout(workoutId)) {
    if (!isAnySideLogged(set)) {
      await writer.deleteRow(tx, "set", set.id);
      if (isSplit(set)) unsplit.add(set.entryId);
      continue;
    }
    const patch = closeOpenSide(set);
    if (patch !== null) await writer.patchSet(tx, set.id, patch);
  }
  for (const entryId of unsplit) {
    const entry = await tx.getEntry(entryId);
    if (entry) await recountAfterUnsplit(tx, writer, db, entry);
  }
}

export interface FinishWorkoutOptions {
  ownerId: Uuid;
  workoutId: Uuid;
  finishedAt: Timestamp;
  /** Device clock in ms. */
  nowMs: number;
  /** Told when the workout is finished but reading its achievements failed. */
  onAchievementsError?: ((error: unknown) => void) | undefined;
}

export interface FinishWorkoutResult {
  /** False when the workout was already finished. Then nothing is new either. */
  finished: boolean;
  newAchievements: NewAchievement[];
}

/**
 * Finishes a workout and returns what it newly earned, for the finish screen
 * to celebrate. The finish commits first, so a failed read can't undo it.
 *
 * With a watch, call `WatchRelay.finishWorkout` and then
 * `readAchievementsEarnedByWorkout` instead.
 */
export async function finishWorkoutReturningAchievements(
  store: SqliteSyncStore,
  writer: LocalWriter,
  options: FinishWorkoutOptions,
): Promise<FinishWorkoutResult> {
  const { workoutId, finishedAt } = options;
  const finished = await store.transaction((tx) =>
    finishWorkout(tx, writer, workoutId, finishedAt),
  );
  if (!finished) return { finished, newAchievements: [] };
  try {
    return {
      finished,
      newAchievements: await store.read((db) =>
        readAchievementsEarnedByWorkout(db, options),
      ),
    };
  } catch (error) {
    options.onAchievementsError?.(error);
    return { finished, newAchievements: [] };
  }
}
