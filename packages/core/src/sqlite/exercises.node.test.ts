import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import {
  createLocalWriter,
  createNodeSqliteDriver,
  libraryExerciseId,
  readCustomExercises,
  readRecentExerciseIds,
  type SqlDatabase,
  SqliteSyncStore,
  type Uuid,
} from "../index.ts";

const SAM: Uuid = "0193c8a1-0000-7000-8000-000000000001";
const RIA: Uuid = "0193c8a1-0000-7000-8000-000000000002";

const EX_SQUAT = libraryExerciseId("Barbell_Squat");
const EX_BENCH = libraryExerciseId("Barbell_Bench_Press_-_Medium_Grip");
const EX_DEADLIFT = libraryExerciseId("Barbell_Deadlift");
const EX_ROW = libraryExerciseId("Bent_Over_Barbell_Row");
const EX_PULLUPS = libraryExerciseId("Pullups");
const EX_CURL = libraryExerciseId("Dumbbell_Bicep_Curl");

let seq = 0;
const nextId = (): Uuid =>
  `0193c8a1-0000-7000-8000-${String(++seq).padStart(12, "0")}`;

describe("SQLite exercise read helpers", () => {
  it("readCustomExercises returns owner-scoped exercises ordered by name, filtering archived by default", async () => {
    const raw = new DatabaseSync(":memory:");
    const driver = createNodeSqliteDriver(raw);
    const store = await SqliteSyncStore.open(driver);
    const samWriter = createLocalWriter({ ownerId: SAM, generateId: nextId });
    const riaWriter = createLocalWriter({ ownerId: RIA, generateId: nextId });

    const idZebra = nextId();
    const idAlpha = nextId();
    const idBetaLower = nextId();
    const idAccentUpper = nextId();
    const idAccentLower = nextId();
    const idArchived = nextId();
    const idRia = nextId();

    await store.transaction(async (tx) => {
      await samWriter.createCustomExercise(tx, idZebra, {
        name: "Zercher Squat",
        kind: "weightReps",
        equipment: "barbell",
        primaryMuscles: ["quadriceps"],
      });
      await samWriter.createCustomExercise(tx, idAlpha, {
        name: "Archer Push-Up",
        kind: "repsOnly",
        equipment: "bodyweight",
        primaryMuscles: ["chest"],
      });
      await samWriter.createCustomExercise(tx, idBetaLower, {
        name: "belt squat",
        kind: "weightReps",
        equipment: "machine",
        primaryMuscles: ["quadriceps"],
      });
      await samWriter.createCustomExercise(tx, idAccentLower, {
        name: "élan Row",
        kind: "weightReps",
        equipment: "dumbbell",
        primaryMuscles: ["middle_back"],
      });
      await samWriter.createCustomExercise(tx, idAccentUpper, {
        name: "Étau Press",
        kind: "weightReps",
        equipment: "barbell",
        primaryMuscles: ["shoulders"],
      });
      await samWriter.createCustomExercise(tx, idArchived, {
        name: "Cable Pullover",
        kind: "weightReps",
        equipment: "cable",
        primaryMuscles: ["lats"],
        archived: true,
      });
      await riaWriter.createCustomExercise(tx, idRia, {
        name: "Aardvark Row",
        kind: "weightReps",
        equipment: "dumbbell",
        primaryMuscles: ["middle_back"],
      });
    });

    const active = await readCustomExercises(driver, SAM);
    expect(active.map((e) => e.id)).toEqual([
      idAlpha,
      idBetaLower,
      idZebra,
      idAccentLower,
      idAccentUpper,
    ]);
    expect(active.every((e) => e.ownerId === SAM && !e.archived)).toBe(true);

    const all = await readCustomExercises(driver, SAM, {
      includeArchived: true,
    });
    expect(all.map((e) => e.id)).toEqual([
      idAlpha,
      idBetaLower,
      idArchived,
      idZebra,
      idAccentLower,
      idAccentUpper,
    ]);

    expect(await readCustomExercises(driver, RIA)).toHaveLength(1);
    expect(await readCustomExercises(driver, nextId())).toEqual([]);
    raw.close();
  });

  it("readRecentExerciseIds returns distinct owner exercise IDs newest-first with limit", async () => {
    const raw = new DatabaseSync(":memory:");
    const driver = createNodeSqliteDriver(raw);
    const store = await SqliteSyncStore.open(driver);
    const samWriter = createLocalWriter({ ownerId: SAM, generateId: nextId });
    const riaWriter = createLocalWriter({ ownerId: RIA, generateId: nextId });

    await store.transaction(async (tx) => {
      // Friend's newer workout must be ignored.
      const riaW = nextId();
      await riaWriter.createWorkout(tx, riaW, {
        title: "Ria Latest",
        startedAt: "2026-12-20T09:00:00.000Z",
      });
      await riaWriter.createEntry(tx, nextId(), {
        workoutId: riaW,
        exerciseId: EX_CURL,
        position: 0,
      });

      // Oldest workout (Day 1): Deadlift, Bench
      const w1 = nextId();
      await samWriter.createWorkout(tx, w1, {
        title: "Day 1",
        startedAt: "2026-12-01T09:00:00.000Z",
      });
      await samWriter.createEntry(tx, nextId(), {
        workoutId: w1,
        exerciseId: EX_DEADLIFT,
        position: 0,
      });
      await samWriter.createEntry(tx, nextId(), {
        workoutId: w1,
        exerciseId: EX_BENCH,
        position: 1,
      });

      // Middle workout (Day 5): Row, Pullups, Bench (duplicate)
      const w2 = nextId();
      await samWriter.createWorkout(tx, w2, {
        title: "Day 5",
        startedAt: "2026-12-05T09:00:00.000Z",
      });
      await samWriter.createEntry(tx, nextId(), {
        workoutId: w2,
        exerciseId: EX_ROW,
        position: 0,
      });
      await samWriter.createEntry(tx, nextId(), {
        workoutId: w2,
        exerciseId: EX_PULLUPS,
        position: 1,
      });
      await samWriter.createEntry(tx, nextId(), {
        workoutId: w2,
        exerciseId: EX_BENCH,
        position: 2,
      });

      // Latest workout (Day 10): Squat, Bench, Squat (duplicate in same workout)
      const w3 = nextId();
      await samWriter.createWorkout(tx, w3, {
        title: "Day 10",
        startedAt: "2026-12-10T09:00:00.000Z",
      });
      await samWriter.createEntry(tx, nextId(), {
        workoutId: w3,
        exerciseId: EX_SQUAT,
        position: 0,
      });
      await samWriter.createEntry(tx, nextId(), {
        workoutId: w3,
        exerciseId: EX_BENCH,
        position: 1,
      });
      await samWriter.createEntry(tx, nextId(), {
        workoutId: w3,
        exerciseId: EX_SQUAT,
        position: 2,
      });

      // Empty newest workout (no entries) should be skipped seamlessly.
      await samWriter.createWorkout(tx, nextId(), {
        title: "Empty",
        startedAt: "2026-12-12T09:00:00.000Z",
      });

      // Orphaned entry (no parent workout) must not appear.
      await tx.upsertEntry({
        id: nextId(),
        ownerId: SAM,
        workoutId: nextId(),
        exerciseId: EX_CURL,
        position: 0,
        supersetGroup: null,
        restSeconds: null,
        notes: null,
        sides: null,
        syncError: false,
      });
    });

    expect(await readRecentExerciseIds(driver, SAM)).toEqual([
      EX_SQUAT,
      EX_BENCH,
      EX_ROW,
      EX_PULLUPS,
      EX_DEADLIFT,
    ]);
    expect(await readRecentExerciseIds(driver, SAM, 3)).toEqual([
      EX_SQUAT,
      EX_BENCH,
      EX_ROW,
    ]);
    expect(await readRecentExerciseIds(driver, SAM, 0)).toEqual([]);
    expect(await readRecentExerciseIds(driver, SAM, -5)).toEqual([]);
    expect(await readRecentExerciseIds(driver, RIA, 10)).toEqual([EX_CURL]);
    raw.close();
  });

  it("uses indexed lookups with no table scans in EXPLAIN QUERY PLAN", async () => {
    const raw = new DatabaseSync(":memory:");
    const driver = createNodeSqliteDriver(raw);
    await SqliteSyncStore.open(driver);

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

    await readCustomExercises(recording, SAM);
    await readCustomExercises(recording, SAM, { includeArchived: true });
    await readRecentExerciseIds(recording, SAM, 20);
    expect(statements).toHaveLength(3);

    const dataTables = ["workouts", "exercise_entries", "custom_exercises"];
    for (const sql of statements) {
      const placeholders = (sql.match(/\?/g) ?? []).map((_, i, arr) =>
        i === arr.length - 1 && sql.includes("LIMIT ?") ? 20 : "x",
      );
      const plan = raw
        .prepare(`EXPLAIN QUERY PLAN ${sql}`)
        .all(...placeholders) as Array<{ detail: string }>;
      const details = plan.map((p) => p.detail);

      for (const detail of details) {
        const scansDataTable = dataTables.some((table) =>
          new RegExp(`^SCAN ${table}\\b`).test(detail),
        );
        expect(scansDataTable, `${detail}\n  in ${sql}`).toBe(false);
      }

      if (sql.includes("custom_exercises")) {
        expect(
          details.some((d) => d.includes("custom_exercises_owner")),
          sql,
        ).toBe(true);
        expect(
          details.some((d) => d.includes("USE TEMP B-TREE FOR ORDER BY")),
          sql,
        ).toBe(false);
      }
      if (sql.includes("exercise_entries")) {
        expect(
          details.some((d) => d.includes("workouts_owner_started")),
          sql,
        ).toBe(true);
        expect(
          details.some((d) => d.includes("exercise_entries_workout")),
          sql,
        ).toBe(true);
        expect(
          details.some((d) => d.includes("USE TEMP B-TREE FOR ORDER BY")),
          sql,
        ).toBe(false);
      }
    }
    raw.close();
  });
});
