import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, vi } from "vitest";
import {
  changeAddedToHelp,
  changePlannedToHelp,
  createLocalWriter,
  createNodeSqliteDriver,
  createPrDetector,
  createRoutine,
  EVEN_SET,
  hasAddedWeightSets,
  type PlannedHelpChange,
  type RoutineExerciseTemplate,
  type RoutineRightSide,
  type RoutineSetTemplate,
  readAddedWeightSets,
  readPlannedAddedWeight,
  recomputeExercisePrs,
  SqliteSyncStore,
  type StoredWorkoutSet,
  startWorkoutFromRoutine,
  type Uuid,
  undoAddedToHelp,
  undoPlannedToHelp,
} from "../index.ts";
import { inspectSqliteStore } from "../sqlite/testing.ts";

const SAM: Uuid = "0193c8a1-0000-7000-8000-000000000001";
const MIRA: Uuid = "0193c8a1-0000-7000-8000-000000000002";
const BAND_PULL_UP: Uuid = "b23030b6-e37b-53da-93b6-f083b72eafbc";
const PULLUPS: Uuid = "5f28e8c3-688e-5a8e-b353-ea61a2c106da";
const TARGET = { ownerId: SAM, exerciseId: BAND_PULL_UP };

const AT = "2026-11-01T09:00:00.000Z";

type Setup = Awaited<ReturnType<typeof setup>>;
type NewSet = Partial<StoredWorkoutSet> & { weightG: number | null };

async function setup() {
  let seq = 0;
  const id = (): Uuid =>
    `0193c8a1-0000-7000-9000-${String(++seq).padStart(12, "0")}`;
  const raw = new DatabaseSync(":memory:");
  const db = createNodeSqliteDriver(raw);
  const store = await SqliteSyncStore.open(db);
  const writer = createLocalWriter({ ownerId: SAM, generateId: id });
  /** One workout with one entry. Returns its set ids. */
  const log = (
    day: number,
    sets: readonly NewSet[],
    { ownerId = SAM, exerciseId = BAND_PULL_UP, finished = true } = {},
  ) =>
    store.transaction(async (tx) => {
      const at = `2026-11-${String(day).padStart(2, "0")}T09:00:00.000Z`;
      const [workoutId, entryId] = [id(), id()];
      const row = { ownerId, syncError: false };
      await tx.upsertWorkout({
        ...row,
        id: workoutId,
        updatedAt: at,
        title: "Pull",
        notes: null,
        startedAt: at,
        finishedAt: finished ? at : null,
        routineId: null,
        source: "app",
        private: false,
      });
      await tx.upsertEntry({
        ...row,
        id: entryId,
        workoutId,
        exerciseId,
        position: 0,
        supersetGroup: null,
        restSeconds: null,
        notes: null,
        sides: null,
      });
      const ids: Uuid[] = [];
      for (const [position, set] of sets.entries()) {
        const setId = id();
        ids.push(setId);
        await tx.upsertSet({
          ...row,
          ...EVEN_SET,
          id: setId,
          workoutId,
          entryId,
          position,
          type: "normal",
          reps: 8,
          durationS: null,
          distanceM: null,
          rpe: null,
          completedAt: at,
          prKinds: [],
          ...set,
        });
      }
      return ids;
    });
  const get = (setId: Uuid) => store.transaction((tx) => tx.getSet(setId));
  const change = (setIds: readonly Uuid[]) =>
    store.transaction((tx) =>
      changeAddedToHelp(tx, writer, db, { ...TARGET, setIds }),
    );
  const read = () => readAddedWeightSets(db, TARGET);
  return {
    db,
    id,
    store,
    writer,
    log,
    get,
    change,
    read,
    outbox: () => inspectSqliteStore(store, raw).getOutbox(),
  };
}

