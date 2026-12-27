import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import {
  createLocalWriter,
  createNodeSqliteDriver,
  createSqliteHevyPrRecompute,
  createSqlitePrDetector,
  customExerciseIdFor,
  EVEN_SET,
  type ExerciseKind,
  getLibraryExercise,
  HevyCsvFormatError,
  HevyImportNotReadyError,
  previewHevyCsvImport,
  recomputeAllPrs,
  type SqlDatabase,
  SqliteSyncStore,
  type Uuid,
} from "../index.ts";
import type { HevyCsvImportOptions } from "./pr-recompute.ts";

async function runHevyCsvImport(
  csvText: string,
  options: HevyCsvImportOptions,
) {
  const preview = await previewHevyCsvImport(csvText, options);
  if (!preview.ok) return preview;
  const result = await preview.prepared.run();
  return { ok: true as const, counts: preview.counts, result };
}

const SAM: Uuid = "0193c8a1-0000-7000-8000-000000000001";
const RIA: Uuid = "0193c8a1-0000-7000-8000-000000000002";

const METRIC_HEADER =
  "title,start_time,end_time,description,exercise_title,superset_id,exercise_notes,set_index,set_type,weight_kg,reps,distance_km,duration_seconds,rpe";

function makeCsv(lines: string[]): string {
  return [METRIC_HEADER, ...lines].join("\n");
}

