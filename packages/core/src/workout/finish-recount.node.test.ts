import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import {
  createLocalWriter,
  createNodeSqliteDriver,
  createPrLoaders,
  finishWorkout,
  patchSetAndRecomputeExercisePrs,
  recomputeExercisePrs,
  recomputeExercisePrsAfterDeletion,
  recomputeExercisePrsFromWorkout,
  type SqlDatabase,
  SqliteSyncStore,
  type StoredWorkoutSet,
  type Uuid,
} from "../index.ts";

const SAM: Uuid = "0193c8a1-0000-7000-8000-000000000001";
const RIA: Uuid = "0193c8a1-0000-7000-8000-000000000002";
const BENCH: Uuid = "0193c8a1-0000-7000-8000-0000000000b1";
const CURL: Uuid = "0193c8a1-0000-7000-8000-0000000000b2";
const ASSISTED_DIP: Uuid = "0193c8a1-0000-7000-8000-0000000000b3";

function makeIdGen() {
  let n = 0;
  return (): Uuid => `0193c8a1-0000-7000-8000-${String(++n).padStart(12, "0")}`;
}

function countingDriver(driver: SqlDatabase): {
  db: SqlDatabase;
  count: () => number;
  reset: () => void;
} {
  let calls = 0;
  return {
    db: {
      exec: (sql) => {
        calls += 1;
        return driver.exec(sql);
      },
      run: (sql, params) => {
        calls += 1;
        return driver.run(sql, params);
      },
      get: (sql, params) => {
        calls += 1;
        return driver.get(sql, params);
      },
      all: (sql, params) => {
        calls += 1;
        return driver.all(sql, params);
      },
    },
    count: () => calls,
    reset: () => {
      calls = 0;
    },
  };
}

async function snapshotSetsAndOutbox(
  store: SqliteSyncStore,
  ownerId: Uuid,
): Promise<{
  sets: Array<{ id: Uuid; type: string; prKinds: string[] }>;
  outbox: Array<{
    entity: string;
    rowId: Uuid;
    kind: string;
    fields: Record<string, unknown> | null;
  }>;
}> {
  return store.transaction(async (tx) => {
    const workouts = await tx.listWorkouts(ownerId);
    const sets: Array<{ id: Uuid; type: string; prKinds: string[] }> = [];
    for (const w of workouts) {
      for (const s of await tx.listSetsByWorkout(w.id)) {
        sets.push({ id: s.id, type: s.type, prKinds: [...s.prKinds] });
      }
    }
    sets.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const outbox = (await tx.listOutbox()).map((op) => ({
      entity: op.entity,
      rowId: op.rowId,
      kind: op.kind,
      fields: op.fields,
    }));
    return { sets, outbox };
  });
}

