import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import {
  ActiveWorkoutExistsError,
  createLocalWriter,
  createNodeSqliteDriver,
  createRoutine,
  createRoutineFolder,
  deleteRoutine,
  deleteRoutineFolder,
  duplicateRoutine,
  libraryExerciseId,
  MAX_NOTES_LENGTH,
  MAX_OP_FIELDS_BYTES,
  MAX_ROUTINE_EXERCISES,
  MAX_ROUTINE_SETS_PER_EXERCISE,
  MAX_TITLE_LENGTH,
  type RoutineExerciseTemplate,
  RoutineFolderNotFoundError,
  RoutineNotFoundError,
  RoutineValidationError,
  readRoutine,
  readRoutines,
  renameRoutineFolder,
  reorderRoutines,
  type SqlDatabase,
  SqliteSyncStore,
  startWorkoutFromRoutine,
  type Uuid,
  updateRoutine,
  type Weekday,
} from "../index.ts";
import { inspectSqliteStore } from "../sqlite/testing.ts";

const SELF: Uuid = "0193c8a1-0000-7000-8000-000000000001";
const OTHER: Uuid = "0193c8a1-0000-7000-8000-000000000002";

const EX_BENCH = libraryExerciseId("Barbell_Bench_Press_-_Medium_Grip");
const EX_SQUAT = libraryExerciseId("Barbell_Squat");
const EX_DEADLIFT = libraryExerciseId("Barbell_Deadlift");
const EX_ROW = libraryExerciseId("Bent_Over_Barbell_Row");

function makeIdGen(prefix = "0193c8a1-0000-7000-8000-"): () => Uuid {
  let seq = 0;
  return () => `${prefix}${String(++seq).padStart(12, "0")}`;
}

function sampleExercises(): RoutineExerciseTemplate[] {
  return [
    {
      exerciseId: EX_BENCH,
      supersetGroup: 1,
      restSeconds: 120,
      notes: "Paused on chest",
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
          type: "drop",
          weightG: 80_000,
          reps: 8,
          durationS: null,
          distanceM: null,
        },
      ],
    },
  ];
}

async function openHarness() {
  const raw = new DatabaseSync(":memory:");
  const driver = createNodeSqliteDriver(raw);
  const store = await SqliteSyncStore.open(driver);
  const inspector = inspectSqliteStore(store, raw);
  const selfNextId = makeIdGen("0193c8a1-1000-7000-8000-");
  const otherNextId = makeIdGen("0193c8a1-2000-7000-8000-");
  const selfWriter = createLocalWriter({
    ownerId: SELF,
    generateId: selfNextId,
  });
  const otherWriter = createLocalWriter({
    ownerId: OTHER,
    generateId: otherNextId,
  });
  return {
    raw,
    driver,
    store,
    inspector,
    selfWriter,
    otherWriter,
    selfNextId,
    otherNextId,
  };
}

describe("routine folder CRUD", () => {
  it("creates, renames, and deletes folders, unassigning contained routines first in the same tx", async () => {
    const h = await openHarness();
    const f1 = h.selfNextId();
    const f2 = h.selfNextId();
    const r1 = h.selfNextId();
    const r2 = h.selfNextId();
    const rOtherFolder = h.selfNextId();

    const created1 = await h.store.transaction((tx) =>
      createRoutineFolder(tx, h.selfWriter, h.driver, {
        ownerId: SELF,
        folderId: f1,
        name: "  Push / Pull  ",
      }),
    );
    expect(created1).toEqual({
      folderId: f1,
      name: "Push / Pull",
      position: 0,
    });

    const created2 = await h.store.transaction((tx) =>
      createRoutineFolder(tx, h.selfWriter, h.driver, {
        ownerId: SELF,
        folderId: f2,
        name: "Legs",
      }),
    );
    expect(created2).toEqual({ folderId: f2, name: "Legs", position: 1 });

    // Rename folder 1
    const renamed = await h.store.transaction((tx) =>
      renameRoutineFolder(tx, h.selfWriter, {
        ownerId: SELF,
        folderId: f1,
        name: "  Upper Split  ",
      }),
    );
    expect(renamed).toEqual({
      folderId: f1,
      name: "Upper Split",
      position: 0,
    });

    // Put 2 routines in f1 and 1 in f2
    await h.store.transaction(async (tx) => {
      await createRoutine(tx, h.selfWriter, h.driver, {
        ownerId: SELF,
        routineId: r1,
        name: "Push",
        folderId: f1,
        exercises: sampleExercises(),
      });
      await createRoutine(tx, h.selfWriter, h.driver, {
        ownerId: SELF,
        routineId: r2,
        name: "Pull",
        folderId: f1,
        exercises: [],
      });
      await createRoutine(tx, h.selfWriter, h.driver, {
        ownerId: SELF,
        routineId: rOtherFolder,
        name: "Squat Day",
        folderId: f2,
        exercises: [],
      });
    });

    const outboxCountBeforeDelete = h.inspector.getOutbox().length;

    const deleted = await h.store.transaction((tx) =>
      deleteRoutineFolder(tx, h.selfWriter, {
        ownerId: SELF,
        folderId: f1,
      }),
    );
    expect(deleted).toEqual({
      folderId: f1,
      unassignedRoutineIds: [r1, r2],
    });

    // Verify outbox ops order: routine patches (folderId: null) precede the folder delete!
    const newOps = h.inspector.getOutbox().slice(outboxCountBeforeDelete);
    expect(
      newOps.map((op) => ({
        entity: op.entity,
        rowId: op.rowId,
        kind: op.kind,
        fields: op.fields,
      })),
    ).toEqual([
      {
        entity: "routine",
        rowId: r1,
        kind: "upsert",
        fields: { folderId: null },
      },
      {
        entity: "routine",
        rowId: r2,
        kind: "upsert",
        fields: { folderId: null },
      },
      {
        entity: "routineFolder",
        rowId: f1,
        kind: "delete",
        fields: null,
      },
    ]);

    // Verify routines still exist and are now unfiled; rOtherFolder stays in f2.
    const view = await readRoutines(h.driver, { ownerId: SELF });
    expect(view.folders.map((f) => f.id)).toEqual([f2]);
    expect(view.folders[0]?.routineCount).toBe(1);
    const byId = new Map(view.routines.map((r) => [r.id, r]));
    expect(byId.get(r1)?.folderId).toBeNull();
    expect(byId.get(r2)?.folderId).toBeNull();
    expect(byId.get(rOtherFolder)?.folderId).toBe(f2);

    h.raw.close();
  });

  it("rejects empty/too-long folder names and missing/foreign folders", async () => {
    const h = await openHarness();
    const otherFolderId = h.otherNextId();
    await h.store.transaction((tx) =>
      createRoutineFolder(tx, h.otherWriter, h.driver, {
        ownerId: OTHER,
        folderId: otherFolderId,
        name: "Other",
      }),
    );

    await expect(
      h.store.transaction((tx) =>
        createRoutineFolder(tx, h.selfWriter, h.driver, {
          ownerId: SELF,
          folderId: h.selfNextId(),
          name: "   ",
        }),
      ),
    ).rejects.toMatchObject({
      name: "RoutineValidationError",
      code: "ROUTINE_VALIDATION_ERROR",
      reason: "empty_name",
    });

    await expect(
      h.store.transaction((tx) =>
        createRoutineFolder(tx, h.selfWriter, h.driver, {
          ownerId: SELF,
          folderId: h.selfNextId(),
          name: "x".repeat(MAX_TITLE_LENGTH + 1),
        }),
      ),
    ).rejects.toMatchObject({
      name: "RoutineValidationError",
      reason: "name_too_long",
    });

    await expect(
      h.store.transaction((tx) =>
        renameRoutineFolder(tx, h.selfWriter, {
          ownerId: SELF,
          folderId: otherFolderId,
          name: "Stolen",
        }),
      ),
    ).rejects.toBeInstanceOf(RoutineFolderNotFoundError);

    await expect(
      h.store.transaction((tx) =>
        deleteRoutineFolder(tx, h.selfWriter, {
          ownerId: SELF,
          folderId: otherFolderId,
        }),
      ),
    ).rejects.toBeInstanceOf(RoutineFolderNotFoundError);

    await expect(
      h.store.transaction((tx) =>
        deleteRoutineFolder(tx, h.selfWriter, {
          ownerId: SELF,
          folderId: h.selfNextId(),
        }),
      ),
    ).rejects.toBeInstanceOf(RoutineFolderNotFoundError);

    h.raw.close();
  });
});

