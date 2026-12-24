import {
  assertSetLogged,
  dropOpenSets,
  isAnySideLogged,
  isTimedExercise,
  type LoadExerciseWorkoutsFrom,
  type LoadPriorExercisePrBests,
  type LocalWriter,
  newWorkoutPrivacy,
  type PrKind,
  patchSetAndRecomputeExercisePrs,
  readExerciseWorkoutsFrom,
  readLastEntrySides,
  readPriorExercisePrBests,
  type SetType,
  type SqlDatabase,
  type StoredWorkoutSet,
  type SyncStoreTx,
  setSetType,
  type Timestamp,
  type Uuid,
} from "@lite/core";
import { readLastTime } from "./last-time";
import {
  addIndex,
  dropIndex,
  fillFromHint,
  groupSets,
  headType,
  hintFor,
  type Lighter,
  MAX_REPS,
  timeHint,
} from "./logic";
import { MAX_TIME_S } from "./stopwatch";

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

/** An entry's sets as the screen shows them. */
export const setsInOrder = async (tx: SyncStoreTx, entryId: Uuid) =>
  (await tx.listSetsByEntry(entryId)).sort(
    (a, b) => a.position - b.position || (a.id < b.id ? -1 : 1),
  );

/** The same shape as `SetActions` in dixit's #14 (`packages/core/src/workout/set-actions.ts`). */
export interface SetActions {
  /**
   * Starts a workout unless the owner already has one open, so a second tap
   * on "Start empty workout" before the screen re-reads adds nothing.
   */
  startWorkout(
    tx: SyncStoreTx,
    ownerId: Uuid,
    workoutId: Uuid,
    startedAt: Timestamp,
  ): Promise<void>;
  /**
   * Adds an entry with one empty set at the end of an open workout. It
   * repeats the `sides` override of your latest entry for the exercise. Does
   * nothing once it's finished, for example on another phone, and resolves
   * false then, so the screen can say so instead of reporting success.
   */
  addExercise(
    tx: SyncStoreTx,
    workoutId: Uuid,
    exerciseId: Uuid,
    ids: { entryId: Uuid; setId: Uuid },
  ): Promise<boolean>;
  /**
   * Adds an empty set to an entry, a normal one unless `type` says otherwise, at the end or where
   * `addIndex` puts its type. Does nothing once its workout is finished.
   */
  addSet(
    tx: SyncStoreTx,
    entryId: Uuid,
    setId: Uuid,
    type?: SetType,
  ): Promise<void>;
  /**
   * Adds an empty drop to a set, after the drops it has. `setId` can be one of
   * those. Throws `WorkoutFinishedError` once the workout is finished.
   */
  addDrop(tx: SyncStoreTx, setId: Uuid, dropId: Uuid): Promise<void>;
  /**
   * Logs a set. Empty weight and reps take the hint's values first (`hintFor`, docs/UI.md "The set row").
   * Throws `RepsMissingError` and writes nothing when reps are still empty for a reps exercise.
   * A set of a `duration` exercise takes only a time from its hint (`timeHint`), and throws
   * `TimeMissingError` when that leaves it without one.
   * Resolves the PR kinds this completion earned, so the screen can show the PR moment. Only a
   * live tap calls this, so a pull or recompute never celebrates. Resolves null and writes
   * nothing when the set was already done, e.g. a second tap before the screen re-read.
   * `lighter` is the exercise's next weight down, for a drop's hint.
   */
  completeSet(
    tx: SyncStoreTx,
    setId: Uuid,
    completedAt: Timestamp,
    lighter?: Lighter,
  ): Promise<PrKind[] | null>;
  uncompleteSet(tx: SyncStoreTx, setId: Uuid): Promise<void>;
  setWeight(tx: SyncStoreTx, setId: Uuid, weightG: number): Promise<void>;
  /** Saves the chosen count, at most `MAX_REPS`. */
  setReps(tx: SyncStoreTx, setId: Uuid, reps: number): Promise<void>;
  /** Saves a timed set's seconds, from 1 to `MAX_TIME_S`. */
  setTime(tx: SyncStoreTx, setId: Uuid, durationS: number): Promise<void>;
  /**
   * Deletes every set with nothing logged and drops the open side of a split one, then writes
   * `finishedAt` (decision 11). When a set goes but its drops were logged, the first of them takes
   * its place.
   */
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

