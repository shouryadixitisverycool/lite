import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import {
  copyFriendWorkoutToActiveWorkout,
  createLocalWriter,
  createNodeSqliteDriver,
  createRoutine,
  type DoneAs,
  finishWorkout,
  type LocalWriter,
  libraryExerciseId,
  readDoneAs,
  readExerciseSetting,
  readStartingSides,
  type Sides,
  type SplitFields,
  SqliteSyncStore,
  saveFriendWorkoutAsRoutine,
  setExerciseDoneAs,
  sidesOfDoneAs,
  startOn,
  startWorkoutFromRoutine,
  type Uuid,
} from "../index.ts";

const SAM: Uuid = "0193c8a1-0000-7000-8000-000000000001";
const RIA: Uuid = "0193c8a1-0000-7000-8000-000000000002";
/** Counts once by default. */
const BENCH = libraryExerciseId("Barbell_Bench_Press_-_Medium_Grip");
/** Counts twice by default. */
const CURL = libraryExerciseId("Dumbbell_Bicep_Curl");
const PLANK = libraryExerciseId("Plank");
/** Reps only. */
const PUSHUP = libraryExerciseId("Pushups");

let seq = 0;
const nextId = (): Uuid =>
  `0193c8a1-0000-7000-9000-${(++seq).toString(16).padStart(12, "0")}`;
const sam = createLocalWriter({ ownerId: SAM, generateId: nextId });
const ria = createLocalWriter({ ownerId: RIA, generateId: nextId });

const at = (day: number, minute: number) =>
  `2026-12-${String(day).padStart(2, "0")}T09:${String(minute).padStart(2, "0")}:00.000Z`;

type SetSpec = Partial<SplitFields> & { type?: "normal" | "drop" };
const LIFT = { weightG: 20_000, reps: 8 };
const OPEN: SetSpec = LIFT;
const DONE: SetSpec = { ...LIFT, completedAt: at(10, 1) };
const SPLIT: SetSpec = {
  ...LIFT,
  side: "left",
  otherWeightG: 20_000,
  otherReps: 8,
};
const SPLIT_HALF: SetSpec = { ...SPLIT, completedAt: at(10, 1) };
const SPLIT_DONE: SetSpec = { ...SPLIT_HALF, otherCompletedAt: at(10, 2) };

async function setup() {
  const db = createNodeSqliteDriver(new DatabaseSync(":memory:"));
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
  const ask = (exerciseId: Uuid) => ({ ownerId: SAM, exerciseId });

  const log = async (
    exerciseId: Uuid,
    sets: SetSpec[],
    options: {
      writer?: LocalWriter;
      day?: number;
      open?: boolean;
      sides?: Sides;
    } = {},
  ) => {
    const { writer = sam, day = 10, open = false, sides } = options;
    const [workoutId, entryId] = [nextId(), nextId()];
    await store.transaction(async (tx) => {
      await writer.createWorkout(tx, workoutId, {
        title: `Day ${day}`,
        startedAt: at(day, 0),
        finishedAt: open ? null : at(day, 59),
      });
      await writer.createEntry(tx, entryId, {
        workoutId,
        exerciseId,
        position: 0,
        ...(sides ? { sides } : {}),
      });
      for (const [position, spec] of sets.entries())
        await writer.createSet(tx, nextId(), {
          workoutId,
          entryId,
          position,
          ...spec,
        });
    });
    return { workoutId, entryId };
  };
  const rows = (workoutId: Uuid) =>
    store.transaction(async (tx) => ({
      entries: await tx.listEntriesByWorkout(workoutId),
      sets: (await tx.listSetsByWorkout(workoutId)).sort(
        (a, b) => a.position - b.position,
      ),
    }));

  return {
    db,
    store,
    log,
    rows,
    doneAs: (exerciseId: Uuid) => readDoneAs(db, ask(exerciseId)),
    start: (exerciseId: Uuid) =>
      store.transaction((tx) => readStartingSides(tx, db, ask(exerciseId))),
    set: (exerciseId: Uuid, doneAs: DoneAs) =>
      store.transaction((tx) =>
        setExerciseDoneAs(tx, sam, db, { ...ask(exerciseId), doneAs }),
      ),
    startRoutine: async (exerciseId: Uuid, plan?: "split") => {
      const [routineId, workoutId] = [nextId(), nextId()];
      const set = {
        type: "normal" as const,
        ...LIFT,
        durationS: null,
        distanceM: null,
      };
      await store.transaction(async (tx) => {
        await createRoutine(tx, sam, db, {
          ownerId: SAM,
          routineId,
          name: "Day A",
          rightSides: plan
            ? [
                {
                  exerciseId,
                  setNumber: 1,
                  ...LIFT,
                  rightWeightG: LIFT.weightG,
                  rightReps: LIFT.reps,
                },
              ]
            : [],
          exercises: [
            {
              exerciseId,
              supersetGroup: null,
              restSeconds: null,
              notes: null,
              sets: [set, { ...set, type: "drop" as const }],
            },
          ],
        });
        await startWorkoutFromRoutine(tx, sam, db, {
          ownerId: SAM,
          routineId,
          workoutId,
          startedAt: at(20, 0),
          nextId,
        });
      });
      return rows(workoutId);
    },
  };
}

