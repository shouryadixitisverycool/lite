import { DatabaseSync } from "node:sqlite";
import {
  createLocalWriter,
  type SqlDatabase,
  SqliteSyncStore,
  type SyncStoreTx,
  type Uuid,
} from "@lite/core";
import { describe, expect, it } from "vitest";
import { expoSqliteDriver } from "../data/expo-sqlite-driver";
import { fakeExpoDatabase } from "../data/fake-expo-database";
import { readHistory, readWorkoutSummary } from "./read-history";
import { readActiveWorkout } from "./read-workout";
import { createSetActions, WorkoutFinishedError } from "./set-actions";

const ME: Uuid = "0193c8a1-0000-7000-8000-000000000001";
const BENCH: Uuid = "0193c8a1-0000-7000-8000-0000000000b1";
const SQUAT: Uuid = "0193c8a1-0000-7000-8000-0000000000b2";

let idCounter = 0;
const nextId = (): Uuid =>
  `0193c8a1-0000-7000-8000-${String(++idCounter).padStart(12, "0")}`;

async function setup() {
  const db: SqlDatabase = expoSqliteDriver(
    fakeExpoDatabase(new DatabaseSync(":memory:")),
  );
  const store = await SqliteSyncStore.open(db);
  const writer = createLocalWriter({ ownerId: ME, generateId: nextId });
  const actions = createSetActions({ writer, db });

  /** One workout with one entry per exercise; each set is [weightG, reps, done]. */
  async function workout(
    startedAt: string,
    exercises: [Uuid, [number | null, number | null, boolean][]][],
  ) {
    const workoutId = nextId();
    const setIds: Uuid[][] = [];
    await store.transaction(async (tx) => {
      await writer.createWorkout(tx, workoutId, { title: "W", startedAt });
      for (const [position, [exerciseId, sets]] of exercises.entries()) {
        const entryId = nextId();
        await writer.createEntry(tx, entryId, {
          workoutId,
          exerciseId,
          position,
        });
        const ids: Uuid[] = [];
        for (const [i, [weightG, reps, done]] of sets.entries()) {
          const id = nextId();
          await writer.createSet(tx, id, {
            workoutId,
            entryId,
            position: i,
            weightG,
            reps,
            completedAt: done ? startedAt : null,
          });
          ids.push(id);
        }
        setIds.push(ids);
      }
    });
    return { workoutId, setIds };
  }

  const getSet = (id: Uuid) => store.transaction((tx) => tx.getSet(id));
  const run = <T>(fn: Parameters<typeof store.transaction<T>>[0]) =>
    store.transaction(fn);
  const read = () => store.read((d) => readActiveWorkout(d, ME));
  return { workout, getSet, run, actions, read, db };
}

const NOW = "2026-12-16T09:30:00.000Z";

describe("completeSet", () => {
  it("logs last time's first set on an empty first set", async () => {
    const t = await setup();
    await t.workout("2026-12-10T09:00:00.000Z", [
      [
        BENCH,
        [
          [60_000, 8, true],
          [62_500, 6, true],
        ],
      ],
    ]);
    const today = await t.workout("2026-12-16T09:00:00.000Z", [
      [BENCH, [[null, null, false]]],
    ]);
    const first = today.setIds[0]?.[0] as Uuid;

    await t.run((tx) => t.actions.completeSet(tx, first, NOW));

    expect(await t.getSet(first)).toMatchObject({
      weightG: 60_000,
      reps: 8,
      completedAt: NOW,
      prKinds: [],
    });
  });

  it("logs the set above on a set from Add set, not last time's set at that index", async () => {
    const t = await setup();
    await t.workout("2026-12-10T09:00:00.000Z", [
      [
        BENCH,
        [
          [60_000, 8, true],
          [62_500, 6, true],
        ],
      ],
    ]);
    const today = await t.workout("2026-12-16T09:00:00.000Z", [
      [BENCH, [[80_000, 5, true]]],
    ]);
    const [entry] = await t.run((tx) =>
      tx.listEntriesByWorkout(today.workoutId),
    );
    const added = nextId();
    await t.run((tx) => t.actions.addSet(tx, entry?.id as Uuid, added));

    await t.run((tx) => t.actions.completeSet(tx, added, NOW));

    expect(await t.getSet(added)).toMatchObject({
      weightG: 80_000,
      reps: 5,
      completedAt: NOW,
    });
  });

  it("writes detected prKinds when completing a set that beats prior history", async () => {
    const t = await setup();
    await t.workout("2026-12-10T09:00:00.000Z", [[BENCH, [[60_000, 8, true]]]]);
    const today = await t.workout("2026-12-16T09:00:00.000Z", [
      [BENCH, [[70_000, null, false]]],
    ]);
    const id = today.setIds[0]?.[0] as Uuid;

    // Reps fills from hint (8); 70 kg x 8 beats 60 kg x 8 on weight, oneRm, volume.
    await t.run((tx) => t.actions.completeSet(tx, id, NOW));

    expect(await t.getSet(id)).toMatchObject({
      weightG: 70_000,
      reps: 8,
      completedAt: NOW,
      prKinds: ["weight", "oneRm", "volume"],
    });
  });
});

