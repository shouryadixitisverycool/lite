import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import {
  completeSetReturningPrs,
  createLocalWriter,
  createNodeSqliteDriver,
  deleteSet,
  discardWorkout,
  MemorySyncStore,
  removeExerciseEntry,
  reorderExerciseEntries,
  SqliteSyncStore,
  setSetType,
  type Uuid,
  updateExerciseEntryMeta,
  updateWorkoutMeta,
} from "../index.ts";
import { inspectSqliteStore } from "../sqlite/testing.ts";
import { EVEN_SET } from "../sync/store.ts";

const dbs: { db: DatabaseSync; store: SqliteSyncStore }[] = [];

afterEach(() => {
  while (dbs.length > 0) {
    const entry = dbs.pop();
    if (!entry) continue;
    entry.store.stopCheckpoints();
    if (entry.db.isOpen) entry.db.close();
  }
});

let idSeq = 0x1000;
function nextId(): Uuid {
  idSeq++;
  return `0193c8a1-0000-7000-8000-${idSeq.toString(16).padStart(12, "0")}`;
}

const SAM: Uuid = "0193c8a1-0000-7000-8000-000000000001";
const RIA: Uuid = "0193c8a1-0000-7000-8000-000000000002";
const EX_BENCH: Uuid = "fd716110-6a09-5a37-9f80-4fe1cfcb8e15";
const EX_SQUAT: Uuid = "d2bf3b97-9c80-50e3-be1f-85fc78b65e3c";

async function openSqliteHarness() {
  const db = new DatabaseSync(":memory:");
  const driver = createNodeSqliteDriver(db);
  const store = await SqliteSyncStore.open(driver);
  dbs.push({ db, store });
  const writer = createLocalWriter({
    ownerId: SAM,
    generateId: nextId,
    now: () => 1_700_000_000_000,
  });
  const inspect = inspectSqliteStore(store, db);
  return { db, driver, store, writer, inspect };
}

describe("updateWorkoutMeta & updateExerciseEntryMeta", () => {
  it("updates and clears workout title/notes on active and finished workouts with minimal outbox ops", async () => {
    const { store, writer, inspect } = await openSqliteHarness();
    const wId = nextId();

    await store.transaction(async (tx) => {
      await writer.createWorkout(tx, wId, {
        title: "Push",
        startedAt: "2026-12-10T10:00:00.000Z",
        finishedAt: "2026-12-10T11:00:00.000Z",
        notes: "Initial",
      });
    });

    const beforeCount = inspect.getOutbox().length;

    // No-op emits nothing
    const noop = await store.transaction((tx) =>
      updateWorkoutMeta(tx, writer, {
        ownerId: SAM,
        workoutId: wId,
        title: "Push",
        notes: "Initial",
      }),
    );
    expect(noop).toEqual({ updated: false });
    expect(inspect.getOutbox()).toHaveLength(beforeCount);

    // Update title and clear notes
    const changed = await store.transaction((tx) =>
      updateWorkoutMeta(tx, writer, {
        ownerId: SAM,
        workoutId: wId,
        title: "Heavy Push",
        notes: null,
      }),
    );
    expect(changed).toEqual({ updated: true });
    const workout = inspect.getWorkout(wId);
    expect(workout?.title).toBe("Heavy Push");
    expect(workout?.notes).toBeNull();
    expect(inspect.getOutbox()).toHaveLength(beforeCount + 1);
    expect(inspect.getOutbox().at(-1)?.fields).toEqual({
      title: "Heavy Push",
      notes: null,
    });

    // Reject foreign owner and missing workout
    await expect(
      store.transaction((tx) =>
        updateWorkoutMeta(tx, writer, {
          ownerId: RIA,
          workoutId: wId,
          title: "Hijack",
        }),
      ),
    ).rejects.toThrow("another user");
    await expect(
      store.transaction((tx) =>
        updateWorkoutMeta(tx, writer, {
          ownerId: SAM,
          workoutId: nextId(),
          title: "Missing",
        }),
      ),
    ).rejects.toThrow("not found");
  });

  it("updates and clears entry notes, restSeconds, and supersetGroup", async () => {
    const { store, writer, inspect } = await openSqliteHarness();
    const wId = nextId();
    const eId = nextId();

    await store.transaction(async (tx) => {
      await writer.createWorkout(tx, wId, {
        title: "Upper",
        startedAt: "2026-12-10T10:00:00.000Z",
      });
      await writer.createEntry(tx, eId, {
        workoutId: wId,
        exerciseId: EX_BENCH,
        position: 0,
      });
    });

    const beforeCount = inspect.getOutbox().length;
    const res1 = await store.transaction((tx) =>
      updateExerciseEntryMeta(tx, writer, {
        ownerId: SAM,
        entryId: eId,
        notes: "Pause 1s on chest",
        restSeconds: 180,
        supersetGroup: 2,
      }),
    );
    expect(res1).toEqual({ updated: true, patchedPrSetCount: 0 });
    expect(inspect.getOutbox()).toHaveLength(beforeCount + 1);
    expect(inspect.listEntries(wId)[0]).toMatchObject({
      notes: "Pause 1s on chest",
      restSeconds: 180,
      supersetGroup: 2,
    });

    // Clear supersetGroup and restSeconds; leave notes unchanged
    const res2 = await store.transaction((tx) =>
      updateExerciseEntryMeta(tx, writer, {
        ownerId: SAM,
        entryId: eId,
        restSeconds: null,
        supersetGroup: null,
      }),
    );
    expect(res2).toEqual({ updated: true, patchedPrSetCount: 0 });
    expect(inspect.getOutbox().at(-1)?.fields).toEqual({
      restSeconds: null,
      supersetGroup: null,
    });
    expect(inspect.listEntries(wId)[0]).toMatchObject({
      notes: "Pause 1s on chest",
      restSeconds: null,
      supersetGroup: null,
    });

    // No-op emits nothing
    const noop = await store.transaction((tx) =>
      updateExerciseEntryMeta(tx, writer, {
        ownerId: SAM,
        entryId: eId,
        notes: "Pause 1s on chest",
      }),
    );
    expect(noop).toEqual({ updated: false, patchedPrSetCount: 0 });
    expect(inspect.getOutbox()).toHaveLength(beforeCount + 2);
  });
});

