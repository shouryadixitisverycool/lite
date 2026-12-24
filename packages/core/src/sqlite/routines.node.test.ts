import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import {
  createLocalWriter,
  createNodeSqliteDriver,
  libraryExerciseId,
  readRoutine,
  readRoutines,
  type SqlDatabase,
  SqliteSyncStore,
  type Uuid,
} from "../index.ts";

const SAM: Uuid = "0193c8a1-0000-7000-8000-000000000001";
const RIA: Uuid = "0193c8a1-0000-7000-8000-000000000002";

const EX_BENCH = libraryExerciseId("Barbell_Bench_Press_-_Medium_Grip");
const EX_SQUAT = libraryExerciseId("Barbell_Squat");
const EX_DEADLIFT = libraryExerciseId("Barbell_Deadlift");
const EX_ROW = libraryExerciseId("Bent_Over_Barbell_Row");

function makeIdGen(prefix = "0193c8a1-0000-7000-8000-"): () => Uuid {
  let seq = 0;
  return () => `${prefix}${String(++seq).padStart(12, "0")}`;
}

async function openHarness() {
  const raw = new DatabaseSync(":memory:");
  const driver = createNodeSqliteDriver(raw);
  const store = await SqliteSyncStore.open(driver);
  const nextId = makeIdGen();
  const samWriter = createLocalWriter({ ownerId: SAM, generateId: nextId });
  const riaWriter = createLocalWriter({ ownerId: RIA, generateId: nextId });
  return { raw, driver, store, nextId, samWriter, riaWriter };
}

