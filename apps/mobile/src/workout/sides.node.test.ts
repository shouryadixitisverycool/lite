import { DatabaseSync } from "node:sqlite";
import {
  createLocalWriter,
  LIBRARY_EXERCISES,
  readSelfWorkoutDetail,
  type Sides,
  type SqlDatabase,
  SqliteSyncStore,
  type Uuid,
} from "@lite/core";
import { describe, expect, it } from "vitest";
import { expoSqliteDriver } from "../data/expo-sqlite-driver";
import { fakeExpoDatabase } from "../data/fake-expo-database";
import { updateCustomExercise } from "../exercises/data";
import { draftFrom } from "../exercises/logic";
import { workoutEdits } from "./edits";
import { readActiveWorkout } from "./read-workout";
import { createSetActions } from "./set-actions";
import { countsSides, exampleSet, sidesMath } from "./sides-logic";

const ME: Uuid = "0193c8a1-0000-7000-8000-000000000001";
const libraryId = (name: string): Uuid => {
  const found = LIBRARY_EXERCISES.find((e) => e.name === name);
  if (!found) throw new Error(`no ${name}`);
  return found.id;
};
/** Counts both sides by default. */
const CURL = libraryId("Dumbbell Bicep Curl");
/** Counts once by default. */
const BENCH = libraryId("Barbell Bench Press - Medium Grip");

let n = 0;
const nextId = (): Uuid =>
  `0193c8a1-0000-7000-8000-${String(++n).padStart(12, "0")}`;

async function setup() {
  const db: SqlDatabase = expoSqliteDriver(
    fakeExpoDatabase(new DatabaseSync(":memory:")),
  );
  const store = await SqliteSyncStore.open(db);
  const writer = createLocalWriter({ ownerId: ME, generateId: nextId });
  const app = { writer, db, ownerId: ME };
  const actions = createSetActions(app);
  const edits = workoutEdits(app);

  /** A workout with one logged set of the exercise, finished unless `open`. */
  async function log(
    startedAt: string,
    exerciseId: Uuid,
    kg: number,
    reps: number,
    open = false,
  ) {
    const workoutId = nextId();
    const entryId = nextId();
    const setId = nextId();
    await store.transaction(async (tx) => {
      await writer.createWorkout(tx, workoutId, { title: "W", startedAt });
      expect(
        await actions.addExercise(tx, workoutId, exerciseId, {
          entryId,
          setId,
        }),
      ).toBe(true);
      await actions.setWeight(tx, setId, kg * 1000);
      await actions.setReps(tx, setId, reps);
      await actions.completeSet(tx, setId, startedAt);
      if (!open) await actions.finishWorkout(tx, workoutId, startedAt);
    });
    return { workoutId, entryId, setId };
  }
  const pick = (entryId: Uuid, sides: Sides) =>
    store.transaction((tx) => edits.setSides(tx, entryId, sides));
  const stored = async (entryId: Uuid) =>
    (await store.transaction((tx) => tx.getEntry(entryId)))?.sides;
  const prs = async (setId: Uuid) =>
    (await store.transaction((tx) => tx.getSet(setId)))?.prKinds;
  const outbox = () => store.transaction((tx) => tx.listOutbox());
  const volumeKg = async (workoutId: Uuid) => {
    const detail = await store.read((d) =>
      readSelfWorkoutDetail(d, { ownerId: ME, workoutId }),
    );
    return (detail?.totalVolumeG ?? 0) / 1000;
  };
  return { app, store, writer, log, pick, stored, prs, outbox, volumeKg };
}

const DAY = (d: number) =>
  `2026-11-${String(d).padStart(2, "0")}T09:00:00.000Z`;

describe("picking sides on an entry", () => {
  it("stores what differs from the exercise's default, and null for the default", async () => {
    const t = await setup();
    const curl = await t.log(DAY(1), CURL, 10, 10);
    const bench = await t.log(DAY(2), BENCH, 60, 5);
    expect(await t.stored(curl.entryId)).toBeNull();

    await t.pick(curl.entryId, 1);
    await t.pick(bench.entryId, 2);
    expect(await t.stored(curl.entryId)).toBe(1);
    expect(await t.stored(bench.entryId)).toBe(2);

    await t.pick(curl.entryId, 2);
    await t.pick(bench.entryId, 1);
    expect(await t.stored(curl.entryId)).toBeNull();
    expect(await t.stored(bench.entryId)).toBeNull();
  });

  it("sends nothing when the pick is what the entry already uses", async () => {
    const t = await setup();
    const curl = await t.log(DAY(1), CURL, 10, 10);
    const before = (await t.outbox()).length;
    await t.pick(curl.entryId, 2);
    expect(await t.outbox()).toHaveLength(before);
  });

  it("does nothing for an entry that's gone", async () => {
    const t = await setup();
    await expect(t.pick(nextId(), 2)).resolves.toBeUndefined();
  });

  it("changes volume and leaves the set as entered", async () => {
    const t = await setup();
    const curl = await t.log(DAY(1), CURL, 10, 10);
    expect(await t.volumeKg(curl.workoutId)).toBe(200);
    await t.pick(curl.entryId, 1);
    expect(await t.volumeKg(curl.workoutId)).toBe(100);
    expect(
      await t.store.transaction((tx) => tx.getSet(curl.setId)),
    ).toMatchObject({ weightG: 10_000, reps: 10 });
  });

  it("recomputes PRs in this workout and in later ones", async () => {
    const t = await setup();
    await t.log(DAY(1), BENCH, 60, 10);
    const second = await t.log(DAY(2), BENCH, 50, 11);
    const third = await t.log(DAY(3), BENCH, 55, 11);
    // 605 kg beats 600.
    expect(await t.prs(third.setId)).toContain("volume");

    // 50 × 11 × 2 = 1,100 kg is now the best set.
    await t.pick(second.entryId, 2);
    expect(await t.prs(second.setId)).toContain("volume");
    expect(await t.prs(third.setId)).not.toContain("volume");

    await t.pick(second.entryId, 1);
    expect(await t.prs(second.setId)).not.toContain("volume");
    expect(await t.prs(third.setId)).toContain("volume");
  });
});

