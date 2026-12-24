import { DatabaseSync } from "node:sqlite";
import {
  createLocalWriter,
  LIBRARY_EXERCISES,
  RepsMissingError,
  type SqlDatabase,
  SqliteSyncStore,
  type SyncStoreTx,
  TimeMissingError,
  type Uuid,
} from "@lite/core";
import { describe, expect, it } from "vitest";
import { expoSqliteDriver } from "../data/expo-sqlite-driver";
import { fakeExpoDatabase } from "../data/fake-expo-database";
import { workoutEdits } from "./edits";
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
  const { patchSet, patchProfile, createCustomExercise, setExerciseNote } =
    writer;
  return {
    workout,
    getSet,
    run,
    actions,
    edits: workoutEdits({ writer, db, ownerId: ME }),
    read,
    patchSet,
    patchProfile,
    createCustomExercise,
    setExerciseNote,
  };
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
    const earned = await t.run((tx) => t.actions.completeSet(tx, id, NOW));

    expect(earned).toEqual(["weight", "oneRm", "volume"]);
    expect(await t.getSet(id)).toMatchObject({
      weightG: 70_000,
      reps: 8,
      completedAt: NOW,
      prKinds: ["weight", "oneRm", "volume"],
    });
    const view = await t.read();
    expect(view?.entries[0]?.sets[0]?.prKinds).toEqual([
      "weight",
      "oneRm",
      "volume",
    ]);
  });

  it("returns no PRs when the set doesn't beat history", async () => {
    const t = await setup();
    await t.workout("2026-12-10T09:00:00.000Z", [[BENCH, [[80_000, 8, true]]]]);
    const today = await t.workout("2026-12-16T09:00:00.000Z", [
      [BENCH, [[60_000, 5, false]]],
    ]);
    const id = today.setIds[0]?.[0] as Uuid;

    expect(await t.run((tx) => t.actions.completeSet(tx, id, NOW))).toEqual([]);
  });

  it("leaves a set that's already done alone, so a double tap earns nothing twice", async () => {
    const t = await setup();
    await t.workout("2026-12-10T09:00:00.000Z", [[BENCH, [[60_000, 8, true]]]]);
    const today = await t.workout("2026-12-16T09:00:00.000Z", [
      [BENCH, [[70_000, 8, false]]],
    ]);
    const id = today.setIds[0]?.[0] as Uuid;
    await t.run((tx) => t.actions.completeSet(tx, id, NOW));

    const later = "2026-12-16T09:31:00.000Z";
    expect(
      await t.run((tx) => t.actions.completeSet(tx, id, later)),
    ).toBeNull();
    expect(await t.getSet(id)).toMatchObject({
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

  it("refuses a set with no reps when a reps exercise has no history", async () => {
    const t = await setup();
    const lift = LIBRARY_EXERCISES.find((e) => e.kind === "weightReps");
    if (!lift) throw new Error("no weightReps exercise in the library");
    const today = await t.workout("2026-12-16T09:00:00.000Z", [
      [lift.id, [[60_000, null, false]]],
    ]);
    const id = today.setIds[0]?.[0] as Uuid;

    await expect(
      t.run((tx) => t.actions.completeSet(tx, id, NOW)),
    ).rejects.toBeInstanceOf(RepsMissingError);

    expect(await t.getSet(id)).toMatchObject({ reps: null, completedAt: null });
  });

  // BENCH is in neither the library nor custom exercises, so its kind is unknown.
  it("logs an empty set as empty when the exercise is unknown and has no history", async () => {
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

describe("timed sets", () => {
  const kindId = (kind: string) => {
    const e = LIBRARY_EXERCISES.find((x) => x.kind === kind);
    if (!e) throw new Error(`no ${kind} exercise`);
    return e.id;
  };
  const PLANK = kindId("duration");
  const FIRST = "2026-12-10T09:00:00.000Z";
  const TODAY = "2026-12-16T09:00:00.000Z";
  const empty: [null, null, boolean] = [null, null, false];

  /** Last week's logged plank of `seconds`, then today's with `count` empty sets. */
  async function plank(seconds: number | null, count: number, kind = PLANK) {
    const t = await setup();
    if (seconds !== null) {
      const before = await t.workout(FIRST, [[kind, [empty]]]);
      const id = before.setIds[0]?.[0] as Uuid;
      await t.run((tx) => t.actions.setTime(tx, id, seconds));
      await t.run(async (tx) => {
        await t.actions.completeSet(tx, id, FIRST);
        await t.actions.finishWorkout(tx, before.workoutId, FIRST);
      });
    }
    const today = await t.workout(TODAY, [
      [kind, Array.from({ length: count }, () => empty)],
    ]);
    return { t, ids: today.setIds[0] as Uuid[] };
  }

  it("logs last time's first time on the first set, then the set above", async () => {
    const { t, ids } = await plank(60, 2);
    const [one, two] = ids as [Uuid, Uuid];
    await t.run((tx) => t.actions.completeSet(tx, two, NOW));
    expect(await t.getSet(two)).toMatchObject({
      durationS: 60,
      weightG: null,
      reps: null,
      completedAt: NOW,
    });
    await t.run((tx) => t.actions.uncompleteSet(tx, two));
    await t.run((tx) => t.actions.setTime(tx, one, 65));
    // Undone, the time it logged is its own and wins over the set above.
    await t.run((tx) => t.actions.completeSet(tx, two, NOW));
    expect(await t.getSet(two)).toMatchObject({ durationS: 60 });
  });

  it("earns a time PR when it beats every earlier time", async () => {
    const { t, ids } = await plank(60, 1);
    const id = ids[0] as Uuid;
    await t.run((tx) => t.actions.setTime(tx, id, 72));
    expect(await t.run((tx) => t.actions.completeSet(tx, id, NOW))).toEqual([
      "duration",
    ]);
  });

  it.each([
    ["nothing", null],
    ["zero", 0],
  ])("won't log a set whose time is %s with no hint", async (_, stored) => {
    const { t, ids } = await plank(null, 1);
    const id = ids[0] as Uuid;
    if (stored !== null)
      await t.run((tx) => t.patchSet(tx, id, { durationS: stored }));
    await expect(
      t.run((tx) => t.actions.completeSet(tx, id, NOW)),
    ).rejects.toThrow(TimeMissingError);
    expect(await t.getSet(id)).toMatchObject({ completedAt: null });
  });

  it("knows a custom timed exercise too", async () => {
    const t = await setup();
    const custom = nextId();
    await t.run((tx) =>
      t.createCustomExercise(tx, custom, {
        name: "Wall sit",
        kind: "duration",
      }),
    );
    const today = await t.workout(TODAY, [[custom, [empty]]]);
    const id = today.setIds[0]?.[0] as Uuid;
    await expect(
      t.run((tx) => t.actions.completeSet(tx, id, NOW)),
    ).rejects.toThrow(TimeMissingError);
  });

  it("leaves weighted and distance timed exercises as they were", async () => {
    for (const kind of ["weightDuration", "distanceDuration"]) {
      const { t, ids } = await plank(60, 1, kindId(kind));
      const id = ids[0] as Uuid;
      await t.run((tx) => t.actions.completeSet(tx, id, NOW));
      expect(await t.getSet(id)).toMatchObject({
        durationS: null,
        completedAt: NOW,
      });
    }
  });

  it("reads each set's time and last time's for the screen", async () => {
    const { t, ids } = await plank(60, 1);
    await t.run((tx) => t.actions.setTime(tx, ids[0] as Uuid, 72));
    const entry = (await t.read())?.entries[0];
    expect(entry?.sets[0]?.durationS).toBe(72);
    expect(entry?.lastTime[0]?.durationS).toBe(60);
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
    await t.run((tx) => t.actions.setReps(tx, id, 9));
    expect((await t.getSet(id))?.prKinds).toEqual([
      "weight",
      "oneRm",
      "volume",
      "reps",
    ]);

    // Lower weight back to 50 kg and reps back to 8 -> badges cleared.
    await t.run((tx) => t.actions.setWeight(tx, id, 50_000));
    await t.run((tx) => t.actions.setReps(tx, id, 8));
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

describe("setReps", () => {
  it("saves the last count chosen when several are queued before the screen re-reads", async () => {
    const t = await setup();
    const today = await t.workout("2026-12-16T09:00:00.000Z", [
      [BENCH, [[60_000, 8, false]]],
    ]);
    const id = today.setIds[0]?.[0] as Uuid;

    await Promise.all([
      t.run((tx) => t.actions.setReps(tx, id, 9)),
      t.run((tx) => t.actions.setReps(tx, id, 10)),
      t.run((tx) => t.actions.setReps(tx, id, 10)),
    ]);
    expect((await t.getSet(id))?.reps).toBe(10);
  });

  it("saves 1000 for anything above it", async () => {
    const t = await setup();
    const today = await t.workout("2026-12-16T09:00:00.000Z", [
      [BENCH, [[60_000, 1000, false]]],
    ]);
    const id = today.setIds[0]?.[0] as Uuid;

    await t.run((tx) => t.actions.setReps(tx, id, 1002));
    expect((await t.getSet(id))?.reps).toBe(1000);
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

  it("starts as Settings says, and a later change leaves it alone", async () => {
    const t = await setup();
    const start = async () => {
      const id = nextId();
      await t.run((tx) => t.actions.startWorkout(tx, ME, id, NOW));
      return id;
    };
    const isPrivate = async (id: Uuid) =>
      (await t.run((tx) => tx.getWorkout(id)))?.private;
    const setDefault = (privateByDefault: boolean) =>
      t.run((tx) => t.patchProfile(tx, { privateByDefault }));

    await setDefault(true);
    const hidden = await start();
    expect(await isPrivate(hidden)).toBe(true);
    const create = (await t.run((tx) => tx.listOutbox())).find(
      (op) => op.rowId === hidden,
    );
    expect(create?.fields).toMatchObject({ private: true });

    await setDefault(false);
    expect(await isPrivate(hidden)).toBe(true);
    await t.run((tx) => t.actions.finishWorkout(tx, hidden, NOW));
    expect(await isPrivate(await start())).toBe(false);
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

  it("puts a warm-up before the sets still to do and keeps their order", async () => {
    const t = await setup();
    const w = await t.workout("2026-12-16T09:00:00.000Z", [
      [
        BENCH,
        [
          [80_000, 5, true],
          [81_000, 5, false],
          [82_000, 5, false],
        ],
      ],
    ]);
    const entryId = (await t.read())?.entries[0]?.id as Uuid;
    const [warmup, failure] = [nextId(), nextId()];
    await t.run((tx) => t.actions.addSet(tx, entryId, warmup, "warmup"));
    await t.run((tx) => t.actions.addSet(tx, entryId, failure, "failure"));
    const saved = await t.run((tx) => tx.listSetsByEntry(entryId));
    expect(saved.map((s) => s.position).sort()).toEqual([0, 1, 2, 3, 4]);

    const [a, b, c] = w.setIds[0] as [Uuid, Uuid, Uuid];
    const sets = (await t.read())?.entries[0]?.sets;
    expect(sets?.map((s) => [s.id, s.type])).toEqual([
      [a, "normal"],
      [warmup, "warmup"],
      [b, "normal"],
      [c, "normal"],
      [failure, "failure"],
    ]);
  });

  it("puts a warm-up in its place among gaps and ties", async () => {
    const t = await setup();
    const w = await t.workout("2026-12-16T09:00:00.000Z", [
      [
        BENCH,
        [
          [80_000, 5, true],
          [81_000, 5, false],
          [82_000, 5, false],
        ],
      ],
    ]);
    const entryId = (await t.read())?.entries[0]?.id as Uuid;
    const [a, b, c] = w.setIds[0] as [Uuid, Uuid, Uuid];
    // Two phones left two sets on one position, and a deleted set left a gap.
    await t.run(async (tx) => {
      await t.patchSet(tx, a, { position: 3 });
      await t.patchSet(tx, b, { position: 3 });
      await t.patchSet(tx, c, { position: 7 });
    });
    const warmup = nextId();
    await t.run((tx) => t.actions.addSet(tx, entryId, warmup, "warmup"));
    const sets = (await t.read())?.entries[0]?.sets;
    expect(sets?.map((s) => s.id)).toEqual([a, warmup, b, c]);
    const saved = await t.run((tx) => tx.listSetsByEntry(entryId));
    expect(new Set(saved.map((s) => s.position)).size).toBe(4);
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

describe("drops", () => {
  const drops = async () => {
    const t = await setup();
    const w = await t.workout("2026-12-16T09:00:00.000Z", [
      [
        BENCH,
        [
          [80_000, 5, true],
          [81_000, 5, false],
        ],
      ],
    ]);
    const [a, b] = w.setIds[0] as [Uuid, Uuid];
    const [d1, d2] = [nextId(), nextId()];
    await t.run((tx) => t.actions.addDrop(tx, a, d1));
    await t.run((tx) => t.actions.addDrop(tx, a, d2));
    const order = async () =>
      (await t.read())?.entries[0]?.sets.map((s) => [s.id, s.type]);
    return { t, a, b, d1, d2, order, workoutId: w.workoutId };
  };

  it("go right after their set, in the order you add them", async () => {
    const { t, a, b, d1, d2, order, workoutId } = await drops();
    expect(await order()).toEqual([
      [a, "normal"],
      [d1, "drop"],
      [d2, "drop"],
      [b, "normal"],
    ]);
    await t.run((tx) => t.actions.finishWorkout(tx, workoutId, NOW));
    await expect(
      t.run((tx) => t.actions.addDrop(tx, a, nextId())),
    ).rejects.toBeInstanceOf(WorkoutFinishedError);
  });

  it("log the next weight down the screen shows", async () => {
    const { t, d1 } = await drops();
    await t.run((tx) =>
      t.actions.completeSet(tx, d1, NOW, (grams) => grams - 10_000),
    );
    expect(await t.getSet(d1)).toMatchObject({ weightG: 70_000, reps: 5 });
  });

  it("stay a set of their own when Finish deletes their set", async () => {
    const { t, a, b, d1, d2, order, workoutId } = await drops();
    const [e1, e2] = [nextId(), nextId()];
    await t.run((tx) => t.actions.addDrop(tx, b, e1));
    await t.run((tx) => t.actions.addDrop(tx, b, e2));
    for (const id of [d2, e1, e2])
      await t.run((tx) => t.actions.completeSet(tx, id, NOW));
    expect(await order()).toHaveLength(6);
    await t.run((tx) => t.actions.finishWorkout(tx, workoutId, NOW));
    const types = async (id: Uuid) => (await t.getSet(id))?.type;
    expect(await Promise.all([a, d1, d2, b, e1, e2].map(types))).toEqual([
      "normal",
      undefined,
      "drop",
      undefined,
      "normal",
      "drop",
    ]);
  });

  it("stay a set of their own when their set is deleted", async () => {
    const { t, a, b, d1, d2, order } = await drops();
    await t.run((tx) => t.edits.deleteSet(tx, d2));
    await t.run((tx) => t.edits.deleteSet(tx, a));
    expect(await order()).toEqual([
      [d1, "normal"],
      [b, "normal"],
    ]);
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
      (tx: SyncStoreTx) => t.actions.setReps(tx, id, 9),
    ] as ((tx: SyncStoreTx) => Promise<unknown>)[]) {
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
      (tx: SyncStoreTx) => t.actions.setReps(tx, id, 9),
    ] as ((tx: SyncStoreTx) => Promise<unknown>)[]) {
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

  it("gives each exercise its lasting note, apart from the note for this workout", async () => {
    const t = await setup();
    await t.run((tx) => t.setExerciseNote(tx, BENCH, "Seat 4"));
    const today = await t.workout("2026-12-16T09:00:00.000Z", [
      [SQUAT, [[null, null, false]]],
    ]);
    // Added by hand, twice: it shows on both.
    for (let i = 0; i < 2; i++)
      await t.run((tx) =>
        t.actions.addExercise(tx, today.workoutId, BENCH, {
          entryId: nextId(),
          setId: nextId(),
        }),
      );
    const notes = async () =>
      (await t.read())?.entries.map((e) => [e.lastingNote, e.notes]);
    expect(await notes()).toEqual([
      [null, null],
      ["Seat 4", null],
      ["Seat 4", null],
    ]);
    await t.run((tx) => t.setExerciseNote(tx, BENCH, null));
    expect(await notes()).toEqual([
      [null, null],
      [null, null],
      [null, null],
    ]);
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
        side: null,
        otherWeightG: null,
        otherReps: null,
        otherCompletedAt: null,
        weightG: null,
        durationS: null,
        reps: null,
        completedAt: null,
        prKinds: [],
      },
      {
        id: today.setIds[0]![1],
        type: "normal",
        side: null,
        otherWeightG: null,
        otherReps: null,
        otherCompletedAt: null,
        weightG: 70_000,
        durationS: null,
        reps: 5,
        completedAt: "2026-12-16T09:00:00.000Z",
        prKinds: [],
      },
    ]);
    expect(view).toMatchObject({
      title: "W",
      notes: null,
      startedAt: "2026-12-16T09:00:00.000Z",
    });
    expect(view?.entries[0]?.notes).toBeNull();
    const lastAt = Date.parse("2026-12-10T09:00:00.000Z");
    expect(view?.entries[0]?.lastTime).toEqual([
      {
        type: "normal",
        side: null,
        otherWeightG: null,
        otherReps: null,
        otherCompletedAt: null,
        completedAt: expect.any(String),
        weightG: 60_000,
        reps: 8,
        durationS: null,
        startedAtMs: lastAt,
      },
      {
        type: "normal",
        side: null,
        otherWeightG: null,
        otherReps: null,
        otherCompletedAt: null,
        completedAt: expect.any(String),
        weightG: 62_500,
        reps: 6,
        durationS: null,
        startedAtMs: lastAt,
      },
    ]);
    expect(view?.entries[0]?.lastTimeAtMs).toBe(lastAt);
    expect(view?.entries[1]?.lastTime).toEqual([]);
    expect(view?.entries[1]?.lastTimeAtMs).toBeNull();
    // For the 3D shelf: each weight once, today's too.
    expect(view?.entries[0]?.ownWeightsG.toSorted((a, b) => a - b)).toEqual([
      60_000, 62_500, 70_000,
    ]);
    expect(view?.entries[1]?.ownWeightsG).toEqual([]);
    // The logged bench set is a local write still waiting in the outbox.
    expect(view?.unsynced).toBe(1);
  });
});
