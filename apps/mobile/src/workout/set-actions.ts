import type {
  LocalWriter,
  SqlDatabase,
  SyncStoreTx,
  Timestamp,
  Uuid,
} from "@lite/core";
import { readLastTime } from "./last-time";
import { fillFromHint, hintFor } from "./logic";

/** The same shape as `SetActions` in dixit's #14 (`packages/core/src/workout/set-actions.ts`). */
export interface SetActions {
  /** Logs a set. Empty weight and reps take last time's values first (docs/UI.md, "The set row"). */
  completeSet(
    tx: SyncStoreTx,
    setId: Uuid,
    completedAt: Timestamp,
  ): Promise<void>;
  uncompleteSet(tx: SyncStoreTx, setId: Uuid): Promise<void>;
  /**
   * Adds `delta` to the set's stored reps, or to `emptyReps` when it has none,
   * clamped to 0..1000. Reads inside the transaction, so quick taps each count.
   */
  addReps(
    tx: SyncStoreTx,
    setId: Uuid,
    delta: number,
    emptyReps: number,
  ): Promise<void>;
  /** Deletes every incomplete set, then writes `finishedAt` (decision 11). */
  finishWorkout(
    tx: SyncStoreTx,
    workoutId: Uuid,
    finishedAt: Timestamp,
  ): Promise<void>;
}

/**
 * `db` is the store's own connection. Reads on it inside a transaction see that transaction's writes.
 */
// shortcut: temporary SetActions until dixit's #14 merges. Then build on core's createSetActions, keep the hint fill (or drop it if core's completeSet does it), and leave the screen alone. PR detection is skipped, so prKinds stays empty.
export function createSetActions(options: {
  writer: LocalWriter;
  db: SqlDatabase;
}): SetActions {
  const { writer, db } = options;

  return {
    async completeSet(tx, setId, completedAt) {
      const set = await tx.getSet(setId);
      if (!set) throw new Error(`Set ${setId} not found locally`);
      let fill = {};
      const entry = await tx.getEntry(set.entryId);
      if ((set.weightG === null || set.reps === null) && entry) {
        const siblings = await tx.listSetsByEntry(set.entryId);
        const index = siblings
          .sort((a, b) => a.position - b.position || (a.id < b.id ? -1 : 1))
          .findIndex((s) => s.id === setId);
        const lastTime = await readLastTime(
          db,
          set.ownerId,
          entry.exerciseId,
          set.workoutId,
        );
        fill = fillFromHint(set, hintFor(index, lastTime));
      }
      await writer.patchSet(tx, setId, { ...fill, completedAt });
    },

    async uncompleteSet(tx, setId) {
      await writer.patchSet(tx, setId, { completedAt: null });
    },

    async addReps(tx, setId, delta, emptyReps) {
      const set = await tx.getSet(setId);
      if (!set) throw new Error(`Set ${setId} not found locally`);
      const reps = Math.min(1000, Math.max(0, (set.reps ?? emptyReps) + delta));
      if (reps !== set.reps) await writer.patchSet(tx, setId, { reps });
    },

    async finishWorkout(tx, workoutId, finishedAt) {
      const workout = await tx.getWorkout(workoutId);
      if (!workout || workout.finishedAt) return; // a double tap finishes once
      for (const set of await tx.listSetsByWorkout(workoutId)) {
        if (set.completedAt === null) await writer.deleteRow(tx, "set", set.id);
      }
      await writer.patchWorkout(tx, workoutId, { finishedAt });
    },
  };
}