describe("completeSet, which workout is last time", () => {
  it("uses the most recent earlier workout that has completed sets of this exercise", async () => {
    const t = await setup();
    await t.workout("2026-12-01T09:00:00.000Z", [
      [BENCH, [[50_000, 10, true]]],
    ]);
    await t.workout("2026-12-08T09:00:00.000Z", [[BENCH, [[55_000, 9, true]]]]);
    // Newer, but bench was never completed there, and squat is another exercise.
    await t.workout("2026-12-12T09:00:00.000Z", [
      [BENCH, [[99_000, 1, false]]],
      [SQUAT, [[120_000, 5, true]]],
    ]);
    const today = await t.workout("2026-12-16T09:00:00.000Z", [
      [BENCH, [[null, null, false]]],
    ]);
    const id = today.setIds[0]?.[0] as Uuid;

    await t.run((tx) => t.actions.completeSet(tx, id, NOW));

    expect(await t.getSet(id)).toMatchObject({ weightG: 55_000, reps: 9 });
  });

  it("keeps a value the user entered and fills only the empty field", async () => {
    const t = await setup();
    await t.workout("2026-12-10T09:00:00.000Z", [[BENCH, [[60_000, 8, true]]]]);
    const today = await t.workout("2026-12-16T09:00:00.000Z", [
      [BENCH, [[70_000, null, false]]],
    ]);
    const id = today.setIds[0]?.[0] as Uuid;

    await t.run((tx) => t.actions.completeSet(tx, id, NOW));

    expect(await t.getSet(id)).toMatchObject({ weightG: 70_000, reps: 8 });
  });

  it("logs an empty set as empty when the exercise has no history", async () => {
    const t = await setup();
    const today = await t.workout("2026-12-16T09:00:00.000Z", [
      [BENCH, [[null, null, false]]],
    ]);
    const id = today.setIds[0]?.[0] as Uuid;

    await t.run((tx) => t.actions.completeSet(tx, id, NOW));

    expect(await t.getSet(id)).toMatchObject({
      weightG: null,
      reps: null,
      completedAt: NOW,
    });
  });
});

describe("uncompleteSet", () => {
  it("clears completedAt and prKinds and keeps the logged values", async () => {
    const t = await setup();
    await t.workout("2026-12-10T09:00:00.000Z", [[BENCH, [[50_000, 8, true]]]]);
    const today = await t.workout("2026-12-16T09:00:00.000Z", [
      [BENCH, [[60_000, 8, false]]],
    ]);
    const id = today.setIds[0]?.[0] as Uuid;

    await t.run((tx) => t.actions.completeSet(tx, id, NOW));
    expect((await t.getSet(id))?.prKinds).toEqual([
      "weight",
      "oneRm",
      "volume",
    ]);

    await t.run((tx) => t.actions.uncompleteSet(tx, id));

    expect(await t.getSet(id)).toMatchObject({
      weightG: 60_000,
      reps: 8,
      completedAt: null,
      prKinds: [],
    });
  });
});

