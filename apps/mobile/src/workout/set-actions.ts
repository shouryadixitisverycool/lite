import {
  assertRepsLogged,
  detectPrKindsWithPriorBest,
  type LoadPriorExercisePrBests,
  type LocalWriter,
  readPriorExercisePrBests,
  recomputeWorkoutExercisePrs,
  type SetPatch,
  type SqlDatabase,
  type StoredWorkoutSet,
  type SyncStoreTx,
  samePrKinds,
  type Timestamp,
  type Uuid,
} from "@lite/core";
import { readLastTime } from "./last-time";
import { fillFromHint, hintFor, type WeightReps } from "./logic";

/**
 * Thrown by a set edit that reached a finished workout, e.g. a tap queued
 * behind Finish. Also for a set that's gone, since Finish deletes the sets
 * that weren't done.
 */
export class WorkoutFinishedError extends Error {
  constructor() {
    super("The workout is already finished");
  }
}

/** The same shape as `SetActions` in dixit's #14 (`packages/core/src/workout/set-actions.ts`). */
export interface SetActions {
  /**
   * Starts a workout unless the owner already has one open, so a second tap
   * on "Start workout" before the screen re-reads adds nothing.
   */
  startWorkout(
    tx: SyncStoreTx,
    ownerId: Uuid,
    workoutId: Uuid,
    startedAt: Timestamp,
  ): Promise<void>;
  /** Adds an entry with one empty set at the end of an open workout. Does nothing once it's finished. */
  addExercise(
    tx: SyncStoreTx,
    workoutId: Uuid,
    exerciseId: Uuid,
    ids: { entryId: Uuid; setId: Uuid },
  ): Promise<void>;
  /** Adds an empty set at the end of an entry. Does nothing once its workout is finished. */
  addSet(tx: SyncStoreTx, entryId: Uuid, setId: Uuid): Promise<void>;
  /**
   * Logs a set. Empty weight and reps take last time's values first (docs/UI.md, "The set row").
   * Throws `RepsMissingError` and writes nothing when reps are still empty for a reps exercise.
   */
  completeSet(
    tx: SyncStoreTx,
    setId: Uuid,
    completedAt: Timestamp,
  ): Promise<void>;
  uncompleteSet(tx: SyncStoreTx, setId: Uuid): Promise<void>;
  setWeight(tx: SyncStoreTx, setId: Uuid, weightG: number): Promise<void>;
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
export function createSetActions(options: {
  writer: LocalWriter;
  db: SqlDatabase;
}): SetActions {
  const { writer, db } = options;

  // Positions and the finished check come from inside the transaction, so
  // taps queued behind a finish or behind each other see the latest rows.
  const nextPosition = (rows: { position: number }[]) =>
    rows.reduce((max, r) => Math.max(max, r.position + 1), 0);
  const isOpen = async (tx: SyncStoreTx, workoutId: Uuid) => {
    const workout = await tx.getWorkout(workoutId);
    return workout !== null && workout.finishedAt === null;
  };

  // Set edits throw once the workout is finished, so the screen skips the
  // haptic and rest timer that follow a save.
  const openSet = async (tx: SyncStoreTx, setId: Uuid) => {
    const set = await tx.getSet(setId);
    if (!set || !(await isOpen(tx, set.workoutId)))
      throw new WorkoutFinishedError();
    return set;
  };

  const loadPriorBest: LoadPriorExercisePrBests = (_tx, query) =>
    readPriorExercisePrBests(db, query);

  // Writes a patch to a completed set together with its freshly computed
  // `prKinds` in one outbox op, then recomputes any other sets of the same
  // exercise in this workout using the same prior-workout baseline.
  const patchCompletedSetAndRecompute = async (
    tx: SyncStoreTx,
    set: StoredWorkoutSet,
    patch: SetPatch,
    options: { alwaysIncludePrKinds: boolean },
  ) => {
    const updatedSet: StoredWorkoutSet = {
      ...set,
      ...(patch.weightG !== undefined ? { weightG: patch.weightG } : {}),
      ...(patch.reps !== undefined ? { reps: patch.reps } : {}),
      ...(patch.completedAt !== undefined
        ? { completedAt: patch.completedAt }
        : {}),
    };
    const entry = await tx.getEntry(set.entryId);
    if (!entry || updatedSet.type === "warmup") {
      const needsPrPatch =
        options.alwaysIncludePrKinds || !samePrKinds(set.prKinds, []);
      await writer.patchSet(tx, set.id, {
        ...patch,
        ...(needsPrPatch ? { prKinds: [] } : {}),
      });
      return;
    }
    const workout = await tx.getWorkout(set.workoutId);
    const priorBest = workout
      ? await loadPriorBest(tx, {
          ownerId: set.ownerId,
          exerciseId: entry.exerciseId,
          beforeStartedAt: workout.startedAt,
          excludeWorkoutId: workout.id,
        })
      : undefined;
    const prKinds = priorBest
      ? await detectPrKindsWithPriorBest(tx, updatedSet, priorBest)
      : [];
    const needsPrPatch =
      options.alwaysIncludePrKinds || !samePrKinds(set.prKinds, prKinds);
    await writer.patchSet(tx, set.id, {
      ...patch,
      ...(needsPrPatch ? { prKinds } : {}),
    });
    await recomputeWorkoutExercisePrs(tx, writer, {
      ownerId: set.ownerId,
      workoutId: set.workoutId,
      exerciseId: entry.exerciseId,
      loadPriorBest,
      ...(priorBest ? { priorBest } : {}),
    });
  };

  return {
    async startWorkout(tx, ownerId, workoutId, startedAt) {
      const open = await db.get(
        "SELECT 1 FROM workouts WHERE owner_id = ? AND finished_at IS NULL LIMIT 1",
        [ownerId],
      );
      if (open) return;
      await writer.createWorkout(tx, workoutId, {
        title: "Workout",
        startedAt,
      });
    },

    async addExercise(tx, workoutId, exerciseId, { entryId, setId }) {
      if (!(await isOpen(tx, workoutId))) return;
      const position = nextPosition(await tx.listEntriesByWorkout(workoutId));
      await writer.createEntry(tx, entryId, {
        workoutId,
        exerciseId,
        position,
      });
      await writer.createSet(tx, setId, { workoutId, entryId, position: 0 });
    },

    async addSet(tx, entryId, setId) {
      const entry = await tx.getEntry(entryId);
      if (!entry || !(await isOpen(tx, entry.workoutId))) return;
      await writer.createSet(tx, setId, {
        workoutId: entry.workoutId,
        entryId,
        position: nextPosition(await tx.listSetsByEntry(entryId)),
      });
    },

    async completeSet(tx, setId, completedAt) {
      const set = await openSet(tx, setId);
      let fill: Partial<WeightReps> = {};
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
      await assertRepsLogged(tx, set.entryId, fill.reps ?? set.reps);
      await patchCompletedSetAndRecompute(
        tx,
        set,
        { ...fill, completedAt },
        { alwaysIncludePrKinds: true },
      );
    },

    async uncompleteSet(tx, setId) {
      const set = await openSet(tx, setId);
      await writer.patchSet(tx, setId, { completedAt: null, prKinds: [] });
      if (set.type === "warmup") return;
      const entry = await tx.getEntry(set.entryId);
      if (entry) {
        await recomputeWorkoutExercisePrs(tx, writer, {
          ownerId: set.ownerId,
          workoutId: set.workoutId,
          exerciseId: entry.exerciseId,
          loadPriorBest,
        });
      }
    },

    async setWeight(tx, setId, weightG) {
      const set = await openSet(tx, setId);
      if (set.completedAt === null) {
        await writer.patchSet(tx, setId, { weightG });
        return;
      }
      await patchCompletedSetAndRecompute(
        tx,
        set,
        { weightG },
        { alwaysIncludePrKinds: false },
      );
    },

    async addReps(tx, setId, delta, emptyReps) {
      const set = await openSet(tx, setId);
      const reps = Math.min(1000, Math.max(0, (set.reps ?? emptyReps) + delta));
      if (reps === set.reps) return;
      if (set.completedAt === null) {
        await writer.patchSet(tx, setId, { reps });
        return;
      }
      await patchCompletedSetAndRecompute(
        tx,
        set,
        { reps },
        { alwaysIncludePrKinds: false },
      );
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
