import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import {
  copyFriendWorkoutToActiveWorkout,
  createLocalWriter,
  createNodeSqliteDriver,
  createSqliteHevyPrHooks,
  detectPrKinds,
  type LocalWriter,
  libraryExerciseId,
  MemorySyncStore,
  migrateSqliteSchema,
  patchSetAndRecomputeExercisePrs,
  readExerciseProgress,
  readFriendCompare,
  readFriendProfile,
  readFriendWorkoutDetail,
  readGroupActivityLeaderboard,
  readLastEntrySides,
  readPriorExercisePrBests,
  readSelfHome,
  readSelfWorkoutDetail,
  readSelfWorkouts,
  recomputeAllPrs,
  recomputeWorkoutExercisePrs,
  type Sides,
  SQLITE_MIGRATIONS,
  type SqlDatabase,
  SqliteSyncStore,
  type SyncStore,
  saveFriendWorkoutAsRoutine,
  startWorkoutFromRoutine,
  type Uuid,
  updateCustomExercise,
  updateExerciseEntryMeta,
  updateRoutine,
} from "../index.ts";
import { inspectSqliteStore } from "./testing.ts";

const SAM: Uuid = "0193c8a1-0000-7000-8000-000000000001";
const RIA: Uuid = "0193c8a1-0000-7000-8000-000000000002";
const CURL = libraryExerciseId("Dumbbell_Bicep_Curl");
const BENCH = libraryExerciseId("Barbell_Bench_Press_-_Medium_Grip");
const NOW_MS = Date.parse("2026-12-20T12:00:00.000Z");

let seq = 0;
function nextId(): Uuid {
  return `0193c8a1-0000-7000-9000-${(++seq).toString(16).padStart(12, "0")}`;
}

const samWriter = createLocalWriter({ ownerId: SAM, generateId: nextId });
const riaWriter = createLocalWriter({ ownerId: RIA, generateId: nextId });

async function openSqlite() {
  const raw = new DatabaseSync(":memory:");
  const db = createNodeSqliteDriver(raw);
  const store = await SqliteSyncStore.open(db);
  await store.transaction((tx) =>
    tx.setMetadata({
      owners: [
        { userId: SAM, self: true, displayName: "Sam", friendsSince: null },
        {
          userId: RIA,
          self: false,
          displayName: "Ria",
          friendsSince: "2026-01-01T00:00:00.000Z",
        },
      ],
    }),
  );
  return { raw, db, store, inspect: inspectSqliteStore(store, raw) };
}

interface EntrySpec {
  exerciseId: Uuid;
  sides?: Sides | null;
  /** [weight in grams, reps] of completed sets. */
  sets: [number, number][];
}

/** Logs a finished workout on 2026-12-`day` and returns its IDs. */
async function log(
  store: SyncStore,
  writer: LocalWriter,
  day: number,
  entries: EntrySpec[],
) {
  const date = `2026-12-${String(day).padStart(2, "0")}`;
  const workoutId = nextId();
  const entryIds: Uuid[] = [];
  const setIds: Uuid[] = [];
  await store.transaction(async (tx) => {
    await writer.createWorkout(tx, workoutId, {
      title: `Day ${day}`,
      startedAt: `${date}T09:00:00.000Z`,
      finishedAt: `${date}T10:00:00.000Z`,
    });
    let minute = 0;
    for (const [position, spec] of entries.entries()) {
      const entryId = nextId();
      entryIds.push(entryId);
      await writer.createEntry(tx, entryId, {
        workoutId,
        exerciseId: spec.exerciseId,
        position,
        ...(spec.sides !== undefined ? { sides: spec.sides } : {}),
      });
      for (const [setPosition, [weightG, reps]] of spec.sets.entries()) {
        const setId = nextId();
        setIds.push(setId);
        await writer.createSet(tx, setId, {
          workoutId,
          entryId,
          position: setPosition,
          weightG,
          reps,
          completedAt: `${date}T09:${String(++minute).padStart(2, "0")}:00.000Z`,
        });
      }
    }
  });
  return { workoutId, entryIds, setIds };
}

async function addCustom(
  store: SyncStore,
  writer: LocalWriter,
  sides?: Sides,
  name = "Meadows row",
): Promise<Uuid> {
  const id = nextId();
  await store.transaction((tx) =>
    writer.createCustomExercise(tx, id, {
      name,
      kind: "weightReps",
      ...(sides !== undefined ? { sides } : {}),
    }),
  );
  return id;
}