describe("PR badge maintenance across edits and undo", () => {
  it("removes the PR badge when lowering weight on a completed PR set", async () => {
    const t = await setup();
    await t.workout("2026-12-10T09:00:00.000Z", [[BENCH, [[60_000, 8, true]]]]);
    const today = await t.workout("2026-12-16T09:00:00.000Z", [
      [BENCH, [[70_000, 8, false]]],
    ]);
    const id = today.setIds[0]?.[0] as Uuid;

    await t.run((tx) => t.actions.completeSet(tx, id, NOW));
    expect((await t.getSet(id))?.prKinds).toEqual([
      "weight",
      "oneRm",
      "volume",
    ]);

    await t.run((tx) => t.actions.setWeight(tx, id, 50_000));
    expect(await t.getSet(id)).toMatchObject({
      weightG: 50_000,
      reps: 8,
      prKinds: [],
    });
  });

  it("adds PR badges when raising weight or reps on a completed non-PR set", async () => {
    const t = await setup();
    await t.workout("2026-12-10T09:00:00.000Z", [[BENCH, [[60_000, 8, true]]]]);
    const today = await t.workout("2026-12-16T09:00:00.000Z", [
      [BENCH, [[50_000, 8, false]]],
    ]);
    const id = today.setIds[0]?.[0] as Uuid;

    await t.run((tx) => t.actions.completeSet(tx, id, NOW));
    expect((await t.getSet(id))?.prKinds).toEqual([]);

    // Raise weight above 60 kg -> earns weight, oneRm, volume.
    await t.run((tx) => t.actions.setWeight(tx, id, 70_000));
    expect((await t.getSet(id))?.prKinds).toEqual([
      "weight",
      "oneRm",
      "volume",
    ]);

    // Raise reps from 8 to 9 -> also earns reps.
    await t.run((tx) => t.actions.addReps(tx, id, 1, 0));
    expect((await t.getSet(id))?.prKinds).toEqual([
      "weight",
      "oneRm",
      "volume",
      "reps",
    ]);

    // Lower weight back to 50 kg and reps back to 8 -> badges cleared.
    await t.run((tx) => t.actions.setWeight(tx, id, 50_000));
    await t.run((tx) => t.actions.addReps(tx, id, -1, 0));
    expect((await t.getSet(id))?.prKinds).toEqual([]);
  });

  it("keeps later completed sets accurate when earlier sets are edited, unticked, or completed out of order", async () => {
    const t = await setup();
    await t.workout("2026-12-10T09:00:00.000Z", [[BENCH, [[60_000, 8, true]]]]);
    const today = await t.workout("2026-12-16T09:00:00.000Z", [
      [
        BENCH,
        [
          [70_000, 8, false],
          [75_000, 8, false],
        ],
      ],
    ]);
    const set1 = today.setIds[0]?.[0] as Uuid;
    const set2 = today.setIds[0]?.[1] as Uuid;

    // Complete ascending sets: 70 kg then 75 kg; both earn weight/oneRm/volume.
    await t.run((tx) =>
      t.actions.completeSet(tx, set1, "2026-12-16T09:05:00.000Z"),
    );
    await t.run((tx) =>
      t.actions.completeSet(tx, set2, "2026-12-16T09:10:00.000Z"),
    );
    expect((await t.getSet(set1))?.prKinds).toEqual([
      "weight",
      "oneRm",
      "volume",
    ]);
    expect((await t.getSet(set2))?.prKinds).toEqual([
      "weight",
      "oneRm",
      "volume",
    ]);

    // Raise set 1 above set 2 (80 kg > 75 kg): set 2's stale PR badges clear!
    await t.run((tx) => t.actions.setWeight(tx, set1, 80_000));
    expect((await t.getSet(set1))?.prKinds).toEqual([
      "weight",
      "oneRm",
      "volume",
    ]);
    expect((await t.getSet(set2))?.prKinds).toEqual([]);

    // Untick set 1 (80 kg): set 2 (75 kg) beats 60 kg baseline again!
    await t.run((tx) => t.actions.uncompleteSet(tx, set1));
    expect((await t.getSet(set1))?.prKinds).toEqual([]);
    expect((await t.getSet(set2))?.prKinds).toEqual([
      "weight",
      "oneRm",
      "volume",
    ]);

    // Re-complete set 1 (80 kg) with an earlier completedAt than set 2:
    // set 2's stale PR badges clear again!
    await t.run((tx) =>
      t.actions.completeSet(tx, set1, "2026-12-16T09:05:00.000Z"),
    );
    expect((await t.getSet(set1))?.prKinds).toEqual([
      "weight",
      "oneRm",
      "volume",
    ]);
    expect((await t.getSet(set2))?.prKinds).toEqual([]);

    // Lower set 1 below set 2 (65 kg): set 2 (75 kg) regains PR badges!
    await t.run((tx) => t.actions.setWeight(tx, set1, 65_000));
    expect((await t.getSet(set1))?.prKinds).toEqual([
      "weight",
      "oneRm",
      "volume",
    ]);
    expect((await t.getSet(set2))?.prKinds).toEqual([
      "weight",
      "oneRm",
      "volume",
    ]);
  });

  it("clears set 2 PR badges when unticking the first-ever baseline set", async () => {
    const t = await setup();
    const today = await t.workout("2026-12-16T09:00:00.000Z", [
      [
        BENCH,
        [
          [70_000, 8, false],
          [75_000, 8, false],
        ],
      ],
    ]);
    const set1 = today.setIds[0]?.[0] as Uuid;
    const set2 = today.setIds[0]?.[1] as Uuid;

    await t.run((tx) =>
      t.actions.completeSet(tx, set1, "2026-12-16T09:05:00.000Z"),
    );
    await t.run((tx) =>
      t.actions.completeSet(tx, set2, "2026-12-16T09:10:00.000Z"),
    );
    expect((await t.getSet(set1))?.prKinds).toEqual([]);
    expect((await t.getSet(set2))?.prKinds).toEqual([
      "weight",
      "oneRm",
      "volume",
    ]);

    // Unticking set 1 leaves set 2 as the first-ever completed set -> no PR.
    await t.run((tx) => t.actions.uncompleteSet(tx, set1));
    expect((await t.getSet(set2))?.prKinds).toEqual([]);
  });

  it("updates later workouts' PR badges when an earlier unfinished workout is edited or unticked", async () => {
    const t = await setup();
    // Sunday baseline: 50 kg x 5 (finished).
    const sunday = await t.workout("2026-12-13T09:00:00.000Z", [
      [BENCH, [[50_000, 5, true]]],
    ]);
    await t.run((tx) =>
      t.actions.finishWorkout(tx, sunday.workoutId, "2026-12-13T10:00:00.000Z"),
    );

    // Monday: 60 kg x 5, left unfinished.
    const monday = await t.workout("2026-12-14T09:00:00.000Z", [
      [BENCH, [[60_000, 5, false]]],
    ]);
    const monSet = monday.setIds[0]?.[0] as Uuid;
    await t.run((tx) =>
      t.actions.completeSet(tx, monSet, "2026-12-14T09:05:00.000Z"),
    );

    // Tuesday (e.g., logged on another device and pulled in): 70 kg x 5, finished.
    const tuesday = await t.workout("2026-12-15T09:00:00.000Z", [
      [BENCH, [[70_000, 5, false]]],
    ]);
    const tueSet = tuesday.setIds[0]?.[0] as Uuid;
    await t.run((tx) =>
      t.actions.completeSet(tx, tueSet, "2026-12-15T09:05:00.000Z"),
    );
    await t.run((tx) =>
      t.actions.finishWorkout(
        tx,
        tuesday.workoutId,
        "2026-12-15T10:00:00.000Z",
      ),
    );
    expect((await t.getSet(tueSet))?.prKinds).toEqual([
      "weight",
      "oneRm",
      "volume",
    ]);

    // Raise Monday to 80 kg -> Tuesday's stale PR badges are cleared!
    await t.run((tx) => t.actions.setWeight(tx, monSet, 80_000));
    expect((await t.getSet(monSet))?.prKinds).toEqual([
      "weight",
      "oneRm",
      "volume",
    ]);
    expect((await t.getSet(tueSet))?.prKinds).toEqual([]);

    // Untick Monday (its only completed set) -> Tuesday beats Sunday again!
    await t.run((tx) => t.actions.uncompleteSet(tx, monSet));
    expect((await t.getSet(monSet))?.prKinds).toEqual([]);
    expect((await t.getSet(tueSet))?.prKinds).toEqual([
      "weight",
      "oneRm",
      "volume",
    ]);

    // Re-complete Monday (80 kg) -> Tuesday's PR badges clear again!
    await t.run((tx) =>
      t.actions.completeSet(tx, monSet, "2026-12-14T09:05:00.000Z"),
    );
    expect((await t.getSet(tueSet))?.prKinds).toEqual([]);
  });
});

