import { resolveEffectiveSides } from "../library/sides.ts";
import type { Uuid } from "../protocol/types.ts";
import type { SqlDatabase } from "../sqlite/driver.ts";
import {
  readExerciseWorkoutsFrom,
  readPriorExercisePrBests,
} from "../sqlite/pr-history.ts";
import type {
  LocalWriter,
  StoredWorkoutSet,
  SyncStoreTx,
} from "../sync/store.ts";
import {
  type LoadExerciseWorkoutsFrom,
  type LoadPriorExercisePrBests,
  PR_KIND_ORDER,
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
 * Recounts an exercise's records after an open split set of it was joined or
 * deleted, since volume may compare as entered again. Sets at x2 gain no volume
 * record from this: the split may have turned their entry to x2, and then even
 * sets would earn records for the turn. Returns how many sets changed.
 */
export async function recountAfterUnsplit(
  tx: SyncStoreTx,
  writer: LocalWriter,
  db: SqlDatabase | null | undefined,
  options: { ownerId: Uuid; workoutId: Uuid; exerciseId: Uuid },
): Promise<number> {
  const { ownerId, workoutId, exerciseId } = options;
  const custom = await tx.getCustomExercise(exerciseId);
  const entries = (await tx.listEntriesByWorkout(workoutId)).filter(
    (entry) => entry.ownerId === ownerId && entry.exerciseId === exerciseId,
  );
  const both = entries.filter(
    (entry) => resolveEffectiveSides(entry, custom ? [custom] : []) === 2,
  );
  if (both.length === entries.length) return 0;

  const withoutVolume: StoredWorkoutSet[] = [];
  for (const entry of both)
    for (const set of await tx.listSetsByEntry(entry.id))
      if (!set.prKinds.includes("volume")) withoutVolume.push(set);

  let patched = await recomputeExercisePrsFromWorkout(tx, writer, {
    ownerId,
    workoutId,
    exerciseId,
    ...createPrLoaders(db),
  });
  for (const { id, prKinds } of withoutVolume) {
    const now = (await tx.getSet(id))?.prKinds ?? [];
    if (!now.includes("volume")) continue;
    const kept = PR_KIND_ORDER.filter(
      (kind) => kind !== "volume" && now.includes(kind),
    );
    await writer.patchSet(tx, id, { prKinds: kept });
    if (kept.join() === prKinds.join()) patched -= 1;
  }
  return patched;
}