describe("migration to per-side columns", () => {
  it("reads rows written before the columns existed as null and 1", async () => {
    const raw = new DatabaseSync(":memory:");
    const db = createNodeSqliteDriver(raw);
    await migrateSqliteSchema(db, SQLITE_MIGRATIONS.slice(0, 4));
    raw.exec(`
      INSERT INTO workouts (id, owner_id, title, started_at, source) VALUES ('w', '${SAM}', 'Old', '2026-01-01T00:00:00.000Z', 'app');
      INSERT INTO exercise_entries (id, owner_id, workout_id, exercise_id, position) VALUES ('e', '${SAM}', 'w', '${CURL}', 0);
      INSERT INTO custom_exercises (id, owner_id, name, kind) VALUES ('c', '${SAM}', 'Old custom', 'weightReps');
    `);
    const store = await SqliteSyncStore.open(db);
    await store.transaction(async (tx) => {
      expect((await tx.getEntry("e"))?.sides).toBeNull();
      expect((await tx.getCustomExercise("c"))?.sides).toBe(1);
    });
  });
});

describe("volume in read helpers", () => {
  it("multiplies by the override, the library default and the owner's own custom default everywhere", async () => {
    const { db, store } = await openSqlite();
    const riaCustom = await addCustom(store, riaWriter, 2);
    const samCustom = await addCustom(store, samWriter, 2);
    const unknown = nextId();
    const day = (customId: Uuid): EntrySpec[] => [
      { exerciseId: CURL, sets: [[10_000, 10]] }, // 200,000 (library 2)
      { exerciseId: CURL, sides: 1, sets: [[10_000, 10]] }, // 100,000
      { exerciseId: BENCH, sets: [[100_000, 5]] }, // 500,000 (library 1)
      { exerciseId: BENCH, sides: 2, sets: [[20_000, 5]] }, // 200,000
      { exerciseId: customId, sets: [[30_000, 10]] }, // 600,000 (custom 2)
      { exerciseId: unknown, sets: [[1_000, 10]] }, // 10,000 (unknown 1)
    ];
    const VOLUME = 1_610_000;
    const effective = [2, 1, 1, 2, 2, 1];
    const raw = [null, 1, null, 2, null, null];

    await log(store, samWriter, 10, [
      { exerciseId: CURL, sets: [[5_000, 10]] },
    ]);
    const sam = await log(store, samWriter, 15, day(samCustom));
    const ria = await log(store, riaWriter, 15, day(riaCustom));

    const home = await readSelfHome(db, { ownerId: SAM, nowMs: NOW_MS });
    expect(home.stats.totalVolumeG).toBe(VOLUME + 100_000);
    expect(home.stats.totalCompletedSets).toBe(7);

    const page = await readSelfWorkouts(db, { ownerId: SAM });
    expect(page.workouts.map((w) => w.totalVolumeG)).toEqual([VOLUME, 100_000]);
    expect(
      page.workouts[0]?.exercisesPreview.map((e) => e.effectiveSides),
    ).toEqual(effective);

    const detail = await readSelfWorkoutDetail(db, {
      ownerId: SAM,
      workoutId: sam.workoutId,
    });
    expect(detail?.totalVolumeG).toBe(VOLUME);
    expect(detail?.vsLastTime?.previousVolumeG).toBe(100_000);
    expect(detail?.vsLastTime?.previousReps).toBe(10);
    expect(detail?.entries.map((e) => e.effectiveSides)).toEqual(effective);
    expect(detail?.entries.map((e) => e.sides)).toEqual(raw);

    const profile = await readFriendProfile(db, {
      friendId: RIA,
      nowMs: NOW_MS,
    });
    expect(profile?.stats.totalVolumeG).toBe(VOLUME);
    expect(profile?.workouts[0]?.totalVolumeG).toBe(VOLUME);

    const friend = await readFriendWorkoutDetail(db, {
      workoutId: ria.workoutId,
      nowMs: NOW_MS,
    });
    expect(friend?.totalVolumeG).toBe(VOLUME);
    expect(friend?.entries.map((e) => e.effectiveSides)).toEqual(effective);
    expect(friend?.entries.map((e) => e.sides)).toEqual(raw);

    const overview = await store.getFriendsOverview({ nowMs: NOW_MS });
    expect(overview.friends[0]?.lastWorkout?.totalVolumeG).toBe(VOLUME);

    for (const range of ["30d", "all"] as const) {
      const compare = await readFriendCompare(db, {
        selfId: SAM,
        friendId: RIA,
        nowMs: NOW_MS,
        range,
      });
      expect(compare.self.totalVolumeG).toBe(VOLUME + 100_000);
      expect(compare.friend.totalVolumeG).toBe(VOLUME);
    }

    const board = await readGroupActivityLeaderboard(db, { nowMs: NOW_MS });
    expect(board.entries.map((e) => [e.owner.userId, e.totalVolumeG])).toEqual([
      [SAM, VOLUME + 100_000],
      [RIA, VOLUME],
    ]);

    // Weight and e1RM stay as entered. The best set is 10 kg x 10 on two arms.
    const progress = await readExerciseProgress(db, {
      ownerId: SAM,
      exerciseId: CURL,
      nowMs: NOW_MS,
      range: "all",
    });
    expect(progress.points.map((p) => p.totalVolumeG)).toEqual([
      100_000, 300_000,
    ]);
    expect(progress.summary.bestSetVolumeG).toBe(200_000);
    expect(progress.summary.bestWeightG).toBe(10_000);
    expect(progress.summary.bestOneRmG).toBe(13_333);
  });
});