describe("adding an exercise again", () => {
  it("repeats the last override, and stops once it's back on the default", async () => {
    const t = await setup();
    const first = await t.log(DAY(1), CURL, 10, 10);
    await t.pick(first.entryId, 1);

    const second = await t.log(DAY(2), CURL, 10, 10);
    expect(await t.stored(second.entryId)).toBe(1);

    await t.pick(second.entryId, 2);
    const third = await t.log(DAY(3), CURL, 10, 10);
    expect(await t.stored(third.entryId)).toBeNull();
  });

  it("follows the latest workout, not an older one corrected later", async () => {
    const t = await setup();
    const old = await t.log(DAY(1), CURL, 10, 10);
    await t.log(DAY(2), CURL, 10, 10);
    await t.pick(old.entryId, 1);
    const next = await t.log(DAY(3), CURL, 10, 10);
    expect(await t.stored(next.entryId)).toBeNull();
  });

  it("gives the workout screen the entry's own override", async () => {
    const t = await setup();
    const open = await t.log(DAY(1), CURL, 10, 10, true);
    const read = () => t.store.read((d) => readActiveWorkout(d, ME));
    expect((await read())?.entries[0]?.sides).toBeNull();
    await t.pick(open.entryId, 1);
    expect((await read())?.entries[0]?.sides).toBe(1);
  });

  it("tells the workout screen which sets are split, so the sheet's sum skips them", async () => {
    const t = await setup();
    const last = await t.log("2026-12-13T09:00:00.000Z", CURL, 20, 8);
    const now = await t.log("2026-12-14T09:00:00.000Z", CURL, 20, 8, true);
    await t.store.transaction(async (tx) => {
      for (const { setId } of [last, now])
        await t.writer.patchSet(tx, setId, {
          side: "left",
          otherWeightG: 17_500,
          otherReps: 6,
        });
    });
    const view = await t.store.read((d) => readActiveWorkout(d, ME));
    const entry = view?.entries[0];
    expect(entry?.sets[0]?.side).toBe("left");
    expect(entry?.lastTime[0]?.side).toBe("left");
    expect(
      exampleSet([...(entry?.sets ?? []), ...(entry?.lastTime ?? [])]),
    ).toBeNull();
  });
});

describe("a custom exercise's sides", () => {
  it("moves entries that follow the default, keeps overrides and recomputes PRs", async () => {
    const t = await setup();
    const id = nextId();
    await t.store.transaction((tx) =>
      t.writer.createCustomExercise(tx, id, {
        name: "Bag curl",
        kind: "weightReps",
        equipment: null,
        primaryMuscles: [],
        secondaryMuscles: [],
      }),
    );
    const first = await t.log(DAY(1), id, 20, 10);
    await t.pick(first.entryId, 2);
    await t.pick(first.entryId, 1); // the default: null
    const second = await t.log(DAY(2), id, 15, 10);
    await t.pick(second.entryId, 2); // 300 kg beats 200
    expect(await t.prs(second.setId)).toContain("volume");

    await t.store.transaction(async (tx) => {
      const row = await tx.getCustomExercise(id);
      if (!row) throw new Error("missing");
      const baseline = draftFrom(row);
      await updateCustomExercise(
        t.app,
        tx,
        id,
        baseline,
        { ...baseline, sides: 2 },
        row.name,
      );
    });
    expect(await t.volumeKg(first.workoutId)).toBe(400);
    expect(await t.volumeKg(second.workoutId)).toBe(300);
    expect(await t.prs(second.setId)).not.toContain("volume");
    expect((await t.outbox()).some((o) => o.entity === "customExercise")).toBe(
      true,
    );
  });
});

describe("the sides sheet", () => {
  it("is there for lifts with volume only", () => {
    expect(countsSides("weightReps")).toBe(true);
    expect(countsSides("weightedBodyweight")).toBe(true);
    expect(countsSides("somethingNewer")).toBe(true);
    for (const kind of [
      "repsOnly",
      "assistedBodyweight",
      "duration",
      "weightDuration",
      "distanceDuration",
      null,
    ])
      expect(countsSides(kind)).toBe(false);
  });

  it("does the sum with the newest set that has one", () => {
    const set = { weightG: 20_000, reps: 10, side: null };
    expect(
      exampleSet([
        { weightG: 5_000, reps: 5, side: null },
        set,
        { weightG: null, reps: 8, side: null },
      ]),
    ).toBe(set);
    expect(exampleSet([{ weightG: 0, reps: 8, side: null }])).toBeNull();
    // A split set's volume is the same at both settings.
    const split = { weightG: 30_000, reps: 8, side: "left" as const };
    expect(exampleSet([set, split])).toBe(set);
    expect(exampleSet([split])).toBeNull();
    // A drop is lighter than what you plan to lift.
    const drop = { weightG: 15_000, reps: 10, side: null, type: "drop" };
    expect(exampleSet([set, drop])).toBe(set);
    expect(exampleSet([drop])).toBe(drop);
    expect(sidesMath(set, 1, "kg")).toEqual({
      sum: "20 × 10",
      total: "200 kg",
    });
    expect(sidesMath(set, 2, "kg")).toEqual({
      sum: "20 × 10 × 2",
      total: "400 kg",
    });
  });
});
