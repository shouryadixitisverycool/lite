import type { PrKind, Timestamp, Uuid } from "../protocol/types.ts";
import type {
  LocalWriter,
  StoredWorkoutSet,
  SyncStoreTx,
} from "../sync/store.ts";

/**
 * Decides which PR kinds a set earns at the moment it is completed. Belongs to the workout-math
 * module; the relay and the phone UI receive it injected. `set` already carries the new
 * `completedAt`. Return an empty array for "no PR".
 */
export type DetectPrKinds = (
  tx: SyncStoreTx,
  set: StoredWorkoutSet,
) => Promise<PrKind[]>;

export interface SetActionsOptions {
  writer: LocalWriter;
  detectPrKinds: DetectPrKinds;
}

/**
 * The set actions a phone tap runs. The watch relay calls the same functions, so a watch tap and
 * a phone tap write identical rows and identical outbox ops. Each call must run inside the
 * caller's store transaction.
 */
export interface SetActions {
  /** "Set done". Writes `completedAt` and `prKinds` only, so weight and reps stay as they are. */
  completeSet(
    tx: SyncStoreTx,
    setId: Uuid,
    completedAt: Timestamp,
  ): Promise<void>;
  /** Unticks a set: clears `completedAt` and `prKinds`. */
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
  const { writer, detectPrKinds } = options;

  return {
    async completeSet(tx, setId, completedAt) {
      const existing = await tx.getSet(setId);
      if (!existing) throw new Error(`Set ${setId} not found locally`);
      const prKinds = await detectPrKinds(tx, { ...existing, completedAt });
      await writer.patchSet(tx, setId, { completedAt, prKinds: [...prKinds] });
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
