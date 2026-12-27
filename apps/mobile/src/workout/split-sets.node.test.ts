import { DatabaseSync } from "node:sqlite";
import {
  createLocalWriter,
  LIBRARY_EXERCISES,
  SetStaysEvenError,
  type SideChoice,
  SideMissingError,
  type SideName,
  type SqlDatabase,
  SqliteSyncStore,
  type Uuid,
} from "@lite/core";
import { describe, expect, it } from "vitest";
import { expoSqliteDriver } from "../data/expo-sqlite-driver";
import { fakeExpoDatabase } from "../data/fake-expo-database";
import { workoutEdits } from "./edits";
import { onSide } from "./parts";
import { readActiveWorkout } from "./read-workout";
import { createSetActions } from "./set-actions";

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
const PLANK = libraryId("Plank");

let n = 0;
const nextId = (): Uuid =>
  `0193c8a1-0000-7000-8000-${String(++n).padStart(12, "0")}`;
/** A time on 1 December, a minute later each. */
const at = (minute: number) =>
  new Date(Date.UTC(2026, 11, 1, 9, minute)).toISOString();

async function setup() {
  const db: SqlDatabase = expoSqliteDriver(
    fakeExpoDatabase(new DatabaseSync(":memory:")),
  );
  const store = await SqliteSyncStore.open(db);
  const writer = createLocalWriter({ ownerId: ME, generateId: nextId });
  const app = { writer, db, ownerId: ME };
  const actions = createSetActions(app);
  const edits = workoutEdits(app);
  const run = <T>(fn: Parameters<typeof store.transaction<T>>[0]) =>
    store.transaction(fn);

  /** An open workout with one empty set of the exercise. */
  async function start(exerciseId: Uuid, startedAt = at(0)) {
    const workoutId = nextId();
    const entryId = nextId();
    const setId = nextId();
    await run(async (tx) => {
      await writer.createWorkout(tx, workoutId, { title: "W", startedAt });
      await actions.addExercise(tx, workoutId, exerciseId, { entryId, setId });
    });
    return { workoutId, entryId, setId };
  }
  const add = async (entryId: Uuid) => {
    const id = nextId();
    await run((tx) => actions.addSet(tx, entryId, id));
    return id;
  };
  const log = (
    setId: Uuid,
    side: SideName | null,
    kg: number,
    reps: number,
    minute: number,
  ) =>
    run(async (tx) => {
      await actions.setWeight(tx, setId, kg * 1000, side);
      await actions.setReps(tx, setId, reps, side);
      return actions.completeSet(tx, setId, at(minute), undefined, side);
    });
  const tap = (setId: Uuid, side: SideName | null, minute: number) =>
    run((tx) => actions.completeSet(tx, setId, at(minute), undefined, side));
  const choose = (setId: Uuid, choice: SideChoice, backToOne = false) =>
    run((tx) => edits.chooseSides(tx, setId, choice, backToOne));
  const get = async (setId: Uuid) => {
    const set = await run((tx) => tx.getSet(setId));
    if (!set) throw new Error("no set");
    return set;
  };
  const on = async (setId: Uuid, side: SideName) => {
    const { weightG, reps, completedAt } = onSide(await get(setId), side);
    return { weightG, reps, completedAt };
  };
  const sides = async (entryId: Uuid) =>
    (await run((tx) => tx.getEntry(entryId)))?.sides;
  const read = () => store.read((d) => readActiveWorkout(d, ME));
  return {
    run,
    actions,
    start,
    add,
    log,
    tap,
    choose,
    get,
    on,
    sides,
    read,
  };
}

describe("logging a side", () => {
  it("keeps each side's numbers and time, with the right side first", async () => {
    const t = await setup();
    const { setId } = await t.start(CURL);
    await t.choose(setId, "both");
    await t.log(setId, "right", 18, 7, 1);
    expect(await t.on(setId, "left")).toMatchObject({ completedAt: null });

    await t.log(setId, "left", 20, 8, 3);
    expect(await t.on(setId, "right")).toEqual({
      weightG: 18_000,
      reps: 7,
      completedAt: at(1),
    });
    expect(await t.on(setId, "left")).toEqual({
      weightG: 20_000,
      reps: 8,
      completedAt: at(3),
    });
    const [set] = (await t.read())?.entries[0]?.sets ?? [];
    expect(set).toMatchObject({ side: "right", otherWeightG: 20_000 });
  });

  it("needs a side for a split set", async () => {
    const t = await setup();
    const { setId } = await t.start(CURL);
    await t.choose(setId, "both");
    await expect(t.tap(setId, null, 1)).rejects.toThrow(SideMissingError);
  });

  it("fills an empty side from the same side of the set above", async () => {
    const t = await setup();
    const { entryId, setId } = await t.start(CURL);
    await t.choose(setId, "both");
    await t.log(setId, "left", 20, 8, 1);
    await t.log(setId, "right", 18, 7, 2);
    const next = await t.add(entryId);
    expect((await t.get(next)).side).toBe("left");

    await t.tap(next, "right", 3);
    await t.tap(next, "left", 4);
    expect(await t.on(next, "right")).toMatchObject({
      weightG: 18_000,
      reps: 7,
    });
    expect(await t.on(next, "left")).toMatchObject({
      weightG: 20_000,
      reps: 8,
    });
  });

  it("unticks one side and leaves the other", async () => {
    const t = await setup();
    const { setId } = await t.start(CURL);
    await t.choose(setId, "both");
    await t.log(setId, "left", 20, 8, 1);
    await t.log(setId, "right", 18, 7, 2);
    await t.run((tx) => t.actions.uncompleteSet(tx, setId, "left"));
    expect(await t.on(setId, "left")).toEqual({
      weightG: 20_000,
      reps: 8,
      completedAt: null,
    });
    expect(await t.on(setId, "right")).toMatchObject({ completedAt: at(2) });
  });

  it("says only what the second side adds is a record", async () => {
    const t = await setup();
    const before = await t.start(CURL);
    await t.log(before.setId, null, 15, 8, 0);
    await t.run((tx) => t.actions.finishWorkout(tx, before.workoutId, at(1)));

    const { setId } = await t.start(CURL, at(10));
    await t.choose(setId, "both");
    expect(await t.log(setId, "left", 20, 8, 11)).toContain("weight");
    // Lighter than the left, so nothing new.
    expect(await t.log(setId, "right", 18, 8, 12)).not.toContain("weight");
    expect((await t.get(setId)).prKinds).toContain("weight");
  });
});

