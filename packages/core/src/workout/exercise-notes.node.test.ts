import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import {
  copyFriendWorkoutToActiveWorkout,
  createLocalWriter,
  createNodeSqliteDriver,
  createRoutine,
  libraryExerciseId,
  readExerciseNote,
  SqliteSyncStore,
  saveFriendWorkoutAsRoutine,
  startWorkoutFromRoutine,
  type Uuid,
} from "../index.ts";
import { inspectSqliteStore } from "../sqlite/testing.ts";

const SELF: Uuid = "0193c8a1-0000-7000-8000-000000000001";
const FRIEND: Uuid = "0193c8a1-0000-7000-8000-000000000002";
const BENCH = libraryExerciseId("Barbell_Bench_Press_-_Medium_Grip");
const AT = "2026-12-10T09:00:00.000Z";

let ids = 0;
const nextId = (): Uuid =>
  `0193c8a1-0000-7000-9000-${String(++ids).padStart(12, "0")}`;

async function setup() {
  const raw = new DatabaseSync(":memory:");
  const db = createNodeSqliteDriver(raw);
  const store = await SqliteSyncStore.open(db);
  const writer = createLocalWriter({ ownerId: SELF, generateId: nextId });
  await store.transaction((tx) =>
    writer.setExerciseNote(tx, BENCH, "Rack at nine"),
  );
  return { raw, db, store, writer, inspected: inspectSqliteStore(store, raw) };
}

/**
 * Friends see workouts, and routines can be shared one day, so the lasting
 * note may only be in its own row and op.
 */
function expectNoteOnlyInItsRow(t: Awaited<ReturnType<typeof setup>>) {
  const tables = t.raw
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
    .all() as { name: string }[];
  const holding = tables
    .map((x) => x.name)
    .filter((name) =>
      JSON.stringify(t.raw.prepare(`SELECT * FROM "${name}"`).all()).includes(
        "Rack at nine",
      ),
    );
  expect(holding.sort()).toEqual(["exercise_notes", "outbox"]);
  expect(
    t.inspected
      .getOutbox()
      .filter((op) => JSON.stringify(op.fields).includes("Rack at nine"))
      .map((op) => op.entity),
  ).toEqual(["exerciseNote"]);
}

describe("a lasting exercise note", () => {
  it("stays out of copied workouts and routines saved from them", async () => {
    const t = await setup();
    const friend = createLocalWriter({ ownerId: FRIEND, generateId: nextId });
    const sourceWorkoutId = nextId();
    const workoutId = nextId();
    await t.store.transaction(async (tx) => {
      await friend.createWorkout(tx, sourceWorkoutId, {
        title: "Push",
        startedAt: AT,
        finishedAt: "2026-12-10T10:00:00.000Z",
      });
      const entryId = nextId();
      await friend.createEntry(tx, entryId, {
        workoutId: sourceWorkoutId,
        exerciseId: BENCH,
        position: 0,
        notes: "Friend cue",
      });
      await friend.createSet(tx, nextId(), {
        workoutId: sourceWorkoutId,
        entryId,
        position: 0,
        weightG: 60_000,
        reps: 10,
        completedAt: "2026-12-10T09:10:00.000Z",
      });
      await copyFriendWorkoutToActiveWorkout(tx, t.writer, t.db, {
        ownerId: SELF,
        sourceWorkoutId,
        workoutId,
        startedAt: "2026-12-15T08:00:00.000Z",
        nextId,
      });
      await saveFriendWorkoutAsRoutine(tx, t.writer, t.db, {
        ownerId: SELF,
        sourceWorkoutId,
        routineId: nextId(),
        nextId,
      });
    });
    expect(t.inspected.listEntries(workoutId)).toMatchObject([
      { exerciseId: BENCH, notes: null },
    ]);
    expect(await readExerciseNote(t.db, SELF, BENCH)).toBe("Rack at nine");
    expect(await readExerciseNote(t.db, FRIEND, BENCH)).toBeNull();
    expectNoteOnlyInItsRow(t);
    t.raw.close();
  });

  it("stays out of routines and the workouts started from them", async () => {
    const t = await setup();
    const routineId = nextId();
    const workoutId = nextId();
    await t.store.transaction(async (tx) => {
      await createRoutine(tx, t.writer, t.db, {
        ownerId: SELF,
        routineId,
        name: "Push",
        exercises: [
          {
            exerciseId: BENCH,
            supersetGroup: null,
            restSeconds: null,
            notes: "Slow down",
            sets: [],
          },
        ],
      });
      await startWorkoutFromRoutine(tx, t.writer, t.db, {
        ownerId: SELF,
        routineId,
        workoutId,
        startedAt: AT,
        nextId,
      });
    });
    expect(t.inspected.listEntries(workoutId)).toMatchObject([
      { exerciseId: BENCH, notes: "Slow down" },
    ]);
    expectNoteOnlyInItsRow(t);
    t.raw.close();
  });
});
