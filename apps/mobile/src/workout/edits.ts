import {
  chooseSides,
  type DoneAs,
  deleteSet,
  discardWorkout,
  isAnySideLogged,
  isSplit,
  readStartingSides,
  recountAfterSplit,
  removeExerciseEntry,
  reorderExerciseEntries,
  resolveDefaultSides,
  type SetType,
  type Sides,
  type SplitFields,
  type StoredWorkoutSet,
  type SyncStoreTx,
  setExerciseDoneAs,
  setSetType,
  setWorkoutPrivate,
  type Uuid,
  updateExerciseEntryMeta,
  updateWorkoutMeta,
} from "@lite/core";
import type { AppStore } from "@/data/app-store";
import { headType } from "./logic";
import { keepOrder } from "./order-logic";
import { nextLayout } from "./parts";
import { setsInOrder } from "./set-actions";

type App = Pick<AppStore, "writer" | "db" | "ownerId">;

/**
 * The `@lite/core` workout edits, bound to the signed-in owner, the app's
 * writer and its SQLite connection (the one backing every transaction, so PR
 * recomputes see the transaction's own writes). Call each inside a store
 * transaction, e.g. through `writeLocal`.
 */
export function workoutEdits(app: App) {
  const { writer, db, ownerId } = app;
  /**
   * Counts an entry's volume once or for both sides, and recomputes PRs here
   * and in later workouts. The exercise's own default is stored as null, so
   * the entry follows that default if it's ever corrected, and the next
   * workout has no override to repeat. Anything else is stored as picked.
   *
   * The default is read in the transaction, because sync may have changed it
   * since the screen drew. An entry that's gone changes nothing.
   */
  const setSides = async (tx: SyncStoreTx, entryId: Uuid, sides: Sides) => {
    const entry = await tx.getEntry(entryId);
    if (!entry) return;
    const custom = await tx.getCustomExercise(entry.exerciseId);
    const byDefault = resolveDefaultSides(
      entry.exerciseId,
      custom ? [custom] : [],
    );
    await updateExerciseEntryMeta(tx, writer, {
      ownerId,
      entryId,
      sides: sides === byDefault ? null : sides,
      db,
    });
  };
  /** Gives an open set its sides. Splitting it changes how the logged ones compare. */
  const giveSides = async (
    tx: SyncStoreTx,
    set: Pick<StoredWorkoutSet, "id" | "entryId">,
    patch: Partial<SplitFields>,
  ) => {
    await writer.patchSet(tx, set.id, patch);
    const entry = await tx.getEntry(set.entryId);
    if (entry && patch.side && isSplit({ side: patch.side }))
      await recountAfterSplit(tx, writer, db, entry);
  };
  /** Gives an open set that was a drop the sides of the sets around it. Drops have none. */
  const layOut = async (tx: SyncStoreTx, setId: Uuid) => {
    const set = await tx.getSet(setId);
    const entry = set && (await tx.getEntry(set.entryId));
    if (!set || !entry || set.type === "drop" || isAnySideLogged(set)) return;
    const sets = await setsInOrder(tx, entry.id);
    const before = sets.slice(
      0,
      sets.findIndex((s) => s.id === setId),
    );
    const start = await readStartingSides(tx, db, entry);
    const patch = chooseSides(set, nextLayout(before, start));
    if (Object.keys(patch).length > 0) await giveSides(tx, set, patch);
  };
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
    /** Another phone can have added or removed one since you saw them, so this fits the order to what's there. */
    reorder: async (
      tx: SyncStoreTx,
      workoutId: Uuid,
      orderedEntryIds: readonly Uuid[],
    ) =>
      reorderExerciseEntries(tx, writer, {
        ownerId,
        workoutId,
        orderedEntryIds: keepOrder(
          orderedEntryIds,
          (await tx.listEntriesByWorkout(workoutId))
            .filter((e) => e.ownerId === ownerId)
            .sort((a, b) => a.position - b.position)
            .map((e) => e.id),
        ),
        db,
      }),
    /** Notes and the rest override (null for the app default, 0 for no timer). */
    entryMeta: (
      tx: SyncStoreTx,
      entryId: Uuid,
      patch: { notes?: string | null; restSeconds?: number | null },
    ) =>
      updateExerciseEntryMeta(tx, writer, { ownerId, entryId, ...patch, db }),
    /** The note that stays with the exercise. Blank clears it. */
    lastingNote: (tx: SyncStoreTx, exerciseId: Uuid, text: string) =>
      writer.setExerciseNote(tx, exerciseId, cleanNotes(text)),
    setSides,
    /** Sets how you do an exercise, for new sets and the open ones of a running workout. */
    doneAs: (tx: SyncStoreTx, exerciseId: Uuid, doneAs: DoneAs) =>
      setExerciseDoneAs(tx, writer, db, { ownerId, exerciseId, doneAs }),
    /** Deletes a set or one drop. A set's first drop takes its place, so its drops don't join the set above. */
    deleteSet: async (tx: SyncStoreTx, setId: Uuid) => {
      const set = await tx.getSet(setId);
      const sets = set ? await setsInOrder(tx, set.entryId) : [];
      const index = sets.findIndex((s) => s.id === setId);
      const next = sets[index + 1];
      const promoted =
        set && next?.type === "drop" && (index === 0 || set.type !== "drop")
          ? next.id
          : null;
      const result = await deleteSet(tx, writer, db, { ownerId, setId });
      if (set && promoted) {
        await setSetType(tx, writer, db, {
          ownerId,
          setId: promoted,
          type: headType(set.type),
        });
        await layOut(tx, promoted);
      }
      return result;
    },
    /**
     * Trying Drop joins an open set's sides. Returns the set as it was just
     * before, which goes back in as `before` to bring its sides and the right
     * side's numbers back.
     */
    setType: async (
      tx: SyncStoreTx,
      setId: Uuid,
      type: SetType,
      before?: SplitFields & { type: string },
    ): Promise<StoredWorkoutSet | null> => {
      const was = await tx.getSet(setId);
      await setSetType(tx, writer, db, { ownerId, setId, type });
      if (was?.type !== "drop" || type === "drop") return was;
      if (!before || before.type === "drop" || isAnySideLogged(before))
        await layOut(tx, setId);
      else if (!isAnySideLogged(was)) {
        const { side, otherWeightG, otherReps } = before;
        await giveSides(tx, was, { side, otherWeightG, otherReps });
      }
      return was;
    },
  };
}

/** Trimmed notes, or null when blank, so clearing a note removes it. */
export function cleanNotes(text: string): string | null {
  const t = text.trim();
  return t.length > 0 ? t : null;
}