describe("choosing sides", () => {
  it("splits this set and the ones after it, and joins them again", async () => {
    const t = await setup();
    const { entryId, setId } = await t.start(CURL);
    const [second, third] = [await t.add(entryId), await t.add(entryId)];
    const all = async () =>
      Promise.all(
        [setId, second, third].map(async (s) => (await t.get(s)).side),
      );
    await t.choose(second, "both");
    expect(await all()).toEqual([null, "left", "left"]);
    await t.choose(second, "even");
    expect(await all()).toEqual([null, null, null]);
  });

  it("turns a ×1 exercise to ×2 with the first split, and back when asked", async () => {
    const t = await setup();
    const { entryId, setId } = await t.start(BENCH);
    expect(await t.choose(setId, "both")).toBe(true);
    expect(await t.sides(entryId)).toBe(2);
    await t.choose(setId, "even", true);
    expect(await t.sides(entryId)).toBeNull();
  });

  it("keeps ×2 when you didn't ask, or a split set is left", async () => {
    const t = await setup();
    const { entryId, setId } = await t.start(BENCH);
    await t.choose(setId, "both");
    await t.log(setId, "left", 20, 8, 1);
    const next = await t.add(entryId);
    await t.choose(next, "even", true);
    expect(await t.sides(entryId)).toBe(2);

    const u = await setup();
    const other = await u.start(BENCH);
    await u.choose(other.setId, "both");
    await u.choose(other.setId, "even");
    expect(await u.sides(other.entryId)).toBe(2);
  });

  it("leaves an exercise that was ×2 already", async () => {
    const t = await setup();
    const { entryId, setId } = await t.start(CURL);
    expect(await t.choose(setId, "both")).toBe(false);
    expect(await t.sides(entryId)).toBeNull();
  });

  it("refuses a timed exercise", async () => {
    const t = await setup();
    const { setId } = await t.start(PLANK);
    await expect(t.choose(setId, "both")).rejects.toThrow(SetStaysEvenError);
  });
});

describe("the next workout and Finish", () => {
  it("starts split after you ended on a split set", async () => {
    const t = await setup();
    const first = await t.start(CURL);
    await t.choose(first.setId, "both");
    await t.log(first.setId, "left", 20, 8, 1);
    await t.log(first.setId, "right", 18, 7, 2);
    await t.run((tx) => t.actions.finishWorkout(tx, first.workoutId, at(3)));

    const next = await t.start(CURL, at(10));
    expect((await t.get(next.setId)).side).toBe("left");
    await t.tap(next.setId, "right", 11);
    expect(await t.on(next.setId, "right")).toMatchObject({
      weightG: 18_000,
      reps: 7,
    });
  });

  it("keeps a half-done set with its done side and drops an empty one", async () => {
    const t = await setup();
    const { workoutId, entryId, setId } = await t.start(CURL);
    await t.choose(setId, "both");
    const empty = await t.add(entryId);
    await t.log(setId, "right", 18, 7, 1);
    await t.run((tx) => t.actions.finishWorkout(tx, workoutId, at(2)));
    expect(await t.get(setId)).toMatchObject({
      side: "rightOnly",
      weightG: 18_000,
      reps: 7,
      completedAt: at(1),
    });
    await expect(t.get(empty)).rejects.toThrow("no set");
  });
});

describe("a split set with only its other side logged", () => {
  // An old app's untick, or two phones, can leave one that sync hasn't repaired.
  it("counts as last time, and its weight is one of yours", async () => {
    const t = await setup();
    const { setId, workoutId } = await t.start(CURL);
    await t.choose(setId, "both");
    await t.log(setId, "left", 20, 8, 1);
    await t.log(setId, "right", 18, 7, 2);
    const set = await t.get(setId);
    await t.run(async (tx) => {
      await tx.upsertSet({ ...set, completedAt: null });
      const workout = await tx.getWorkout(workoutId);
      if (workout) await tx.upsertWorkout({ ...workout, finishedAt: at(9) });
    });
    await t.start(CURL, at(20));
    const entry = (await t.read())?.entries[0];
    expect(entry?.lastTime).toMatchObject([
      { side: "right", weightG: 18_000, reps: 7, completedAt: at(2) },
    ]);
    expect(entry?.ownWeightsG.toSorted((a, b) => a - b)).toEqual([
      18_000, 20_000,
    ]);
    expect(entry?.sets[0]?.side).toBeTruthy(); // Starts split, like last time.
  });

  it("counts as not synced yet", async () => {
    const t = await setup();
    const { setId } = await t.start(CURL);
    await t.choose(setId, "both");
    await t.log(setId, "left", 20, 8, 1);
    await t.log(setId, "right", 18, 7, 2);
    const set = await t.get(setId);
    await t.run((tx) => tx.upsertSet({ ...set, completedAt: null }));
    expect((await t.read())?.unsynced).toBe(1);
  });
});