describe("old help stored as added weight", () => {
  it("lists only your own logged sets with added weight, newest workout first", async () => {
    const t = await setup();
    const [old] = await t.log(1, [{ weightG: 20_000 }, { weightG: -20_000 }]);
    const [recent] = await t.log(2, [
      { weightG: 30_000 },
      { weightG: 0 },
      { weightG: null },
      { weightG: 25_000, completedAt: null },
      // Too heavy to be help.
      { weightG: 600_000 },
      // The side with added weight was only planned.
      {
        weightG: -20_000,
        side: "left",
        otherWeightG: 20_000,
        otherReps: 8,
        otherCompletedAt: null,
      },
    ]);
    await t.log(3, [{ weightG: 20_000 }], { ownerId: MIRA });
    await t.log(4, [{ weightG: 20_000 }], { exerciseId: PULLUPS });
    await t.log(5, [{ weightG: 20_000 }], { finished: false });
    expect((await t.read()).map((x) => x.set.id)).toEqual([recent, old]);
  });

  it("knows whether there are any by the same rule as the list", async () => {
    const split = { side: "left", otherReps: 8 } as const;
    const cases: [boolean, NewSet, Parameters<Setup["log"]>[2]?][] = [
      [true, { weightG: 20_000 }],
      [true, { weightG: 500_000 }],
      [
        true,
        {
          ...split,
          weightG: -20_000,
          otherWeightG: 20_000,
          otherCompletedAt: AT,
        },
      ],
      [false, { weightG: 500_001 }],
      [false, { weightG: 0 }],
      [false, { weightG: null }],
      [false, { weightG: -20_000 }],
      [false, { weightG: 20_000, completedAt: null }],
      [
        false,
        {
          ...split,
          weightG: -20_000,
          otherWeightG: 20_000,
          otherCompletedAt: null,
        },
      ],
      [false, { weightG: 20_000 }, { ownerId: MIRA }],
      [false, { weightG: 20_000 }, { exerciseId: PULLUPS }],
      [false, { weightG: 20_000 }, { finished: false }],
    ];
    for (const [found, set, where] of cases) {
      const t = await setup();
      await t.log(1, [set], where);
      expect(await hasAddedWeightSets(t.db, TARGET)).toBe(found);
      expect((await t.read()).length > 0).toBe(found);
    }
  });

  it("reads one row to know there are any", async () => {
    const t = await setup();
    for (let day = 1; day <= 5; day++) await t.log(day, [{ weightG: 20_000 }]);
    const all = vi.spyOn(t.db, "all");
    expect(await hasAddedWeightSets(t.db, TARGET)).toBe(true);
    expect(all).toHaveBeenCalledTimes(1);
    expect(await all.mock.results[0]?.value).toHaveLength(1);
  });

  it("changes the picked sets, recounts the records, and sends normal edits", async () => {
    const t = await setup();
    const [first] = await t.log(1, [{ weightG: 20_000 }]);
    const [second] = await t.log(2, [{ weightG: 30_000 }]);
    const [third] = await t.log(3, [{ weightG: 15_000 }]);
    const ids = [first, second, third] as Uuid[];
    await t.store.transaction((tx) =>
      recomputeExercisePrs(tx, t.writer, TARGET),
    );
    const records = async () =>
      (await Promise.all(ids.map(t.get))).map((s) => s?.prKinds);
    const before = await records();
    // More help read as a heavier lift.
    expect(before[1]).toContain("weight");
    expect(before[2]).toEqual([]);

    const sent = t.outbox().length;
    const changes = await t.change(ids);
    expect((await Promise.all(ids.map(t.get))).map((s) => s?.weightG)).toEqual([
      -20_000, -30_000, -15_000,
    ]);
    expect(await records()).toEqual([[], [], ["weight"]]);
    expect(await t.read()).toEqual([]);
    const ops = t.outbox().slice(sent);
    expect(ops.length).toBeGreaterThan(0);
    expect(new Set(ops.map((op) => op.entity))).toEqual(new Set(["set"]));

    const undone = await t.store.transaction((tx) =>
      undoAddedToHelp(tx, t.writer, t.db, { ...TARGET, changes }),
    );
    expect(undone).toBe(3);
    expect(await records()).toEqual(before);
    expect((await t.read()).length).toBe(3);
  });

  it("leaves the sets nobody picked", async () => {
    const t = await setup();
    const [picked, left] = (await t.log(1, [
      { weightG: 20_000 },
      { weightG: 5_000 },
    ])) as [Uuid, Uuid];
    await t.change([picked]);
    expect((await t.get(left))?.weightG).toBe(5_000);
    expect((await t.read()).map((x) => x.set.id)).toEqual([left]);
  });

  it("changes both sides of a split set, and only the side with added weight", async () => {
    const t = await setup();
    const at = "2026-11-01T09:00:00.000Z";
    const right = { side: "left", otherReps: 8, otherCompletedAt: at } as const;
    const [both, one] = (await t.log(1, [
      { weightG: 20_000, otherWeightG: 25_000, ...right },
      { weightG: 20_000, otherWeightG: -10_000, ...right },
    ])) as [Uuid, Uuid];
    const changes = await t.change([both, one]);
    expect(await t.get(both)).toMatchObject({
      weightG: -20_000,
      otherWeightG: -25_000,
    });
    expect(await t.get(one)).toMatchObject({
      weightG: -20_000,
      otherWeightG: -10_000,
    });
    await t.store.transaction((tx) =>
      undoAddedToHelp(tx, t.writer, t.db, { ...TARGET, changes }),
    );
    expect(await t.get(one)).toMatchObject({
      weightG: 20_000,
      otherWeightG: -10_000,
    });
  });

  it("leaves the planned weight of a side that wasn't logged", async () => {
    const t = await setup();
    const [id] = await t.log(1, [
      {
        weightG: 20_000,
        side: "left",
        otherWeightG: 5_000,
        otherReps: 8,
        otherCompletedAt: null,
      },
    ]);
    await t.change([id as Uuid]);
    expect(await t.get(id as Uuid)).toMatchObject({
      weightG: -20_000,
      otherWeightG: 5_000,
    });
  });

  it("won't undo a set you edited since, or touch another exercise's or person's", async () => {
    const t = await setup();
    const [a, b] = (await t.log(1, [
      { weightG: 20_000 },
      { weightG: 25_000 },
    ])) as [Uuid, Uuid];
    const [other] = await t.log(2, [{ weightG: 20_000 }], {
      exerciseId: PULLUPS,
    });
    const [friends] = await t.log(3, [{ weightG: 20_000 }], { ownerId: MIRA });
    const changes = await t.change([a, b, other as Uuid, friends as Uuid]);
    expect(changes.map((c) => c.setId)).toEqual([a, b]);
    await t.store.transaction((tx) =>
      t.writer.patchSet(tx, a, { weightG: -22_500 }),
    );
    const undone = await t.store.transaction((tx) =>
      undoAddedToHelp(tx, t.writer, t.db, { ...TARGET, changes }),
    );
    expect(undone).toBe(1);
    expect((await t.get(a))?.weightG).toBe(-22_500);
    expect((await t.get(b))?.weightG).toBe(25_000);
  });
});