describe("addReps", () => {
  it("counts every tap when several run before the screen re-reads", async () => {
    const t = await setup();
    const today = await t.workout("2026-12-16T09:00:00.000Z", [
      [BENCH, [[60_000, 8, false]]],
    ]);
    const id = today.setIds[0]?.[0] as Uuid;

    // Three taps queued from the same render, as quick taps on + would be.
    await Promise.all([
      t.run((tx) => t.actions.addReps(tx, id, 1, 0)),
      t.run((tx) => t.actions.addReps(tx, id, 1, 0)),
      t.run((tx) => t.actions.addReps(tx, id, 1, 0)),
    ]);
    expect((await t.getSet(id))?.reps).toBe(11);

    await Promise.all([
      t.run((tx) => t.actions.addReps(tx, id, -1, 0)),
      t.run((tx) => t.actions.addReps(tx, id, -1, 0)),
    ]);
    expect((await t.getSet(id))?.reps).toBe(9);
  });

  it("starts from last time's reps when the set has none", async () => {
    const t = await setup();
    const today = await t.workout("2026-12-16T09:00:00.000Z", [
      [BENCH, [[null, null, false]]],
    ]);
    const id = today.setIds[0]?.[0] as Uuid;

    await t.run((tx) => t.actions.addReps(tx, id, 1, 6));
    expect((await t.getSet(id))?.reps).toBe(7);
  });

  it("stays within 0 to 1000 reps", async () => {
    const t = await setup();
    const today = await t.workout("2026-12-16T09:00:00.000Z", [
      [
        BENCH,
        [
          [60_000, 0, false],
          [60_000, 1000, false],
        ],
      ],
    ]);
    const [low, high] = today.setIds[0] as [Uuid, Uuid];

    await t.run((tx) => t.actions.addReps(tx, low, -1, 0));
    await t.run((tx) => t.actions.addReps(tx, high, 1, 0));
    expect((await t.getSet(low))?.reps).toBe(0);
    expect((await t.getSet(high))?.reps).toBe(1000);
  });
});

