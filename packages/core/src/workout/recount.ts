import { resolveEffectiveSides } from "../library/sides.ts";
import type { SqlDatabase } from "../sqlite/driver.ts";
import {
  readExerciseWorkoutsFrom,
  readPriorExercisePrBests,
} from "../sqlite/pr-history.ts";
import type {
  LocalWriter,
  StoredExerciseEntry,
  SyncStoreTx,
} from "../sync/store.ts";
import {
  type LoadExerciseWorkoutsFrom,
  type LoadPriorExercisePrBests,
  recomputeExercisePrsFromWorkout,
} from "./pr-detection.ts";

/**
 * Builds SQLite-backed PR loaders when `db` is provided.
 *
 * IMPORTANT: `db` must be the same SQLite connection backing `tx` so reads
 * observe uncommitted writes and deletes made earlier in the transaction. Pass
 * `null` or `undefined` when running against an in-memory `SyncStoreTx`.
 */
export function createPrLoaders(db: SqlDatabase | null | undefined): {
  loadPriorBest?: LoadPriorExercisePrBests;
  loadExerciseWorkoutsFrom?: LoadExerciseWorkoutsFrom;
} {
  if (!db) return {};
  return {
    loadPriorBest: (_tx, query) => readPriorExercisePrBests(db, query),
    loadExerciseWorkoutsFrom: (_tx, query) =>
      readExerciseWorkoutsFrom(db, query),
  };
}

/**
 * Recounts the records of `entry`'s exercise after an open split set was joined
 * or deleted, since volume may compare as entered again. An entry at x2 is left
 * alone: the split may have turned it, and then its even sets would earn
 * records for the turn. Returns how many sets changed.
 */
export async function recountAfterUnsplit(
  tx: SyncStoreTx,
  writer: LocalWriter,
  db: SqlDatabase | null | undefined,
  entry: StoredExerciseEntry,
): Promise<number> {
  const custom = await tx.getCustomExercise(entry.exerciseId);
  if (resolveEffectiveSides(entry, custom ? [custom] : []) === 2) return 0;
  return recomputeExercisePrsFromWorkout(tx, writer, {
    ownerId: entry.ownerId,
    workoutId: entry.workoutId,
    exerciseId: entry.exerciseId,
    ...createPrLoaders(db),
  });
}