describe("where an exercise starts before anyone sets it", () => {
  it("takes the exercise's default without history", async () => {
    const { doneAs, start } = await setup();
    expect(await doneAs(BENCH)).toBe("once");
    expect(await doneAs(CURL)).toBe("each");
    expect(await start(CURL)).toEqual({
      saved: false,
      sides: null,
      layout: "even",
    });
  });

  it("takes the last workout's count and left and right", async () => {
    const { doneAs, start, log } = await setup();
    await log(CURL, [DONE], { sides: 1 });
    expect(await doneAs(CURL)).toBe("once");
    expect(await start(CURL)).toMatchObject({ sides: 1, layout: "even" });
    await log(CURL, [{ ...SPLIT_DONE, otherCompletedAt: at(11, 5) }], {
      day: 11,
    });
    expect(await doneAs(CURL)).toBe("leftRight");
    expect(await start(CURL)).toMatchObject({ saved: false, layout: "both" });
  });

  it("doesn't take a friend's", async () => {
    const { doneAs, log } = await setup();
    await log(CURL, [SPLIT_DONE], { writer: ria });
    expect(await doneAs(CURL)).toBe("each");
  });

  it("lets what the user set win over the last workout", async () => {
    const { db, doneAs, start, log, set } = await setup();
    await log(CURL, [SPLIT_DONE], { sides: 1 });
    await set(CURL, "each");
    expect(await doneAs(CURL)).toBe("each");
    expect(await start(CURL)).toEqual({
      saved: true,
      sides: null,
      layout: "even",
    });
    expect(
      await readExerciseSetting(db, { ownerId: RIA, exerciseId: CURL }),
    ).toBeNull();
  });
});

describe("what a new entry stores", () => {
  it.each([
    ["once", 1, "even"],
    ["each", 2, "even"],
    ["leftRight", 2, "both"],
    ["left", 1, "leftOnly"],
    ["right", 1, "rightOnly"],
  ] as const)("%s counts %i and starts %s", async (doneAs, count, layout) => {
    const { start, set } = await setup();
    expect(sidesOfDoneAs(doneAs)).toBe(count);
    await set(BENCH, doneAs);
    await set(CURL, doneAs);
    // Null when the count is the exercise's own.
    expect(await start(BENCH)).toEqual({
      saved: true,
      sides: count === 1 ? null : count,
      layout,
    });
    expect(await start(CURL)).toEqual({
      saved: true,
      sides: count === 2 ? null : count,
      layout,
    });
  });

  it("never splits a timed exercise", async () => {
    const { start, set } = await setup();
    await set(PLANK, "leftRight");
    expect((await start(PLANK)).layout).toBe("even");
  });

  it("puts the same numbers on both sides", () => {
    expect(startOn("even", LIFT)).toEqual({});
    expect(startOn("leftOnly", LIFT)).toEqual({ side: "leftOnly" });
    expect(startOn("both", LIFT)).toMatchObject({
      side: "left",
      otherWeightG: 20_000,
      otherReps: 8,
    });
  });
});

