import {
  deleteSet,
  discardWorkout,
  removeExerciseEntry,
  reorderExerciseEntries,
  type SetType,
  type SyncStoreTx,
  setSetType,
  setWorkoutPrivate,
  type Uuid,
  updateExerciseEntryMeta,
  updateWorkoutMeta,
} from "@lite/core";
import type { AppStore } from "@/data/app-store";

type App = Pick<AppStore, "writer" | "db" | "ownerId">;

/**
 * The `@lite/core` workout edits, bound to the signed-in owner, the app's
 * writer and its SQLite connection (the one backing every transaction, so PR
 * recomputes see the transaction's own writes). Call each inside a store
 * transaction, e.g. through `writeLocal`.
 */
export function workoutEdits(app: App) {
  const { writer, db, ownerId } = app;
  return {
    /** Title and notes, on an active or finished workout. Blank notes clear them. */
    meta: (
      tx: SyncStoreTx,
      workoutId: Uuid,
      patch: { title?: string; notes?: string | null },
    ) => updateWorkoutMeta(tx, writer, { ownerId, workoutId, ...patch }),
    /** Hides a workout from friends, or shows it to them again. */
    setPrivate: (tx: SyncStoreTx, workoutId: Uuid, isPrivate: boolean) =>
      setWorkoutPrivate(tx, writer, workoutId, isPrivate),
    /** Deletes a workout and recomputes PRs it held for later workouts. */
    discard: (tx: SyncStoreTx, workoutId: Uuid) =>
      discardWorkout(tx, writer, db, { ownerId, workoutId }),
    removeEntry: (tx: SyncStoreTx, entryId: Uuid) =>
      removeExerciseEntry(tx, writer, db, { ownerId, entryId }),
    reorder: (
      tx: SyncStoreTx,
      workoutId: Uuid,
      orderedEntryIds: readonly Uuid[],
    ) =>
      reorderExerciseEntries(tx, writer, {
        ownerId,
        workoutId,
        orderedEntryIds,
        db,
      }),
    /** Notes and the rest override (null for the app default, 0 for no timer). */
    entryMeta: (
      tx: SyncStoreTx,
      entryId: Uuid,
      patch: { notes?: string | null; restSeconds?: number | null },
    ) => updateExerciseEntryMeta(tx, writer, { ownerId, entryId, ...patch }),
    /** The note that stays with the exercise. Blank clears it. */
    lastingNote: (tx: SyncStoreTx, exerciseId: Uuid, text: string) =>
      writer.setExerciseNote(tx, exerciseId, cleanNotes(text)),
    deleteSet: (tx: SyncStoreTx, setId: Uuid) =>
      deleteSet(tx, writer, db, { ownerId, setId }),
    setType: (tx: SyncStoreTx, setId: Uuid, type: SetType) =>
      setSetType(tx, writer, db, { ownerId, setId, type }),
  };
}

/** Trimmed notes, or null when blank, so clearing a note removes it. */
export function cleanNotes(text: string): string | null {
  const t = text.trim();
  return t.length > 0 ? t : null;
}