describe("routine CRUD, duplicate, and reorder", () => {
  it("creates, updates, duplicates, reorders, and deletes routines with proper positions and outbox ops", async () => {
    const h = await openHarness();
    const folderId = h.selfNextId();
    const r1 = h.selfNextId();
    const r2 = h.selfNextId();
    const rDup = h.selfNextId();

    await h.store.transaction((tx) =>
      createRoutineFolder(tx, h.selfWriter, h.driver, {
        ownerId: SELF,
        folderId,
        name: "Main",
      }),
    );

    const created1 = await h.store.transaction((tx) =>
      createRoutine(tx, h.selfWriter, h.driver, {
        ownerId: SELF,
        routineId: r1,
        name: "  Push A  ",
        folderId,
        notes: "Heavy pressing",
        exercises: sampleExercises(),
      }),
    );
    expect(created1).toEqual({
      routineId: r1,
      name: "Push A",
      folderId,
      position: 0,
      exerciseCount: 2,
      setCount: 3,
    });

    const created2 = await h.store.transaction((tx) =>
      createRoutine(tx, h.selfWriter, h.driver, {
        ownerId: SELF,
        routineId: r2,
        name: "Pull A",
        folderId,
        exercises: [],
      }),
    );
    expect(created2.position).toBe(1);

    // Duplicate r1 (default name + next position = 2 in same folder).
    const dup = await h.store.transaction((tx) =>
      duplicateRoutine(tx, h.selfWriter, h.driver, {
        ownerId: SELF,
        sourceRoutineId: r1,
        routineId: rDup,
      }),
    );
    expect(dup).toEqual({
      routineId: rDup,
      sourceRoutineId: r1,
      name: "Push A (Copy)",
      folderId,
      position: 2,
      exerciseCount: 2,
      setCount: 3,
    });

    const dupDetail = await readRoutine(h.driver, {
      ownerId: SELF,
      routineId: rDup,
    });
    expect(dupDetail?.notes).toBe("Heavy pressing");
    expect(dupDetail?.exercises).toEqual(sampleExercises());

    // Reorder [rDup, r2, r1]: rDup (2->0), r2 (1->1 unchanged!), r1 (0->2).
    const outboxBeforeReorder = h.inspector.getOutbox().length;
    const reordered = await h.store.transaction((tx) =>
      reorderRoutines(tx, h.selfWriter, h.driver, {
        ownerId: SELF,
        orderedRoutineIds: [rDup, r2, r1],
      }),
    );
    expect(reordered.updatedRoutineIds).toEqual([rDup, r1]);
    const reorderOps = h.inspector.getOutbox().slice(outboxBeforeReorder);
    expect(reorderOps).toHaveLength(2);
    expect(reorderOps.map((o) => [o.rowId, o.fields])).toEqual([
      [rDup, { position: 0 }],
      [r1, { position: 2 }],
    ]);

    // Update routine: move rDup to unfiled (folderId: null) -> auto-assigned position 0 among unfiled.
    const moved = await h.store.transaction((tx) =>
      updateRoutine(tx, h.selfWriter, h.driver, {
        ownerId: SELF,
        routineId: rDup,
        name: "  Push B  ",
        folderId: null,
        notes: null,
      }),
    );
    expect(moved).toEqual({
      routineId: rDup,
      name: "Push B",
      folderId: null,
      position: 0,
      exerciseCount: 2,
      setCount: 3,
    });

    // Empty updateRoutine (all optional fields omitted) emits no outbox op.
    const outboxBeforeNoop = h.inspector.getOutbox().length;
    const noopResult = await h.store.transaction((tx) =>
      updateRoutine(tx, h.selfWriter, h.driver, {
        ownerId: SELF,
        routineId: rDup,
      }),
    );
    expect(noopResult.name).toBe("Push B");
    expect(h.inspector.getOutbox().length).toBe(outboxBeforeNoop);

    // Delete r2
    const delResult = await h.store.transaction((tx) =>
      deleteRoutine(tx, h.selfWriter, {
        ownerId: SELF,
        routineId: r2,
      }),
    );
    expect(delResult).toEqual({ routineId: r2 });
    expect(
      await readRoutine(h.driver, { ownerId: SELF, routineId: r2 }),
    ).toBeNull();

    h.raw.close();
  });

  it("truncates long default duplicate names cleanly to MAX_TITLE_LENGTH and handles dangling source folderId", async () => {
    const h = await openHarness();
    const sourceId = h.selfNextId();
    const dupId = h.selfNextId();
    const missingFolderId = h.selfNextId();
    const maxName = "A".repeat(MAX_TITLE_LENGTH);

    await h.store.transaction(async (tx) => {
      await tx.upsertRoutine({
        id: sourceId,
        ownerId: SELF,
        updatedAt: null,
        name: maxName,
        folderId: missingFolderId,
        position: 0,
        weekdays: [],
        rightSides: [],
        notes: null,
        exercises: [],
        syncError: false,
      });
    });

    const dup = await h.store.transaction((tx) =>
      duplicateRoutine(tx, h.selfWriter, h.driver, {
        ownerId: SELF,
        sourceRoutineId: sourceId,
        routineId: dupId,
      }),
    );
    expect(dup.name.length).toBeLessThanOrEqual(MAX_TITLE_LENGTH);
    expect(dup.name.endsWith(" (Copy)")).toBe(true);
    expect(dup.folderId).toBeNull();
    expect(dup.position).toBe(1);

    // Emoji straddling the UTF-16 truncation boundary (index 92..93) must not leave a lone surrogate.
    const emojiSourceId = h.selfNextId();
    const emojiDupId = h.selfNextId();
    const emojiName = `${"A".repeat(92)}💪${"B".repeat(6)}`;
    expect(emojiName.length).toBe(MAX_TITLE_LENGTH);
    await h.store.transaction(async (tx) => {
      await tx.upsertRoutine({
        id: emojiSourceId,
        ownerId: SELF,
        updatedAt: null,
        name: emojiName,
        folderId: null,
        position: 5,
        weekdays: [],
        rightSides: [],
        notes: null,
        exercises: [],
        syncError: false,
      });
    });
    const emojiDup = await h.store.transaction((tx) =>
      duplicateRoutine(tx, h.selfWriter, h.driver, {
        ownerId: SELF,
        sourceRoutineId: emojiSourceId,
        routineId: emojiDupId,
      }),
    );
    expect(emojiDup.name.length).toBeLessThanOrEqual(MAX_TITLE_LENGTH);
    expect(emojiDup.name.endsWith(" (Copy)")).toBe(true);
    expect(emojiDup.name.isWellFormed()).toBe(true);
    expect(emojiDup.position).toBe(6);

    h.raw.close();
  });

  it("treats dangling-folder routines as unfiled when computing positions, updating, and reordering across folders", async () => {
    const h = await openHarness();
    const liveFolderA = h.selfNextId();
    const liveFolderB = h.selfNextId();
    const deletedFolderId = h.selfNextId();
    const dangling1 = h.selfNextId();
    const dangling2 = h.selfNextId();
    const newUnfiled = h.selfNextId();
    const inFolderA1 = h.selfNextId();
    const inFolderA2 = h.selfNextId();
    const inFolderB1 = h.selfNextId();
    const inFolderB2 = h.selfNextId();

    await h.store.transaction(async (tx) => {
      await createRoutineFolder(tx, h.selfWriter, h.driver, {
        ownerId: SELF,
        folderId: liveFolderA,
        name: "Folder A",
      });
      await createRoutineFolder(tx, h.selfWriter, h.driver, {
        ownerId: SELF,
        folderId: liveFolderB,
        name: "Folder B",
      });
      // Seed two routines pointing at a deleted folder at positions 0 and 1.
      await tx.upsertRoutine({
        id: dangling1,
        ownerId: SELF,
        updatedAt: null,
        name: "Dangling 1",
        folderId: deletedFolderId,
        position: 0,
        weekdays: [],
        rightSides: [],
        notes: null,
        exercises: [],
        syncError: false,
      });
      await tx.upsertRoutine({
        id: dangling2,
        ownerId: SELF,
        updatedAt: null,
        name: "Dangling 2",
        folderId: deletedFolderId,
        position: 1,
        weekdays: [],
        rightSides: [],
        notes: null,
        exercises: [],
        syncError: false,
      });
    });

    // Creating an unfiled routine must append AFTER the dangling routines (position 2, not 0).
    const createdUnfiled = await h.store.transaction((tx) =>
      createRoutine(tx, h.selfWriter, h.driver, {
        ownerId: SELF,
        routineId: newUnfiled,
        name: "New Unfiled",
        exercises: [],
      }),
    );
    expect(createdUnfiled.position).toBe(2);

    // Name-only update on a dangling-folder routine returns normalized folderId: null.
    const renamedDangling = await h.store.transaction((tx) =>
      updateRoutine(tx, h.selfWriter, h.driver, {
        ownerId: SELF,
        routineId: dangling1,
        name: "Dangling 1 Renamed",
      }),
    );
    expect(renamedDangling.folderId).toBeNull();
    expect(renamedDangling.position).toBe(0);

    // Reordering a subset of the displayed Unfiled group (dangling + null) must not collide.
    await h.store.transaction((tx) =>
      reorderRoutines(tx, h.selfWriter, h.driver, {
        ownerId: SELF,
        orderedRoutineIds: [dangling2, dangling1],
      }),
    );
    const unfiledAfter = (await readRoutines(h.driver, { ownerId: SELF }))
      .routines;
    expect(unfiledAfter.map((r) => [r.id, r.folderId, r.position])).toEqual([
      [dangling2, null, 0],
      [dangling1, null, 1],
      [newUnfiled, null, 2],
    ]);

    // Seed two routines each in Folder A and Folder B, then pass a mixed-folder reorder list.
    await h.store.transaction(async (tx) => {
      await createRoutine(tx, h.selfWriter, h.driver, {
        ownerId: SELF,
        routineId: inFolderA1,
        name: "A1",
        folderId: liveFolderA,
        exercises: [],
      });
      await createRoutine(tx, h.selfWriter, h.driver, {
        ownerId: SELF,
        routineId: inFolderA2,
        name: "A2",
        folderId: liveFolderA,
        exercises: [],
      });
      await createRoutine(tx, h.selfWriter, h.driver, {
        ownerId: SELF,
        routineId: inFolderB1,
        name: "B1",
        folderId: liveFolderB,
        exercises: [],
      });
      await createRoutine(tx, h.selfWriter, h.driver, {
        ownerId: SELF,
        routineId: inFolderB2,
        name: "B2",
        folderId: liveFolderB,
        exercises: [],
      });
    });

    // Passing unchanged folderId in updateRoutine emits no outbox op.
    const outboxBeforeSameFolder = h.inspector.getOutbox().length;
    await h.store.transaction((tx) =>
      updateRoutine(tx, h.selfWriter, h.driver, {
        ownerId: SELF,
        routineId: inFolderA1,
        folderId: liveFolderA,
      }),
    );
    expect(h.inspector.getOutbox().length).toBe(outboxBeforeSameFolder);

    // Mixed-folder reorder [inFolderA2, inFolderB2] promotes each to position 0 in its own folder
    // and shifts untouched siblings (inFolderA1, inFolderB1) to position 1 without collision.
    await h.store.transaction((tx) =>
      reorderRoutines(tx, h.selfWriter, h.driver, {
        ownerId: SELF,
        orderedRoutineIds: [inFolderA2, inFolderB2],
      }),
    );
    const allRoutines = (await readRoutines(h.driver, { ownerId: SELF }))
      .routines;
    const folderARoutines = allRoutines.filter(
      (r) => r.folderId === liveFolderA,
    );
    const folderBRoutines = allRoutines.filter(
      (r) => r.folderId === liveFolderB,
    );
    expect(folderARoutines.map((r) => [r.id, r.position])).toEqual([
      [inFolderA2, 0],
      [inFolderA1, 1],
    ]);
    expect(folderBRoutines.map((r) => [r.id, r.position])).toEqual([
      [inFolderB2, 0],
      [inFolderB1, 1],
    ]);

    h.raw.close();
  });

  it("doesn't count the days towards the size of a routine", async () => {
    const h = await openHarness();
    const exercisesOf = (pad: number): RoutineExerciseTemplate[] =>
      Array.from({ length: 16 }, (_, i) => ({
        exerciseId: EX_DEADLIFT,
        supersetGroup: null,
        restSeconds: 120,
        notes: "x".repeat(i === 0 ? pad : 850),
        sets: [],
      }));
    const bytesOf = (pad: number) =>
      JSON.stringify({
        name: "Full",
        folderId: null,
        position: 0,
        notes: null,
        exercises: exercisesOf(pad),
      }).length;
    const exercises = exercisesOf(MAX_OP_FIELDS_BYTES - bytesOf(0));
    const routineId = h.selfNextId();
    await h.store.transaction((tx) =>
      createRoutine(tx, h.selfWriter, h.driver, {
        ownerId: SELF,
        routineId,
        name: "Full",
        exercises,
        weekdays: [1, 2, 3, 4, 5, 6, 7],
      }),
    );
    const outbox = await h.store.transaction((tx) => tx.listOutbox());
    expect(JSON.stringify(outbox.at(-2)?.fields)).toHaveLength(
      MAX_OP_FIELDS_BYTES,
    );
    expect(outbox.at(-1)?.fields).toEqual({ weekdays: [1, 2, 3, 4, 5, 6, 7] });
  });

  it("enforces all validation limits, MAX_OP_FIELDS_BYTES, and ownership checks", async () => {
    const h = await openHarness();
    const otherFolderId = h.otherNextId();
    const otherRoutineId = h.otherNextId();
    const selfRoutineId = h.selfNextId();

    await h.store.transaction(async (tx) => {
      await createRoutineFolder(tx, h.otherWriter, h.driver, {
        ownerId: OTHER,
        folderId: otherFolderId,
        name: "Other Folder",
      });
      await createRoutine(tx, h.otherWriter, h.driver, {
        ownerId: OTHER,
        routineId: otherRoutineId,
        name: "Other Routine",
        folderId: otherFolderId,
        exercises: [],
      });
      await createRoutine(tx, h.selfWriter, h.driver, {
        ownerId: SELF,
        routineId: selfRoutineId,
        name: "Valid",
        exercises: [],
      });
    });

    // Empty trimmed name
    await expect(
      h.store.transaction((tx) =>
        createRoutine(tx, h.selfWriter, h.driver, {
          ownerId: SELF,
          routineId: h.selfNextId(),
          name: "   \t\n ",
          exercises: [],
        }),
      ),
    ).rejects.toMatchObject({
      code: "ROUTINE_VALIDATION_ERROR",
      reason: "empty_name",
    });

    // Name too long
    await expect(
      h.store.transaction((tx) =>
        createRoutine(tx, h.selfWriter, h.driver, {
          ownerId: SELF,
          routineId: h.selfNextId(),
          name: "R".repeat(MAX_TITLE_LENGTH + 1),
          exercises: [],
        }),
      ),
    ).rejects.toMatchObject({
      code: "ROUTINE_VALIDATION_ERROR",
      reason: "name_too_long",
    });

    // Notes too long
    await expect(
      h.store.transaction((tx) =>
        createRoutine(tx, h.selfWriter, h.driver, {
          ownerId: SELF,
          routineId: h.selfNextId(),
          name: "Long notes",
          notes: "n".repeat(MAX_NOTES_LENGTH + 1),
          exercises: [],
        }),
      ),
    ).rejects.toMatchObject({
      code: "ROUTINE_VALIDATION_ERROR",
      reason: "notes_too_long",
    });

    // Foreign folderId on create and update
    await expect(
      h.store.transaction((tx) =>
        createRoutine(tx, h.selfWriter, h.driver, {
          ownerId: SELF,
          routineId: h.selfNextId(),
          name: "Bad Folder",
          folderId: otherFolderId,
          exercises: [],
        }),
      ),
    ).rejects.toBeInstanceOf(RoutineFolderNotFoundError);

    await expect(
      h.store.transaction((tx) =>
        updateRoutine(tx, h.selfWriter, h.driver, {
          ownerId: SELF,
          routineId: selfRoutineId,
          folderId: otherFolderId,
        }),
      ),
    ).rejects.toBeInstanceOf(RoutineFolderNotFoundError);

    // Too many exercises (> MAX_ROUTINE_EXERCISES)
    const tooManyExercises: RoutineExerciseTemplate[] = Array.from(
      { length: MAX_ROUTINE_EXERCISES + 1 },
      () => ({
        exerciseId: EX_BENCH,
        supersetGroup: null,
        restSeconds: null,
        notes: null,
        sets: [],
      }),
    );
    await expect(
      h.store.transaction((tx) =>
        createRoutine(tx, h.selfWriter, h.driver, {
          ownerId: SELF,
          routineId: h.selfNextId(),
          name: "Too Many Ex",
          exercises: tooManyExercises,
        }),
      ),
    ).rejects.toMatchObject({
      code: "ROUTINE_VALIDATION_ERROR",
      reason: "too_many_exercises",
    });

    // Too many sets per exercise (> MAX_ROUTINE_SETS_PER_EXERCISE)
    const tooManySets: RoutineExerciseTemplate[] = [
      {
        exerciseId: EX_SQUAT,
        supersetGroup: null,
        restSeconds: null,
        notes: null,
        sets: Array.from({ length: MAX_ROUTINE_SETS_PER_EXERCISE + 1 }, () => ({
          type: "normal",
          weightG: 100_000,
          reps: 5,
          durationS: null,
          distanceM: null,
        })),
      },
    ];
    await expect(
      h.store.transaction((tx) =>
        createRoutine(tx, h.selfWriter, h.driver, {
          ownerId: SELF,
          routineId: h.selfNextId(),
          name: "Too Many Sets",
          exercises: tooManySets,
        }),
      ),
    ).rejects.toMatchObject({
      code: "ROUTINE_VALIDATION_ERROR",
      reason: "too_many_sets",
    });

    // Exceeds MAX_OP_FIELDS_BYTES (16 KiB) while staying within exercise/set count caps
    const hugePayloadExercises: RoutineExerciseTemplate[] = Array.from(
      { length: 20 },
      () => ({
        exerciseId: EX_DEADLIFT,
        supersetGroup: null,
        restSeconds: 120,
        notes: "x".repeat(1000),
        sets: [
          {
            type: "normal",
            weightG: 100_000,
            reps: 5,
            durationS: null,
            distanceM: null,
          },
        ],
      }),
    );
    expect(
      new TextEncoder().encode(JSON.stringify(hugePayloadExercises)).length,
    ).toBeGreaterThan(MAX_OP_FIELDS_BYTES);

    await expect(
      h.store.transaction((tx) =>
        createRoutine(tx, h.selfWriter, h.driver, {
          ownerId: SELF,
          routineId: h.selfNextId(),
          name: "Huge Routine",
          exercises: hugePayloadExercises,
        }),
      ),
    ).rejects.toMatchObject({
      code: "ROUTINE_VALIDATION_ERROR",
      reason: "payload_too_large",
    });

    await expect(
      h.store.transaction((tx) =>
        updateRoutine(tx, h.selfWriter, h.driver, {
          ownerId: SELF,
          routineId: selfRoutineId,
          exercises: hugePayloadExercises,
        }),
      ),
    ).rejects.toMatchObject({
      code: "ROUTINE_VALIDATION_ERROR",
      reason: "payload_too_large",
    });

    // Invalid set type and bounds
    await expect(
      h.store.transaction((tx) =>
        createRoutine(tx, h.selfWriter, h.driver, {
          ownerId: SELF,
          routineId: h.selfNextId(),
          name: "Bad Set",
          exercises: [
            {
              exerciseId: EX_BENCH,
              supersetGroup: null,
              restSeconds: null,
              notes: null,
              sets: [
                {
                  type: "bogus",
                  weightG: 100_000,
                  reps: 5,
                  durationS: null,
                  distanceM: null,
                },
              ],
            },
          ],
        }),
      ),
    ).rejects.toMatchObject({
      code: "ROUTINE_VALIDATION_ERROR",
      reason: "invalid_set",
    });

    // Invalid position on update (negative and > int32 max)
    await expect(
      h.store.transaction((tx) =>
        updateRoutine(tx, h.selfWriter, h.driver, {
          ownerId: SELF,
          routineId: selfRoutineId,
          position: -1,
        }),
      ),
    ).rejects.toMatchObject({
      code: "ROUTINE_VALIDATION_ERROR",
      reason: "invalid_position",
    });

    await expect(
      h.store.transaction((tx) =>
        updateRoutine(tx, h.selfWriter, h.driver, {
          ownerId: SELF,
          routineId: selfRoutineId,
          position: 2_147_483_648,
        }),
      ),
    ).rejects.toMatchObject({
      code: "ROUTINE_VALIDATION_ERROR",
      reason: "invalid_position",
    });

    // Rejects embedded NUL bytes in folder name, routine name, routine notes, and exercise notes.
    await expect(
      h.store.transaction((tx) =>
        createRoutineFolder(tx, h.selfWriter, h.driver, {
          ownerId: SELF,
          folderId: h.selfNextId(),
          name: "Bad\u0000Folder",
        }),
      ),
    ).rejects.toMatchObject({
      code: "ROUTINE_VALIDATION_ERROR",
      reason: "invalid_text",
    });

    await expect(
      h.store.transaction((tx) =>
        createRoutine(tx, h.selfWriter, h.driver, {
          ownerId: SELF,
          routineId: h.selfNextId(),
          name: "Push\u0000Day",
          exercises: [],
        }),
      ),
    ).rejects.toMatchObject({
      code: "ROUTINE_VALIDATION_ERROR",
      reason: "invalid_text",
    });

    await expect(
      h.store.transaction((tx) =>
        createRoutine(tx, h.selfWriter, h.driver, {
          ownerId: SELF,
          routineId: h.selfNextId(),
          name: "Valid Name",
          notes: "Line 1\u0000Line 2",
          exercises: [],
        }),
      ),
    ).rejects.toMatchObject({
      code: "ROUTINE_VALIDATION_ERROR",
      reason: "invalid_text",
    });

    await expect(
      h.store.transaction((tx) =>
        createRoutine(tx, h.selfWriter, h.driver, {
          ownerId: SELF,
          routineId: h.selfNextId(),
          name: "Valid Name",
          exercises: [
            {
              exerciseId: EX_BENCH,
              supersetGroup: null,
              restSeconds: null,
              notes: "Cue\u0000bad",
              sets: [],
            },
          ],
        }),
      ),
    ).rejects.toMatchObject({
      code: "ROUTINE_VALIDATION_ERROR",
      reason: "invalid_text",
    });

    // Rejects derived position overflow past INT32_MAX for both routines and folders.
    const maxFolderId = h.selfNextId();
    await h.store.transaction(async (tx) => {
      await tx.upsertRoutineFolder({
        id: maxFolderId,
        ownerId: SELF,
        updatedAt: null,
        name: "At Int32 Max",
        position: 2_147_483_647,
        syncError: false,
      });
      await tx.upsertRoutine({
        id: h.selfNextId(),
        ownerId: SELF,
        updatedAt: null,
        name: "Folder Routine At Int32 Max",
        folderId: maxFolderId,
        position: 2_147_483_647,
        weekdays: [],
        rightSides: [],
        notes: null,
        exercises: [],
        syncError: false,
      });
    });

    await expect(
      h.store.transaction((tx) =>
        createRoutineFolder(tx, h.selfWriter, h.driver, {
          ownerId: SELF,
          folderId: h.selfNextId(),
          name: "Overflow Folder",
        }),
      ),
    ).rejects.toMatchObject({
      code: "ROUTINE_VALIDATION_ERROR",
      reason: "invalid_position",
    });

    await expect(
      h.store.transaction((tx) =>
        createRoutine(tx, h.selfWriter, h.driver, {
          ownerId: SELF,
          routineId: h.selfNextId(),
          name: "Overflow Folder Routine",
          folderId: maxFolderId,
          exercises: [],
        }),
      ),
    ).rejects.toMatchObject({
      code: "ROUTINE_VALIDATION_ERROR",
      reason: "invalid_position",
    });

    await h.store.transaction((tx) =>
      updateRoutine(tx, h.selfWriter, h.driver, {
        ownerId: SELF,
        routineId: selfRoutineId,
        position: 2_147_483_647,
      }),
    );

    await expect(
      h.store.transaction((tx) =>
        createRoutine(tx, h.selfWriter, h.driver, {
          ownerId: SELF,
          routineId: h.selfNextId(),
          name: "Overflow Unfiled Routine",
          exercises: [],
        }),
      ),
    ).rejects.toMatchObject({
      code: "ROUTINE_VALIDATION_ERROR",
      reason: "invalid_position",
    });

    // Server parity: non-UUID exerciseId and out-of-int32 supersetGroup
    await expect(
      h.store.transaction((tx) =>
        createRoutine(tx, h.selfWriter, h.driver, {
          ownerId: SELF,
          routineId: h.selfNextId(),
          name: "Bad Exercise UUID",
          exercises: [
            {
              exerciseId: "not-a-uuid",
              supersetGroup: null,
              restSeconds: null,
              notes: null,
              sets: [],
            },
          ],
        }),
      ),
    ).rejects.toMatchObject({
      code: "ROUTINE_VALIDATION_ERROR",
      reason: "invalid_exercise",
    });

    await expect(
      h.store.transaction((tx) =>
        createRoutine(tx, h.selfWriter, h.driver, {
          ownerId: SELF,
          routineId: h.selfNextId(),
          name: "Bad Superset Int32",
          exercises: [
            {
              exerciseId: EX_BENCH,
              supersetGroup: 2_147_483_648,
              restSeconds: null,
              notes: null,
              sets: [],
            },
          ],
        }),
      ),
    ).rejects.toMatchObject({
      code: "ROUTINE_VALIDATION_ERROR",
      reason: "invalid_exercise",
    });

    // Ownership checks on update, delete, duplicate, reorder
    await expect(
      h.store.transaction((tx) =>
        updateRoutine(tx, h.selfWriter, h.driver, {
          ownerId: SELF,
          routineId: otherRoutineId,
          name: "Hijack",
        }),
      ),
    ).rejects.toBeInstanceOf(RoutineNotFoundError);

    await expect(
      h.store.transaction((tx) =>
        deleteRoutine(tx, h.selfWriter, {
          ownerId: SELF,
          routineId: otherRoutineId,
        }),
      ),
    ).rejects.toBeInstanceOf(RoutineNotFoundError);

    await expect(
      h.store.transaction((tx) =>
        duplicateRoutine(tx, h.selfWriter, h.driver, {
          ownerId: SELF,
          sourceRoutineId: otherRoutineId,
          routineId: h.selfNextId(),
        }),
      ),
    ).rejects.toBeInstanceOf(RoutineNotFoundError);

    await expect(
      h.store.transaction((tx) =>
        reorderRoutines(tx, h.selfWriter, h.driver, {
          ownerId: SELF,
          orderedRoutineIds: [selfRoutineId, otherRoutineId],
        }),
      ),
    ).rejects.toBeInstanceOf(RoutineNotFoundError);

    await expect(
      h.store.transaction((tx) =>
        reorderRoutines(tx, h.selfWriter, h.driver, {
          ownerId: SELF,
          orderedRoutineIds: [selfRoutineId, selfRoutineId],
        }),
      ),
    ).rejects.toBeInstanceOf(RoutineValidationError);

    h.raw.close();
  });

  it("reorderRoutines preserves omitted same-folder routines cleanly without position collisions", async () => {
    const h = await openHarness();
    const r1 = h.selfNextId();
    const r2 = h.selfNextId();
    const r3 = h.selfNextId();

    await h.store.transaction(async (tx) => {
      // Simulate concurrent tie at position 0 for r3.
      await createRoutine(tx, h.selfWriter, h.driver, {
        ownerId: SELF,
        routineId: r1,
        name: "R1",
        exercises: [],
      });
      await createRoutine(tx, h.selfWriter, h.driver, {
        ownerId: SELF,
        routineId: r2,
        name: "R2",
        exercises: [],
      });
      await tx.upsertRoutine({
        id: r3,
        ownerId: SELF,
        updatedAt: null,
        name: "R3",
        folderId: null,
        position: 0,
        weekdays: [],
        rightSides: [],
        notes: null,
        exercises: [],
        syncError: false,
      });
    });

    await h.store.transaction((tx) =>
      reorderRoutines(tx, h.selfWriter, h.driver, {
        ownerId: SELF,
        orderedRoutineIds: [r2, r1],
      }),
    );

    const view = await readRoutines(h.driver, { ownerId: SELF });
    expect(view.routines.map((r) => [r.id, r.position])).toEqual([
      [r2, 0],
      [r1, 1],
      [r3, 2],
    ]);

    h.raw.close();
  });
});