describe("finishWorkout with db vs db=null", () => {
  async function seedFinishScenario(priorCount: number) {
    const raw = new DatabaseSync(":memory:");
    const baseDriver = createNodeSqliteDriver(raw);
    const counted = countingDriver(baseDriver);
    const store = await SqliteSyncStore.open(counted.db);
    const gen = makeIdGen();
    const writer = createLocalWriter({ ownerId: SAM, generateId: gen });

    const baseMs = Date.parse("2026-01-01T09:00:00.000Z");
    let activeWorkoutId: Uuid = "";

    await store.transaction(async (tx) => {
      for (let i = 0; i < priorCount; i++) {
        const wId = gen();
        const eCurl = gen();
        const eBench = gen();
        const iso = new Date(baseMs + i * 86_400_000).toISOString();
        await writer.createWorkout(tx, wId, {
          title: `Prior ${i}`,
          startedAt: iso,
          finishedAt: iso,
        });
        await writer.createEntry(tx, eCurl, {
          workoutId: wId,
          exerciseId: CURL,
          position: 0,
        });
        await writer.createSet(tx, gen(), {
          workoutId: wId,
          entryId: eCurl,
          position: 0,
          weightG: 15_000,
          reps: 10,
          completedAt: iso,
        });
        await writer.createEntry(tx, eBench, {
          workoutId: wId,
          exerciseId: BENCH,
          position: 1,
        });
        await writer.createSet(tx, gen(), {
          workoutId: wId,
          entryId: eBench,
          position: 0,
          weightG: 80_000,
          reps: 8,
          completedAt: iso,
        });
      }

      // Active workout with:
      // 1) An entry with a logged even set + an open split set (triggers recountAfterUnsplit)
      // 2) An entry with an unlogged warmup head + a logged drop set (promoted to warmup,
      //    triggers patchSetAndRecomputeExercisePrs)
      // 3) An entry with an unlogged normal head + a logged drop set (promoted to normal)
      const nowIso = new Date(
        baseMs + (priorCount + 1) * 86_400_000,
      ).toISOString();
      activeWorkoutId = gen();
      await writer.createWorkout(tx, activeWorkoutId, {
        title: "Today",
        startedAt: nowIso,
        finishedAt: null,
      });

      const eSplit = gen();
      await writer.createEntry(tx, eSplit, {
        workoutId: activeWorkoutId,
        exerciseId: CURL,
        position: 0,
        sides: 2,
      });
      await writer.createSet(tx, gen(), {
        workoutId: activeWorkoutId,
        entryId: eSplit,
        position: 0,
        weightG: 16_000,
        reps: 10,
        completedAt: nowIso,
        prKinds: ["weight", "oneRm"],
      });
      await writer.createSet(tx, gen(), {
        workoutId: activeWorkoutId,
        entryId: eSplit,
        position: 1,
        weightG: 16_000,
        reps: 10,
        side: "left",
        otherWeightG: 16_000,
        otherReps: 10,
        completedAt: null,
        otherCompletedAt: null,
      });

      const eDropWarmup = gen();
      await writer.createEntry(tx, eDropWarmup, {
        workoutId: activeWorkoutId,
        exerciseId: BENCH,
        position: 1,
      });
      await writer.createSet(tx, gen(), {
        workoutId: activeWorkoutId,
        entryId: eDropWarmup,
        position: 0,
        type: "warmup",
        weightG: 40_000,
        reps: 10,
        completedAt: null,
      });
      await writer.createSet(tx, gen(), {
        workoutId: activeWorkoutId,
        entryId: eDropWarmup,
        position: 1,
        type: "drop",
        weightG: 95_000,
        reps: 10,
        completedAt: nowIso,
        prKinds: ["weight", "oneRm", "volume", "reps"],
      });

      const eDropNormal = gen();
      await writer.createEntry(tx, eDropNormal, {
        workoutId: activeWorkoutId,
        exerciseId: BENCH,
        position: 2,
      });
      await writer.createSet(tx, gen(), {
        workoutId: activeWorkoutId,
        entryId: eDropNormal,
        position: 0,
        type: "normal",
        weightG: 90_000,
        reps: 8,
        completedAt: null,
      });
      await writer.createSet(tx, gen(), {
        workoutId: activeWorkoutId,
        entryId: eDropNormal,
        position: 1,
        type: "drop",
        weightG: 85_000,
        reps: 8,
        completedAt: nowIso,
        prKinds: ["weight"],
      });
    });

    const finishedAt = new Date(
      baseMs + (priorCount + 1) * 86_400_000 + 3_600_000,
    ).toISOString();
    return { raw, counted, store, writer, activeWorkoutId, finishedAt };
  }

  it("matches db=null exactly and avoids full-account SQL scans", async () => {
    const small = await seedFinishScenario(10);
    const fast = await seedFinishScenario(80);
    const slow = await seedFinishScenario(80);

    try {
      small.counted.reset();
      const smallOk = await small.store.transaction((tx) =>
        finishWorkout(
          tx,
          small.writer,
          small.activeWorkoutId,
          small.finishedAt,
          small.counted.db,
        ),
      );
      const smallSqlCalls = small.counted.count();

      fast.counted.reset();
      const fastOk = await fast.store.transaction((tx) =>
        finishWorkout(
          tx,
          fast.writer,
          fast.activeWorkoutId,
          fast.finishedAt,
          fast.counted.db,
        ),
      );
      const fastSqlCalls = fast.counted.count();

      slow.counted.reset();
      const slowOk = await slow.store.transaction((tx) =>
        finishWorkout(
          tx,
          slow.writer,
          slow.activeWorkoutId,
          slow.finishedAt,
          null,
        ),
      );
      const slowSqlCalls = slow.counted.count();

      expect(smallOk).toBe(true);
      expect(fastOk).toBe(true);
      expect(slowOk).toBe(true);

      // With db, SQL call count is constant regardless of history length (10 vs 80 prior workouts).
      // Without db, finishWorkout walks every prior workout (>250 SQL calls for 80 workouts).
      expect(fastSqlCalls).toBe(smallSqlCalls);
      expect(slowSqlCalls).toBeGreaterThan(250);
      expect(fastSqlCalls).toBeLessThan(slowSqlCalls / 4);

      const fastSnap = await snapshotSetsAndOutbox(fast.store, SAM);
      const slowSnap = await snapshotSetsAndOutbox(slow.store, SAM);
      expect(fastSnap).toEqual(slowSnap);
    } finally {
      small.raw.close();
      fast.raw.close();
      slow.raw.close();
    }
  });
});