describe("reorderExerciseEntries", () => {
  it("atomically updates only moved entries and rejects invalid permutations", async () => {
    const { store, writer, inspect } = await openSqliteHarness();
    const wId = nextId();
    const e0 = nextId();
    const e1 = nextId();
    const e2 = nextId();

    await store.transaction(async (tx) => {
      await writer.createWorkout(tx, wId, {
        title: "Full Body",
        startedAt: "2026-12-10T10:00:00.000Z",
      });
      await writer.createEntry(tx, e0, {
        workoutId: wId,
        exerciseId: EX_BENCH,
        position: 0,
      });
      await writer.createEntry(tx, e1, {
        workoutId: wId,
        exerciseId: EX_SQUAT,
        position: 1,
      });
      await writer.createEntry(tx, e2, {
        workoutId: wId,
        exerciseId: EX_BENCH,
        position: 2,
      });
    });

    const beforeOps = inspect.getOutbox().length;
    // Swap e1 and e2 while keeping e0 at 0 -> only 2 patches emitted
    const res = await store.transaction((tx) =>
      reorderExerciseEntries(tx, writer, {
        ownerId: SAM,
        workoutId: wId,
        orderedEntryIds: [e0, e2, e1],
      }),
    );
    expect(res.updatedEntryIds).toEqual([e2, e1]);
    expect(inspect.getOutbox()).toHaveLength(beforeOps + 2);
    expect(inspect.listEntries(wId).map((e) => [e.id, e.position])).toEqual([
      [e0, 0],
      [e2, 1],
      [e1, 2],
    ]);

    // Reject duplicate IDs
    await expect(
      store.transaction((tx) =>
        reorderExerciseEntries(tx, writer, {
          ownerId: SAM,
          workoutId: wId,
          orderedEntryIds: [e0, e0, e1],
        }),
      ),
    ).rejects.toThrow("Duplicate");

    // Reject missing entry
    await expect(
      store.transaction((tx) =>
        reorderExerciseEntries(tx, writer, {
          ownerId: SAM,
          workoutId: wId,
          orderedEntryIds: [e0, e1],
        }),
      ),
    ).rejects.toThrow("must include all");

    // Reject foreign entry
    await expect(
      store.transaction((tx) =>
        reorderExerciseEntries(tx, writer, {
          ownerId: SAM,
          workoutId: wId,
          orderedEntryIds: [e0, e1, nextId()],
        }),
      ),
    ).rejects.toThrow("does not belong");
  });

  it("recomputes same-workout PRs when duplicate-exercise entries with tied completedAt are reordered", async () => {
    const { driver, store, writer, inspect } = await openSqliteHarness();
    const wId = nextId();
    const eFirst = nextId();
    const eSecond = nextId();
    const sFirst = nextId();
    const sSecond = nextId();
    const tiedAt = "2026-12-10T10:00:00.000Z";

    await store.transaction(async (tx) => {
      await writer.createWorkout(tx, wId, {
        title: "Imported Bench",
        startedAt: tiedAt,
        finishedAt: "2026-12-10T11:00:00.000Z",
      });
      await writer.createEntry(tx, eFirst, {
        workoutId: wId,
        exerciseId: EX_BENCH,
        position: 0,
      });
      await writer.createEntry(tx, eSecond, {
        workoutId: wId,
        exerciseId: EX_BENCH,
        position: 1,
      });
      // First entry: 100kg x 5 (baseline -> [])
      await writer.createSet(tx, sFirst, {
        workoutId: wId,
        entryId: eFirst,
        position: 0,
        weightG: 100_000,
        reps: 5,
        completedAt: tiedAt,
        prKinds: [],
      });
      // Second entry: 120kg x 5 at same completedAt (PR over sFirst)
      await writer.createSet(tx, sSecond, {
        workoutId: wId,
        entryId: eSecond,
        position: 0,
        weightG: 120_000,
        reps: 5,
        completedAt: tiedAt,
        prKinds: ["weight", "oneRm", "volume"],
      });
    });

    // Move eSecond (120kg) before eFirst (100kg): 120kg becomes baseline ([]) and 100kg loses -> both []
    await store.transaction((tx) =>
      reorderExerciseEntries(tx, writer, {
        ownerId: SAM,
        workoutId: wId,
        orderedEntryIds: [eSecond, eFirst],
        db: driver,
      }),
    );

    const sets = inspect.listSets(wId);
    expect(sets.find((s) => s.id === sSecond)?.prKinds).toEqual([]);
    expect(sets.find((s) => s.id === sFirst)?.prKinds).toEqual([]);
  });
});

