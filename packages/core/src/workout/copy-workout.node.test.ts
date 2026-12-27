import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import {
  ActiveWorkoutExistsError,
  copyFriendWorkoutToActiveWorkout,
  createLocalWriter,
  createNodeSqliteDriver,
  EmptySourceWorkoutError,
  libraryExerciseId,
  MAX_OP_FIELDS_BYTES,
  MAX_ROUTINE_EXERCISES,
  MAX_ROUTINE_SETS_PER_EXERCISE,
  resolveExercise,
  resolveExerciseName,
  SourceWorkoutNotFoundError,
  type SqlDatabase,
  SqliteSyncStore,
  saveFriendWorkoutAsRoutine,
  type Uuid,
  utf8ByteLength,
} from "../index.ts";
import { inspectSqliteStore } from "../sqlite/testing.ts";

const SELF: Uuid = "0193c8a1-0000-7000-8000-000000000001";
const FRIEND: Uuid = "0193c8a1-0000-7000-8000-000000000002";

const EX_BENCH = libraryExerciseId("Barbell_Bench_Press_-_Medium_Grip");
const EX_SQUAT = libraryExerciseId("Barbell_Squat");
const EX_DEADLIFT = libraryExerciseId("Barbell_Deadlift");
const EX_FUTURE_LIB: Uuid = "0193c8a1-0000-7000-8000-ffffffffffff";

function makeIdGen(prefix = "0193c8a1-0000-7000-8000-"): () => Uuid {
  let seq = 0;
  return () => `${prefix}${String(++seq).padStart(12, "0")}`;
}

async function openHarness() {
  const raw = new DatabaseSync(":memory:");
  const driver = createNodeSqliteDriver(raw);
  const store = await SqliteSyncStore.open(driver);
  const inspector = inspectSqliteStore(store, raw);
  const selfNextId = makeIdGen("0193c8a1-1000-7000-8000-");
  const friendNextId = makeIdGen("0193c8a1-2000-7000-8000-");
  const selfWriter = createLocalWriter({
    ownerId: SELF,
    generateId: selfNextId,
  });
  const friendWriter = createLocalWriter({
    ownerId: FRIEND,
    generateId: friendNextId,
  });
  return {
    raw,
    driver,
    store,
    inspector,
    selfWriter,
    friendWriter,
    selfNextId,
    friendNextId,
  };
}