describe("sets whose entry is missing locally", () => {
  it("leaves them out of a friend's volume as well as the set count", async () => {
    const { db, store } = await openSqlite();
    const { workoutId, entryIds } = await log(store, riaWriter, 15, [
      { exerciseId: BENCH, sets: [[100_000, 5]] },
      { exerciseId: CURL, sets: [[10_000, 10]] },
    ]);
    await store.transaction((tx) => tx.deleteEntry(entryIds[1] as Uuid));
    const friend = await readFriendWorkoutDetail(db, {
      workoutId,
      nowMs: NOW_MS,
    });
    expect(friend?.completedSetCount).toBe(1);
    expect(friend?.totalVolumeG).toBe(500_000);
  });
});

describe("volume PRs", () => {
  /** Runs `check` on both stores, so SQL and `SyncStoreTx` loaders must agree. */
  async function onBothStores(
    check: (store: SyncStore, db: SqlDatabase | null) => Promise<void>,
  ) {
    const { db, store } = await openSqlite();
    await check(store, db);
    await check(new MemorySyncStore(), null);
  }

  const kindsOf = (store: SyncStore, ids: Uuid[]) =>
    store.transaction(async (tx) => {
      const kinds = [];
      for (const id of ids) kinds.push((await tx.getSet(id))?.prKinds ?? null);
      return kinds;
    });

  const recompute = (store: SyncStore) =>
    store.transaction((tx) => recomputeAllPrs(tx, samWriter, SAM));

  it("compares effective volume when one exercise's entries differ", async () => {
    await onBothStores(async (store, db) => {
      // 10 kg x 10: one arm per set first (100,000), then both arms (200,000),
      // then 10 kg x 15 for one arm (150,000), which beats nothing but reps.
      const a = await log(store, samWriter, 1, [
        { exerciseId: CURL, sides: 1, sets: [[10_000, 10]] },
      ]);
      const b = await log(store, samWriter, 2, [
        { exerciseId: CURL, sets: [[10_000, 10]] },
      ]);
      const c = await log(store, samWriter, 3, [
        { exerciseId: CURL, sides: 1, sets: [[10_000, 15]] },
      ]);
      const sets = [...a.setIds, ...b.setIds, ...c.setIds];
      const expected = [[], ["volume"], ["oneRm", "reps"]];

      expect(await recompute(store)).toBe(2);
      expect(await kindsOf(store, sets)).toEqual(expected);
      expect(await recompute(store)).toBe(0);

      const detected = await store.transaction(async (tx) => {
        const kinds = [];
        for (const id of sets) {
          const set = await tx.getSet(id);
          if (set) kinds.push(await detectPrKinds(tx, set));
        }
        return kinds;
      });
      expect(detected).toEqual(expected);

      if (db) {
        const query = {
          ownerId: SAM,
          exerciseId: CURL,
          beforeStartedAt: "2026-12-03T09:00:00.000Z",
          excludeWorkoutId: c.workoutId,
        };
        expect(await readPriorExercisePrBests(db, query)).toMatchObject({
          weight: 10_000,
          volume: 200_000,
          reps: 10,
        });
        // The live-tap path, with SQL baselines.
        const kinds = await store.transaction(async (tx) => {
          const set = await tx.getSet(c.setIds[0] as Uuid);
          if (!set) throw new Error("missing set");
          return patchSetAndRecomputeExercisePrs(tx, samWriter, set, {
            patch: { reps: 21 },
            loadPriorBest: (_tx, q) => readPriorExercisePrBests(db, q),
          });
        });
        expect(kinds).toEqual(["oneRm", "volume", "reps"]);
      }
    });
  });

  it("orders mixed entries inside one workout by effective volume", async () => {
    await onBothStores(async (store) => {
      await log(store, samWriter, 1, [
        { exerciseId: CURL, sides: 1, sets: [[10_000, 10]] },
      ]);
      const day = await log(store, samWriter, 2, [
        { exerciseId: CURL, sets: [[10_000, 10]] }, // 200,000
        { exerciseId: CURL, sides: 1, sets: [[10_000, 10]] }, // 100,000
      ]);
      await store.transaction((tx) =>
        recomputeWorkoutExercisePrs(tx, samWriter, {
          ownerId: SAM,
          workoutId: day.workoutId,
          exerciseId: CURL,
        }),
      );
      expect(await kindsOf(store, day.setIds)).toEqual([["volume"], []]);
    });
  });

  it("changes no PR flag when history has no overrides", async () => {
    await onBothStores(async (store) => {
      await log(store, samWriter, 1, [
        { exerciseId: CURL, sets: [[10_000, 10]] },
      ]);
      const b = await log(store, samWriter, 2, [
        { exerciseId: CURL, sets: [[12_000, 10]] },
      ]);
      // Flags as an older build wrote them, without the multiplier.
      await store.transaction((tx) =>
        samWriter.patchSet(tx, b.setIds[0] as Uuid, {
          prKinds: ["weight", "oneRm", "volume"],
        }),
      );
      expect(await recompute(store)).toBe(0);
    });
  });

  it("recomputes this and later workouts when an entry's sides change", async () => {
    await onBothStores(async (store, db) => {
      const a = await log(store, samWriter, 1, [
        { exerciseId: CURL, sets: [[10_000, 10]] },
      ]);
      const b = await log(store, samWriter, 2, [
        { exerciseId: CURL, sides: 1, sets: [[10_000, 12]] },
      ]);
      await recompute(store);
      // 120,000 on one arm doesn't beat 200,000 on two.
      expect(await kindsOf(store, b.setIds)).toEqual([["oneRm", "reps"]]);

      const entryId = a.entryIds[0] as Uuid;
      const update = (sides: Sides | null) =>
        store.transaction((tx) =>
          updateExerciseEntryMeta(tx, samWriter, {
            ownerId: SAM,
            entryId,
            sides,
            db,
          }),
        );
      expect(await update(1)).toEqual({ updated: true, patchedPrSetCount: 1 });
      expect(await kindsOf(store, b.setIds)).toEqual([
        ["oneRm", "volume", "reps"],
      ]);
      // Spelling out the default changes the row but no volume, so no PRs.
      expect(await update(null)).toEqual({
        updated: true,
        patchedPrSetCount: 1,
      });
      expect(await update(2)).toEqual({ updated: true, patchedPrSetCount: 0 });
      expect(await update(2)).toEqual({ updated: false, patchedPrSetCount: 0 });
    });
  });

  it("recomputes the whole history when a custom exercise's sides change", async () => {
    await onBothStores(async (store, db) => {
      const custom = await addCustom(store, samWriter);
      const a = await log(store, samWriter, 1, [
        { exerciseId: custom, sets: [[10_000, 10]] },
      ]);
      const b = await log(store, samWriter, 2, [
        { exerciseId: custom, sides: 1, sets: [[10_000, 12]] },
      ]);
      const c = await log(store, samWriter, 3, [
        { exerciseId: custom, sets: [[10_000, 11]] },
      ]);
      const sets = [...a.setIds, ...b.setIds, ...c.setIds];
      await recompute(store);
      expect(await kindsOf(store, sets)).toEqual([
        [],
        ["oneRm", "volume", "reps"],
        [],
      ]);

      const update = (patch: { sides?: Sides; name?: string }) =>
        store.transaction((tx) =>
          updateCustomExercise(tx, samWriter, db, {
            ownerId: SAM,
            exerciseId: custom,
            patch,
          }),
        );
      // Now 200,000, then 120,000 on one arm, then 220,000.
      expect(await update({ sides: 2 })).toEqual({
        updated: true,
        patchedPrSetCount: 2,
      });
      expect(await kindsOf(store, sets)).toEqual([
        [],
        ["oneRm", "reps"],
        ["volume"],
      ]);
      expect(await recompute(store)).toBe(0);
      expect(await update({ sides: 2, name: "Meadows row" })).toEqual({
        updated: false,
        patchedPrSetCount: 0,
      });
      expect(await update({ name: "Row" })).toEqual({
        updated: true,
        patchedPrSetCount: 0,
      });
      await expect(
        store.transaction((tx) =>
          updateCustomExercise(tx, riaWriter, db, {
            ownerId: RIA,
            exerciseId: custom,
            patch: { sides: 1 },
          }),
        ),
      ).rejects.toThrow("another user");
    });
  });

  it("uses effective volume in both Hevy import hooks", async () => {
    const { db, store } = await openSqlite();
    const custom = await addCustom(store, samWriter, 2);
    for (const exerciseId of [CURL, custom]) {
      const a = await log(store, samWriter, 5, [
        { exerciseId, sides: 1, sets: [[10_000, 10]] },
      ]);
      const b = await log(store, samWriter, 6, [
        { exerciseId, sets: [[10_000, 10]] },
      ]);
      const c = await log(store, samWriter, 7, [
        { exerciseId, sides: 1, sets: [[10_000, 15]] },
      ]);
      const hooks = createSqliteHevyPrHooks(db, SAM);

      // The per-set hook, judging day 7's set the way an import does: 150,000
      // on one arm against day 6's 200,000 on two.
      const computed = await store.transaction(async (tx) =>
        hooks.computePrKinds(tx, {
          setId: nextId(),
          workoutId: c.workoutId,
          entryId: c.entryIds[0] as Uuid,
          exerciseId,
          customExerciseKind: null,
          workoutStartedAt: "2026-12-07T09:00:00.000Z",
          completedAt: "2026-12-07T09:00:00.000Z",
          type: "normal",
          weightG: 10_000,
          reps: 16,
          durationS: null,
          distanceM: null,
          rpe: null,
        }),
      );
      expect(computed).toEqual(["oneRm", "reps"]);

      // From day 5, and from day 7 with days 5 and 6 as the SQL baseline.
      for (const [from, expected] of [
        [
          5,
          [
            { setId: b.setIds[0], prKinds: ["volume"] },
            { setId: c.setIds[0], prKinds: ["oneRm", "reps"] },
          ],
        ],
        [7, [{ setId: c.setIds[0], prKinds: ["oneRm", "reps"] }]],
      ] as const) {
        const updates = await store.transaction(async (tx) =>
          hooks.recomputePrKinds?.(tx, {
            earliestImportedStartedAt: `2026-12-0${from}T09:00:00.000Z`,
          } as never),
        );
        const mine = new Set([...a.setIds, ...b.setIds, ...c.setIds]);
        expect(updates?.filter((u) => mine.has(u.setId))).toEqual(expected);
      }
    }
  });
});