describe("changing it during a workout", () => {
  it("changes the open sets and the count when nothing is logged", async () => {
    const { log, rows, set } = await setup();
    const { workoutId } = await log(BENCH, [OPEN, { ...OPEN, type: "drop" }], {
      open: true,
    });
    expect(await set(BENCH, "leftRight")).toEqual({ keptCount: false });
    let now = await rows(workoutId);
    expect(now.entries[0]?.sides).toBe(2);
    expect(now.sets[0]).toMatchObject({ side: "left", ...LIFT, otherReps: 8 });
    expect(now.sets[1]?.side).toBeNull();

    await set(BENCH, "right");
    now = await rows(workoutId);
    expect(now.entries[0]?.sides).toBeNull();
    expect(now.sets[0]).toMatchObject({
      side: "rightOnly",
      ...LIFT,
      otherReps: null,
    });

    await set(BENCH, "once");
    expect((await rows(workoutId)).sets[0]).toMatchObject({
      side: null,
      ...LIFT,
    });
  });

  it("leaves logged and half-logged sets, and the count they have", async () => {
    const { log, rows, set } = await setup();
    const { workoutId } = await log(CURL, [DONE, SPLIT_HALF, OPEN, SPLIT], {
      open: true,
    });
    const before = await rows(workoutId);
    expect(await set(CURL, "once")).toEqual({ keptCount: true });
    const after = await rows(workoutId);
    expect(after.entries).toEqual(before.entries);
    expect(after.sets.slice(0, 2)).toEqual(before.sets.slice(0, 2));
    expect(after.sets.map((s) => s.side)).toEqual([null, "left", null, null]);
    // The same count needs no warning, and neither does an exercise without volume.
    expect(await set(CURL, "each")).toEqual({ keptCount: false });
    await log(PUSHUP, [DONE, OPEN], { open: true, sides: 2 });
    expect(await set(PUSHUP, "once")).toEqual({ keptCount: false });
  });

  it("says when only an open drop keeps the old count", async () => {
    const drop: SetSpec = { ...OPEN, type: "drop" };
    for (const [sets, keptCount] of [
      [[DONE, OPEN], false],
      [[DONE, OPEN, drop], true],
    ] as const) {
      const { log, set } = await setup();
      await log(CURL, [...sets], { open: true });
      expect(await set(CURL, "left")).toEqual({ keptCount });
    }
  });

  it("never touches finished workouts or a friend's running one", async () => {
    const { log, rows, set } = await setup();
    const done = await log(CURL, [DONE, SPLIT_DONE, OPEN], { sides: 1 });
    const hers = await log(CURL, [OPEN], { writer: ria, day: 11, open: true });
    const before = [await rows(done.workoutId), await rows(hers.workoutId)];
    await set(CURL, "leftRight");
    await set(CURL, "right");
    expect([await rows(done.workoutId), await rows(hers.workoutId)]).toEqual(
      before,
    );
  });

  it("leaves the workout's other exercises", async () => {
    const { log, rows, set } = await setup();
    const { workoutId } = await log(CURL, [OPEN], { open: true });
    const before = await rows(workoutId);
    await set(BENCH, "leftRight");
    expect(await rows(workoutId)).toEqual(before);
  });

  it("queues the setting once when it doesn't change", async () => {
    const { store, set } = await setup();
    await set(CURL, "left");
    await set(CURL, "left");
    const ops = await store.transaction((tx) => tx.listOutbox());
    expect(ops.filter((op) => op.entity === "exerciseSetting")).toHaveLength(1);
  });

  it("keeps a record that was logged before it", async () => {
    const { store, log, rows, set } = await setup();
    const lighter = { weightG: 10_000, reps: 8, completedAt: at(9, 1) };
    await log(CURL, [lighter], { day: 9 });
    const { workoutId } = await log(CURL, [DONE, OPEN], { open: true });
    const [doneSet] = (await rows(workoutId)).sets;
    await store.transaction((tx) =>
      sam.patchSet(tx, doneSet?.id as Uuid, { prKinds: ["weight"] }),
    );
    await set(CURL, "leftRight");
    await set(CURL, "each");
    await store.transaction((tx) =>
      finishWorkout(tx, sam, workoutId, at(10, 30)),
    );
    const [logged] = (await rows(workoutId)).sets;
    expect(logged).toMatchObject({ ...LIFT, completedAt: at(10, 1) });
    expect(logged?.prKinds).toContain("weight");
  });
});

