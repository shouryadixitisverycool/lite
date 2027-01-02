import type { SqlDatabase } from "../sqlite/driver.ts";
import {
  readExerciseWorkoutSetsFrom,
  readExerciseWorkoutsFrom,
  readPriorExercisePrBests,
} from "../sqlite/pr-history.ts";
import type {
  LocalWriter,
  StoredExerciseEntry,
  SyncStoreTx,
} from "../sync/store.ts";
import {
  type LoadExerciseWorkoutSetsFrom,
  type LoadExerciseWorkoutsFrom,
  type LoadPriorExercisePrBests,
  recomputeExercisePrsFromWorkout,
  recomputeWorkoutExercisePrs,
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
  loadExerciseWorkoutSetsFrom?: LoadExerciseWorkoutSetsFrom;
} {
  if (!db) return {};
  return {
    loadPriorBest: (_tx, query) => readPriorExercisePrBests(db, query),
    loadExerciseWorkoutsFrom: (_tx, query) =>
      readExerciseWorkoutsFrom(db, query),
    loadExerciseWorkoutSetsFrom: (_tx, query) =>
      readExerciseWorkoutSetsFrom(db, query),
  };
}

/**
 * Recounts an exercise's records in one workout after an open split set of it
 * was joined or deleted, since volume may compare as entered again. An open set
 * never counts in another workout's records, so those stay as they are. Sets at
 * x2 gain no volume record from this: the split may have turned their entry to
 * x2, and then even sets would earn records for the turn. Returns how many sets
 * changed.
 */
export async function recountAfterUnsplit(
  tx: SyncStoreTx,
  writer: LocalWriter,
  db: SqlDatabase | null | undefined,
  entry: Pick<StoredExerciseEntry, "ownerId" | "workoutId" | "exerciseId">,
): Promise<number> {
  return recomputeWorkoutExercisePrs(tx, writer, {
    ownerId: entry.ownerId,
    workoutId: entry.workoutId,
    exerciseId: entry.exerciseId,
    noNewVolumeAtBothSides: true,
    ...createPrLoaders(db),
  });
}

/**
 * Recounts an exercise's records from one workout on after an open set of it
 * was split, since volume then compares both sides. Returns how many sets
 * changed.
 */
export async function recountAfterSplit(
  tx: SyncStoreTx,
  writer: LocalWriter,
  db: SqlDatabase | null | undefined,
  entry: Pick<StoredExerciseEntry, "ownerId" | "workoutId" | "exerciseId">,
): Promise<number> {
  return recomputeExercisePrsFromWorkout(tx, writer, {
    ownerId: entry.ownerId,
    workoutId: entry.workoutId,
    exerciseId: entry.exerciseId,
    ...createPrLoaders(db),
  });
}