describe("SQLite routine read helpers", () => {
  it("readRoutines returns owner-scoped folders and routine summaries ordered by position ASC, id ASC", async () => {
    const h = await openHarness();

    const folderB = "0193c8a1-0000-7000-8000-000000000020";
    const folderA = "0193c8a1-0000-7000-8000-000000000010";
    const folderLater = "0193c8a1-0000-7000-8000-000000000030";
    const riaFolder = "0193c8a1-0000-7000-8000-000000000099";

    const routineTieB = "0193c8a1-0000-7000-8000-000000000200";
    const routineTieA = "0193c8a1-0000-7000-8000-000000000100";
    const routineUnfiled = "0193c8a1-0000-7000-8000-000000000300";
    const routineEmpty = "0193c8a1-0000-7000-8000-000000000400";
    const riaRoutine = "0193c8a1-0000-7000-8000-000000000999";

    await h.store.transaction(async (tx) => {
      // Two folders tied at position 0 (id tie-break: folderA before folderB) + folderLater at position 2.
      await tx.upsertRoutineFolder({
        id: folderB,
        ownerId: SAM,
        updatedAt: "2026-12-10T10:00:00.000Z",
        name: "Hypertrophy",
        position: 0,
        syncError: false,
      });
      await tx.upsertRoutineFolder({
        id: folderA,
        ownerId: SAM,
        updatedAt: "2026-12-09T10:00:00.000Z",
        name: "Strength",
        position: 0,
        syncError: true,
      });
      await tx.upsertRoutineFolder({
        id: folderLater,
        ownerId: SAM,
        updatedAt: null,
        name: "Empty Folder",
        position: 2,
        syncError: false,
      });
      await h.riaWriter.createRoutineFolder(tx, riaFolder, {
        name: "Ria Folder",
        position: 0,
      });

      // Routines: two tied at position 1 (id tie-break: routineTieA before routineTieB).
      await tx.upsertRoutine({
        id: routineTieB,
        ownerId: SAM,
        updatedAt: "2026-12-11T10:00:00.000Z",
        name: "Upper B",
        folderId: folderB,
        position: 1,
        weekdays: [1, 4],
        rightSides: [],
        notes: "Pause reps",
        exercises: [
          {
            exerciseId: EX_BENCH,
            supersetGroup: 1,
            restSeconds: 120,
            notes: "Arch back",
            sets: [
              {
                type: "warmup",
                weightG: 60_000,
                reps: 10,
                durationS: null,
                distanceM: null,
              },
              {
                type: "normal",
                weightG: 100_000,
                reps: 5,
                durationS: null,
                distanceM: null,
              },
            ],
          },
          {
            exerciseId: EX_ROW,
            supersetGroup: 1,
            restSeconds: 90,
            notes: null,
            sets: [
              {
                type: "normal",
                weightG: 80_000,
                reps: 8,
                durationS: null,
                distanceM: null,
              },
            ],
          },
          // Repeated exerciseId to verify ordered unique exerciseIds while exerciseCount stays 3.
          {
            exerciseId: EX_BENCH,
            supersetGroup: null,
            restSeconds: 60,
            notes: "Backoff",
            sets: [
              {
                type: "drop",
                weightG: 80_000,
                reps: 12,
                durationS: null,
                distanceM: null,
              },
            ],
          },
        ],
        syncError: true,
      });

      await tx.upsertRoutine({
        id: routineTieA,
        ownerId: SAM,
        updatedAt: "2026-12-10T09:00:00.000Z",
        name: "Lower A",
        folderId: folderA,
        position: 1,
        weekdays: [],
        rightSides: [],
        notes: null,
        exercises: [
          {
            exerciseId: EX_SQUAT,
            supersetGroup: null,
            restSeconds: 180,
            notes: null,
            sets: [
              {
                type: "normal",
                weightG: 120_000,
                reps: 5,
                durationS: null,
                distanceM: null,
              },
            ],
          },
        ],
        syncError: false,
      });

      await tx.upsertRoutine({
        id: routineUnfiled,
        ownerId: SAM,
        updatedAt: null,
        name: "Quick Full Body",
        folderId: null,
        position: 0,
        weekdays: [],
        rightSides: [],
        notes: "Express",
        exercises: [
          {
            exerciseId: EX_DEADLIFT,
            supersetGroup: null,
            restSeconds: 180,
            notes: null,
            sets: [],
          },
        ],
        syncError: false,
      });

      await tx.upsertRoutine({
        id: routineEmpty,
        ownerId: SAM,
        updatedAt: null,
        name: "Draft",
        folderId: folderB,
        position: 5,
        weekdays: [],
        rightSides: [],
        notes: null,
        exercises: [],
        syncError: false,
      });

      await h.riaWriter.createRoutine(tx, riaRoutine, {
        name: "Ria Push",
        folderId: riaFolder,
        position: 0,
        notes: null,
        exercises: [],
      });
    });

    const result = await h.store.read((db) =>
      readRoutines(db, { ownerId: SAM }),
    );

    expect(result.folders).toEqual([
      {
        id: folderA,
        name: "Strength",
        position: 0,
        updatedAt: "2026-12-09T10:00:00.000Z",
        routineCount: 1,
        syncError: true,
      },
      {
        id: folderB,
        name: "Hypertrophy",
        position: 0,
        updatedAt: "2026-12-10T10:00:00.000Z",
        routineCount: 2,
        syncError: false,
      },
      {
        id: folderLater,
        name: "Empty Folder",
        position: 2,
        updatedAt: null,
        routineCount: 0,
        syncError: false,
      },
    ]);

    expect(result.routines).toEqual([
      {
        id: routineUnfiled,
        name: "Quick Full Body",
        folderId: null,
        position: 0,
        notes: "Express",
        weekdays: [],
        updatedAt: null,
        exerciseCount: 1,
        setCount: 0,
        exerciseIds: [EX_DEADLIFT],
        syncError: false,
      },
      {
        id: routineTieA,
        name: "Lower A",
        folderId: folderA,
        position: 1,
        notes: null,
        weekdays: [],
        updatedAt: "2026-12-10T09:00:00.000Z",
        exerciseCount: 1,
        setCount: 1,
        exerciseIds: [EX_SQUAT],
        syncError: false,
      },
      {
        id: routineTieB,
        name: "Upper B",
        folderId: folderB,
        position: 1,
        notes: "Pause reps",
        weekdays: [1, 4],
        updatedAt: "2026-12-11T10:00:00.000Z",
        exerciseCount: 3,
        setCount: 4,
        exerciseIds: [EX_BENCH, EX_ROW],
        syncError: true,
      },
      {
        id: routineEmpty,
        name: "Draft",
        folderId: folderB,
        position: 5,
        notes: null,
        weekdays: [],
        updatedAt: null,
        exerciseCount: 0,
        setCount: 0,
        exerciseIds: [],
        syncError: false,
      },
    ]);

    // Owner isolation for Ria and unknown owner.
    const riaResult = await readRoutines(h.driver, { ownerId: RIA });
    expect(riaResult.folders.map((f) => f.id)).toEqual([riaFolder]);
    expect(riaResult.routines.map((r) => r.id)).toEqual([riaRoutine]);

    const unknownResult = await readRoutines(h.driver, {
      ownerId: h.nextId(),
    });
    expect(unknownResult).toEqual({ folders: [], routines: [] });

    h.raw.close();
  });

  it("normalizes routines pointing to a deleted or foreign folder to folderId: null", async () => {
    const h = await openHarness();
    const missingFolderId = h.nextId();
    const riaFolderId = h.nextId();
    const routineDeletedFolder = h.nextId();
    const routineForeignFolder = h.nextId();

    await h.store.transaction(async (tx) => {
      await h.riaWriter.createRoutineFolder(tx, riaFolderId, {
        name: "Ria Only",
        position: 0,
      });
      await tx.upsertRoutine({
        id: routineDeletedFolder,
        ownerId: SAM,
        updatedAt: null,
        name: "Orphaned Routine",
        folderId: missingFolderId,
        position: 0,
        weekdays: [],
        rightSides: [],
        notes: null,
        exercises: [],
        syncError: false,
      });
      await tx.upsertRoutine({
        id: routineForeignFolder,
        ownerId: SAM,
        updatedAt: null,
        name: "Foreign Folder Ref",
        folderId: riaFolderId,
        position: 1,
        weekdays: [],
        rightSides: [],
        notes: null,
        exercises: [],
        syncError: false,
      });
    });

    const list = await readRoutines(h.driver, { ownerId: SAM });
    expect(list.routines.map((r) => r.folderId)).toEqual([null, null]);

    const detail1 = await readRoutine(h.driver, {
      ownerId: SAM,
      routineId: routineDeletedFolder,
    });
    expect(detail1?.folderId).toBeNull();

    const detail2 = await readRoutine(h.driver, {
      ownerId: SAM,
      routineId: routineForeignFolder,
    });
    expect(detail2?.folderId).toBeNull();

    h.raw.close();
  });

  it("readRoutine returns full parsed exercises for owner and null for missing or foreign routine", async () => {
    const h = await openHarness();
    const folderId = h.nextId();
    const routineId = h.nextId();
    const riaRoutineId = h.nextId();

    const exercises = [
      {
        exerciseId: EX_BENCH,
        supersetGroup: 2,
        restSeconds: 150,
        notes: "Touch chest",
        sets: [
          {
            type: "warmup",
            weightG: 50_000,
            reps: 12,
            durationS: null,
            distanceM: null,
          },
          {
            type: "normal",
            weightG: 90_000,
            reps: 6,
            durationS: null,
            distanceM: null,
          },
        ],
      },
    ];

    await h.store.transaction(async (tx) => {
      await h.samWriter.createRoutineFolder(tx, folderId, {
        name: "PPL",
        position: 0,
      });
      await tx.upsertRoutine({
        id: routineId,
        ownerId: SAM,
        updatedAt: "2026-12-15T08:00:00.000Z",
        name: "Push Day",
        folderId,
        position: 0,
        weekdays: [],
        rightSides: [],
        notes: "Heavy bench focus",
        exercises,
        syncError: false,
      });
      await h.riaWriter.createRoutine(tx, riaRoutineId, {
        name: "Ria Secret",
        folderId: null,
        position: 0,
        notes: null,
        exercises: [],
      });
    });

    const detail = await h.store.read((db) =>
      readRoutine(db, { ownerId: SAM, routineId }),
    );
    expect(detail).toEqual({
      id: routineId,
      name: "Push Day",
      folderId,
      position: 0,
      notes: "Heavy bench focus",
      updatedAt: "2026-12-15T08:00:00.000Z",
      weekdays: [],
      rightSides: [],
      exercises,
      syncError: false,
    });

    // Wrong owner returns null.
    expect(
      await readRoutine(h.driver, { ownerId: SAM, routineId: riaRoutineId }),
    ).toBeNull();
    expect(await readRoutine(h.driver, { ownerId: RIA, routineId })).toBeNull();

    // Missing routine returns null.
    expect(
      await readRoutine(h.driver, { ownerId: SAM, routineId: h.nextId() }),
    ).toBeNull();

    h.raw.close();
  });

  it("answers all readRoutines and readRoutine queries via indexes with zero SCANs (alias-aware EXPLAIN QUERY PLAN)", async () => {
    const h = await openHarness();
    const folderId = h.nextId();
    const routineId = h.nextId();

    await h.store.transaction(async (tx) => {
      await h.samWriter.createRoutineFolder(tx, folderId, {
        name: "Split",
        position: 0,
      });
      await h.samWriter.createRoutine(tx, routineId, {
        name: "Day 1",
        folderId,
        position: 0,
        notes: null,
        exercises: [],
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

    await readRoutines(recording, { ownerId: SAM });
    await readRoutine(recording, { ownerId: SAM, routineId });

    // 2 queries for readRoutines + 2 queries for readRoutine (routine PK + folder PK check).
    expect(statements).toHaveLength(4);

    for (const sql of statements) {
      const placeholders = (sql.match(/\?/g) ?? []).map(() => "x");
      const plan = h.raw
        .prepare(`EXPLAIN QUERY PLAN ${sql}`)
        .all(...placeholders) as Array<{ detail: string }>;
      const details = plan.map((p) => p.detail);

      expect(details.length, sql).toBeGreaterThan(0);
      for (const detail of details) {
        // Alias-aware check: catches `SCAN t`, `SCAN routines`, `SCAN routine_folders`, etc.
        expect(/^SCAN\s+/.test(detail), `${detail}\n  in ${sql}`).toBe(false);
        expect(detail, `${detail}\n  in ${sql}`).not.toContain(
          "TEMP B-TREE FOR ORDER BY",
        );
      }
    }

    // Confirm specific index usage across the 4 queries.
    const plansBySql = statements.map((sql) => {
      const placeholders = (sql.match(/\?/g) ?? []).map(() => "x");
      const plan = h.raw
        .prepare(`EXPLAIN QUERY PLAN ${sql}`)
        .all(...placeholders) as Array<{ detail: string }>;
      return { sql, details: plan.map((p) => p.detail).join(" | ") };
    });

    expect(
      plansBySql.some((p) => p.details.includes("routine_folders_owner")),
    ).toBe(true);
    expect(plansBySql.some((p) => p.details.includes("routines_owner"))).toBe(
      true,
    );
    expect(
      plansBySql.some((p) => p.details.includes("sqlite_autoindex_routines_1")),
    ).toBe(true);
    expect(
      plansBySql.some((p) =>
        p.details.includes("sqlite_autoindex_routine_folders_1"),
      ),
    ).toBe(true);

    h.raw.close();
  });
});