describe("discardWorkout with PR recomputation", () => {
  it("cascades delete and recomputes PRs in strictly later workouts (promoting or clearing PRs)", async () => {
    const { driver, store, writer, inspect } = await openSqliteHarness();
    const w1 = nextId();
    const w2 = nextId();
    const w3 = nextId();
    const e1 = nextId();
    const e2 = nextId();
    const e3 = nextId();
    const s1 = nextId();
    const s2 = nextId();
    const s3 = nextId();

    await store.transaction(async (tx) => {
      // W1: 100kg x 5 (baseline -> [])
      await writer.createWorkout(tx, w1, {
        title: "Day 1",
        startedAt: "2026-12-01T10:00:00.000Z",
        finishedAt: "2026-12-01T11:00:00.000Z",
      });
      await writer.createEntry(tx, e1, {
        workoutId: w1,
        exerciseId: EX_BENCH,
        position: 0,
      });
      await writer.createSet(tx, s1, {
        workoutId: w1,
        entryId: e1,
        position: 0,
        weightG: 100_000,
        reps: 5,
        completedAt: "2026-12-01T10:15:00.000Z",
        prKinds: [],
      });

      // W2: 120kg x 5 (PRs: weight, oneRm, volume)
      await writer.createWorkout(tx, w2, {
        title: "Day 2",
        startedAt: "2026-12-05T10:00:00.000Z",
        finishedAt: "2026-12-05T11:00:00.000Z",
      });
      await writer.createEntry(tx, e2, {
        workoutId: w2,
        exerciseId: EX_BENCH,
        position: 0,
      });
      await writer.createSet(tx, s2, {
        workoutId: w2,
        entryId: e2,
        position: 0,
        weightG: 120_000,
        reps: 5,
        completedAt: "2026-12-05T10:15:00.000Z",
        prKinds: ["weight", "oneRm", "volume"],
      });

      // W3: 110kg x 5 (initially [] because W2 had 120kg)
      await writer.createWorkout(tx, w3, {
        title: "Day 3",
        startedAt: "2026-12-10T10:00:00.000Z",
        finishedAt: "2026-12-10T11:00:00.000Z",
      });
      await writer.createEntry(tx, e3, {
        workoutId: w3,
        exerciseId: EX_BENCH,
        position: 0,
      });
      await writer.createSet(tx, s3, {
        workoutId: w3,
        entryId: e3,
        position: 0,
        weightG: 110_000,
        reps: 5,
        completedAt: "2026-12-10T10:15:00.000Z",
        prKinds: [],
      });
    });

    // Discard W2 -> W3 (110kg) now beats W1 (100kg) and must earn PRs!
    const res1 = await store.transaction((tx) =>
      discardWorkout(tx, writer, driver, { ownerId: SAM, workoutId: w2 }),
    );
    expect(res1).toEqual({
      deleted: true,
      recomputedExerciseIds: [EX_BENCH],
      patchedPrSetCount: 1,
    });
    expect(inspect.getWorkout(w2)).toBeNull();
    expect(inspect.listEntries(w2)).toEqual([]);
    expect(inspect.listSets(w2)).toEqual([]);
    expect(inspect.listSets(w3)[0]?.prKinds).toEqual([
      "weight",
      "oneRm",
      "volume",
    ]);

    // Now discard W1 (the baseline) -> W3 becomes first-ever baseline so its PRs must clear!
    const res2 = await store.transaction((tx) =>
      discardWorkout(tx, writer, driver, { ownerId: SAM, workoutId: w1 }),
    );
    expect(res2).toEqual({
      deleted: true,
      recomputedExerciseIds: [EX_BENCH],
      patchedPrSetCount: 1,
    });
    expect(inspect.listSets(w3)[0]?.prKinds).toEqual([]);

    // Discarding an already-deleted workout is a clean idempotent no-op
    const res3 = await store.transaction((tx) =>
      discardWorkout(tx, writer, driver, { ownerId: SAM, workoutId: w1 }),
    );
    expect(res3).toEqual({
      deleted: false,
      recomputedExerciseIds: [],
      patchedPrSetCount: 0,
    });
  });

  it("preserves same-startedAt sibling isolation when discarding a workout", async () => {
    const { driver, store, writer, inspect } = await openSqliteHarness();
    const sameStart = "2026-12-05T10:00:00.000Z";
    const wA = nextId();
    const wB = nextId();
    const wLater = nextId();
    const eA = nextId();
    const eB = nextId();
    const eLater = nextId();
    const sA = nextId();
    const sB = nextId();
    const sLater = nextId();

    await store.transaction(async (tx) => {
      await writer.createWorkout(tx, wA, {
        title: "Simul A",
        startedAt: sameStart,
        finishedAt: "2026-12-05T11:00:00.000Z",
      });
      await writer.createEntry(tx, eA, {
        workoutId: wA,
        exerciseId: EX_BENCH,
        position: 0,
      });
      await writer.createSet(tx, sA, {
        workoutId: wA,
        entryId: eA,
        position: 0,
        weightG: 130_000,
        reps: 5,
        completedAt: "2026-12-05T10:15:00.000Z",
      });

      await writer.createWorkout(tx, wB, {
        title: "Simul B",
        startedAt: sameStart,
        finishedAt: "2026-12-05T11:00:00.000Z",
      });
      await writer.createEntry(tx, eB, {
        workoutId: wB,
        exerciseId: EX_BENCH,
        position: 0,
      });
      await writer.createSet(tx, sB, {
        workoutId: wB,
        entryId: eB,
        position: 0,
        weightG: 100_000,
        reps: 5,
        completedAt: "2026-12-05T10:15:00.000Z",
      });

      await writer.createWorkout(tx, wLater, {
        title: "Later",
        startedAt: "2026-12-06T10:00:00.000Z",
        finishedAt: "2026-12-06T11:00:00.000Z",
      });
      await writer.createEntry(tx, eLater, {
        workoutId: wLater,
        exerciseId: EX_BENCH,
        position: 0,
      });
      await writer.createSet(tx, sLater, {
        workoutId: wLater,
        entryId: eLater,
        position: 0,
        weightG: 110_000,
        reps: 5,
        completedAt: "2026-12-06T10:15:00.000Z",
        prKinds: [],
      });
    });

    // Discard wA (130kg): wB (100kg, same startedAt) remains baseline for wLater (110kg) -> wLater earns PR!
    const res = await store.transaction((tx) =>
      discardWorkout(tx, writer, driver, { ownerId: SAM, workoutId: wA }),
    );
    expect(res.patchedPrSetCount).toBe(1);
    expect(inspect.listSets(wB)[0]?.prKinds).toEqual([]);
    expect(inspect.listSets(wLater)[0]?.prKinds).toEqual([
      "weight",
      "oneRm",
      "volume",
    ]);
  });
});