describe("startWorkout", () => {
  it("starts one workout however many taps queue before the re-read", async () => {
    const t = await setup();
    await Promise.all(
      [nextId(), nextId(), nextId()].map((id) =>
        t.run((tx) => t.actions.startWorkout(tx, ME, id, NOW)),
      ),
    );
    const workouts = await t.run((tx) => tx.listWorkouts(ME));
    expect(workouts).toHaveLength(1);
  });

  it("starts a new one once the last is finished", async () => {
    const t = await setup();
    const first = nextId();
    await t.run((tx) => t.actions.startWorkout(tx, ME, first, NOW));
    await t.run((tx) => t.actions.finishWorkout(tx, first, NOW));
    await t.run((tx) => t.actions.startWorkout(tx, ME, nextId(), NOW));
    expect(await t.run((tx) => tx.listWorkouts(ME))).toHaveLength(2);
  });
});

describe("addExercise and addSet", () => {
  it("append at the end, even when taps queue before the re-read", async () => {
    const t = await setup();
    const { workoutId } = await t.workout(NOW, []);
    const entryId = nextId();
    await t.run((tx) =>
      t.actions.addExercise(tx, workoutId, BENCH, {
        entryId,
        setId: nextId(),
      }),
    );
    await Promise.all([
      t.run((tx) => t.actions.addSet(tx, entryId, nextId())),
      t.run((tx) => t.actions.addSet(tx, entryId, nextId())),
    ]);
    const sets = await t.run((tx) => tx.listSetsByEntry(entryId));
    expect(sets.map((s) => s.position).sort()).toEqual([0, 1, 2]);
  });

  it("add nothing to a workout that finished first", async () => {
    const t = await setup();
    const { workoutId } = await t.workout(NOW, [[BENCH, [[60_000, 5, true]]]]);
    const [entry] = await t.run((tx) => tx.listEntriesByWorkout(workoutId));
    const entryId = entry?.id as Uuid;
    await t.run((tx) => t.actions.finishWorkout(tx, workoutId, NOW));
    await t.run((tx) => t.actions.addSet(tx, entryId, nextId()));
    const added = await t.run((tx) =>
      t.actions.addExercise(tx, workoutId, SQUAT, {
        entryId: nextId(),
        setId: nextId(),
      }),
    );
    expect(added).toBe(false);
    expect(await t.run((tx) => tx.listSetsByWorkout(workoutId))).toHaveLength(
      1,
    );
    expect(
      await t.run((tx) => tx.listEntriesByWorkout(workoutId)),
    ).toHaveLength(1);
  });
});

