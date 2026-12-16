import type { PrKind, Timestamp, Uuid } from "../protocol/types.ts";
import type {
  LocalWriter,
  StoredWorkoutSet,
  SyncStoreTx,
} from "../sync/store.ts";
import { compareByPosition } from "./order.ts";
import {
  type CompletionTarget,
  type LookupPreviousPerformance,
  needsPrevious,
  type PlannedSetValues,
  planCompletions,
} from "./previous-performance.ts";

/**
 * Decides which PR kinds a set earns at the moment it is completed. Belongs to the workout-math
 * module; the relay and the phone UI receive it injected. `set` already carries the new
 * `completedAt` and any weight and reps filled from the previous performance; the stored row
 * has neither yet, so judge `set`, not a fresh read. Return an empty array for "no PR".
 */
export type DetectPrKinds = (
  tx: SyncStoreTx,
  set: StoredWorkoutSet,
) => Promise<PrKind[]>;

export interface SetActionsOptions {
  writer: LocalWriter;
  detectPrKinds: DetectPrKinds;
  /** Fills empty weight and reps on "set done", and the watch's `upcoming` hints. */
  lookupPreviousPerformance: LookupPreviousPerformance;
}

/**
 * The set actions a phone tap runs. The watch relay calls the same functions, so a watch tap and
 * a phone tap write identical rows and identical outbox ops. Each call must run inside the
 * caller's store transaction.
 */
export interface SetActions {
  /**
   * "Set done". Writes `completedAt` and `prKinds`. A null `weightG` or `reps` is filled from the
   * set's previous performance (see `LookupPreviousPerformance`), each field on its own; values
   * the user entered are never changed. PR detection sees the filled values.
   */
  completeSet(
    tx: SyncStoreTx,
    setId: Uuid,
    completedAt: Timestamp,
  ): Promise<void>;
  /**
   * What `completeSet` would log for each of these incomplete sets, keyed by set ID. One lookup
   * call for the whole batch, none when every set has weight and reps. The watch state uses it
   * for `upcoming`, so the watch shows what a tap logs.
   */
  planCompletions(
    tx: SyncStoreTx,
    workoutId: Uuid,
    targets: readonly CompletionTarget[],
  ): Promise<Map<Uuid, PlannedSetValues>>;
  /**
   * Unticks a set: clears `completedAt` and `prKinds`. Weight and reps stay, including values
   * `completeSet` filled: after done and undone they are the set's own values, not hints.
   */
  uncompleteSet(tx: SyncStoreTx, setId: Uuid): Promise<void>;
  /**
   * Finishes a workout (decision 11): deletes every incomplete set, then writes `finishedAt`.
   * On the phone, call this through `WatchRelay.finishWorkout` so pending watch taps count first.
   */
  finishWorkout(
    tx: SyncStoreTx,
    workoutId: Uuid,
    finishedAt: Timestamp,
  ): Promise<void>;
}

export function createSetActions(options: SetActionsOptions): SetActions {
  const { writer, detectPrKinds, lookupPreviousPerformance } = options;

  /** Fills `set` from its previous performance. Reads nothing when weight and reps are set. */
  async function filled(
    tx: SyncStoreTx,
    set: StoredWorkoutSet,
  ): Promise<Pick<StoredWorkoutSet, "weightG" | "reps">> {
    if (!needsPrevious(set)) return set;
    const [entry, siblings] = await Promise.all([
      tx.getEntry(set.entryId),
      tx.listSetsByEntry(set.entryId),
    ]);
    if (!entry) return set;
    // 1-based place in position order, counted without sorting or copying the list.
    let setNumber = 1;
    for (const s of siblings) {
      if (s.id !== set.id && compareByPosition(s, set) < 0) setNumber++;
    }
    const plan = await planCompletions(
      lookupPreviousPerformance,
      tx,
      set.workoutId,
      [{ set, exerciseId: entry.exerciseId, setNumber }],
    );
    return plan.get(set.id) ?? set;
  }

  return {
    async completeSet(tx, setId, completedAt) {
      const existing = await tx.getSet(setId);
      if (!existing) throw new Error(`Set ${setId} not found locally`);
      const { weightG, reps } = await filled(tx, existing);
      const prKinds = await detectPrKinds(tx, {
        ...existing,
        weightG,
        reps,
        completedAt,
      });
      await writer.patchSet(tx, setId, {
        completedAt,
        prKinds: [...prKinds],
        // Only fields that changed, so a set with both values writes the same op as before.
        ...(weightG !== existing.weightG ? { weightG } : {}),
        ...(reps !== existing.reps ? { reps } : {}),
      });
    },

    planCompletions(tx, workoutId, targets) {
      return planCompletions(lookupPreviousPerformance, tx, workoutId, targets);
    },

    async uncompleteSet(tx, setId) {
      await writer.patchSet(tx, setId, { completedAt: null, prKinds: [] });
    },

    async finishWorkout(tx, workoutId, finishedAt) {
      // Finishing twice (a double tap, a retry) changes nothing.
      const workout = await tx.getWorkout(workoutId);
      if (workout?.finishedAt) return;
      const sets = await tx.listSetsByWorkout(workoutId);
      for (const set of sets) {
        if (set.completedAt === null) {
          await writer.deleteRow(tx, "set", set.id);
        }
      }
      await writer.patchWorkout(tx, workoutId, { finishedAt });
    },
  };
}