const plan = (
  weightG: number | null,
  rest: Partial<RoutineSetTemplate> = {},
): RoutineSetTemplate => ({
  type: "normal",
  weightG,
  reps: 8,
  durationS: null,
  distanceM: null,
  ...rest,
});
const exercise = (
  sets: RoutineSetTemplate[],
  rest: Partial<RoutineExerciseTemplate> = {},
): RoutineExerciseTemplate => ({
  exerciseId: BAND_PULL_UP,
  supersetGroup: null,
  restSeconds: null,
  notes: null,
  sets,
  ...rest,
});
const side = (
  setNumber: number,
  weightG: number,
  rightWeightG: number,
): RoutineRightSide => ({
  exerciseId: BAND_PULL_UP,
  setNumber,
  weightG,
  reps: 8,
  rightWeightG,
  rightReps: 7,
});

async function setupRoutines() {
  const t = await setup();
  const add = (
    name: string,
    exercises: RoutineExerciseTemplate[],
    rightSides: RoutineRightSide[] = [],
  ) =>
    t.store.transaction(async (tx) => {
      const routineId = t.id();
      await createRoutine(tx, t.writer, t.db, {
        ownerId: SAM,
        routineId,
        name,
        notes: "Slow",
        weekdays: [1, 4],
        exercises,
        rightSides,
      });
      return routineId;
    });
  const get = (id: Uuid) => t.store.transaction((tx) => tx.getRoutine(id));
  const read = () => readPlannedAddedWeight(t.db, TARGET);
  const change = (changes: readonly PlannedHelpChange[]) =>
    t.store.transaction((tx) =>
      changePlannedToHelp(tx, t.writer, TARGET, changes),
    );
  const undo = (changes: readonly PlannedHelpChange[]) =>
    t.store.transaction((tx) =>
      undoPlannedToHelp(tx, t.writer, TARGET, changes),
    );
  const patch = (
    id: Uuid,
    fields: Parameters<typeof t.writer.patchRoutine>[2],
  ) => t.store.transaction((tx) => t.writer.patchRoutine(tx, id, fields));
  const weights = async (id: Uuid) =>
    (await get(id))?.exercises.map((e) => e.sets.map((s) => s.weightG));
  return { ...t, add, get, read, change, undo, patch, weights };
}