describe("remembering an override", () => {
  it("takes the owner's latest entry by workout start, then position", async () => {
    const { store } = await openSqlite();
    const last = (ownerId: Uuid, exerciseId = CURL) =>
      store.read((q) => readLastEntrySides(q, { ownerId, exerciseId }));
    expect(await last(SAM)).toBeNull();

    await log(store, samWriter, 9, [
      { exerciseId: CURL, sides: 2, sets: [] },
      { exerciseId: CURL, sides: 1, sets: [] },
    ]);
    // Logged later, but for an earlier day.
    await log(store, samWriter, 3, [{ exerciseId: CURL, sides: 2, sets: [] }]);
    await log(store, riaWriter, 12, [{ exerciseId: CURL, sides: 2, sets: [] }]);
    expect(await last(SAM)).toBe(1);
    expect(await last(RIA)).toBe(2);
    expect(await last(SAM, BENCH)).toBeNull();

    // Going back to the default sticks too.
    await log(store, samWriter, 14, [{ exerciseId: CURL, sets: [] }]);
    expect(await last(SAM)).toBeNull();
  });

  it("starts a routine with the owner's last override and sends no default", async () => {
    const { db, store, inspect } = await openSqlite();
    await log(store, samWriter, 9, [
      { exerciseId: CURL, sides: 1, sets: [[10_000, 10]] },
    ]);
    const routineId = nextId();
    const workoutId = nextId();
    const template = {
      supersetGroup: null,
      restSeconds: null,
      notes: null,
      sets: [],
    };
    await store.transaction(async (tx) => {
      await samWriter.createRoutine(tx, routineId, {
        name: "Arms",
        position: 0,
        exercises: [
          { exerciseId: CURL, ...template },
          { exerciseId: BENCH, ...template },
        ],
      });
      await startWorkoutFromRoutine(tx, samWriter, db, {
        ownerId: SAM,
        routineId,
        workoutId,
        startedAt: "2026-12-20T09:00:00.000Z",
        nextId,
      });
    });
    expect(inspect.listEntries(workoutId).map((e) => e.sides)).toEqual([
      1,
      null,
    ]);
    const ops = inspect
      .getOutbox()
      .filter((op) => op.fields?.workoutId === workoutId);
    expect(ops[0]?.fields).toHaveProperty("sides", 1);
    expect(ops[1]?.fields).not.toHaveProperty("sides");
  });

  it("copies a friend's custom default but uses your own overrides, never theirs", async () => {
    const { db, store, inspect } = await openSqlite();
    const riaRow = await addCustom(store, riaWriter, 2, "Meadows row");
    const riaPress = await addCustom(store, riaWriter, 2, "Landmine press");
    // Sam already has a press of the same name, counted once.
    const samPress = await addCustom(store, samWriter, 1, "Landmine press");
    await log(store, samWriter, 8, [
      { exerciseId: BENCH, sides: 2, sets: [[20_000, 5]] },
    ]);
    const source = await log(store, riaWriter, 15, [
      { exerciseId: CURL, sides: 1, sets: [[10_000, 10]] },
      { exerciseId: BENCH, sides: 1, sets: [[60_000, 5]] },
      { exerciseId: riaRow, sets: [[30_000, 10]] },
      { exerciseId: riaPress, sets: [[30_000, 10]] },
    ]);

    const workoutId = nextId();
    const copied = await store.transaction((tx) =>
      copyFriendWorkoutToActiveWorkout(tx, samWriter, db, {
        ownerId: SAM,
        sourceWorkoutId: source.workoutId,
        workoutId,
        startedAt: "2026-12-20T09:00:00.000Z",
        nextId,
      }),
    );
    expect(inspect.listEntries(workoutId).map((e) => e.sides)).toEqual([
      null,
      2,
      null,
      null,
    ]);
    const sidesOf = (id: Uuid | undefined) =>
      inspect.listCustomExercises(SAM).find((c) => c.id === id)?.sides;
    expect(copied.reusedCustomExerciseIds).toEqual([samPress]);
    expect(sidesOf(samPress)).toBe(1);
    expect(sidesOf(copied.clonedCustomExerciseIds[0])).toBe(2);
    expect(
      inspect
        .getOutbox()
        .find((op) => op.rowId === copied.clonedCustomExerciseIds[0])?.fields,
    ).toHaveProperty("sides", 2);
  });

  it("keeps a cloned custom exercise's sides when saving as a routine, and puts none in the routine", async () => {
    const { db, store, inspect } = await openSqlite();
    const riaRow = await addCustom(store, riaWriter, 2);
    const source = await log(store, riaWriter, 15, [
      { exerciseId: riaRow, sides: 1, sets: [[30_000, 10]] },
    ]);
    const saved = await store.transaction((tx) =>
      saveFriendWorkoutAsRoutine(tx, samWriter, db, {
        ownerId: SAM,
        sourceWorkoutId: source.workoutId,
        routineId: nextId(),
        nextId,
      }),
    );
    expect(
      inspect
        .listCustomExercises(SAM)
        .map((c) => [c.id === saved.clonedCustomExerciseIds[0], c.sides]),
    ).toEqual([[true, 2]]);

    // The server rejects a routine whose `exercises` carry `sides`. A caller
    // that builds templates from entries can pass one through the types.
    const routine = inspect.listRoutines(SAM)[0];
    const exercises = (routine?.exercises ?? []).map((e) => ({
      ...e,
      sides: 1,
      notes: "Slow",
    }));
    await store.transaction((tx) =>
      updateRoutine(tx, samWriter, db, {
        ownerId: SAM,
        routineId: saved.routineId,
        exercises,
      }),
    );
    const ops = inspect.getOutbox().filter((op) => op.entity === "routine");
    expect(ops).toHaveLength(2);
    expect(ops[1]?.fields?.exercises).toMatchObject([{ notes: "Slow" }]);
    for (const op of ops) {
      expect(JSON.stringify(op.fields)).not.toContain("sides");
    }
  });
});