describe("SQLite Hevy CSV import & PR recompute", () => {
  it("previews counts, imports with accurate PR flags, and recomputes later app-logged PRs", async () => {
    const raw = new DatabaseSync(":memory:");
    const driver = createNodeSqliteDriver(raw);
    const store = await SqliteSyncStore.open(driver);
    let seq = 0;
    const nextId = (): Uuid =>
      `0193c8a1-0000-7000-8000-${String(++seq).padStart(12, "0")}`;
    const writer = createLocalWriter({ ownerId: SAM, generateId: nextId });
    const riaWriter = createLocalWriter({ ownerId: RIA, generateId: nextId });
    const prDetect = createSqlitePrDetector(driver);

    const benchId = "fd716110-6a09-5a37-9f80-4fe1cfcb8e15";
    expect(getLibraryExercise(benchId)?.name).toBe(
      "Barbell Bench Press - Medium Grip",
    );

    let appW1SetId: Uuid = "";
    let appW2SetId: Uuid = "";

    await store.transaction(async (tx) => {
      await tx.setMetadata({ firstSyncDone: true });

      // Friend's massive bench must never interfere with Sam's PRs.
      const riaW = nextId();
      const riaE = nextId();
      await riaWriter.createWorkout(tx, riaW, {
        title: "Ria Bench",
        startedAt: "2024-01-01T08:00:00.000Z",
      });
      await riaWriter.createEntry(tx, riaE, {
        workoutId: riaW,
        exerciseId: benchId,
        position: 0,
      });
      await riaWriter.createSet(tx, nextId(), {
        workoutId: riaW,
        entryId: riaE,
        position: 0,
        weightG: 300_000,
        reps: 10,
        completedAt: "2024-01-01T08:10:00.000Z",
      });

      // Sam's first lite workout (2025-01-01): 90 kg x 5.
      // Before Hevy import, this is Sam's first-ever bench set -> prKinds = [].
      const w1 = nextId();
      const e1 = nextId();
      appW1SetId = nextId();
      await writer.createWorkout(tx, w1, {
        title: "Lite Push 1",
        startedAt: "2025-01-01T10:00:00.000Z",
        finishedAt: "2025-01-01T11:00:00.000Z",
      });
      await writer.createEntry(tx, e1, {
        workoutId: w1,
        exerciseId: benchId,
        position: 0,
      });
      await writer.createSet(tx, appW1SetId, {
        workoutId: w1,
        entryId: e1,
        position: 0,
        weightG: 90_000,
        reps: 5,
        completedAt: "2025-01-01T10:15:00.000Z",
        prKinds: [],
      });

      // Sam's second lite workout (2025-01-08): 95 kg x 5.
      // Before Hevy import, beats 90 kg x 5 -> prKinds = ["weight", "oneRm", "volume"].
      const w2 = nextId();
      const e2 = nextId();
      appW2SetId = nextId();
      await writer.createWorkout(tx, w2, {
        title: "Lite Push 2",
        startedAt: "2025-01-08T10:00:00.000Z",
        finishedAt: "2025-01-08T11:00:00.000Z",
      });
      await writer.createEntry(tx, e2, {
        workoutId: w2,
        exerciseId: benchId,
        position: 0,
      });
      const w2Pr = await prDetect(tx, {
        id: appW2SetId,
        ownerId: SAM,
        workoutId: w2,
        entryId: e2,
        position: 0,
        type: "normal",
        weightG: 95_000,
        reps: 5,
        durationS: null,
        distanceM: null,
        rpe: null,
        completedAt: "2025-01-08T10:15:00.000Z",
        ...EVEN_SET,
        prKinds: [],
        syncError: false,
      });
      expect(w2Pr).toEqual(["weight", "oneRm", "volume"]);
      await writer.createSet(tx, appW2SetId, {
        workoutId: w2,
        entryId: e2,
        position: 0,
        weightG: 95_000,
        reps: 5,
        completedAt: "2025-01-08T10:15:00.000Z",
        prKinds: w2Pr,
      });
    });

    // Hevy CSV contains:
    // - 2024-06-01: Bench 80x5 (baseline -> []) then 100x5 (beats 80x5 -> weight, oneRm, volume)
    // - 2024-06-08: Bench 60x10 (warmup -> []) then 85x8 (beats 5 reps and 500 vol -> volume, reps)
    // - 2025-01-05: after first lite workout (skipped by default)
    // - Plus a custom exercise that has no library match.
    const csv = makeCsv([
      `Push 1,2024-06-01 09:00:00,2024-06-01 10:00:00,,Bench Press (Barbell),,,0,normal,80,5,,,`,
      `Push 1,2024-06-01 09:00:00,2024-06-01 10:00:00,,Bench Press (Barbell),,,1,normal,100,5,,,`,
      `Push 1,2024-06-01 09:00:00,2024-06-01 10:00:00,,My Custom Press,,,0,normal,40,8,,,`,
      `Push 2,2024-06-08 09:00:00,2024-06-08 10:00:00,,Bench Press (Barbell),,,0,warmup,120,12,,,`,
      `Push 2,2024-06-08 09:00:00,2024-06-08 10:00:00,,Bench Press (Barbell),,,1,normal,85,8,,,`,
      `Push 3,2025-01-05 09:00:00,2025-01-05 10:00:00,,Bench Press (Barbell),,,0,normal,105,5,,,`,
    ]);

    const preview = await previewHevyCsvImport(csv, {
      db: driver,
      store,
      userId: SAM,
      timeZone: "UTC",
      yieldToUi: async () => {},
    });
    expect(preview.ok).toBe(true);
    if (!preview.ok) return;

    expect(preview.counts.workoutsInFile).toBe(3);
    expect(preview.counts.toImport).toBe(2);
    expect(preview.counts.afterFirstLiteWorkout).toBe(1);
    expect(preview.counts.toImportIncludingAfterFirstLiteWorkout).toBe(3);

    const result = await preview.prepared.run();
    expect(result.workoutsImported).toBe(2);
    expect(result.customExercisesCreated).toBe(1);
    // App workout 2 (95x5) no longer beats Hevy's 100x5 or 85x8!
    // So its PR flags must be cleared to [].
    expect(result.prPatches).toBe(1);

    await store.transaction(async (tx) => {
      const appSet1 = await tx.getSet(appW1SetId);
      const appSet2 = await tx.getSet(appW2SetId);
      expect(appSet1?.prKinds).toEqual([]);
      expect(appSet2?.prKinds).toEqual([]);

      // Check imported workouts' sets have exact expected PR kinds.
      const workouts = (await tx.listWorkouts(SAM)).filter(
        (w) => w.source === "hevy",
      );
      workouts.sort((a, b) => a.startedAt.localeCompare(b.startedAt));
      expect(workouts).toHaveLength(2);

      const p1Sets = (
        await tx.listSetsByWorkout((workouts[0] as (typeof workouts)[0]).id)
      ).sort((a, b) => a.position - b.position);
      const p1BenchSets = p1Sets.filter((s) => s.weightG !== 40_000);
      expect(p1BenchSets.map((s) => s.prKinds)).toEqual([
        [],
        ["weight", "oneRm", "volume"],
      ]);

      const p2Sets = (
        await tx.listSetsByWorkout((workouts[1] as (typeof workouts)[0]).id)
      ).sort((a, b) => a.position - b.position);
      expect(p2Sets.map((s) => s.prKinds)).toEqual([[], ["volume", "reps"]]);

      // Cross-check 100% agreement with reference `recomputeAllPrs` — must patch 0 sets!
      const diffCount = await recomputeAllPrs(tx, writer, SAM);
      expect(diffCount).toBe(0);
    });

    store.stopCheckpoints();
    raw.close();
  });

  describe("added weight on assisted exercises", () => {
    const line = (day: string, exercise: string, kg: number, reps: number) =>
      `Pull,${day} 09:00:00,${day} 10:00:00,,${exercise},,,0,normal,${kg},${reps},,,`;
    const CSV = makeCsv([
      line("2024-06-01", "Pull Up (Assisted)", 30, 8),
      line("2024-06-08", "Pull Up (Assisted)", 20, 8),
      line("2024-06-15", "Pull Up (Assisted)", 25, 8),
      line("2024-06-02", "Pull Up (Band)", 15, 6),
      line("2024-06-03", "Bench Press (Barbell)", 60, 5),
      line("2025-02-01", "Chin Up (Assisted)", 10, 5),
      line("2025-02-02", "Pull Up (Assisted)", 5, 5),
    ]);

    async function open(existingKind?: ExerciseKind) {
      const raw = new DatabaseSync(":memory:");
      const db = createNodeSqliteDriver(raw);
      const store = await SqliteSyncStore.open(db);
      let seq = 0;
      const generateId = (): Uuid =>
        `0193c8a1-0000-7000-8000-${String(++seq).padStart(12, "0")}`;
      const writer = createLocalWriter({ ownerId: SAM, generateId });
      const custom = customExerciseIdFor(SAM, "Pull Up (Assisted)");
      await store.transaction(async (tx) => {
        await tx.setMetadata({ firstSyncDone: true });
        await writer.createWorkout(tx, generateId(), {
          title: "First in lite",
          startedAt: "2025-01-01T10:00:00.000Z",
          finishedAt: "2025-01-01T11:00:00.000Z",
        });
        if (existingKind)
          await writer.createCustomExercise(tx, custom, {
            name: "Pull Up (Assisted)",
            kind: existingKind,
          });
      });
      const preview = async () => {
        const r = await previewHevyCsvImport(CSV, {
          db,
          store,
          userId: SAM,
          timeZone: "UTC",
          yieldToUi: async () => {},
        });
        if (!r.ok) throw r.error;
        return r.prepared;
      };
      const sets = () =>
        db.all<{ weight_g: number; pr_kinds_json: string }>(
          `SELECT s.weight_g, s.pr_kinds_json FROM sets s
           JOIN workouts w ON w.id = s.workout_id ORDER BY w.started_at_ms`,
        );
      const close = () => {
        store.stopCheckpoints();
        raw.close();
      };
      return { store, writer, preview, sets, close };
    }

    it("names each exercise once, with the newest set that needs no switch", async () => {
      const { preview, close } = await open();
      const { maybeHelp } = await preview();
      expect(
        maybeHelp.map(({ exerciseId: _, ...exercise }) => exercise),
      ).toEqual([
        {
          title: "Chin Up (Assisted)",
          weightG: 10_000,
          reps: 5,
          onlyAfterFirstLiteWorkout: true,
        },
        {
          title: "Pull Up (Assisted)",
          weightG: 25_000,
          reps: 8,
          onlyAfterFirstLiteWorkout: false,
        },
        {
          title: "Pull Up (Band)",
          weightG: 15_000,
          reps: 6,
          onlyAfterFirstLiteWorkout: false,
        },
      ]);
      close();
    });

    it("stores help below 0, so only less help is a record", async () => {
      const { store, writer, preview, sets, close } = await open();
      await (await preview()).run({ addedWasHelp: true });
      expect(
        (await sets()).map((s) => [s.weight_g, JSON.parse(s.pr_kinds_json)]),
      ).toEqual([
        [-30_000, []],
        [-15_000, []],
        [60_000, []],
        [-20_000, ["weight"]],
        [-25_000, []],
      ]);
      expect(
        await store.transaction((tx) => recomputeAllPrs(tx, writer, SAM)),
      ).toBe(0);
      // Those workouts are here now, so there's nothing left to ask.
      expect(
        (await preview()).maybeHelp.filter((e) => !e.onlyAfterFirstLiteWorkout),
      ).toEqual([]);
      close();
    });

    it("keeps the file's weights without that answer", async () => {
      const { preview, sets, close } = await open();
      await (await preview()).run();
      expect((await sets()).map((s) => s.weight_g)).toEqual([
        30_000, 15_000, 60_000, 20_000, 25_000,
      ]);
      close();
    });

    it("leaves an exercise that an older app imported as weight and reps", async () => {
      const { preview, sets, close } = await open("weightReps");
      const prepared = await preview();
      expect(prepared.maybeHelp.map((e) => e.title)).not.toContain(
        "Pull Up (Assisted)",
      );
      await prepared.run({ addedWasHelp: true });
      expect((await sets()).map((s) => s.weight_g)).toEqual([
        30_000, -15_000, 60_000, 20_000, 25_000,
      ]);
      close();
    });
  });

  it("grants PRs to an app workout that previously had no baseline when older lighter Hevy history is imported", async () => {
    const raw = new DatabaseSync(":memory:");
    const driver = createNodeSqliteDriver(raw);
    const store = await SqliteSyncStore.open(driver);
    let seq = 0;
    const nextId = (): Uuid =>
      `0193c8a1-0000-7000-8000-${String(++seq).padStart(12, "0")}`;
    const writer = createLocalWriter({ ownerId: SAM, generateId: nextId });
    const squatId = "d2bf3b97-9c80-50e3-be1f-85fc78b65e3c";
    expect(getLibraryExercise(squatId)?.name).toBe("Barbell Squat");

    let appSetId: Uuid = "";
    await store.transaction(async (tx) => {
      await tx.setMetadata({ firstSyncDone: true });
      const w = nextId();
      const e = nextId();
      appSetId = nextId();
      await writer.createWorkout(tx, w, {
        title: "First Lite Squat",
        startedAt: "2025-02-01T10:00:00.000Z",
        finishedAt: "2025-02-01T11:00:00.000Z",
      });
      await writer.createEntry(tx, e, {
        workoutId: w,
        exerciseId: squatId,
        position: 0,
      });
      await writer.createSet(tx, appSetId, {
        workoutId: w,
        entryId: e,
        position: 0,
        weightG: 140_000,
        reps: 5,
        completedAt: "2025-02-01T10:15:00.000Z",
        prKinds: [],
      });
    });

    const csv = makeCsv([
      `Legs,2024-12-01 09:00:00,2024-12-01 10:00:00,,Squat (Barbell),,,0,normal,120,5,,,`,
    ]);

    const res = await runHevyCsvImport(csv, {
      db: driver,
      store,
      userId: SAM,
      timeZone: "UTC",
      yieldToUi: async () => {},
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.result.workoutsImported).toBe(1);
    expect(res.result.prPatches).toBe(1);

    await store.transaction(async (tx) => {
      expect((await tx.getSet(appSetId))?.prKinds).toEqual([
        "weight",
        "oneRm",
        "volume",
      ]);
      expect(await recomputeAllPrs(tx, writer, SAM)).toBe(0);
    });

    store.stopCheckpoints();
    raw.close();
  });

  it("preserves same-startedAt sibling isolation and matches recomputeAllPrs", async () => {
    const raw = new DatabaseSync(":memory:");
    const driver = createNodeSqliteDriver(raw);
    const store = await SqliteSyncStore.open(driver);
    let seq = 0;
    const nextId = (): Uuid =>
      `0193c8a1-0000-7000-8000-${String(++seq).padStart(12, "0")}`;
    const writer = createLocalWriter({ ownerId: SAM, generateId: nextId });

    await store.transaction(async (tx) => {
      await tx.setMetadata({ firstSyncDone: true });
    });

    // Two distinct workouts with the exact same start_time:
    // Workout B must NOT see Workout A as prior history, and Workout C sees both.
    const csv = makeCsv([
      `Base,2024-05-01 08:00:00,2024-05-01 09:00:00,,Deadlift (Barbell),,,0,normal,100,5,,,`,
      `Same A,2024-05-10 08:00:00,2024-05-10 09:00:00,,Deadlift (Barbell),,,0,normal,150,5,,,`,
      `Same B,2024-05-10 08:00:00,2024-05-10 09:00:00,,Deadlift (Barbell),,,0,normal,120,5,,,`,
      `Later C,2024-05-20 08:00:00,2024-05-20 09:00:00,,Deadlift (Barbell),,,0,normal,140,5,,,`,
    ]);

    const res = await runHevyCsvImport(csv, {
      db: driver,
      store,
      userId: SAM,
      timeZone: "UTC",
      yieldToUi: async () => {},
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.result.workoutsImported).toBe(4);
    expect(res.result.prPatches).toBe(0);

    await store.transaction(async (tx) => {
      const workouts = await tx.listWorkouts(SAM);
      const byTitle = new Map(workouts.map((w) => [w.title, w]));
      const setsOf = async (title: string) =>
        tx.listSetsByWorkout((byTitle.get(title) as (typeof workouts)[0]).id);

      expect((await setsOf("Base"))[0]?.prKinds).toEqual([]);
      expect((await setsOf("Same A"))[0]?.prKinds).toEqual([
        "weight",
        "oneRm",
        "volume",
      ]);
      // Same B beats Base (100) because Same A (150) shares the same startedAt!
      expect((await setsOf("Same B"))[0]?.prKinds).toEqual([
        "weight",
        "oneRm",
        "volume",
      ]);
      // Later C (140) sees Same A (150) -> no PR.
      expect((await setsOf("Later C"))[0]?.prKinds).toEqual([]);

      expect(await recomputeAllPrs(tx, writer, SAM)).toBe(0);
    });

    store.stopCheckpoints();
    raw.close();
  });

  it("handles multi-entry same-exercise workouts and clears stale warmup/incomplete prKinds", async () => {
    const raw = new DatabaseSync(":memory:");
    const driver = createNodeSqliteDriver(raw);
    const store = await SqliteSyncStore.open(driver);
    let seq = 0;
    const nextId = (): Uuid =>
      `0193c8a1-0000-7000-8000-${String(++seq).padStart(12, "0")}`;
    const writer = createLocalWriter({ ownerId: SAM, generateId: nextId });
    const benchId = "fd716110-6a09-5a37-9f80-4fe1cfcb8e15";

    let staleWarmupId: Uuid = "";
    let staleIncompleteId: Uuid = "";

    await store.transaction(async (tx) => {
      await tx.setMetadata({ firstSyncDone: true });

      // Existing app workout after the imported workout with stale prKinds on
      // a warmup and an incomplete set.
      const wApp = nextId();
      const eApp = nextId();
      staleWarmupId = nextId();
      staleIncompleteId = nextId();
      await writer.createWorkout(tx, wApp, {
        title: "Stale PRs",
        startedAt: "2025-01-10T10:00:00.000Z",
        finishedAt: "2025-01-10T11:00:00.000Z",
      });
      await writer.createEntry(tx, eApp, {
        workoutId: wApp,
        exerciseId: benchId,
        position: 0,
      });
      await writer.createSet(tx, staleWarmupId, {
        workoutId: wApp,
        entryId: eApp,
        position: 0,
        type: "warmup",
        weightG: 120_000,
        reps: 5,
        completedAt: "2025-01-10T10:05:00.000Z",
        prKinds: ["weight"],
      });
      await writer.createSet(tx, staleIncompleteId, {
        workoutId: wApp,
        entryId: eApp,
        position: 1,
        type: "normal",
        weightG: 130_000,
        reps: 5,
        completedAt: null,
        prKinds: ["weight", "oneRm"],
      });
    });

    // Single workout with Bench (entry 0) -> Row (entry 1) -> Bench (entry 2).
    const csv = makeCsv([
      `Upper,2024-07-01 09:00:00,2024-07-01 10:00:00,,Bench Press (Barbell),,,0,normal,80,5,,,`,
      `Upper,2024-07-01 09:00:00,2024-07-01 10:00:00,,Bent Over Row (Barbell),,,0,normal,70,8,,,`,
      `Upper,2024-07-01 09:00:00,2024-07-01 10:00:00,,Bench Press (Barbell),,,0,normal,90,5,,,`,
      `Upper,2024-07-01 09:00:00,2024-07-01 10:00:00,,Bench Press (Barbell),,,1,normal,85,5,,,`,
    ]);

    const res = await runHevyCsvImport(csv, {
      db: driver,
      store,
      userId: SAM,
      timeZone: "UTC",
      yieldToUi: async () => {},
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.result.workoutsImported).toBe(1);
    expect(res.result.prPatches).toBe(2);

    await store.transaction(async (tx) => {
      expect((await tx.getSet(staleWarmupId))?.prKinds).toEqual([]);
      expect((await tx.getSet(staleIncompleteId))?.prKinds).toEqual([]);

      const hevyWorkout = (await tx.listWorkouts(SAM)).find(
        (w) => w.source === "hevy",
      );
      expect(hevyWorkout).toBeDefined();
      const entries = (
        await tx.listEntriesByWorkout((hevyWorkout as { id: Uuid }).id)
      ).sort((a, b) => a.position - b.position);
      expect(entries).toHaveLength(3);

      const firstBench = await tx.listSetsByEntry(
        (entries[0] as { id: Uuid }).id,
      );
      const secondBench = (
        await tx.listSetsByEntry((entries[2] as { id: Uuid }).id)
      ).sort((a, b) => a.position - b.position);

      expect(firstBench[0]?.prKinds).toEqual([]);
      expect(secondBench[0]?.prKinds).toEqual(["weight", "oneRm", "volume"]);
      expect(secondBench[1]?.prKinds).toEqual([]);

      expect(await recomputeAllPrs(tx, writer, SAM)).toBe(0);
    });

    store.stopCheckpoints();
    raw.close();
  });

  it("returns HevyCsvFormatError for invalid CSV and throws HevyImportNotReadyError before firstSyncDone", async () => {
    const raw = new DatabaseSync(":memory:");
    const driver = createNodeSqliteDriver(raw);
    const store = await SqliteSyncStore.open(driver);

    const invalid = await previewHevyCsvImport("not,a,hevy,file\n1,2,3,4\n", {
      db: driver,
      store,
      userId: SAM,
      timeZone: "UTC",
    });
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) {
      expect(invalid.error).toBeInstanceOf(HevyCsvFormatError);
      expect(invalid.error.code).toBe("missing_columns");
    }

    const validCsv = makeCsv([
      `Push,2024-06-01 09:00:00,2024-06-01 10:00:00,,Bench Press (Barbell),,,0,normal,80,5,,,`,
    ]);
    await expect(
      runHevyCsvImport(validCsv, {
        db: driver,
        store,
        userId: SAM,
        timeZone: "UTC",
      }),
    ).rejects.toBeInstanceOf(HevyImportNotReadyError);

    store.stopCheckpoints();
    raw.close();
  });

  it("uses indexed queries with zero table scans in EXPLAIN QUERY PLAN for recompute", async () => {
    const raw = new DatabaseSync(":memory:");
    const driver = createNodeSqliteDriver(raw);
    const store = await SqliteSyncStore.open(driver);
    const statements: string[] = [];
    const recording: SqlDatabase = {
      ...driver,
      get: (sql, params) => {
        statements.push(sql);
        return driver.get(sql, params);
      },
      all: (sql, params) => {
        statements.push(sql);
        return driver.all(sql, params);
      },
    };

    const recompute = createSqliteHevyPrRecompute(recording, SAM);
    await store.transaction(async (tx) => {
      await recompute(tx, {
        earliestImportedStartedAt: "2024-01-01T00:00:00.000Z",
      });
    });

    expect(statements.length).toBeGreaterThanOrEqual(1);
    for (const sql of statements) {
      const placeholders = (sql.match(/\?/g) ?? []).map(() => "x");
      const plan = raw
        .prepare(`EXPLAIN QUERY PLAN ${sql}`)
        .all(...placeholders) as Array<{ detail: string }>;
      const details = plan.map((p) => p.detail);
      for (const detail of details) {
        expect(/^SCAN\s+/.test(detail), `${detail}\n  in ${sql}`).toBe(false);
      }
      expect(details.some((d) => d.includes("workouts_owner_started"))).toBe(
        true,
      );
      expect(details.some((d) => d.includes("exercise_entries_workout"))).toBe(
        true,
      );
      expect(details.some((d) => d.includes("sets_entry"))).toBe(true);
    }

    store.stopCheckpoints();
    raw.close();
  });
});
