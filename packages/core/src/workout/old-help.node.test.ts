import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import {
  changeAddedToHelp,
  createLocalWriter,
  createNodeSqliteDriver,
  EVEN_SET,
  readAddedWeightSets,
  recomputeExercisePrs,
  SqliteSyncStore,
  type StoredWorkoutSet,
  type Uuid,
  undoAddedToHelp,
} from "../index.ts";
import { inspectSqliteStore } from "../sqlite/testing.ts";

const SAM: Uuid = "0193c8a1-0000-7000-8000-000000000001";
const MIRA: Uuid = "0193c8a1-0000-7000-8000-000000000002";
const BAND_PULL_UP: Uuid = "b23030b6-e37b-53da-93b6-f083b72eafbc";
const PULLUPS: Uuid = "5f28e8c3-688e-5a8e-b353-ea61a2c106da";
const TARGET = { ownerId: SAM, exerciseId: BAND_PULL_UP };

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