describe("old help planned in a routine", () => {
  it("changes the picked sets and nothing else, and undoes it", async () => {
    const t = await setupRoutines();
    const pull = await t.add("Pull", [
      exercise([plan(20_000)], { exerciseId: PULLUPS, supersetGroup: 1 }),
      exercise(
        [
          plan(20_000, { type: "warmup" }),
          plan(15_000),
          plan(-10_000),
          plan(0),
          plan(null),
          plan(600_000),
        ],
        { supersetGroup: 1, restSeconds: 90, notes: "Wide grip" },
      ),
    ]);
    const other = await t.add("Upper", [exercise([plan(25_000)])]);
    const before = await t.get(pull);
    const otherBefore = await t.get(other);
    const found = await t.read();
    expect(
      found.map((p) => [p.routineName, p.setNumber, p.before.weightG]),
    ).toEqual([
      ["Pull", 1, 20_000],
      ["Pull", 2, 15_000],
      ["Upper", 1, 25_000],
    ]);

    const sent = t.outbox().length;
    const done = await t.change(found.slice(0, 1));
    expect(done).toHaveLength(1);
    const expected = structuredClone(before);
    const first = expected?.exercises[1]?.sets[0];
    if (first) first.weightG = -20_000;
    expect(await t.get(pull)).toEqual(expected);
    expect(await t.get(other)).toEqual(otherBefore);
    expect(t.outbox().slice(sent)).toMatchObject([
      { entity: "routine", rowId: pull },
    ]);

    // The second batch still fits, and one undo takes both back.
    const more = await t.change((await t.read()).slice(0, 1));
    expect(await t.weights(pull)).toEqual([
      [20_000],
      [-20_000, -15_000, -10_000, 0, null, 600_000],
    ]);
    expect(await t.undo([...done, ...more])).toHaveLength(2);
    expect(await t.get(pull)).toEqual(before);
  });

  it("changes several routines, and the exercise twice in one", async () => {
    const t = await setupRoutines();
    const twice = await t.add("Pull", [
      exercise([plan(20_000)]),
      exercise([plan(50_000)], { exerciseId: PULLUPS }),
      exercise([plan(20_000), plan(15_000)]),
    ]);
    const other = await t.add("Upper", [exercise([plan(25_000)])]);
    const found = await t.read();
    await t.change(found.filter((p) => p.setNumber === 2));
    expect(await t.weights(twice)).toEqual([
      [20_000],
      [50_000],
      [-20_000, 15_000],
    ]);
    await t.change(await t.read());
    expect(await t.weights(twice)).toEqual([
      [-20_000],
      [50_000],
      [-20_000, -15_000],
    ]);
    expect(await t.weights(other)).toEqual([[-25_000]]);
    expect(await t.read()).toEqual([]);
  });

  it("changes the sides with added weight, and keeps the sets split", async () => {
    const t = await setupRoutines();
    const sides = [
      side(1, 20_000, 25_000),
      side(2, -20_000, 15_000),
      side(3, 20_000, -5_000),
    ];
    const id = await t.add(
      "Pull",
      [exercise([plan(20_000), plan(-20_000), plan(20_000)])],
      sides,
    );
    const found = await t.read();
    expect(found[0]?.set).toMatchObject({
      side: "left",
      weightG: 20_000,
      otherWeightG: 25_000,
      otherReps: 7,
    });
    const done = await t.change(found);
    expect(await t.weights(id)).toEqual([[-20_000, -20_000, -20_000]]);
    expect((await t.get(id))?.rightSides).toEqual([
      side(1, -20_000, -25_000),
      side(2, -20_000, -15_000),
      side(3, -20_000, -5_000),
    ]);
    await t.undo(done);
    expect(await t.weights(id)).toEqual([[20_000, -20_000, 20_000]]);
    expect((await t.get(id))?.rightSides).toEqual(sides);
  });

  it("doesn't bring back a side an older app left behind", async () => {
    const t = await setupRoutines();
    const id = await t.add(
      "Pull",
      [exercise([plan(20_000), plan(15_000)])],
      [side(1, -20_000, -10_000), side(2, 15_000, 10_000)],
    );
    const found = await t.read();
    expect(found[0]?.set.side).toBeUndefined();
    await t.change(found.slice(0, 1));
    expect((await t.get(id))?.rightSides).toEqual([side(2, 15_000, 10_000)]);
  });

  it("leaves a routine whose sets changed since, for change and undo", async () => {
    const t = await setupRoutines();
    const id = await t.add("Pull", [
      exercise([plan(20_000), plan(20_000), plan(15_000)]),
    ]);
    const other = await t.add("Upper", [exercise([plan(25_000)])]);
    const gone = await t.add("Legs", [exercise([plan(30_000)])]);
    const found = await t.read();
    // Set 1 went, so number 1 is another set with the same numbers now.
    await t.patch(id, {
      exercises: [exercise([plan(20_000), plan(15_000)])],
    });
    await t.store.transaction((tx) => t.writer.deleteRow(tx, "routine", gone));
    // An edit elsewhere in the routine is no reason to skip.
    await t.patch(other, {
      name: "Upper A",
      exercises: [
        exercise([plan(40_000)], { exerciseId: PULLUPS }),
        exercise([plan(25_000)]),
      ],
    });
    const sent = t.outbox().length;
    const done = await t.change(found);
    expect(done.map((c) => c.routineId)).toEqual([other]);
    expect(await t.weights(id)).toEqual([[20_000, 15_000]]);
    expect(await t.weights(other)).toEqual([[40_000], [-25_000]]);
    expect(t.outbox().slice(sent)).toHaveLength(1);

    await t.patch(other, { exercises: [exercise([plan(-22_500)])] });
    expect(await t.undo(done)).toEqual([]);
    expect(await t.weights(other)).toEqual([[-22_500]]);
  });

  it("never lists or changes someone else's routine", async () => {
    const t = await setupRoutines();
    const id = await t.add("Pull", [exercise([plan(20_000)])]);
    const found = await t.read();
    await t.store.transaction(async (tx) => {
      const routine = await tx.getRoutine(id);
      if (routine) await tx.upsertRoutine({ ...routine, ownerId: MIRA });
    });
    expect(await t.read()).toEqual([]);
    expect(await t.change(found)).toEqual([]);
    expect(await t.weights(id)).toEqual([[20_000]]);
  });

  it("starts the next workout with help, and gives it no false record", async () => {
    const t = await setupRoutines();
    const routineId = await t.add("Pull", [exercise([plan(20_000)])]);
    await t.log(1, [{ weightG: -20_000 }]);
    await t.change(await t.read());
    const kinds = await t.store.transaction(async (tx) => {
      const workoutId = t.id();
      await startWorkoutFromRoutine(tx, t.writer, t.db, {
        ownerId: SAM,
        routineId,
        workoutId,
        startedAt: "2026-11-08T09:00:00.000Z",
        nextId: t.id,
      });
      const [entry] = await tx.listEntriesByWorkout(workoutId);
      const [set] = await tx.listSetsByEntry(entry?.id ?? "");
      expect(set?.weightG).toBe(-20_000);
      await t.writer.patchSet(tx, set?.id ?? "", {
        completedAt: "2026-11-08T09:10:00.000Z",
      });
      const logged = await tx.getSet(set?.id ?? "");
      if (!logged) throw new Error("expected the set");
      return createPrDetector()(tx, logged);
    });
    expect(kinds).toEqual([]);
  });
});