describe("copyFriendWorkoutToActiveWorkout", () => {
  it("copies completed entries/sets in order as planned sets and skips incomplete entries/sets", async () => {
    const h = await openHarness();
    const sourceWorkoutId = h.friendNextId();

    await h.store.transaction(async (tx) => {
      await h.friendWriter.createWorkout(tx, sourceWorkoutId, {
        title: "Friend Push Day",
        notes: "Friend personal notes",
        startedAt: "2026-12-10T09:00:00.000Z",
        finishedAt: "2026-12-10T10:00:00.000Z",
      });

      // Entry 0: has NO completed sets -> must be skipped.
      const e0 = h.friendNextId();
      await h.friendWriter.createEntry(tx, e0, {
        workoutId: sourceWorkoutId,
        exerciseId: EX_DEADLIFT,
        position: 0,
        restSeconds: 180,
      });
      await h.friendWriter.createSet(tx, h.friendNextId(), {
        workoutId: sourceWorkoutId,
        entryId: e0,
        position: 0,
        weightG: 140_000,
        reps: 5,
        completedAt: null,
      });

      // Entry 1 (superset 1): 2 completed sets + 1 incomplete set in middle.
      const e1 = h.friendNextId();
      await h.friendWriter.createEntry(tx, e1, {
        workoutId: sourceWorkoutId,
        exerciseId: EX_BENCH,
        position: 1,
        supersetGroup: 1,
        restSeconds: 120,
        notes: "Friend cue",
      });
      await h.friendWriter.createSet(tx, h.friendNextId(), {
        workoutId: sourceWorkoutId,
        entryId: e1,
        position: 0,
        type: "warmup",
        weightG: 60_000,
        reps: 10,
        rpe: 6,
        completedAt: "2026-12-10T09:10:00.000Z",
      });
      await h.friendWriter.createSet(tx, h.friendNextId(), {
        workoutId: sourceWorkoutId,
        entryId: e1,
        position: 1,
        type: "normal",
        weightG: 100_000,
        reps: 5,
        completedAt: null,
      });
      await h.friendWriter.createSet(tx, h.friendNextId(), {
        workoutId: sourceWorkoutId,
        entryId: e1,
        position: 2,
        type: "failure",
        weightG: 100_000,
        reps: 6,
        rpe: 9.5,
        completedAt: "2026-12-10T09:15:00.000Z",
        prKinds: ["weight", "oneRm"],
      });

      // Entry 2 (superset 1): duration + distance set.
      const e2 = h.friendNextId();
      await h.friendWriter.createEntry(tx, e2, {
        workoutId: sourceWorkoutId,
        exerciseId: EX_SQUAT,
        position: 2,
        supersetGroup: 1,
        restSeconds: 90,
      });
      await h.friendWriter.createSet(tx, h.friendNextId(), {
        workoutId: sourceWorkoutId,
        entryId: e2,
        position: 0,
        type: "drop",
        weightG: 80_000,
        reps: 8,
        durationS: 45,
        distanceM: 50,
        completedAt: "2026-12-10T09:20:00.000Z",
      });
    });

    const newWorkoutId = h.selfNextId();
    const result = await h.store.transaction((tx) =>
      copyFriendWorkoutToActiveWorkout(tx, h.selfWriter, h.driver, {
        ownerId: SELF,
        sourceWorkoutId,
        workoutId: newWorkoutId,
        startedAt: "2026-12-15T08:00:00.000Z",
        nextId: h.selfNextId,
      }),
    );

    expect(result).toEqual({
      workoutId: newWorkoutId,
      entryCount: 2,
      setCount: 3,
      exerciseIdMap: {},
      clonedCustomExerciseIds: [],
      reusedCustomExerciseIds: [],
      unresolvedExerciseIds: [],
    });

    const copiedWorkout = h.inspector.getWorkout(newWorkoutId);
    expect(copiedWorkout).toMatchObject({
      id: newWorkoutId,
      ownerId: SELF,
      title: "Friend Push Day",
      notes: null,
      startedAt: "2026-12-15T08:00:00.000Z",
      finishedAt: null,
      routineId: null,
      source: "app",
    });

    const entries = h.inspector.listEntries(newWorkoutId);
    expect(entries).toHaveLength(2);
    expect(entries[0]).toMatchObject({
      ownerId: SELF,
      exerciseId: EX_BENCH,
      position: 0,
      supersetGroup: 1,
      restSeconds: 120,
      notes: null,
    });
    expect(entries[1]).toMatchObject({
      ownerId: SELF,
      exerciseId: EX_SQUAT,
      position: 1,
      supersetGroup: 1,
      restSeconds: 90,
      notes: null,
    });

    const sets = h.inspector.listSets(newWorkoutId);
    const e0Sets = sets.filter((s) => s.entryId === entries[0]?.id);
    expect(e0Sets).toHaveLength(2);
    expect(e0Sets[0]).toMatchObject({
      ownerId: SELF,
      position: 0,
      type: "warmup",
      weightG: 60_000,
      reps: 10,
      durationS: null,
      distanceM: null,
      rpe: null,
      completedAt: null,
      prKinds: [],
    });
    expect(e0Sets[1]).toMatchObject({
      ownerId: SELF,
      position: 1,
      type: "failure",
      weightG: 100_000,
      reps: 6,
      rpe: null,
      completedAt: null,
      prKinds: [],
    });

    const e1Sets = sets.filter((s) => s.entryId === entries[1]?.id);
    expect(e1Sets).toHaveLength(1);
    expect(e1Sets[0]).toMatchObject({
      position: 0,
      type: "drop",
      weightG: 80_000,
      reps: 8,
      durationS: 45,
      distanceM: 50,
      completedAt: null,
      prKinds: [],
    });

    h.raw.close();
  });

  it("refuses with ActiveWorkoutExistsError when ownerId already has an unfinished workout", async () => {
    const h = await openHarness();
    const activeId = h.selfNextId();
    const friendWorkoutId = h.friendNextId();

    await h.store.transaction(async (tx) => {
      await h.selfWriter.createWorkout(tx, activeId, {
        title: "Already Training",
        startedAt: "2026-12-15T07:00:00.000Z",
        finishedAt: null,
      });
      await h.friendWriter.createWorkout(tx, friendWorkoutId, {
        title: "Friend Workout",
        startedAt: "2026-12-10T09:00:00.000Z",
        finishedAt: "2026-12-10T10:00:00.000Z",
      });
      const entryId = h.friendNextId();
      await h.friendWriter.createEntry(tx, entryId, {
        workoutId: friendWorkoutId,
        exerciseId: EX_BENCH,
        position: 0,
      });
      await h.friendWriter.createSet(tx, h.friendNextId(), {
        workoutId: friendWorkoutId,
        entryId,
        position: 0,
        weightG: 80_000,
        reps: 8,
        completedAt: "2026-12-10T09:10:00.000Z",
      });
    });

    const outboxBefore = h.inspector.getOutbox().length;
    const targetId = h.selfNextId();

    let thrown: unknown;
    try {
      await h.store.transaction((tx) =>
        copyFriendWorkoutToActiveWorkout(tx, h.selfWriter, h.driver, {
          ownerId: SELF,
          sourceWorkoutId: friendWorkoutId,
          workoutId: targetId,
          startedAt: "2026-12-15T08:00:00.000Z",
          nextId: h.selfNextId,
        }),
      );
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(ActiveWorkoutExistsError);
    expect(thrown).toMatchObject({
      name: "ActiveWorkoutExistsError",
      code: "ACTIVE_WORKOUT_EXISTS",
      existingWorkoutId: activeId,
    });

    expect(h.inspector.getWorkout(targetId)).toBeNull();
    expect(h.inspector.getOutbox()).toHaveLength(outboxBefore);
    h.raw.close();
  });

  it("picks the most recently started unfinished workout in ActiveWorkoutExistsError and rejects writer/ownerId mismatch", async () => {
    const h = await openHarness();
    const olderActive = h.selfNextId();
    const newerActive = h.selfNextId();
    const friendWorkoutId = h.friendNextId();

    await h.store.transaction(async (tx) => {
      await h.selfWriter.createWorkout(tx, olderActive, {
        title: "Older Open",
        startedAt: "2026-12-10T07:00:00.000Z",
        finishedAt: null,
      });
      await h.selfWriter.createWorkout(tx, newerActive, {
        title: "Newer Open",
        startedAt: "2026-12-15T07:00:00.000Z",
        finishedAt: null,
      });
      await h.friendWriter.createWorkout(tx, friendWorkoutId, {
        title: "Friend Workout",
        startedAt: "2026-12-12T09:00:00.000Z",
        finishedAt: "2026-12-12T10:00:00.000Z",
      });
      const entryId = h.friendNextId();
      await h.friendWriter.createEntry(tx, entryId, {
        workoutId: friendWorkoutId,
        exerciseId: EX_BENCH,
        position: 0,
      });
      await h.friendWriter.createSet(tx, h.friendNextId(), {
        workoutId: friendWorkoutId,
        entryId,
        position: 0,
        weightG: 80_000,
        reps: 8,
        completedAt: "2026-12-12T09:10:00.000Z",
      });
    });

    await expect(
      h.store.transaction((tx) =>
        copyFriendWorkoutToActiveWorkout(tx, h.selfWriter, h.driver, {
          ownerId: SELF,
          sourceWorkoutId: friendWorkoutId,
          workoutId: h.selfNextId(),
          startedAt: "2026-12-15T08:00:00.000Z",
          nextId: h.selfNextId,
        }),
      ),
    ).rejects.toMatchObject({ existingWorkoutId: newerActive });

    // Mismatched writer (FRIEND) vs options.ownerId (SELF) when SELF has no active workout
    // must fail and roll back atomically.
    const h2 = await openHarness();
    const fw = h2.friendNextId();
    await h2.store.transaction(async (tx) => {
      await h2.friendWriter.createWorkout(tx, fw, {
        title: "Friend Session",
        startedAt: "2026-12-12T09:00:00.000Z",
        finishedAt: "2026-12-12T10:00:00.000Z",
      });
      const e = h2.friendNextId();
      await h2.friendWriter.createEntry(tx, e, {
        workoutId: fw,
        exerciseId: EX_BENCH,
        position: 0,
      });
      await h2.friendWriter.createSet(tx, h2.friendNextId(), {
        workoutId: fw,
        entryId: e,
        position: 0,
        weightG: 80_000,
        reps: 8,
        completedAt: "2026-12-12T09:10:00.000Z",
      });
    });
    const outboxBefore = h2.inspector.getOutbox().length;
    const badWorkoutId = h2.selfNextId();
    await expect(
      h2.store.transaction((tx) =>
        copyFriendWorkoutToActiveWorkout(tx, h2.friendWriter, h2.driver, {
          ownerId: SELF,
          sourceWorkoutId: fw,
          workoutId: badWorkoutId,
          startedAt: "2026-12-15T08:00:00.000Z",
          nextId: h2.selfNextId,
        }),
      ),
    ).rejects.toThrow(/writer owner/);
    expect(h2.inspector.getWorkout(badWorkoutId)).toBeNull();
    expect(h2.inspector.getOutbox()).toHaveLength(outboxBefore);

    const badRoutineId = h2.selfNextId();
    await expect(
      h2.store.transaction((tx) =>
        saveFriendWorkoutAsRoutine(tx, h2.friendWriter, h2.driver, {
          ownerId: SELF,
          sourceWorkoutId: fw,
          routineId: badRoutineId,
          nextId: h2.selfNextId,
        }),
      ),
    ).rejects.toThrow(/writer owner/);
    expect(h2.inspector.listRoutines()).toHaveLength(0);
    expect(h2.inspector.getOutbox()).toHaveLength(outboxBefore);

    h.raw.close();
    h2.raw.close();
  });

  it("keeps clonedCustomExerciseIds and reusedCustomExerciseIds disjoint when two distinct foreign customs normalize identically", async () => {
    const h = await openHarness();
    const customA = h.friendNextId();
    const customB = h.friendNextId();
    const sourceWorkoutId = h.friendNextId();

    await h.store.transaction(async (tx) => {
      await h.friendWriter.createCustomExercise(tx, customA, {
        name: "Chest Supported Row",
        kind: "weightReps",
        primaryMuscles: ["middle_back"],
      });
      await h.friendWriter.createCustomExercise(tx, customB, {
        name: "  chest   supported row ",
        kind: "weightReps",
        primaryMuscles: ["middle_back"],
      });
      await h.friendWriter.createWorkout(tx, sourceWorkoutId, {
        title: "Rows",
        startedAt: "2026-12-10T09:00:00.000Z",
        finishedAt: "2026-12-10T10:00:00.000Z",
      });
      for (const [pos, exId] of [
        [0, customA],
        [1, customB],
      ] as const) {
        const entryId = h.friendNextId();
        await h.friendWriter.createEntry(tx, entryId, {
          workoutId: sourceWorkoutId,
          exerciseId: exId,
          position: pos,
        });
        await h.friendWriter.createSet(tx, h.friendNextId(), {
          workoutId: sourceWorkoutId,
          entryId,
          position: 0,
          weightG: 50_000,
          reps: 10,
          completedAt: "2026-12-10T09:15:00.000Z",
        });
      }
    });

    const newWorkoutId = h.selfNextId();
    const res = await h.store.transaction((tx) =>
      copyFriendWorkoutToActiveWorkout(tx, h.selfWriter, h.driver, {
        ownerId: SELF,
        sourceWorkoutId,
        workoutId: newWorkoutId,
        startedAt: "2026-12-15T08:00:00.000Z",
        nextId: h.selfNextId,
      }),
    );

    expect(res.clonedCustomExerciseIds).toHaveLength(1);
    expect(res.reusedCustomExerciseIds).toEqual([]);
    const clonedId = res.clonedCustomExerciseIds[0] as Uuid;
    expect(res.exerciseIdMap[customA]).toBe(clonedId);
    expect(res.exerciseIdMap[customB]).toBe(clonedId);
    expect(
      h.inspector.listEntries(newWorkoutId).map((e) => e.exerciseId),
    ).toEqual([clonedId, clonedId]);

    h.raw.close();
  });

  it("starts with your default for who can see it, not your friend's", async () => {
    for (const mine of [true, false]) {
      const h = await openHarness();
      const sourceWorkoutId = h.friendNextId();
      const workoutId = h.selfNextId();
      await h.store.transaction(async (tx) => {
        await h.friendWriter.patchProfile(tx, { privateByDefault: !mine });
        await h.selfWriter.patchProfile(tx, { privateByDefault: mine });
        await h.friendWriter.createWorkout(tx, sourceWorkoutId, {
          title: "Push",
          startedAt: "2026-12-10T09:00:00.000Z",
          finishedAt: "2026-12-10T10:00:00.000Z",
        });
        const entryId = h.friendNextId();
        await h.friendWriter.createEntry(tx, entryId, {
          workoutId: sourceWorkoutId,
          exerciseId: EX_BENCH,
          position: 0,
        });
        await h.friendWriter.createSet(tx, h.friendNextId(), {
          workoutId: sourceWorkoutId,
          entryId,
          position: 0,
          weightG: 60_000,
          reps: 10,
          completedAt: "2026-12-10T09:10:00.000Z",
        });
        await copyFriendWorkoutToActiveWorkout(tx, h.selfWriter, h.driver, {
          ownerId: SELF,
          sourceWorkoutId,
          workoutId,
          startedAt: "2026-12-15T08:00:00.000Z",
          nextId: h.selfNextId,
        });
      });
      expect(h.inspector.getWorkout(workoutId)?.private).toBe(mine);
      const [create] = h.inspector
        .getOutbox()
        .filter((op) => op.rowId === workoutId);
      expect(create?.fields?.private).toBe(mine || undefined);
      h.raw.close();
    }
  });

  it("throws SourceWorkoutNotFoundError or EmptySourceWorkoutError when source is invalid", async () => {
    const h = await openHarness();
    const missingId = h.friendNextId();
    await expect(
      h.store.transaction((tx) =>
        copyFriendWorkoutToActiveWorkout(tx, h.selfWriter, h.driver, {
          ownerId: SELF,
          sourceWorkoutId: missingId,
          workoutId: h.selfNextId(),
          startedAt: "2026-12-15T08:00:00.000Z",
          nextId: h.selfNextId,
        }),
      ),
    ).rejects.toBeInstanceOf(SourceWorkoutNotFoundError);

    const emptyWorkoutId = h.friendNextId();
    await h.store.transaction(async (tx) => {
      await h.friendWriter.createWorkout(tx, emptyWorkoutId, {
        title: "Planned Only",
        startedAt: "2026-12-10T09:00:00.000Z",
        finishedAt: "2026-12-10T10:00:00.000Z",
      });
      const entryId = h.friendNextId();
      await h.friendWriter.createEntry(tx, entryId, {
        workoutId: emptyWorkoutId,
        exerciseId: EX_BENCH,
        position: 0,
      });
      await h.friendWriter.createSet(tx, h.friendNextId(), {
        workoutId: emptyWorkoutId,
        entryId,
        position: 0,
        weightG: 60_000,
        reps: 10,
        completedAt: null,
      });
    });

    await expect(
      h.store.transaction((tx) =>
        copyFriendWorkoutToActiveWorkout(tx, h.selfWriter, h.driver, {
          ownerId: SELF,
          sourceWorkoutId: emptyWorkoutId,
          workoutId: h.selfNextId(),
          startedAt: "2026-12-15T08:00:00.000Z",
          nextId: h.selfNextId,
        }),
      ),
    ).rejects.toBeInstanceOf(EmptySourceWorkoutError);

    h.raw.close();
  });

  it("clones foreign custom exercises, deduplicates repeats, reuses matching unarchived ones, and survives unfriend", async () => {
    const h = await openHarness();
    const friendCustomNew = h.friendNextId();
    const friendCustomReusable = h.friendNextId();
    const friendCustomMismatchKind = h.friendNextId();
    const selfExistingUnarchived = h.selfNextId();
    const selfExistingArchived = h.selfNextId();
    const selfExistingDiffKind = h.selfNextId();
    const sourceWorkoutId = h.friendNextId();

    await h.store.transaction(async (tx) => {
      // Self's existing custom exercises:
      await h.selfWriter.createCustomExercise(tx, selfExistingUnarchived, {
        name: "Incline Cable Fly",
        kind: "weightReps",
        equipment: "cable",
        primaryMuscles: ["chest"],
      });
      // Archived exercise with same name as friendCustomNew -> must NOT be reused.
      await h.selfWriter.createCustomExercise(tx, selfExistingArchived, {
        name: "Pendulum Squat",
        kind: "weightReps",
        equipment: "machine",
        primaryMuscles: ["quadriceps"],
        archived: true,
      });
      // Unarchived exercise with same name but different kind -> must NOT be reused.
      await h.selfWriter.createCustomExercise(tx, selfExistingDiffKind, {
        name: "Ring Dip",
        kind: "repsOnly",
        equipment: "bodyweight",
        primaryMuscles: ["chest"],
      });

      // Friend's custom exercises:
      await h.friendWriter.createCustomExercise(tx, friendCustomNew, {
        name: "Pendulum Squat",
        kind: "weightReps",
        equipment: "machine",
        primaryMuscles: ["quadriceps", "glutes"],
        secondaryMuscles: ["hamstrings"],
        archived: true, // Even if friend archived it, owner's clone should be active!
      });
      await h.friendWriter.createCustomExercise(tx, friendCustomReusable, {
        name: "  incline   cable FLY ",
        kind: "weightReps",
        equipment: "cable",
        primaryMuscles: ["chest"],
      });
      await h.friendWriter.createCustomExercise(tx, friendCustomMismatchKind, {
        name: "Ring Dip",
        kind: "weightedBodyweight",
        equipment: "bodyweight",
        primaryMuscles: ["chest"],
      });

      await h.friendWriter.createWorkout(tx, sourceWorkoutId, {
        title: "Custom Heavy Day",
        startedAt: "2026-12-10T09:00:00.000Z",
        finishedAt: "2026-12-10T10:15:00.000Z",
      });

      const addCompletedEntry = async (exerciseId: Uuid, position: number) => {
        const entryId = h.friendNextId();
        await h.friendWriter.createEntry(tx, entryId, {
          workoutId: sourceWorkoutId,
          exerciseId,
          position,
        });
        await h.friendWriter.createSet(tx, h.friendNextId(), {
          workoutId: sourceWorkoutId,
          entryId,
          position: 0,
          weightG: 50_000,
          reps: 10,
          completedAt: "2026-12-10T09:30:00.000Z",
        });
      };

      await addCompletedEntry(friendCustomNew, 0);
      await addCompletedEntry(friendCustomReusable, 1);
      // Duplicate reference to friendCustomNew in the same workout -> must deduplicate.
      await addCompletedEntry(friendCustomNew, 2);
      await addCompletedEntry(friendCustomMismatchKind, 3);
      // Unknown future library ID (no custom_exercises row) -> preserved as-is.
      await addCompletedEntry(EX_FUTURE_LIB, 4);
    });

    const copiedWorkoutId = h.selfNextId();
    const res = await h.store.transaction((tx) =>
      copyFriendWorkoutToActiveWorkout(tx, h.selfWriter, h.driver, {
        ownerId: SELF,
        sourceWorkoutId,
        workoutId: copiedWorkoutId,
        startedAt: "2026-12-15T08:00:00.000Z",
        title: "My Custom Copy",
        nextId: h.selfNextId,
      }),
    );

    expect(res.entryCount).toBe(5);
    expect(res.setCount).toBe(5);
    expect(res.clonedCustomExerciseIds).toHaveLength(2);
    expect(res.reusedCustomExerciseIds).toEqual([selfExistingUnarchived]);
    expect(res.unresolvedExerciseIds).toEqual([EX_FUTURE_LIB]);

    const clonedPendulumId = res.exerciseIdMap[friendCustomNew];
    const clonedRingDipId = res.exerciseIdMap[friendCustomMismatchKind];
    expect(clonedPendulumId).toBeDefined();
    expect(clonedPendulumId).not.toBe(friendCustomNew);
    expect(clonedPendulumId).not.toBe(selfExistingArchived);
    expect(clonedRingDipId).toBeDefined();
    expect(clonedRingDipId).not.toBe(selfExistingDiffKind);
    expect(res.exerciseIdMap[friendCustomReusable]).toBe(
      selfExistingUnarchived,
    );

    const copiedEntries = h.inspector.listEntries(copiedWorkoutId);
    expect(copiedEntries.map((e) => e.exerciseId)).toEqual([
      clonedPendulumId,
      selfExistingUnarchived,
      clonedPendulumId,
      clonedRingDipId,
      EX_FUTURE_LIB,
    ]);

    const clonedPendulum = h.inspector
      .listCustomExercises(SELF)
      .find((e) => e.id === clonedPendulumId);
    expect(clonedPendulum).toMatchObject({
      ownerId: SELF,
      name: "Pendulum Squat",
      kind: "weightReps",
      equipment: "machine",
      primaryMuscles: ["quadriceps", "glutes"],
      secondaryMuscles: ["hamstrings"],
      archived: false,
    });

    // Simulate unfriend: prune all FRIEND rows.
    await h.store.transaction((tx) =>
      tx.deleteRowsNotOwnedBy(new Set<Uuid>([SELF])),
    );

    expect(h.inspector.listWorkouts(FRIEND)).toHaveLength(0);
    expect(h.inspector.listCustomExercises(FRIEND)).toHaveLength(0);

    // Copied workout and cloned custom exercises survive and resolve cleanly!
    const selfCustom = h.inspector.listCustomExercises(SELF);
    expect(resolveExercise(clonedPendulumId as Uuid, selfCustom)?.name).toBe(
      "Pendulum Squat",
    );
    expect(resolveExerciseName(clonedRingDipId as Uuid, selfCustom)).toBe(
      "Ring Dip",
    );
    expect(resolveExerciseName(selfExistingUnarchived, selfCustom)).toBe(
      "Incline Cable Fly",
    );

    // Verify outbox contains customExercise creates BEFORE the workout create.
    const selfOutbox = h.inspector
      .getOutbox()
      .filter(
        (op) =>
          op.rowId === clonedPendulumId ||
          op.rowId === clonedRingDipId ||
          op.rowId === copiedWorkoutId,
      );
    const workoutOp = selfOutbox.find((op) => op.rowId === copiedWorkoutId);
    const customOps = selfOutbox.filter((op) => op.entity === "customExercise");
    expect(customOps).toHaveLength(2);
    for (const op of customOps) {
      expect(op.seq).toBeLessThan(workoutOp?.seq ?? 0);
    }

    h.raw.close();
  });
});

describe("saveFriendWorkoutAsRoutine", () => {
  it("goes after a routine whose folder was deleted", async () => {
    const h = await openHarness();
    const sourceWorkoutId = h.friendNextId();
    const result = await h.store.transaction(async (tx) => {
      // The list shows it with the routines in no folder.
      await h.selfWriter.createRoutine(tx, h.selfNextId(), {
        name: "Orphan",
        folderId: h.selfNextId(),
        position: 2,
        exercises: [],
      });
      await h.friendWriter.createWorkout(tx, sourceWorkoutId, {
        title: "Upper Pull",
        startedAt: "2026-12-10T09:00:00.000Z",
        finishedAt: "2026-12-10T10:00:00.000Z",
      });
      const entryId = h.friendNextId();
      await h.friendWriter.createEntry(tx, entryId, {
        workoutId: sourceWorkoutId,
        exerciseId: EX_BENCH,
        position: 0,
      });
      await h.friendWriter.createSet(tx, h.friendNextId(), {
        workoutId: sourceWorkoutId,
        entryId,
        position: 0,
        weightG: 70_000,
        reps: 8,
        completedAt: "2026-12-10T09:10:00.000Z",
      });
      return saveFriendWorkoutAsRoutine(tx, h.selfWriter, h.driver, {
        ownerId: SELF,
        sourceWorkoutId,
        routineId: h.selfNextId(),
        nextId: h.selfNextId,
      });
    });
    expect(result.position).toBe(3);
    h.raw.close();
  });

  it("saves completed entries/sets as a routine, appends to folder position, clones custom exercises, and survives unfriend", async () => {
    const h = await openHarness();
    const folderA = h.selfNextId();
    const folderB = h.selfNextId();
    const friendCustomId = h.friendNextId();
    const sourceWorkoutId = h.friendNextId();

    await h.store.transaction(async (tx) => {
      // Self already has an active workout -> saving a routine must still succeed!
      await h.selfWriter.createWorkout(tx, h.selfNextId(), {
        title: "Active Now",
        startedAt: "2026-12-15T07:00:00.000Z",
        finishedAt: null,
      });

      await h.selfWriter.createRoutineFolder(tx, folderA, {
        name: "Folder A",
        position: 0,
      });

      // Existing routines for SELF and FRIEND to verify position calculation.
      await h.selfWriter.createRoutine(tx, h.selfNextId(), {
        name: "Unfiled 0",
        folderId: null,
        position: 0,
        exercises: [],
      });
      await h.selfWriter.createRoutine(tx, h.selfNextId(), {
        name: "Unfiled 2",
        folderId: null,
        position: 2,
        exercises: [],
      });
      await h.selfWriter.createRoutine(tx, h.selfNextId(), {
        name: "Folder A 0",
        folderId: folderA,
        position: 4,
        exercises: [],
      });
      await h.friendWriter.createRoutine(tx, h.friendNextId(), {
        name: "Friend Folder A 99",
        folderId: folderA,
        position: 99,
        exercises: [],
      });

      await h.friendWriter.createCustomExercise(tx, friendCustomId, {
        name: "Seal Row",
        kind: "weightReps",
        equipment: "barbell",
        primaryMuscles: ["middle_back"],
      });
      await h.friendWriter.createWorkout(tx, sourceWorkoutId, {
        title: "Upper Pull",
        startedAt: "2026-12-10T09:00:00.000Z",
        finishedAt: "2026-12-10T10:00:00.000Z",
      });
      const e1 = h.friendNextId();
      await h.friendWriter.createEntry(tx, e1, {
        workoutId: sourceWorkoutId,
        exerciseId: friendCustomId,
        position: 0,
        supersetGroup: 2,
        restSeconds: 90,
      });
      await h.friendWriter.createSet(tx, h.friendNextId(), {
        workoutId: sourceWorkoutId,
        entryId: e1,
        position: 0,
        type: "normal",
        weightG: 70_000,
        reps: 8,
        rpe: 8,
        completedAt: "2026-12-10T09:10:00.000Z",
      });
      await h.friendWriter.createSet(tx, h.friendNextId(), {
        workoutId: sourceWorkoutId,
        entryId: e1,
        position: 1,
        weightG: 70_000,
        reps: 8,
        completedAt: null, // incomplete -> omitted
      });
    });

    // Save into folderA -> next position for SELF in folderA is 5 (not 100!).
    const routineIdA = h.selfNextId();
    const resA = await h.store.transaction((tx) =>
      saveFriendWorkoutAsRoutine(tx, h.selfWriter, h.driver, {
        ownerId: SELF,
        sourceWorkoutId,
        routineId: routineIdA,
        folderId: folderA,
        nextId: h.selfNextId,
      }),
    );

    expect(resA.position).toBe(5);
    expect(resA.exerciseCount).toBe(1);
    expect(resA.setCount).toBe(1);
    expect(resA.truncatedExerciseCount).toBe(0);
    expect(resA.truncatedSetCount).toBe(0);
    expect(resA.clonedCustomExerciseIds).toHaveLength(1);

    const clonedSealRowId = resA.clonedCustomExerciseIds[0] as Uuid;
    const savedA = h.inspector
      .listRoutines(SELF)
      .find((r) => r.id === routineIdA);
    expect(savedA).toMatchObject({
      id: routineIdA,
      ownerId: SELF,
      name: "Upper Pull",
      folderId: folderA,
      position: 5,
      notes: null,
      exercises: [
        {
          exerciseId: clonedSealRowId,
          supersetGroup: 2,
          restSeconds: 90,
          notes: null,
          sets: [
            {
              type: "normal",
              weightG: 70_000,
              reps: 8,
              durationS: null,
              distanceM: null,
            },
          ],
        },
      ],
    });

    // Save again into unfiled (null) -> reuses the already-cloned Seal Row and gets position 3!
    const routineIdUnfiled = h.selfNextId();
    const resUnfiled = await h.store.transaction((tx) =>
      saveFriendWorkoutAsRoutine(tx, h.selfWriter, h.driver, {
        ownerId: SELF,
        sourceWorkoutId,
        routineId: routineIdUnfiled,
        name: "Pull Copy",
        nextId: h.selfNextId,
      }),
    );
    expect(resUnfiled.position).toBe(3);
    expect(resUnfiled.clonedCustomExerciseIds).toEqual([]);
    expect(resUnfiled.reusedCustomExerciseIds).toEqual([clonedSealRowId]);

    // Save into empty folderB -> position 0!
    const routineIdB = h.selfNextId();
    const resB = await h.store.transaction((tx) =>
      saveFriendWorkoutAsRoutine(tx, h.selfWriter, h.driver, {
        ownerId: SELF,
        sourceWorkoutId,
        routineId: routineIdB,
        folderId: folderB,
        nextId: h.selfNextId,
      }),
    );
    expect(resB.position).toBe(0);

    // Unfriend FRIEND -> saved routines still resolve their cloned custom exercise.
    await h.store.transaction((tx) =>
      tx.deleteRowsNotOwnedBy(new Set<Uuid>([SELF])),
    );
    expect(
      resolveExerciseName(
        clonedSealRowId,
        h.inspector.listCustomExercises(SELF),
      ),
    ).toBe("Seal Row");

    h.raw.close();
  });

  it("clamps exercises to MAX_ROUTINE_EXERCISES and sets to MAX_ROUTINE_SETS_PER_EXERCISE without cloning dropped custom exercises", async () => {
    const h = await openHarness();
    const sourceWorkoutId = h.friendNextId();
    const droppedCustomId = h.friendNextId();

    await h.store.transaction(async (tx) => {
      await h.friendWriter.createCustomExercise(tx, droppedCustomId, {
        name: "Dropped Exercise 52",
        kind: "weightReps",
      });
      await h.friendWriter.createWorkout(tx, sourceWorkoutId, {
        title: "Mega Workout",
        startedAt: "2026-12-10T09:00:00.000Z",
        finishedAt: "2026-12-10T12:00:00.000Z",
      });

      // 52 completed entries: entry 0 has 25 sets, entries 1..49 have 1 set,
      // entry 50 has 1 set, entry 51 uses droppedCustomId.
      for (let i = 0; i < MAX_ROUTINE_EXERCISES + 2; i++) {
        const entryId = h.friendNextId();
        await h.friendWriter.createEntry(tx, entryId, {
          workoutId: sourceWorkoutId,
          exerciseId:
            i === MAX_ROUTINE_EXERCISES + 1 ? droppedCustomId : EX_BENCH,
          position: i,
        });
        const numSets = i === 0 ? MAX_ROUTINE_SETS_PER_EXERCISE + 5 : 1;
        for (let s = 0; s < numSets; s++) {
          await h.friendWriter.createSet(tx, h.friendNextId(), {
            workoutId: sourceWorkoutId,
            entryId,
            position: s,
            weightG: 50_000,
            reps: 5,
            completedAt: "2026-12-10T10:00:00.000Z",
          });
        }
      }
    });

    const routineId = h.selfNextId();
    const res = await h.store.transaction((tx) =>
      saveFriendWorkoutAsRoutine(tx, h.selfWriter, h.driver, {
        ownerId: SELF,
        sourceWorkoutId,
        routineId,
        nextId: h.selfNextId,
      }),
    );

    expect(res.exerciseCount).toBe(MAX_ROUTINE_EXERCISES);
    expect(res.truncatedExerciseCount).toBe(2);
    expect(res.truncatedSetCount).toBe(5);
    expect(res.setCount).toBe(
      MAX_ROUTINE_SETS_PER_EXERCISE + (MAX_ROUTINE_EXERCISES - 1),
    );
    // Entry 51 was truncated, so droppedCustomId must NOT have been cloned!
    expect(res.clonedCustomExerciseIds).toEqual([]);
    expect(h.inspector.listCustomExercises(SELF)).toEqual([]);

    const saved = h.inspector
      .listRoutines(SELF)
      .find((r) => r.id === routineId);
    expect(saved?.exercises).toHaveLength(MAX_ROUTINE_EXERCISES);
    expect(saved?.exercises[0]?.sets).toHaveLength(
      MAX_ROUTINE_SETS_PER_EXERCISE,
    );

    h.raw.close();
  });

  it("truncates routine payload to fit within MAX_OP_FIELDS_BYTES (16 KiB) without cloning dropped custom exercises", async () => {
    const h = await openHarness();
    const sourceWorkoutId = h.friendNextId();
    const tailCustomId = h.friendNextId();

    await h.store.transaction(async (tx) => {
      await h.friendWriter.createCustomExercise(tx, tailCustomId, {
        name: "Tail Custom Exercise",
        kind: "weightReps",
      });
      await h.friendWriter.createWorkout(tx, sourceWorkoutId, {
        title: "High Volume Routine",
        startedAt: "2026-12-10T09:00:00.000Z",
        finishedAt: "2026-12-10T12:00:00.000Z",
      });

      // 25 exercises x 10 sets = 250 sets (within 50x20 count limits, but ~22 KiB > 16 KiB!).
      for (let i = 0; i < 25; i++) {
        const entryId = h.friendNextId();
        await h.friendWriter.createEntry(tx, entryId, {
          workoutId: sourceWorkoutId,
          exerciseId: i === 24 ? tailCustomId : EX_BENCH,
          position: i,
        });
        for (let s = 0; s < 10; s++) {
          await h.friendWriter.createSet(tx, h.friendNextId(), {
            workoutId: sourceWorkoutId,
            entryId,
            position: s,
            weightG: 100_000,
            reps: 10,
            durationS: 30,
            distanceM: 100,
            completedAt: "2026-12-10T10:00:00.000Z",
          });
        }
      }
    });

    const routineId = h.selfNextId();
    const res = await h.store.transaction((tx) =>
      saveFriendWorkoutAsRoutine(tx, h.selfWriter, h.driver, {
        ownerId: SELF,
        sourceWorkoutId,
        routineId,
        nextId: h.selfNextId,
      }),
    );

    expect(res.exerciseCount).toBeGreaterThan(0);
    expect(res.exerciseCount).toBeLessThan(25);
    expect(res.truncatedExerciseCount).toBe(25 - res.exerciseCount);
    // truncatedSetCount strictly counts sets trimmed from kept exercises (not
    // sets from exercises already counted in truncatedExerciseCount).
    expect(res.setCount + res.truncatedSetCount).toBe(res.exerciseCount * 10);
    expect(res.truncatedSetCount).toBeLessThan(10);
    // Tail custom exercise (index 24) was dropped by byte budget -> must NOT be cloned!
    expect(res.clonedCustomExerciseIds).toEqual([]);
    expect(h.inspector.listCustomExercises(SELF)).toEqual([]);

    const routineOp = h.inspector
      .getOutbox()
      .find((op) => op.entity === "routine" && op.rowId === routineId);
    expect(routineOp).toBeDefined();
    expect(
      utf8ByteLength(JSON.stringify(routineOp?.fields)),
    ).toBeLessThanOrEqual(MAX_OP_FIELDS_BYTES);

    // Combined 20-set cap + 16 KiB byte cap on the same trailing exercises:
    // 15 exercises x 25 sets -> dropped exercises' pre-sliced 5 sets must NOT
    // leak into truncatedSetCount!
    const combinedWorkoutId = h.friendNextId();
    await h.store.transaction(async (tx) => {
      await h.friendWriter.createWorkout(tx, combinedWorkoutId, {
        title: "Combined Cap Routine",
        startedAt: "2026-12-11T09:00:00.000Z",
        finishedAt: "2026-12-11T12:00:00.000Z",
      });
      for (let i = 0; i < 15; i++) {
        const entryId = h.friendNextId();
        await h.friendWriter.createEntry(tx, entryId, {
          workoutId: combinedWorkoutId,
          exerciseId: EX_BENCH,
          position: i,
        });
        for (let s = 0; s < 25; s++) {
          await h.friendWriter.createSet(tx, h.friendNextId(), {
            workoutId: combinedWorkoutId,
            entryId,
            position: s,
            weightG: 100_000,
            reps: 10,
            durationS: 30,
            distanceM: 100,
            completedAt: "2026-12-11T10:00:00.000Z",
          });
        }
      }
    });
    const combinedRoutineId = h.selfNextId();
    const combinedRes = await h.store.transaction((tx) =>
      saveFriendWorkoutAsRoutine(tx, h.selfWriter, h.driver, {
        ownerId: SELF,
        sourceWorkoutId: combinedWorkoutId,
        routineId: combinedRoutineId,
        nextId: h.selfNextId,
      }),
    );
    expect(combinedRes.exerciseCount).toBeLessThan(15);
    expect(combinedRes.truncatedExerciseCount).toBe(
      15 - combinedRes.exerciseCount,
    );
    expect(combinedRes.setCount + combinedRes.truncatedSetCount).toBe(
      combinedRes.exerciseCount * 25,
    );
    const combinedOp = h.inspector
      .getOutbox()
      .find((op) => op.entity === "routine" && op.rowId === combinedRoutineId);
    expect(
      utf8ByteLength(JSON.stringify(combinedOp?.fields)),
    ).toBeLessThanOrEqual(MAX_OP_FIELDS_BYTES);

    h.raw.close();
  });

  it("uses indexed queries with zero full table scans in EXPLAIN QUERY PLAN", async () => {
    const h = await openHarness();
    const friendCustomId = h.friendNextId();
    const sourceWorkoutId = h.friendNextId();

    await h.store.transaction(async (tx) => {
      await h.friendWriter.createCustomExercise(tx, friendCustomId, {
        name: "Meadows Row",
        kind: "weightReps",
      });
      await h.friendWriter.createWorkout(tx, sourceWorkoutId, {
        title: "Back",
        startedAt: "2026-12-10T09:00:00.000Z",
        finishedAt: "2026-12-10T10:00:00.000Z",
      });
      const entryId = h.friendNextId();
      await h.friendWriter.createEntry(tx, entryId, {
        workoutId: sourceWorkoutId,
        exerciseId: friendCustomId,
        position: 0,
      });
      await h.friendWriter.createSet(tx, h.friendNextId(), {
        workoutId: sourceWorkoutId,
        entryId,
        position: 0,
        weightG: 40_000,
        reps: 10,
        completedAt: "2026-12-10T09:15:00.000Z",
      });
    });

    const statements: string[] = [];
    const recording: SqlDatabase = {
      ...h.driver,
      get: (sql, params) => {
        statements.push(sql);
        return h.driver.get(sql, params);
      },
      all: (sql, params) => {
        statements.push(sql);
        return h.driver.all(sql, params);
      },
    };

    await h.store.transaction(async (tx) => {
      await saveFriendWorkoutAsRoutine(tx, h.selfWriter, recording, {
        ownerId: SELF,
        sourceWorkoutId,
        routineId: h.selfNextId(),
        folderId: null,
        nextId: h.selfNextId,
      });
      await saveFriendWorkoutAsRoutine(tx, h.selfWriter, recording, {
        ownerId: SELF,
        sourceWorkoutId,
        routineId: h.selfNextId(),
        folderId: h.selfNextId(),
        nextId: h.selfNextId,
      });
      await copyFriendWorkoutToActiveWorkout(tx, h.selfWriter, recording, {
        ownerId: SELF,
        sourceWorkoutId,
        workoutId: h.selfNextId(),
        startedAt: "2026-12-15T08:00:00.000Z",
        nextId: h.selfNextId,
      });
    });

    expect(statements.length).toBeGreaterThanOrEqual(4);
    for (const sql of new Set(statements)) {
      const placeholders = (sql.match(/\?/g) ?? []).map(() => "x");
      const plan = h.raw
        .prepare(`EXPLAIN QUERY PLAN ${sql}`)
        .all(...placeholders) as Array<{ detail: string }>;
      for (const { detail } of plan) {
        const isForbiddenScan =
          /^SCAN\s+/.test(detail) &&
          !/^SCAN\s+(?:owners|sync_meta)\b/.test(detail);
        expect(isForbiddenScan, `${detail}\n  in ${sql}`).toBe(false);
      }
    }

    h.raw.close();
  });
});