  /** The position for a new set at `index`. The sets after it move only as far as they must. */
  const makeRoom = async (
    tx: SyncStoreTx,
    sets: readonly { id: Uuid; position: number }[],
    index: number,
  ) => {
    const position = nextPosition(sets.slice(0, index));
    let next = position + 1;
    for (const set of sets.slice(index)) {
      if (set.position >= next) break;
      await writer.patchSet(tx, set.id, { position: next });
      next += 1;
    }
    return position;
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
  const loadExerciseWorkoutsFrom: LoadExerciseWorkoutsFrom = (_tx, query) =>
    readExerciseWorkoutsFrom(db, query);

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
        ...(await newWorkoutPrivacy(tx, ownerId)),
      });
    },

    async addExercise(tx, workoutId, exerciseId, { entryId, setId }) {
      const workout = await tx.getWorkout(workoutId);
      if (!workout || workout.finishedAt !== null) return false;
      const sides = await readLastEntrySides(db, {
        ownerId: workout.ownerId,
        exerciseId,
      });
      const position = nextPosition(await tx.listEntriesByWorkout(workoutId));
      await writer.createEntry(tx, entryId, {
        workoutId,
        exerciseId,
        position,
        ...(sides === null ? {} : { sides }),
      });
      await writer.createSet(tx, setId, { workoutId, entryId, position: 0 });
      return true;
    },

    async addSet(tx, entryId, setId, type = "normal") {
      const entry = await tx.getEntry(entryId);
      if (!entry || !(await isOpen(tx, entry.workoutId))) return;
      const sets = await setsInOrder(tx, entryId);
      await writer.createSet(tx, setId, {
        workoutId: entry.workoutId,
        entryId,
        position: await makeRoom(tx, sets, addIndex(sets, type)),
        type,
      });
    },

    async addDrop(tx, setId, dropId) {
      const { workoutId, entryId } = await openSet(tx, setId);
      const sets = await setsInOrder(tx, entryId);
      const index = sets.findIndex((s) => s.id === setId);
      await writer.createSet(tx, dropId, {
        workoutId,
        entryId,
        position: await makeRoom(tx, sets, dropIndex(sets, index)),
        type: "drop",
      });
    },

    async completeSet(tx, setId, completedAt, lighter) {
      const set = await openSet(tx, setId);
      // A completed set stays as it is, so a double tap keeps its time and
      // earns nothing twice.
      if (set.completedAt !== null) return null;
      let fill: Partial<Pick<typeof set, "weightG" | "reps" | "durationS">> =
        {};
      const entry = await tx.getEntry(set.entryId);
      const timed =
        entry !== null && (await isTimedExercise(tx, entry.exerciseId));
      const missing = timed
        ? !set.durationS
        : set.weightG === null || set.reps === null;
      if (missing && entry) {
        const siblings = await setsInOrder(tx, set.entryId);
        const index = siblings.findIndex((s) => s.id === setId);
        const lastTime = await readLastTime(
          db,
          set.ownerId,
          entry.exerciseId,
          set.workoutId,
        );
        if (timed) {
          const durationS = timeHint(index, lastTime, siblings);
          if (durationS !== null) fill = { durationS };
        } else
          fill = fillFromHint(set, hintFor(index, lastTime, siblings, lighter));
      }
      await assertSetLogged(tx, set.entryId, { ...set, ...fill });
      return patchSetAndRecomputeExercisePrs(tx, writer, set, {
        patch: { ...fill, completedAt },
        alwaysIncludePrKinds: true,
        loadPriorBest,
        loadExerciseWorkoutsFrom,
      });
    },

    async uncompleteSet(tx, setId) {
      const set = await openSet(tx, setId);
      await patchSetAndRecomputeExercisePrs(tx, writer, set, {
        patch: { completedAt: null },
        alwaysIncludePrKinds: true,
        loadPriorBest,
        loadExerciseWorkoutsFrom,
      });
    },

    async setWeight(tx, setId, weightG) {
      const set = await openSet(tx, setId);
      await patchSetAndRecomputeExercisePrs(tx, writer, set, {
        patch: { weightG },
        alwaysIncludePrKinds: false,
        loadPriorBest,
        loadExerciseWorkoutsFrom,
      });
    },

    async setReps(tx, setId, reps) {
      const set = await openSet(tx, setId);
      if (reps === set.reps) return;
      await patchSetAndRecomputeExercisePrs(tx, writer, set, {
        patch: { reps: Math.min(MAX_REPS, reps) },
        alwaysIncludePrKinds: false,
        loadPriorBest,
        loadExerciseWorkoutsFrom,
      });
    },

    async setTime(tx, setId, durationS) {
      const set = await openSet(tx, setId);
      if (durationS === set.durationS) return;
      await patchSetAndRecomputeExercisePrs(tx, writer, set, {
        patch: { durationS: Math.min(MAX_TIME_S, Math.max(1, durationS)) },
        alwaysIncludePrKinds: false,
        loadPriorBest,
        loadExerciseWorkoutsFrom,
      });
    },

    async finishWorkout(tx, workoutId, finishedAt) {
      const workout = await tx.getWorkout(workoutId);
      if (!workout || workout.finishedAt) return; // a double tap finishes once
      // A drop logged without its set takes its place, or it would join the set above.
      const promoted: { drop: StoredWorkoutSet; type: SetType }[] = [];
      for (const entry of await tx.listEntriesByWorkout(workoutId)) {
        for (const group of groupSets(await setsInOrder(tx, entry.id))) {
          const [head] = group;
          const kept = group.find(isAnySideLogged);
          if (head && kept?.type === "drop" && kept !== head)
            promoted.push({ drop: kept, type: headType(head.type) });
        }
      }
      await dropOpenSets(tx, writer, workoutId, db);
      for (const { drop, type } of promoted)
        await setSetType(tx, writer, db, {
          ownerId: drop.ownerId,
          setId: drop.id,
          type,
        });
      await writer.patchWorkout(tx, workoutId, { finishedAt });
    },
  };
}