describe("startWorkoutFromRoutine", () => {
  it("creates workout, exercise entries, and planned sets from an owned routine", async () => {
    const h = await openHarness();
    const routineId = h.selfNextId();
    const workoutId = h.selfNextId();
    const startedAt = "2026-12-20T08:30:00.000Z";

    // Finished workout for SELF and active workout for OTHER must NOT block starting.
    await h.store.transaction(async (tx) => {
      await h.selfWriter.createWorkout(tx, h.selfNextId(), {
        title: "Yesterday",
        startedAt: "2026-12-19T08:00:00.000Z",
        finishedAt: "2026-12-19T09:00:00.000Z",
      });
      await h.otherWriter.createWorkout(tx, h.otherNextId(), {
        title: "Other Live",
        startedAt: "2026-12-20T08:00:00.000Z",
        finishedAt: null,
      });
      await createRoutine(tx, h.selfWriter, h.driver, {
        ownerId: SELF,
        routineId,
        name: "Upper Power",
        notes: "Private routine note",
        exercises: [
          {
            exerciseId: EX_BENCH,
            supersetGroup: 1,
            restSeconds: 150,
            notes: "Control pause",
            sets: [
              {
                type: "warmup",
                weightG: 60_000,
                reps: 10,
                durationS: null,
                distanceM: null,
              },
              {
                type: "failure",
                weightG: 105_000,
                reps: 5,
                durationS: null,
                distanceM: null,
              },
            ],
          },
          {
            exerciseId: EX_SQUAT,
            supersetGroup: null,
            restSeconds: 180,
            notes: null,
            sets: [
              {
                type: "normal",
                weightG: null,
                reps: null,
                durationS: 45,
                distanceM: 100,
              },
            ],
          },
        ],
      });
    });

    const result = await h.store.transaction((tx) =>
      startWorkoutFromRoutine(tx, h.selfWriter, h.driver, {
        ownerId: SELF,
        routineId,
        workoutId,
        startedAt,
        nextId: h.selfNextId,
      }),
    );

    expect(result).toEqual({
      workoutId,
      routineId,
      entryCount: 2,
      setCount: 3,
    });

    const workout = h.inspector.getWorkout(workoutId);
    expect(workout).toMatchObject({
      id: workoutId,
      ownerId: SELF,
      title: "Upper Power",
      notes: null,
      startedAt,
      finishedAt: null,
      routineId,
      source: "app",
    });

    const entries = h.inspector.listEntries(workoutId);
    expect(entries).toHaveLength(2);
    expect(entries[0]).toMatchObject({
      workoutId,
      exerciseId: EX_BENCH,
      position: 0,
      supersetGroup: 1,
      restSeconds: 150,
      notes: "Control pause",
    });
    expect(entries[1]).toMatchObject({
      workoutId,
      exerciseId: EX_SQUAT,
      position: 1,
      supersetGroup: null,
      restSeconds: 180,
      notes: null,
    });

    const sets = h.inspector.listSets(workoutId);
    expect(sets).toHaveLength(3);
    const entry0Sets = sets.filter((s) => s.entryId === entries[0]?.id);
    const entry1Sets = sets.filter((s) => s.entryId === entries[1]?.id);
    expect(
      entry0Sets.map((s) => ({
        position: s.position,
        type: s.type,
        weightG: s.weightG,
        reps: s.reps,
        durationS: s.durationS,
        distanceM: s.distanceM,
        rpe: s.rpe,
        completedAt: s.completedAt,
        prKinds: s.prKinds,
      })),
    ).toEqual([
      {
        position: 0,
        type: "warmup",
        weightG: 60_000,
        reps: 10,
        durationS: null,
        distanceM: null,
        rpe: null,
        completedAt: null,
        prKinds: [],
      },
      {
        position: 1,
        type: "failure",
        weightG: 105_000,
        reps: 5,
        durationS: null,
        distanceM: null,
        rpe: null,
        completedAt: null,
        prKinds: [],
      },
    ]);
    expect(
      entry1Sets.map((s) => ({
        position: s.position,
        type: s.type,
        weightG: s.weightG,
        reps: s.reps,
        durationS: s.durationS,
        distanceM: s.distanceM,
        rpe: s.rpe,
        completedAt: s.completedAt,
        prKinds: s.prKinds,
      })),
    ).toEqual([
      {
        position: 0,
        type: "normal",
        weightG: null,
        reps: null,
        durationS: 45,
        distanceM: 100,
        rpe: null,
        completedAt: null,
        prKinds: [],
      },
    ]);

    h.raw.close();
  });

  it("throws ActiveWorkoutExistsError with existingWorkoutId when an active workout is already in progress", async () => {
    const h = await openHarness();
    const activeWorkoutId = h.selfNextId();
    const routineId = h.selfNextId();

    await h.store.transaction(async (tx) => {
      await h.selfWriter.createWorkout(tx, activeWorkoutId, {
        title: "In Progress",
        startedAt: "2026-12-20T08:00:00.000Z",
        finishedAt: null,
      });
      await createRoutine(tx, h.selfWriter, h.driver, {
        ownerId: SELF,
        routineId,
        name: "Push",
        exercises: sampleExercises(),
      });
    });

    const outboxBefore = h.inspector.getOutbox().length;

    let caught: unknown;
    try {
      await h.store.transaction((tx) =>
        startWorkoutFromRoutine(tx, h.selfWriter, h.driver, {
          ownerId: SELF,
          routineId,
          workoutId: h.selfNextId(),
          startedAt: "2026-12-20T09:00:00.000Z",
          nextId: h.selfNextId,
        }),
      );
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(ActiveWorkoutExistsError);
    expect((caught as ActiveWorkoutExistsError).code).toBe(
      "ACTIVE_WORKOUT_EXISTS",
    );
    expect((caught as ActiveWorkoutExistsError).existingWorkoutId).toBe(
      activeWorkoutId,
    );
    expect(h.inspector.getOutbox().length).toBe(outboxBefore);

    h.raw.close();
  });

  it("starts with the owner's default for who can see it, in the create itself", async () => {
    for (const { byDefault, override, hidden, field } of [
      { byDefault: true, hidden: true, field: true },
      { byDefault: false, hidden: false, field: undefined },
      { byDefault: true, override: false, hidden: false, field: false },
      { byDefault: false, override: true, hidden: true, field: true },
    ]) {
      const h = await openHarness();
      const routineId = h.selfNextId();
      const workoutId = h.selfNextId();
      await h.store.transaction(async (tx) => {
        await h.selfWriter.patchProfile(tx, { privateByDefault: byDefault });
        await createRoutine(tx, h.selfWriter, h.driver, {
          ownerId: SELF,
          routineId,
          name: "Push",
          exercises: sampleExercises(),
        });
        await startWorkoutFromRoutine(tx, h.selfWriter, h.driver, {
          ownerId: SELF,
          routineId,
          workoutId,
          startedAt: "2026-12-20T09:00:00.000Z",
          nextId: h.selfNextId,
          private: override,
        });
      });
      expect(h.inspector.getWorkout(workoutId)?.private).toBe(hidden);
      const [create] = h.inspector
        .getOutbox()
        .filter((op) => op.rowId === workoutId);
      expect(create?.fields?.private).toBe(field);
      h.raw.close();
    }
  });

  it("throws RoutineNotFoundError for missing or foreign routine", async () => {
    const h = await openHarness();
    const otherRoutineId = h.otherNextId();

    await h.store.transaction((tx) =>
      createRoutine(tx, h.otherWriter, h.driver, {
        ownerId: OTHER,
        routineId: otherRoutineId,
        name: "Other Routine",
        exercises: sampleExercises(),
      }),
    );

    await expect(
      h.store.transaction((tx) =>
        startWorkoutFromRoutine(tx, h.selfWriter, h.driver, {
          ownerId: SELF,
          routineId: otherRoutineId,
          workoutId: h.selfNextId(),
          startedAt: "2026-12-20T09:00:00.000Z",
          nextId: h.selfNextId,
        }),
      ),
    ).rejects.toBeInstanceOf(RoutineNotFoundError);

    await expect(
      h.store.transaction((tx) =>
        startWorkoutFromRoutine(tx, h.selfWriter, h.driver, {
          ownerId: SELF,
          routineId: h.selfNextId(),
          workoutId: h.selfNextId(),
          startedAt: "2026-12-20T09:00:00.000Z",
          nextId: h.selfNextId,
        }),
      ),
    ).rejects.toBeInstanceOf(RoutineNotFoundError);

    h.raw.close();
  });

  it("runs all routine mutation queries (including tx reads and folder deletion) via indexes with zero SCANs", async () => {
    const raw = new DatabaseSync(":memory:");
    const baseDriver = createNodeSqliteDriver(raw);
    const statements: string[] = [];
    let capture = false;
    const recording: SqlDatabase = {
      ...baseDriver,
      get: (sql, params) => {
        if (capture) statements.push(sql);
        return baseDriver.get(sql, params);
      },
      all: (sql, params) => {
        if (capture) statements.push(sql);
        return baseDriver.all(sql, params);
      },
    };
    // Pass recording driver into SqliteSyncStore.open so tx reads (getRoutine,
    // getRoutineFolder, listRoutinesByFolder, etc.) are also captured.
    const store = await SqliteSyncStore.open(recording);
    const selfNextId = makeIdGen("0193c8a1-3000-7000-8000-");
    const selfWriter = createLocalWriter({
      ownerId: SELF,
      generateId: selfNextId,
    });

    const folderId = selfNextId();
    const deleteFolderId = selfNextId();
    const r1 = selfNextId();
    const r2 = selfNextId();
    const rUnfiled = selfNextId();
    const rInDeletedFolder = selfNextId();
    const workoutId = selfNextId();

    capture = true;
    await store.transaction(async (tx) => {
      await createRoutineFolder(tx, selfWriter, recording, {
        ownerId: SELF,
        folderId,
        name: "F1",
      });
      await createRoutineFolder(tx, selfWriter, recording, {
        ownerId: SELF,
        folderId: deleteFolderId,
        name: "F2 To Delete",
      });
      await createRoutine(tx, selfWriter, recording, {
        ownerId: SELF,
        routineId: r1,
        name: "R1",
        folderId,
        exercises: sampleExercises(),
      });
      await createRoutine(tx, selfWriter, recording, {
        ownerId: SELF,
        routineId: rInDeletedFolder,
        name: "R In Deleted Folder",
        folderId: deleteFolderId,
        exercises: [],
      });
      await createRoutine(tx, selfWriter, recording, {
        ownerId: SELF,
        routineId: rUnfiled,
        name: "R Unfiled",
        exercises: [],
      });
      await duplicateRoutine(tx, selfWriter, recording, {
        ownerId: SELF,
        sourceRoutineId: r1,
        routineId: r2,
      });
      await updateRoutine(tx, selfWriter, recording, {
        ownerId: SELF,
        routineId: r2,
        folderId: null,
      });
      await reorderRoutines(tx, selfWriter, recording, {
        ownerId: SELF,
        orderedRoutineIds: [r2, rUnfiled],
      });
      await deleteRoutineFolder(tx, selfWriter, {
        ownerId: SELF,
        folderId: deleteFolderId,
      });
      await startWorkoutFromRoutine(tx, selfWriter, recording, {
        ownerId: SELF,
        routineId: r1,
        workoutId,
        startedAt: "2026-12-20T09:00:00.000Z",
        nextId: selfNextId,
      });
    });
    capture = false;

    expect(statements.length).toBeGreaterThan(0);
    let sawRoutinesFolderIndex = false;
    for (const sql of new Set(statements)) {
      const placeholders = (sql.match(/\?/g) ?? []).map(() => "x");
      const plan = raw
        .prepare(`EXPLAIN QUERY PLAN ${sql}`)
        .all(...placeholders) as Array<{ detail: string }>;
      for (const { detail } of plan) {
        expect(/^SCAN\s+/.test(detail), `${detail}\n  in ${sql}`).toBe(false);
        if (detail.includes("routines_folder")) {
          sawRoutinesFolderIndex = true;
        }
      }
    }
    expect(sawRoutinesFolderIndex).toBe(true);

    raw.close();
  });
});

describe("routine weekdays", () => {
  it("keeps days through folder moves, reorders, renames and workout starts, and copies them", async () => {
    const h = await openHarness();
    const id = h.selfNextId();
    const second = h.selfNextId();
    const folderId = h.selfNextId();
    const copyId = h.selfNextId();
    const days = async (routineId: Uuid) =>
      (await readRoutine(h.driver, { ownerId: SELF, routineId }))?.weekdays;

    await h.store.transaction(async (tx) => {
      await createRoutine(tx, h.selfWriter, h.driver, {
        ownerId: SELF,
        routineId: id,
        name: "Push",
        exercises: sampleExercises(),
        weekdays: [4, 1],
      });
      await createRoutine(tx, h.selfWriter, h.driver, {
        ownerId: SELF,
        routineId: second,
        name: "Pull",
        exercises: [],
      });
      await createRoutineFolder(tx, h.selfWriter, h.driver, {
        ownerId: SELF,
        folderId,
        name: "Split",
      });
      await updateRoutine(tx, h.selfWriter, h.driver, {
        ownerId: SELF,
        routineId: id,
        folderId,
        name: "Push A",
      });
    });
    expect(await days(id)).toEqual([1, 4]);

    await h.store.transaction(async (tx) => {
      await deleteRoutineFolder(tx, h.selfWriter, { ownerId: SELF, folderId });
      await reorderRoutines(tx, h.selfWriter, h.driver, {
        ownerId: SELF,
        orderedRoutineIds: [second, id],
      });
      await duplicateRoutine(tx, h.selfWriter, h.driver, {
        ownerId: SELF,
        sourceRoutineId: id,
        routineId: copyId,
      });
      await startWorkoutFromRoutine(tx, h.selfWriter, h.driver, {
        ownerId: SELF,
        routineId: id,
        workoutId: h.selfNextId(),
        startedAt: "2026-12-15T09:00:00.000Z",
        nextId: h.selfNextId,
      });
    });
    expect(await days(id)).toEqual([1, 4]);
    expect(await days(copyId)).toEqual([1, 4]);
    expect(await days(second)).toEqual([]);

    // Only setting the days queues them, each time in an op of its own.
    const dayOps = h.inspector
      .getOutbox()
      .filter((op) => op.fields && "weekdays" in op.fields);
    expect(dayOps.map((op) => [op.rowId, op.fields])).toEqual([
      [id, { weekdays: [1, 4] }],
      [copyId, { weekdays: [1, 4] }],
    ]);
    h.raw.close();
  });

  it("writes days only when they change, apart from other edits, and rejects bad ones", async () => {
    const h = await openHarness();
    const routineId = h.selfNextId();
    await h.store.transaction((tx) =>
      createRoutine(tx, h.selfWriter, h.driver, {
        ownerId: SELF,
        routineId,
        name: "Push",
        exercises: [],
        weekdays: [1, 4],
      }),
    );
    const update = (name: string, weekdays: Weekday[]) =>
      h.store.transaction((tx) =>
        updateRoutine(tx, h.selfWriter, h.driver, {
          ownerId: SELF,
          routineId,
          name,
          weekdays,
        }),
      );
    const before = h.inspector.getOutbox().length;
    await update("Push", [4, 1]);
    expect(
      h.inspector
        .getOutbox()
        .slice(before)
        .some((op) => op.fields && "weekdays" in op.fields),
    ).toBe(false);

    const next = h.inspector.getOutbox().length;
    await update("Push B", []);
    const ops = h.inspector.getOutbox().slice(next);
    expect(ops).toHaveLength(2);
    expect(ops[0]?.fields).not.toHaveProperty("weekdays");
    expect(ops[1]?.fields).toEqual({ weekdays: [] });

    for (const bad of [[1, 1], [0], [8], [1.5]]) {
      await expect(update("Push", bad as Weekday[])).rejects.toMatchObject({
        reason: "invalid_weekdays",
      });
    }
    h.raw.close();
  });
});