describe("a routine", () => {
  it("without sides starts the way the exercise is done", async () => {
    const { set, startRoutine } = await setup();
    await set(BENCH, "left");
    const { entries, sets } = await startRoutine(BENCH);
    expect(entries[0]?.sides).toBeNull();
    expect(sets.map((s) => s.side)).toEqual(["leftOnly", null]);
  });

  it("that plans left and right wins over the setting", async () => {
    const { set, startRoutine } = await setup();
    await set(BENCH, "once");
    const { sets } = await startRoutine(BENCH, "split");
    expect(sets.map((s) => s.side)).toEqual(["left", null]);
  });
});

describe("a workout saved as a routine", () => {
  const RIGHT_ONLY: SetSpec = { ...DONE, side: "rightOnly" };
  const save = async (sets: SetSpec[], doneAs: DoneAs | null) => {
    const { db, store, log, set } = await setup();
    const source = await log(CURL, sets);
    if (doneAs) await set(CURL, doneAs);
    const routineId = nextId();
    return store.transaction(async (tx) => {
      await saveFriendWorkoutAsRoutine(tx, sam, db, {
        ownerId: SAM,
        sourceWorkoutId: source.workoutId,
        routineId,
        nextId,
      });
      const routine = await tx.getRoutine(routineId);
      expect(routine?.exercises[0]?.sets).toMatchObject(sets.map(() => LIFT));
      return routine?.rightSides.map((r) => r.setNumber);
    });
  };

  it("leaves one-sided sets to the setting", async () => {
    expect(await save([RIGHT_ONLY, RIGHT_ONLY], "right")).toEqual([]);
    expect(await save([RIGHT_ONLY], null)).toEqual([]);
  });

  it("plans both sides where one was skipped", async () => {
    expect(await save([SPLIT_DONE, RIGHT_ONLY], null)).toEqual([1, 2]);
    expect(await save([SPLIT_DONE, RIGHT_ONLY], "leftRight")).toEqual([1, 2]);
  });

  it("plans both sides when the skipped one is in another block", async () => {
    const { db, store, log } = await setup();
    const { workoutId } = await log(CURL, [SPLIT_DONE]);
    await store.transaction(async (tx) => {
      const entryId = nextId();
      await sam.createEntry(tx, entryId, {
        workoutId,
        exerciseId: CURL,
        position: 1,
      });
      await sam.createSet(tx, nextId(), {
        workoutId,
        entryId,
        position: 0,
        ...RIGHT_ONLY,
      });
    });
    const routineId = nextId();
    const routine = await store.transaction(async (tx) => {
      await saveFriendWorkoutAsRoutine(tx, sam, db, {
        ownerId: SAM,
        sourceWorkoutId: workoutId,
        routineId,
        nextId,
      });
      return tx.getRoutine(routineId);
    });
    expect(routine?.rightSides.map((r) => r.setNumber)).toEqual([1, 2]);
  });

  it("plans no split that the setting says otherwise", async () => {
    expect(await save([SPLIT_DONE], "each")).toEqual([]);
  });
});

describe("a friend's workout", () => {
  const copy = async (doneAs: DoneAs | null, theirs: SetSpec) => {
    const { db, store, log, rows, set } = await setup();
    if (doneAs) await set(CURL, doneAs);
    const source = await log(CURL, [theirs], { writer: ria, sides: 1 });
    const workoutId = nextId();
    await store.transaction((tx) =>
      copyFriendWorkoutToActiveWorkout(tx, sam, db, {
        ownerId: SAM,
        sourceWorkoutId: source.workoutId,
        workoutId,
        startedAt: at(20, 0),
        nextId,
      }),
    );
    const { entries, sets } = await rows(workoutId);
    return { sides: entries[0]?.sides, set: sets[0] };
  };

  it("keeps their left and right until you set the exercise", async () => {
    expect((await copy(null, SPLIT_DONE)).set?.side).toBe("left");
    const even = await copy("once", SPLIT_DONE);
    expect(even).toMatchObject({ sides: 1, set: { side: null, ...LIFT } });
    const split = await copy("leftRight", DONE);
    expect(split).toMatchObject({
      sides: null,
      set: { side: "left", ...LIFT, otherReps: 8, completedAt: null },
    });
  });
});