describe("removeExerciseEntry", () => {
  it("deletes entry + sets, recompacts sibling positions, and recomputes PRs", async () => {
    const { driver, store, writer, inspect } = await openSqliteHarness();
    const w1 = nextId();
    const w2 = nextId();
    const e0 = nextId();
    const e1 = nextId();
    const e2 = nextId();
    const eW2 = nextId();
    const s0 = nextId();
    const s1 = nextId();
    const sW2 = nextId();

    await store.transaction(async (tx) => {
      await writer.createWorkout(tx, w1, {
        title: "Day 1",
        startedAt: "2026-12-01T10:00:00.000Z",
        finishedAt: "2026-12-01T11:00:00.000Z",
      });
      await writer.createEntry(tx, e0, {
        workoutId: w1,
        exerciseId: EX_BENCH,
        position: 0,
      });
      await writer.createEntry(tx, e1, {
        workoutId: w1,
        exerciseId: EX_BENCH,
        position: 1,
      });
      await writer.createEntry(tx, e2, {
        workoutId: w1,
        exerciseId: EX_SQUAT,
        position: 2,
      });
      await writer.createSet(tx, s0, {
        workoutId: w1,
        entryId: e0,
        position: 0,
        weightG: 100_000,
        reps: 5,
        completedAt: "2026-12-01T10:10:00.000Z",
      });
      await writer.createSet(tx, s1, {
        workoutId: w1,
        entryId: e1,
        position: 0,
        weightG: 120_000,
        reps: 5,
        completedAt: "2026-12-01T10:20:00.000Z",
        prKinds: ["weight", "oneRm", "volume"],
      });

      await writer.createWorkout(tx, w2, {
        title: "Day 2",
        startedAt: "2026-12-05T10:00:00.000Z",
        finishedAt: "2026-12-05T11:00:00.000Z",
      });
      await writer.createEntry(tx, eW2, {
        workoutId: w2,
        exerciseId: EX_BENCH,
        position: 0,
      });
      await writer.createSet(tx, sW2, {
        workoutId: w2,
        entryId: eW2,
        position: 0,
        weightG: 110_000,
        reps: 5,
        completedAt: "2026-12-05T10:10:00.000Z",
        prKinds: [],
      });
    });

    // Remove e1 (120kg) -> e2 recompacts from position 2 to 1, and sW2 (110kg) now beats s0 (100kg)!
    const res = await store.transaction((tx) =>
      removeExerciseEntry(tx, writer, driver, { ownerId: SAM, entryId: e1 }),
    );
    expect(res).toEqual({
      deleted: true,
      recompactedEntryIds: [e2],
      recomputedPrs: true,
      patchedPrSetCount: 1,
    });
    expect(inspect.listEntries(w1).map((e) => [e.id, e.position])).toEqual([
      [e0, 0],
      [e2, 1],
    ]);
    expect(inspect.listSets(w1).map((s) => s.id)).toEqual([s0]);
    expect(inspect.listSets(w2)[0]?.prKinds).toEqual([
      "weight",
      "oneRm",
      "volume",
    ]);

    // Removing the same entry again is a clean idempotent no-op
    const beforeOps = inspect.getOutbox().length;
    const secondRemove = await store.transaction((tx) =>
      removeExerciseEntry(tx, writer, driver, { ownerId: SAM, entryId: e1 }),
    );
    expect(secondRemove).toEqual({
      deleted: false,
      recompactedEntryIds: [],
      recomputedPrs: false,
      patchedPrSetCount: 0,
    });
    expect(inspect.getOutbox()).toHaveLength(beforeOps);
  });
});