describe("set edits after Finish", () => {
  it("throw WorkoutFinishedError and change nothing", async () => {
    const t = await setup();
    const { workoutId, setIds } = await t.workout(NOW, [
      [BENCH, [[60_000, 5, true]]],
    ]);
    const id = setIds[0]?.[0] as Uuid;
    await t.run((tx) => t.actions.finishWorkout(tx, workoutId, NOW));

    for (const edit of [
      (tx: SyncStoreTx) => t.actions.uncompleteSet(tx, id),
      (tx: SyncStoreTx) => t.actions.completeSet(tx, id, NOW),
      (tx: SyncStoreTx) => t.actions.setWeight(tx, id, 70_000),
      (tx: SyncStoreTx) => t.actions.addReps(tx, id, 1, 0),
    ]) {
      await expect(t.run(edit)).rejects.toBeInstanceOf(WorkoutFinishedError);
    }
    expect(await t.getSet(id)).toMatchObject({
      weightG: 60_000,
      reps: 5,
      completedAt: NOW,
    });
  });
});

describe("edits to a set Finish deleted", () => {
  it("throw WorkoutFinishedError too", async () => {
    const t = await setup();
    const { workoutId, setIds } = await t.workout(NOW, [
      [BENCH, [[null, null, false]]],
    ]);
    const id = setIds[0]?.[0] as Uuid;
    await t.run((tx) => t.actions.finishWorkout(tx, workoutId, NOW));
    expect(await t.getSet(id)).toBeNull();

    for (const edit of [
      (tx: SyncStoreTx) => t.actions.completeSet(tx, id, NOW),
      (tx: SyncStoreTx) => t.actions.setWeight(tx, id, 70_000),
      (tx: SyncStoreTx) => t.actions.addReps(tx, id, 1, 0),
    ]) {
      await expect(t.run(edit)).rejects.toBeInstanceOf(WorkoutFinishedError);
    }
  });
});

describe("finishWorkout", () => {
  it("deletes the incomplete sets and writes finishedAt", async () => {
    const t = await setup();
    const today = await t.workout("2026-12-16T09:00:00.000Z", [
      [
        BENCH,
        [
          [60_000, 8, true],
          [null, null, false],
        ],
      ],
      [SQUAT, [[null, null, false]]],
    ]);
    const [[kept, dropped], [droppedToo]] = today.setIds as [Uuid[], Uuid[]];

    await t.run((tx) => t.actions.finishWorkout(tx, today.workoutId, NOW));

    expect(await t.getSet(kept!)).not.toBeNull();
    expect(await t.getSet(dropped!)).toBeNull();
    expect(await t.getSet(droppedToo!)).toBeNull();
    const workout = await t.run((tx) => tx.getWorkout(today.workoutId));
    expect(workout?.finishedAt).toBe(NOW);
  });
});