describe("batched readExerciseWorkoutSetsFrom parity vs db=null", () => {
  interface SeedResult {
    raw: DatabaseSync;
    counted: ReturnType<typeof countingDriver>;
    store: SqliteSyncStore;
    writer: ReturnType<typeof createLocalWriter>;
    bench: {
      editWorkoutId: Uuid;
      editSetId: Uuid;
      deleteWorkoutId: Uuid;
      deleteWorkoutStartedAt: string;
    };
    assisted: {
      editSetId: Uuid;
    };
  }

  async function seedRichHistory(): Promise<SeedResult> {
    const raw = new DatabaseSync(":memory:");
    const baseDriver = createNodeSqliteDriver(raw);
    const counted = countingDriver(baseDriver);
    const store = await SqliteSyncStore.open(counted.db);
    const gen = makeIdGen();
    const sam = createLocalWriter({ ownerId: SAM, generateId: gen });
    const ria = createLocalWriter({ ownerId: RIA, generateId: gen });

    const baseMs = Date.parse("2026-01-01T09:00:00.000Z");
    const day = (n: number) => new Date(baseMs + n * 86_400_000).toISOString();

    let editWorkoutId: Uuid = "";
    let editSetId: Uuid = "";
    let deleteWorkoutId: Uuid = "";
    const deleteWorkoutStartedAt = day(2);
    let assistedEditSetId: Uuid = "";

    await store.transaction(async (tx) => {
      // Custom assisted exercise so assisted rules + helpedReps are exercised.
      await sam.createCustomExercise(tx, ASSISTED_DIP, {
        name: "Assisted Dip Custom",
        kind: "assistedBodyweight",
        equipment: "machine",
        primaryMuscles: ["triceps"],
        secondaryMuscles: [],
        sides: 1,
      });

      // Friend's huge bench and assisted dips (must be completely isolated).
      const riaW = gen();
      const riaE1 = gen();
      const riaE2 = gen();
      await ria.createWorkout(tx, riaW, {
        title: "Ria Heavy",
        startedAt: day(0),
        finishedAt: day(0),
      });
      await ria.createEntry(tx, riaE1, {
        workoutId: riaW,
        exerciseId: BENCH,
        position: 0,
      });
      await ria.createSet(tx, gen(), {
        workoutId: riaW,
        entryId: riaE1,
        position: 0,
        weightG: 500_000,
        reps: 20,
        completedAt: day(0),
      });
      await ria.createEntry(tx, riaE2, {
        workoutId: riaW,
        exerciseId: ASSISTED_DIP,
        position: 1,
      });
      await ria.createSet(tx, gen(), {
        workoutId: riaW,
        entryId: riaE2,
        position: 0,
        weightG: 100_000,
        reps: 30,
        completedAt: day(0),
      });

      // Day 1: Baseline workout.
      const w1 = gen();
      const e1 = gen();
      await sam.createWorkout(tx, w1, {
        title: "W1",
        startedAt: day(1),
        finishedAt: day(1),
      });
      await sam.createEntry(tx, e1, {
        workoutId: w1,
        exerciseId: BENCH,
        position: 0,
      });
      await sam.createSet(tx, gen(), {
        workoutId: w1,
        entryId: e1,
        position: 0,
        weightG: 60_000,
        reps: 8,
        completedAt: day(1),
      });

      // Day 2: Target workout for edit / deletion + same-startedAt sibling!
      deleteWorkoutId = gen();
      editWorkoutId = deleteWorkoutId;
      const e2 = gen();
      await sam.createWorkout(tx, deleteWorkoutId, {
        title: "W2A",
        startedAt: deleteWorkoutStartedAt,
        finishedAt: deleteWorkoutStartedAt,
      });
      await sam.createEntry(tx, e2, {
        workoutId: deleteWorkoutId,
        exerciseId: BENCH,
        position: 0,
      });
      editSetId = gen();
      await sam.createSet(tx, editSetId, {
        workoutId: deleteWorkoutId,
        entryId: e2,
        position: 0,
        weightG: 80_000,
        reps: 8,
        completedAt: deleteWorkoutStartedAt,
        prKinds: ["weight", "oneRm", "volume"],
      });

      // Same-startedAt sibling with different ISO format (no .000).
      const w2Sib = gen();
      const e2Sib = gen();
      await sam.createWorkout(tx, w2Sib, {
        title: "W2B Sibling",
        startedAt: deleteWorkoutStartedAt.replace(".000Z", "Z"),
        finishedAt: deleteWorkoutStartedAt,
      });
      await sam.createEntry(tx, e2Sib, {
        workoutId: w2Sib,
        exerciseId: BENCH,
        position: 0,
      });
      await sam.createSet(tx, gen(), {
        workoutId: w2Sib,
        entryId: e2Sib,
        position: 0,
        weightG: 75_000,
        reps: 10,
        completedAt: deleteWorkoutStartedAt,
        prKinds: ["weight", "oneRm", "volume", "reps"],
      });

      // Day 3: Multiple entries of BENCH in one workout, different sides,
      // ineligible warmup with stale prKinds, and an unlogged split set!
      const w3 = gen();
      const e3a = gen();
      const e3b = gen();
      await sam.createWorkout(tx, w3, {
        title: "W3 Multi-entry + Unlogged Split + Stale Warmup",
        startedAt: day(3),
        finishedAt: day(3),
      });
      await sam.createEntry(tx, e3a, {
        workoutId: w3,
        exerciseId: BENCH,
        position: 0,
        sides: 1,
      });
      await sam.createSet(tx, gen(), {
        workoutId: w3,
        entryId: e3a,
        position: 0,
        type: "warmup",
        weightG: 120_000,
        reps: 10,
        completedAt: day(3),
        prKinds: ["weight"],
      });
      await sam.createSet(tx, gen(), {
        workoutId: w3,
        entryId: e3a,
        position: 1,
        weightG: 70_000,
        reps: 10,
        completedAt: day(3),
        prKinds: ["volume"],
      });
      await sam.createEntry(tx, e3b, {
        workoutId: w3,
        exerciseId: BENCH,
        position: 1,
        sides: 2,
      });
      await sam.createSet(tx, gen(), {
        workoutId: w3,
        entryId: e3b,
        position: 0,
        weightG: 65_000,
        reps: 10,
        completedAt: day(3),
        prKinds: [],
      });
      // Unlogged split set affects splitWorkout!
      await sam.createSet(tx, gen(), {
        workoutId: w3,
        entryId: e3b,
        position: 1,
        weightG: 65_000,
        reps: 10,
        side: "left",
        otherWeightG: 65_000,
        otherReps: 10,
        completedAt: null,
        otherCompletedAt: null,
        prKinds: ["reps"],
      });

      // Day 4: Two same-startedAt later workouts (must stay isolated from each other).
      for (let sib = 0; sib < 2; sib++) {
        const w4 = gen();
        const e4 = gen();
        await sam.createWorkout(tx, w4, {
          title: `W4-${sib}`,
          startedAt: day(4),
          finishedAt: day(4),
        });
        await sam.createEntry(tx, e4, {
          workoutId: w4,
          exerciseId: BENCH,
          position: 0,
        });
        await sam.createSet(tx, gen(), {
          workoutId: w4,
          entryId: e4,
          position: 0,
          weightG: 85_000,
          reps: 8,
          side: sib === 0 ? "left" : null,
          otherWeightG: sib === 0 ? 82_500 : null,
          otherReps: sib === 0 ? 9 : null,
          completedAt: day(4),
          otherCompletedAt: sib === 0 ? day(4) : null,
          prKinds: [],
        });
      }

      // Day 5: Entry with zero sets (must be harmless).
      const wEmpty = gen();
      await sam.createWorkout(tx, wEmpty, {
        title: "W5 Empty Entry",
        startedAt: day(5),
        finishedAt: day(5),
      });
      await sam.createEntry(tx, gen(), {
        workoutId: wEmpty,
        exerciseId: BENCH,
        position: 0,
      });

      // Days 6..45: 40 more later workouts so SQL call savings are obvious.
      for (let d = 6; d <= 45; d++) {
        const wd = gen();
        const ed = gen();
        await sam.createWorkout(tx, wd, {
          title: `W${d}`,
          startedAt: day(d),
          finishedAt: day(d),
        });
        await sam.createEntry(tx, ed, {
          workoutId: wd,
          exerciseId: BENCH,
          position: 0,
        });
        await sam.createSet(tx, gen(), {
          workoutId: wd,
          entryId: ed,
          position: 0,
          weightG: 80_000 + d * 500,
          reps: 8,
          completedAt: day(d),
          prKinds: [],
        });
      }

      // Unparseable timestamps (truly NaN in Date.parse; sort after all valid timestamps).
      for (const badTs of ["not-a-timestamp-b", "not-a-timestamp-c"]) {
        expect(Number.isNaN(Date.parse(badTs))).toBe(true);
        const wb = gen();
        const eb = gen();
        await sam.createWorkout(tx, wb, {
          title: `Bad ${badTs}`,
          startedAt: badTs,
          finishedAt: badTs,
        });
        await sam.createEntry(tx, eb, {
          workoutId: wb,
          exerciseId: BENCH,
          position: 0,
        });
        await sam.createSet(tx, gen(), {
          workoutId: wb,
          entryId: eb,
          position: 0,
          weightG: 150_000,
          reps: 10,
          completedAt: day(50),
          prKinds: [],
        });
      }

      // Assisted exercise workouts across 5 days (helped reps + bodyweight + added).
      const assistedWeights = [-30_000, -20_000, -20_000, 0, 10_000];
      for (let i = 0; i < assistedWeights.length; i++) {
        const wa = gen();
        const ea = gen();
        await sam.createWorkout(tx, wa, {
          title: `Assisted ${i}`,
          startedAt: day(10 + i),
          finishedAt: day(10 + i),
        });
        await sam.createEntry(tx, ea, {
          workoutId: wa,
          exerciseId: ASSISTED_DIP,
          position: 0,
        });
        const sId = gen();
        if (i === 1) assistedEditSetId = sId;
        await sam.createSet(tx, sId, {
          workoutId: wa,
          entryId: ea,
          position: 0,
          weightG: assistedWeights[i] as number,
          reps: 8 + i * 2,
          completedAt: day(10 + i),
          prKinds: [],
        });
      }
    });

    return {
      raw,
      counted,
      store,
      writer: sam,
      bench: {
        editWorkoutId,
        editSetId,
        deleteWorkoutId,
        deleteWorkoutStartedAt,
      },
      assisted: { editSetId: assistedEditSetId },
    };
  }

  it("patchSetAndRecomputeExercisePrs matches db=null exactly and avoids N+1 reads", async () => {
    const fast = await seedRichHistory();
    const slow = await seedRichHistory();

    try {
      fast.counted.reset();
      const fastKinds = await fast.store.transaction(async (tx) => {
        const set = (await tx.getSet(fast.bench.editSetId)) as StoredWorkoutSet;
        return patchSetAndRecomputeExercisePrs(tx, fast.writer, set, {
          patch: { weightG: 95_000 },
          alwaysIncludePrKinds: false,
          ...createPrLoaders(fast.counted.db),
        });
      });
      const fastSql = fast.counted.count();

      slow.counted.reset();
      const slowKinds = await slow.store.transaction(async (tx) => {
        const set = (await tx.getSet(slow.bench.editSetId)) as StoredWorkoutSet;
        return patchSetAndRecomputeExercisePrs(tx, slow.writer, set, {
          patch: { weightG: 95_000 },
          alwaysIncludePrKinds: false,
        });
      });
      const slowSql = slow.counted.count();

      expect(fastKinds).toEqual(slowKinds);
      expect(await snapshotSetsAndOutbox(fast.store, SAM)).toEqual(
        await snapshotSetsAndOutbox(slow.store, SAM),
      );
      // 45+ later workouts: slow path does 2+ reads per workout; fast path reads them in 1 SQL query.
      expect(slowSql - fastSql).toBeGreaterThan(80);
    } finally {
      fast.raw.close();
      slow.raw.close();
    }
  });

  it("recomputeExercisePrsFromWorkout matches db=null exactly (including assisted exercises)", async () => {
    const fast = await seedRichHistory();
    const slow = await seedRichHistory();

    try {
      const fastBench = await fast.store.transaction((tx) =>
        recomputeExercisePrsFromWorkout(tx, fast.writer, {
          ownerId: SAM,
          workoutId: fast.bench.editWorkoutId,
          exerciseId: BENCH,
          ...createPrLoaders(fast.counted.db),
        }),
      );
      const slowBench = await slow.store.transaction((tx) =>
        recomputeExercisePrsFromWorkout(tx, slow.writer, {
          ownerId: SAM,
          workoutId: slow.bench.editWorkoutId,
          exerciseId: BENCH,
        }),
      );
      expect(fastBench).toBe(slowBench);

      const fastAssisted = await fast.store.transaction(async (tx) => {
        const set = (await tx.getSet(
          fast.assisted.editSetId,
        )) as StoredWorkoutSet;
        return patchSetAndRecomputeExercisePrs(tx, fast.writer, set, {
          patch: { weightG: -15_000, reps: 15 },
          ...createPrLoaders(fast.counted.db),
        });
      });
      const slowAssisted = await slow.store.transaction(async (tx) => {
        const set = (await tx.getSet(
          slow.assisted.editSetId,
        )) as StoredWorkoutSet;
        return patchSetAndRecomputeExercisePrs(tx, slow.writer, set, {
          patch: { weightG: -15_000, reps: 15 },
        });
      });
      expect(fastAssisted).toEqual(slowAssisted);

      expect(await snapshotSetsAndOutbox(fast.store, SAM)).toEqual(
        await snapshotSetsAndOutbox(slow.store, SAM),
      );
    } finally {
      fast.raw.close();
      slow.raw.close();
    }
  });

  it("recomputeExercisePrsAfterDeletion matches db=null exactly", async () => {
    const fast = await seedRichHistory();
    const slow = await seedRichHistory();

    try {
      const fastCount = await fast.store.transaction(async (tx) => {
        await fast.writer.deleteRow(tx, "workout", fast.bench.deleteWorkoutId);
        return recomputeExercisePrsAfterDeletion(tx, fast.writer, {
          ownerId: SAM,
          deletedWorkoutStartedAt: fast.bench.deleteWorkoutStartedAt,
          deletedWorkoutId: fast.bench.deleteWorkoutId,
          exerciseId: BENCH,
          ...createPrLoaders(fast.counted.db),
        });
      });
      const slowCount = await slow.store.transaction(async (tx) => {
        await slow.writer.deleteRow(tx, "workout", slow.bench.deleteWorkoutId);
        return recomputeExercisePrsAfterDeletion(tx, slow.writer, {
          ownerId: SAM,
          deletedWorkoutStartedAt: slow.bench.deleteWorkoutStartedAt,
          deletedWorkoutId: slow.bench.deleteWorkoutId,
          exerciseId: BENCH,
        });
      });

      expect(fastCount).toBe(slowCount);
      expect(await snapshotSetsAndOutbox(fast.store, SAM)).toEqual(
        await snapshotSetsAndOutbox(slow.store, SAM),
      );
    } finally {
      fast.raw.close();
      slow.raw.close();
    }
  });

  it("recomputeExercisePrs matches db=null exactly and avoids N+1 reads", async () => {
    const fast = await seedRichHistory();
    const slow = await seedRichHistory();

    try {
      fast.counted.reset();
      const fastCount = await fast.store.transaction((tx) =>
        recomputeExercisePrs(tx, fast.writer, {
          ownerId: SAM,
          exerciseId: BENCH,
          ...createPrLoaders(fast.counted.db),
        }),
      );
      const fastSql = fast.counted.count();

      slow.counted.reset();
      const slowCount = await slow.store.transaction((tx) =>
        recomputeExercisePrs(tx, slow.writer, {
          ownerId: SAM,
          exerciseId: BENCH,
        }),
      );
      const slowSql = slow.counted.count();

      expect(fastCount).toBe(slowCount);
      expect(slowSql - fastSql).toBeGreaterThan(80);
      expect(await snapshotSetsAndOutbox(fast.store, SAM)).toEqual(
        await snapshotSetsAndOutbox(slow.store, SAM),
      );
    } finally {
      fast.raw.close();
      slow.raw.close();
    }
  });

  it("matches db=null when starting from an unparseable timestamp (fallback SQL path)", async () => {
    const fast = await seedRichHistory();
    const slow = await seedRichHistory();
    const badStart = "not-a-timestamp-a";
    expect(Number.isNaN(Date.parse(badStart))).toBe(true);

    try {
      const fastCount = await fast.store.transaction((tx) =>
        recomputeExercisePrsAfterDeletion(tx, fast.writer, {
          ownerId: SAM,
          deletedWorkoutStartedAt: badStart,
          deletedWorkoutId: "0193c8a1-0000-7000-8000-ffffffffffff",
          exerciseId: BENCH,
          ...createPrLoaders(fast.counted.db),
        }),
      );
      const slowCount = await slow.store.transaction((tx) =>
        recomputeExercisePrsAfterDeletion(tx, slow.writer, {
          ownerId: SAM,
          deletedWorkoutStartedAt: badStart,
          deletedWorkoutId: "0193c8a1-0000-7000-8000-ffffffffffff",
          exerciseId: BENCH,
        }),
      );

      expect(fastCount).toBeGreaterThan(0);
      expect(fastCount).toBe(slowCount);
      expect(await snapshotSetsAndOutbox(fast.store, SAM)).toEqual(
        await snapshotSetsAndOutbox(slow.store, SAM),
      );
    } finally {
      fast.raw.close();
      slow.raw.close();
    }
  });

  it("respects e.sides override and unlogged split sets in batched later-workout recounts", async () => {
    const day = (n: number) =>
      new Date(
        Date.parse("2025-01-01T09:00:00.000Z") + n * 86_400_000,
      ).toISOString();
    const seedEdge = async () => {
      const raw = new DatabaseSync(":memory:");
      const counted = countingDriver(createNodeSqliteDriver(raw));
      const store = await SqliteSyncStore.open(counted.db);
      const gen = makeIdGen();
      const writer = createLocalWriter({ ownerId: SAM, generateId: gen });

      // W1: 80 kg x 5 at sides=1 (volume = 400k, bothSidesVolume = 800k).
      const w1 = gen();
      const e1 = gen();
      const s1 = gen();
      // W2: sides=2 override, 50 kg x 5 (volume = 500k > 400k, bothSidesVolume = 500k).
      // Also has an UNLOGGED split set, which makes splitWorkout=true so volume compares
      // bothSidesVolume (500k < 800k -> NO volume PR!). If unlogged split sets were
      // dropped by the query, W2 would falsely earn a volume PR.
      const w2 = gen();
      const e2 = gen();
      const s2 = gen();
      // W3: sides=2 override, 60 kg x 6 (volume = 720k > 500k -> volume PR ONLY when
      // e.sides=2 is decoded; if e.sides were dropped to null/1, volume=360k < 400k -> NO volume PR).
      const w3 = gen();
      const e3 = gen();
      const s3 = gen();

      await store.transaction(async (tx) => {
        await writer.createWorkout(tx, w1, {
          title: "W1",
          startedAt: day(1),
          finishedAt: day(1),
        });
        await writer.createEntry(tx, e1, {
          workoutId: w1,
          exerciseId: BENCH,
          position: 0,
          sides: 1,
        });
        await writer.createSet(tx, s1, {
          workoutId: w1,
          entryId: e1,
          position: 0,
          weightG: 80_000,
          reps: 5,
          completedAt: day(1),
          prKinds: [],
        });

        await writer.createWorkout(tx, w2, {
          title: "W2 Split Open",
          startedAt: day(2),
          finishedAt: day(2),
        });
        await writer.createEntry(tx, e2, {
          workoutId: w2,
          exerciseId: BENCH,
          position: 0,
          sides: 2,
        });
        await writer.createSet(tx, s2, {
          workoutId: w2,
          entryId: e2,
          position: 0,
          weightG: 50_000,
          reps: 5,
          completedAt: day(2),
          prKinds: ["volume"],
        });
        await writer.createSet(tx, gen(), {
          workoutId: w2,
          entryId: e2,
          position: 1,
          weightG: 50_000,
          reps: 5,
          side: "left",
          otherWeightG: 50_000,
          otherReps: 5,
          completedAt: null,
          otherCompletedAt: null,
          prKinds: [],
        });

        await writer.createWorkout(tx, w3, {
          title: "W3 Sides Override",
          startedAt: day(3),
          finishedAt: day(3),
        });
        await writer.createEntry(tx, e3, {
          workoutId: w3,
          exerciseId: BENCH,
          position: 0,
          sides: 2,
        });
        await writer.createSet(tx, s3, {
          workoutId: w3,
          entryId: e3,
          position: 0,
          weightG: 60_000,
          reps: 6,
          completedAt: day(3),
          prKinds: [],
        });
      });
      return { raw, counted, store, writer, s2, s3 };
    };

    const fast = await seedEdge();
    const slow = await seedEdge();
    try {
      await fast.store.transaction((tx) =>
        recomputeExercisePrs(tx, fast.writer, {
          ownerId: SAM,
          exerciseId: BENCH,
          ...createPrLoaders(fast.counted.db),
        }),
      );
      await slow.store.transaction((tx) =>
        recomputeExercisePrs(tx, slow.writer, {
          ownerId: SAM,
          exerciseId: BENCH,
        }),
      );

      expect(await snapshotSetsAndOutbox(fast.store, SAM)).toEqual(
        await snapshotSetsAndOutbox(slow.store, SAM),
      );
      const s2After = await fast.store.transaction((tx) => tx.getSet(fast.s2));
      const s3After = await fast.store.transaction((tx) => tx.getSet(fast.s3));
      expect(s2After?.prKinds).not.toContain("volume");
      expect(s3After?.prKinds).toContain("volume");
    } finally {
      fast.raw.close();
      slow.raw.close();
    }
  });
});