describe("deleteSet, setSetType & completeSetReturningPrs", () => {
  it("deleteSet recomputes same-workout and later-workout PRs when deleting a completed non-warmup set", async () => {
    const { driver, store, writer, inspect } = await openSqliteHarness();
    const w1 = nextId();
    const e1 = nextId();
    const s1 = nextId();
    const s2 = nextId();
    const s3 = nextId();
    const sIncomplete = nextId();

    await store.transaction(async (tx) => {
      await writer.createWorkout(tx, w1, {
        title: "Bench",
        startedAt: "2026-12-01T10:00:00.000Z",
      });
      await writer.createEntry(tx, e1, {
        workoutId: w1,
        exerciseId: EX_BENCH,
        position: 0,
      });
      // s1: 80kg x 5 (baseline)
      await writer.createSet(tx, s1, {
        workoutId: w1,
        entryId: e1,
        position: 0,
        weightG: 80_000,
        reps: 5,
        completedAt: "2026-12-01T10:05:00.000Z",
      });
      // s2: 100kg x 5 (PR over s1)
      await writer.createSet(tx, s2, {
        workoutId: w1,
        entryId: e1,
        position: 1,
        weightG: 100_000,
        reps: 5,
        completedAt: "2026-12-01T10:10:00.000Z",
        prKinds: ["weight", "oneRm", "volume"],
      });
      // s3: 90kg x 5 (not PR because s2 was 100kg)
      await writer.createSet(tx, s3, {
        workoutId: w1,
        entryId: e1,
        position: 2,
        weightG: 90_000,
        reps: 5,
        completedAt: "2026-12-01T10:15:00.000Z",
        prKinds: [],
      });
      await writer.createSet(tx, sIncomplete, {
        workoutId: w1,
        entryId: e1,
        position: 3,
        weightG: 150_000,
        reps: 5,
        completedAt: null,
      });
    });

    // Deleting incomplete set does not recompute PRs
    const delIncomplete = await store.transaction((tx) =>
      deleteSet(tx, writer, driver, { ownerId: SAM, setId: sIncomplete }),
    );
    expect(delIncomplete).toEqual({
      deleted: true,
      recomputedPrs: false,
      patchedPrSetCount: 0,
    });

    // Deleting s2 (100kg) promotes s3 (90kg) to PR over s1 (80kg)!
    const delS2 = await store.transaction((tx) =>
      deleteSet(tx, writer, driver, { ownerId: SAM, setId: s2 }),
    );
    expect(delS2).toEqual({
      deleted: true,
      recomputedPrs: true,
      patchedPrSetCount: 1,
    });
    const remaining = inspect.listSets(w1);
    expect(remaining.find((s) => s.id === s3)?.prKinds).toEqual([
      "weight",
      "oneRm",
      "volume",
    ]);

    // Deleting an already-deleted set is an idempotent no-op
    const opsBefore = inspect.getOutbox().length;
    const delAgain = await store.transaction((tx) =>
      deleteSet(tx, writer, driver, { ownerId: SAM, setId: s2 }),
    );
    expect(delAgain).toEqual({
      deleted: false,
      recomputedPrs: false,
      patchedPrSetCount: 0,
    });
    expect(inspect.getOutbox()).toHaveLength(opsBefore);
  });

  it("deleteSet promotes a PR in a strictly later workout", async () => {
    const { driver, store, writer, inspect } = await openSqliteHarness();
    const w1 = nextId();
    const w2 = nextId();
    const w3 = nextId();
    const e1 = nextId();
    const e2 = nextId();
    const e3 = nextId();
    const s1 = nextId();
    const s2 = nextId();
    const s3 = nextId();

    await store.transaction(async (tx) => {
      await writer.createWorkout(tx, w1, {
        title: "D1",
        startedAt: "2026-12-01T10:00:00.000Z",
        finishedAt: "2026-12-01T11:00:00.000Z",
      });
      await writer.createEntry(tx, e1, {
        workoutId: w1,
        exerciseId: EX_BENCH,
        position: 0,
      });
      await writer.createSet(tx, s1, {
        workoutId: w1,
        entryId: e1,
        position: 0,
        weightG: 100_000,
        reps: 5,
        completedAt: "2026-12-01T10:10:00.000Z",
      });

      await writer.createWorkout(tx, w2, {
        title: "D2",
        startedAt: "2026-12-03T10:00:00.000Z",
        finishedAt: "2026-12-03T11:00:00.000Z",
      });
      await writer.createEntry(tx, e2, {
        workoutId: w2,
        exerciseId: EX_BENCH,
        position: 0,
      });
      await writer.createSet(tx, s2, {
        workoutId: w2,
        entryId: e2,
        position: 0,
        weightG: 120_000,
        reps: 5,
        completedAt: "2026-12-03T10:10:00.000Z",
        prKinds: ["weight", "oneRm", "volume"],
      });

      await writer.createWorkout(tx, w3, {
        title: "D3",
        startedAt: "2026-12-05T10:00:00.000Z",
        finishedAt: "2026-12-05T11:00:00.000Z",
      });
      await writer.createEntry(tx, e3, {
        workoutId: w3,
        exerciseId: EX_BENCH,
        position: 0,
      });
      await writer.createSet(tx, s3, {
        workoutId: w3,
        entryId: e3,
        position: 0,
        weightG: 110_000,
        reps: 5,
        completedAt: "2026-12-05T10:10:00.000Z",
        prKinds: [],
      });
    });

    const res = await store.transaction((tx) =>
      deleteSet(tx, writer, driver, { ownerId: SAM, setId: s2 }),
    );
    expect(res).toEqual({
      deleted: true,
      recomputedPrs: true,
      patchedPrSetCount: 1,
    });
    expect(inspect.listSets(w3)[0]?.prKinds).toEqual([
      "weight",
      "oneRm",
      "volume",
    ]);
  });

  it("setSetType switches between warmup and working sets and maintains PR correctness", async () => {
    const { driver, store, writer, inspect } = await openSqliteHarness();
    const w1 = nextId();
    const w2 = nextId();
    const e1 = nextId();
    const e2 = nextId();
    const s1 = nextId();
    const s2 = nextId();
    const s3 = nextId();

    await store.transaction(async (tx) => {
      await writer.createWorkout(tx, w1, {
        title: "Day 1",
        startedAt: "2026-12-01T10:00:00.000Z",
        finishedAt: "2026-12-01T11:00:00.000Z",
      });
      await writer.createEntry(tx, e1, {
        workoutId: w1,
        exerciseId: EX_BENCH,
        position: 0,
      });
      await writer.createSet(tx, s1, {
        workoutId: w1,
        entryId: e1,
        position: 0,
        weightG: 80_000,
        reps: 5,
        completedAt: "2026-12-01T10:05:00.000Z",
      });
      await writer.createSet(tx, s2, {
        workoutId: w1,
        entryId: e1,
        position: 1,
        weightG: 120_000,
        reps: 5,
        completedAt: "2026-12-01T10:10:00.000Z",
        prKinds: ["weight", "oneRm", "volume"],
      });

      await writer.createWorkout(tx, w2, {
        title: "Day 2",
        startedAt: "2026-12-05T10:00:00.000Z",
        finishedAt: "2026-12-05T11:00:00.000Z",
      });
      await writer.createEntry(tx, e2, {
        workoutId: w2,
        exerciseId: EX_BENCH,
        position: 0,
      });
      await writer.createSet(tx, s3, {
        workoutId: w2,
        entryId: e2,
        position: 0,
        weightG: 100_000,
        reps: 5,
        completedAt: "2026-12-05T10:10:00.000Z",
        prKinds: [],
      });
    });

    // Switch s2 (120kg) to warmup -> its PRs clear, and s3 (100kg) beats s1 (80kg)!
    const toWarmup = await store.transaction((tx) =>
      setSetType(tx, writer, driver, {
        ownerId: SAM,
        setId: s2,
        type: "warmup",
      }),
    );
    expect(toWarmup).toEqual({ updated: true, prKinds: [] });
    expect(inspect.listSets(w1).find((s) => s.id === s2)).toMatchObject({
      type: "warmup",
      prKinds: [],
    });
    expect(inspect.listSets(w2)[0]?.prKinds).toEqual([
      "weight",
      "oneRm",
      "volume",
    ]);

    // Switch s2 back to failure -> s2 earns PRs again, and s3's PRs clear!
    const toFailure = await store.transaction((tx) =>
      setSetType(tx, writer, driver, {
        ownerId: SAM,
        setId: s2,
        type: "failure",
      }),
    );
    expect(toFailure).toEqual({
      updated: true,
      prKinds: ["weight", "oneRm", "volume"],
    });
    expect(inspect.listSets(w1).find((s) => s.id === s2)).toMatchObject({
      type: "failure",
      prKinds: ["weight", "oneRm", "volume"],
    });
    expect(inspect.listSets(w2)[0]?.prKinds).toEqual([]);

    // No-op emits nothing
    const beforeOps = inspect.getOutbox().length;
    const noop = await store.transaction((tx) =>
      setSetType(tx, writer, driver, {
        ownerId: SAM,
        setId: s2,
        type: "failure",
      }),
    );
    expect(noop).toEqual({
      updated: false,
      prKinds: ["weight", "oneRm", "volume"],
    });
    expect(inspect.getOutbox()).toHaveLength(beforeOps);

    // Working-to-working switch ("failure" -> "drop") short-circuits to a single { type } patch
    const toDrop = await store.transaction((tx) =>
      setSetType(tx, writer, driver, {
        ownerId: SAM,
        setId: s2,
        type: "drop",
      }),
    );
    expect(toDrop).toEqual({
      updated: true,
      prKinds: ["weight", "oneRm", "volume"],
    });
    expect(inspect.getOutbox()).toHaveLength(beforeOps + 1);
    expect(inspect.getOutbox().at(-1)?.fields).toEqual({ type: "drop" });

    // Warmup with stale prKinds patches ONLY { prKinds: [] }, not redundant type
    const staleWarmupId = nextId();
    await store.transaction(async (tx) => {
      await writer.createSet(tx, staleWarmupId, {
        workoutId: w1,
        entryId: e1,
        position: 2,
        type: "warmup",
        weightG: 60_000,
        reps: 5,
        completedAt: "2026-12-01T10:02:00.000Z",
        prKinds: ["weight"],
      });
    });
    const opsBeforeStale = inspect.getOutbox().length;
    const cleaned = await store.transaction((tx) =>
      setSetType(tx, writer, driver, {
        ownerId: SAM,
        setId: staleWarmupId,
        type: "warmup",
      }),
    );
    expect(cleaned).toEqual({ updated: true, prKinds: [] });
    expect(inspect.getOutbox()).toHaveLength(opsBeforeStale + 1);
    expect(inspect.getOutbox().at(-1)?.fields).toEqual({ prKinds: [] });

    // Invalid type throws RangeError
    await expect(
      store.transaction((tx) =>
        setSetType(tx, writer, driver, {
          ownerId: SAM,
          setId: s2,
          type: "bogus" as never,
        }),
      ),
    ).rejects.toThrow(RangeError);
  });

  it("completeSetReturningPrs returns earnedPrKinds immediately and works with MemorySyncStore fallback", async () => {
    const memStore = new MemorySyncStore();
    const writer = createLocalWriter({
      ownerId: SAM,
      generateId: nextId,
      now: () => 1_700_000_000_000,
    });
    const w1 = nextId();
    const w2 = nextId();
    const e1 = nextId();
    const e2 = nextId();
    const sBaseline = nextId();
    const sWarmup = nextId();
    const sPr = nextId();

    await memStore.transaction(async (tx) => {
      await writer.createWorkout(tx, w1, {
        title: "Day 1",
        startedAt: "2026-12-01T10:00:00.000Z",
        finishedAt: "2026-12-01T11:00:00.000Z",
      });
      await writer.createEntry(tx, e1, {
        workoutId: w1,
        exerciseId: EX_BENCH,
        position: 0,
      });
      await writer.createSet(tx, sBaseline, {
        workoutId: w1,
        entryId: e1,
        position: 0,
        weightG: 100_000,
        reps: 5,
      });

      await writer.createWorkout(tx, w2, {
        title: "Day 2",
        startedAt: "2026-12-05T10:00:00.000Z",
      });
      await writer.createEntry(tx, e2, {
        workoutId: w2,
        exerciseId: EX_BENCH,
        position: 0,
      });
      await writer.createSet(tx, sWarmup, {
        workoutId: w2,
        entryId: e2,
        position: 0,
        type: "warmup",
        weightG: 150_000,
        reps: 10,
      });
      await writer.createSet(tx, sPr, {
        workoutId: w2,
        entryId: e2,
        position: 1,
        weightG: null,
        reps: null,
      });
    });

    // Baseline completion -> no PR
    const baseRes = await memStore.transaction((tx) =>
      completeSetReturningPrs(tx, writer, undefined, {
        ownerId: SAM,
        setId: sBaseline,
        completedAt: "2026-12-01T10:15:00.000Z",
      }),
    );
    expect(baseRes).toEqual({ completed: true, earnedPrKinds: [] });

    // Warmup completion -> never earns PR
    const warmupRes = await memStore.transaction((tx) =>
      completeSetReturningPrs(tx, writer, undefined, {
        ownerId: SAM,
        setId: sWarmup,
        completedAt: "2026-12-05T10:05:00.000Z",
      }),
    );
    expect(warmupRes).toEqual({ completed: true, earnedPrKinds: [] });

    // Working set filled from hints beats prior bests -> returns earnedPrKinds immediately!
    const prRes = await memStore.transaction((tx) =>
      completeSetReturningPrs(tx, writer, undefined, {
        ownerId: SAM,
        setId: sPr,
        completedAt: "2026-12-05T10:15:00.000Z",
        weightG: 110_000,
        reps: 6,
      }),
    );
    expect(prRes).toEqual({
      completed: true,
      earnedPrKinds: ["weight", "oneRm", "volume", "reps"],
    });
    const saved = memStore.listSets(w2).find((s) => s.id === sPr);
    expect(saved).toMatchObject({
      weightG: 110_000,
      reps: 6,
      completedAt: "2026-12-05T10:15:00.000Z",
      prKinds: ["weight", "oneRm", "volume", "reps"],
    });

    // Double-tap on already-completed set preserves original completedAt and emits 0 outbox ops
    const outboxBeforeDoubleTap = memStore.getOutbox().length;
    const doubleTap = await memStore.transaction((tx) =>
      completeSetReturningPrs(tx, writer, undefined, {
        ownerId: SAM,
        setId: sPr,
        completedAt: "2026-12-05T10:99:00.000Z",
      }),
    );
    expect(doubleTap).toEqual({
      completed: true,
      earnedPrKinds: ["weight", "oneRm", "volume", "reps"],
    });
    expect(memStore.getOutbox()).toHaveLength(outboxBeforeDoubleTap);
    expect(memStore.listSets(w2).find((s) => s.id === sPr)?.completedAt).toBe(
      "2026-12-05T10:15:00.000Z",
    );

    // Completing an empty set with lookupPreviousPerformance fills missing values while letting explicit overrides win
    const sHinted = nextId();
    await memStore.transaction(async (tx) => {
      await writer.createSet(tx, sHinted, {
        workoutId: w2,
        entryId: e2,
        position: 2,
        weightG: null,
        reps: null,
      });
    });
    const hintedRes = await memStore.transaction((tx) =>
      completeSetReturningPrs(tx, writer, undefined, {
        ownerId: SAM,
        setId: sHinted,
        completedAt: "2026-12-05T10:20:00.000Z",
        reps: 8, // explicit override wins over lookup's 5
        lookupPreviousPerformance: async (_tx, _wid, queries) =>
          new Map(
            queries.map((q) => [
              q.setId,
              {
                ...EVEN_SET,
                completedAt: null,
                weightG: 120_000,
                reps: 5,
                durationS: null,
              },
            ]),
          ),
      }),
    );
    expect(hintedRes).toEqual({
      completed: true,
      earnedPrKinds: ["weight", "oneRm", "volume", "reps"],
    });
    expect(memStore.listSets(w2).find((s) => s.id === sHinted)).toMatchObject({
      weightG: 120_000,
      reps: 8,
    });

    // A timed exercise's set takes only the time.
    const [plank, ePlank, sPlank] = [nextId(), nextId(), nextId()];
    await memStore.transaction(async (tx) => {
      await writer.createCustomExercise(tx, plank, {
        name: "Wall sit",
        kind: "duration",
      });
      await writer.createEntry(tx, ePlank, {
        workoutId: w2,
        exerciseId: plank,
        position: 9,
      });
      await writer.createSet(tx, sPlank, {
        workoutId: w2,
        entryId: ePlank,
        position: 0,
      });
    });
    await memStore.transaction((tx) =>
      completeSetReturningPrs(tx, writer, undefined, {
        ownerId: SAM,
        setId: sPlank,
        completedAt: "2026-12-05T10:25:00.000Z",
        lookupPreviousPerformance: async (_tx, _wid, queries) =>
          new Map(
            queries.map((q) => [
              q.setId,
              {
                ...EVEN_SET,
                completedAt: null,
                weightG: 5_000,
                reps: 3,
                durationS: 65,
              },
            ]),
          ),
      }),
    );
    expect(memStore.listSets(w2).find((s) => s.id === sPlank)).toMatchObject({
      weightG: null,
      reps: null,
      durationS: 65,
      completedAt: "2026-12-05T10:25:00.000Z",
    });
  });

  it("completeSetReturningPrs on a historical workout clears beaten PRs in later workouts and enforces ownership across all write ops", async () => {
    const { driver, store, writer, inspect } = await openSqliteHarness();
    const w1 = nextId();
    const w2 = nextId();
    const e1 = nextId();
    const e2 = nextId();
    const s1 = nextId();
    const s2 = nextId();

    await store.transaction(async (tx) => {
      await writer.createWorkout(tx, w1, {
        title: "Past",
        startedAt: "2026-12-01T10:00:00.000Z",
        finishedAt: "2026-12-01T11:00:00.000Z",
      });
      await writer.createEntry(tx, e1, {
        workoutId: w1,
        exerciseId: EX_BENCH,
        position: 0,
      });
      await writer.createSet(tx, s1, {
        workoutId: w1,
        entryId: e1,
        position: 0,
        weightG: 130_000,
        reps: 5,
        completedAt: null,
      });

      await writer.createWorkout(tx, w2, {
        title: "Later",
        startedAt: "2026-12-05T10:00:00.000Z",
        finishedAt: "2026-12-05T11:00:00.000Z",
      });
      await writer.createEntry(tx, e2, {
        workoutId: w2,
        exerciseId: EX_BENCH,
        position: 0,
      });
      await writer.createSet(tx, s2, {
        workoutId: w2,
        entryId: e2,
        position: 0,
        weightG: 110_000,
        reps: 5,
        completedAt: "2026-12-05T10:15:00.000Z",
        prKinds: ["weight"],
      });
    });

    // Completing heavy s1 (130kg) in w1 clears stale PR on w2's s2 (110kg)
    await store.transaction((tx) =>
      completeSetReturningPrs(tx, writer, driver, {
        ownerId: SAM,
        setId: s1,
        completedAt: "2026-12-01T10:15:00.000Z",
      }),
    );
    expect(inspect.listSets(w2)[0]?.prKinds).toEqual([]);

    // Foreign-owner guards on every mutation op
    await expect(
      store.transaction((tx) =>
        discardWorkout(tx, writer, driver, { ownerId: RIA, workoutId: w1 }),
      ),
    ).rejects.toThrow("another user");
    await expect(
      store.transaction((tx) =>
        removeExerciseEntry(tx, writer, driver, { ownerId: RIA, entryId: e1 }),
      ),
    ).rejects.toThrow("another user");
    await expect(
      store.transaction((tx) =>
        updateExerciseEntryMeta(tx, writer, {
          ownerId: RIA,
          entryId: e1,
          notes: "nope",
        }),
      ),
    ).rejects.toThrow("another user");
    await expect(
      store.transaction((tx) =>
        deleteSet(tx, writer, driver, { ownerId: RIA, setId: s1 }),
      ),
    ).rejects.toThrow("another user");
    await expect(
      store.transaction((tx) =>
        setSetType(tx, writer, driver, {
          ownerId: RIA,
          setId: s1,
          type: "warmup",
        }),
      ),
    ).rejects.toThrow("another user");
    await expect(
      store.transaction((tx) =>
        completeSetReturningPrs(tx, writer, driver, {
          ownerId: RIA,
          setId: s1,
          completedAt: "2026-12-01T10:20:00.000Z",
        }),
      ),
    ).rejects.toThrow("another user");
  });
});