describe("readActiveWorkout", () => {
  it("returns nothing when no workout is in progress", async () => {
    const t = await setup();
    const done = await t.workout("2026-12-10T09:00:00.000Z", [
      [BENCH, [[60_000, 8, true]]],
    ]);
    await t.run((tx) => t.actions.finishWorkout(tx, done.workoutId, NOW));
    expect(await t.read()).toBeNull();
  });

  it("returns the unfinished workout's entries and sets in order, each entry with last time", async () => {
    const t = await setup();
    await t.workout("2026-12-10T09:00:00.000Z", [
      [
        BENCH,
        [
          [60_000, 8, true],
          [62_500, 6, true],
        ],
      ],
    ]);
    const today = await t.workout("2026-12-16T09:00:00.000Z", [
      [
        BENCH,
        [
          [null, null, false],
          [70_000, 5, true],
        ],
      ],
      [SQUAT, [[null, null, false]]],
    ]);

    const view = await t.read();

    expect(view?.id).toBe(today.workoutId);
    expect(view?.entries.map((e) => e.exerciseId)).toEqual([BENCH, SQUAT]);
    expect(view?.entries[0]?.sets).toEqual([
      {
        id: today.setIds[0]![0],
        type: "normal",
        weightG: null,
        reps: null,
        completedAt: null,
        prKinds: [],
      },
      {
        id: today.setIds[0]![1],
        type: "normal",
        weightG: 70_000,
        reps: 5,
        completedAt: "2026-12-16T09:00:00.000Z",
        prKinds: [],
      },
    ]);
    const lastAt = Date.parse("2026-12-10T09:00:00.000Z");
    expect(view?.entries[0]?.lastTime).toEqual([
      { weightG: 60_000, reps: 8, startedAtMs: lastAt },
      { weightG: 62_500, reps: 6, startedAtMs: lastAt },
    ]);
    expect(view?.entries[0]?.lastTimeAtMs).toBe(lastAt);
    expect(view?.entries[1]?.lastTime).toEqual([]);
    expect(view?.entries[1]?.lastTimeAtMs).toBeNull();
    expect(view?.startedAtMs).toBe(Date.parse("2026-12-16T09:00:00.000Z"));
    // The helper writes through the local writer, so the logged set waits in the outbox.
    expect(view?.unsynced).toBe(1);
  });
});

describe("readHistory", () => {
  it("lists finished workouts newest first with logged sets, volume and whether one set a record", async () => {
    const t = await setup();
    const older = await t.workout("2026-12-10T09:00:00.000Z", [
      [BENCH, [[60_000, 8, true]]],
    ]);
    const newer = await t.workout("2026-12-14T09:00:00.000Z", [
      [
        BENCH,
        [
          [null, null, false],
          [62_500, 8, false],
        ],
      ],
      [SQUAT, [[100_000, 5, true]]],
    ]);
    const [first, second] = newer.setIds[0] as [Uuid, Uuid];
    await t.run(async (tx) => {
      await t.actions.completeSet(tx, first, "2026-12-14T09:05:00.000Z");
      await t.actions.finishWorkout(
        tx,
        older.workoutId,
        "2026-12-10T09:40:00.000Z",
      );
      await t.actions.finishWorkout(
        tx,
        newer.workoutId,
        "2026-12-14T09:41:00.000Z",
      );
    });
    // Still going, so not in history.
    await t.workout("2026-12-16T09:00:00.000Z", [[BENCH, [[60_000, 8, true]]]]);

    const rows = await readHistory(t.db, ME);

    expect(rows).toEqual([
      {
        id: newer.workoutId,
        title: "W",
        startedAtMs: Date.parse("2026-12-14T09:00:00.000Z"),
        finishedAtMs: Date.parse("2026-12-14T09:41:00.000Z"),
        // The unlogged 62.5 × 8 was dropped by Finish.
        sets: 2,
        volumeG: 60_000 * 8 + 100_000 * 5,
        hasPr: false,
      },
      {
        id: older.workoutId,
        title: "W",
        startedAtMs: Date.parse("2026-12-10T09:00:00.000Z"),
        finishedAtMs: Date.parse("2026-12-10T09:40:00.000Z"),
        sets: 1,
        volumeG: 480_000,
        hasPr: false,
      },
    ]);
    expect(await t.getSet(second)).toBeNull();
  });

  it("flags a workout with a record set", async () => {
    const t = await setup();
    const before = await t.workout("2026-12-10T09:00:00.000Z", [
      [BENCH, [[60_000, 8, true]]],
    ]);
    const today = await t.workout("2026-12-14T09:00:00.000Z", [
      [BENCH, [[70_000, 8, false]]],
    ]);
    await t.run(async (tx) => {
      await t.actions.finishWorkout(tx, before.workoutId, NOW);
      await t.actions.completeSet(
        tx,
        today.setIds[0]?.[0] as Uuid,
        "2026-12-14T09:05:00.000Z",
      );
      await t.actions.finishWorkout(
        tx,
        today.workoutId,
        "2026-12-14T09:30:00.000Z",
      );
    });

    const rows = await readHistory(t.db, ME);

    expect(rows.map((r) => r.hasPr)).toEqual([true, false]);
  });
});

describe("readWorkoutSummary", () => {
  it("returns logged sets, last time before this workout and the bests a record beat", async () => {
    const t = await setup();
    const sat = await t.workout("2026-12-12T09:00:00.000Z", [
      [
        BENCH,
        [
          [77_500, 8, true],
          [77_500, 7, true],
        ],
      ],
    ]);
    const today = await t.workout("2026-12-16T19:00:00.000Z", [
      [
        BENCH,
        [
          [80_000, 8, false],
          [80_000, 7, false],
          [null, null, false],
        ],
      ],
      // Nothing logged, so the summary leaves it out.
      [SQUAT, [[null, null, false]]],
    ]);
    const [a, b] = today.setIds[0] as [Uuid, Uuid];
    await t.run(async (tx) => {
      await t.actions.finishWorkout(
        tx,
        sat.workoutId,
        "2026-12-12T09:40:00.000Z",
      );
      await t.actions.completeSet(tx, a, "2026-12-16T19:05:00.000Z");
      await t.actions.completeSet(tx, b, "2026-12-16T19:10:00.000Z");
      await t.actions.finishWorkout(
        tx,
        today.workoutId,
        "2026-12-16T19:41:00.000Z",
      );
    });
    // A later workout must not count as last time for this one.
    await t.workout("2026-12-18T09:00:00.000Z", [[BENCH, [[90_000, 1, true]]]]);

    const s = await readWorkoutSummary(t.db, ME, today.workoutId);

    expect(s).toMatchObject({
      id: today.workoutId,
      startedAtMs: Date.parse("2026-12-16T19:00:00.000Z"),
      finishedAtMs: Date.parse("2026-12-16T19:41:00.000Z"),
    });
    expect(s?.entries).toHaveLength(1);
    const bench = s?.entries[0];
    expect(bench?.sets.map((x) => [x.weightG, x.reps])).toEqual([
      [80_000, 8],
      [80_000, 7],
    ]);
    expect(bench?.sets[0]?.prKinds).toContain("weight");
    expect(bench?.lastTime.map((x) => [x.weightG, x.reps])).toEqual([
      [77_500, 8],
      [77_500, 7],
    ]);
    expect(bench?.lastTimeAtMs).toBe(Date.parse("2026-12-12T09:00:00.000Z"));
    expect(bench?.records?.kinds).toContain("weight");
    expect(bench?.records?.before).toMatchObject({
      weight: 77_500,
      reps: 8,
      oneRm: 77_500 * 38,
    });
  });

  it("returns null for a workout that isn't the owner's", async () => {
    const t = await setup();
    expect(await readWorkoutSummary(t.db, ME, nextId())).toBeNull();
  });
});
