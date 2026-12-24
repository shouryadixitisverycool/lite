import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import {
  countLogged,
  createLocalWriter,
  createNodeSqliteDriver,
  readFriendCompare,
  readFriendProfile,
  readFriendWorkoutDetail,
  readGroupActivityLeaderboard,
  readGroupExerciseLeaderboard,
  readRecap,
  readRoutines,
  readSelfHome,
  readSelfWorkoutDetail,
  readSelfWorkouts,
  type SetType,
  saveFriendWorkoutAsRoutine,
  type Uuid,
} from "../index.ts";
import {
  BENCH,
  CURL,
  openTrainingStore,
  RIA,
  SAM,
  type TestSet,
} from "./training-testing.ts";

const NOW_MS = Date.parse("2026-12-20T12:00:00.000Z");
const set = (type: SetType, more: TestSet = {}): TestSet => ({
  g: 10_000,
  reps: 10,
  type,
  ...more,
});

/** Four sets by hand: the two drops with no set above, a set with two drops, one with one, a warm-up. */
const FOUR = [
  set("drop"),
  set("drop"),
  set("normal"),
  set("drop"),
  set("drop"),
  set("failure"),
  set("drop"),
  set("warmup"),
];

async function open() {
  const db = createNodeSqliteDriver(new DatabaseSync(":memory:"));
  return { db, ...(await openTrainingStore(db)) };
}

describe("a set and its drops count as one", () => {
  it("in your own history, with volume and reps from every drop", async () => {
    const h = await open();
    const exercises = [
      [BENCH, FOUR],
      // The same exercise twice, and an entry that starts with a drop.
      [BENCH, [set("normal"), set("drop")]],
      [CURL, [set("drop")]],
    ] as const;
    const { id } = await h.add({
      at: "2026-12-18T10:00:00.000Z",
      exercises: exercises.map(([e, sets]) => [e, [...sets]]),
    });

    const detail = await readSelfWorkoutDetail(h.db, {
      ownerId: SAM,
      workoutId: id,
    });
    expect(detail).toMatchObject({
      completedSetCount: 6,
      totalSetCount: 6,
      totalCompletedReps: 110,
      totalVolumeG: 1_100_000,
    });
    const { workouts } = await readSelfWorkouts(h.db, { ownerId: SAM });
    expect(workouts[0]?.totalSets).toBe(6);
    expect(
      workouts[0]?.exercisesPreview.map((e) => e.completedSetCount),
    ).toEqual([4, 1, 1]);
    const home = await readSelfHome(h.db, { ownerId: SAM, nowMs: NOW_MS });
    expect(home.stats).toMatchObject({
      totalCompletedSets: 6,
      totalVolumeG: 1_100_000,
    });

    const recap = await readRecap(h.db, {
      ownerId: SAM,
      period: { kind: "month", year: 2026, month: 12 },
      nowMs: NOW_MS,
    });
    expect(recap.totals).toMatchObject({ sets: 6, volumeG: 1_100_000 });
    expect(recap.topExercises.map((e) => e.sets)).toEqual([5, 1]);
    expect(recap.muscles.find((m) => m.muscle === "chest")?.sets).toBe(5);
    expect(recap.busiestDay?.sets).toBe(6);
  });

  it("with a left and a right side, which are one set too", async () => {
    const h = await open();
    const at = "2026-12-18T10:00:00.000Z";
    const { id, setIds } = await h.add({
      at,
      exercises: [[BENCH, [set("normal"), set("drop"), set("normal")]]],
    });
    const [split, , half] = setIds as [Uuid, Uuid, Uuid];
    await h.store.transaction(async (tx) => {
      const w = h.writerFor(SAM);
      const left = {
        side: "left",
        otherWeightG: 10_000,
        otherReps: 10,
      } as const;
      await w.patchSet(tx, split, { ...left, otherCompletedAt: at });
      await w.patchSet(tx, half, left);
    });
    // Both sides of the first set, its drop, and the left side of the other one.
    expect(
      await readSelfWorkoutDetail(h.db, { ownerId: SAM, workoutId: id }),
    ).toMatchObject({ completedSetCount: 2, totalVolumeG: 400_000 });
    const home = await readSelfHome(h.db, { ownerId: SAM, nowMs: NOW_MS });
    expect(home.stats).toMatchObject({
      totalCompletedSets: 2,
      totalVolumeG: 400_000,
    });
  });

  it("against last time", async () => {
    const h = await open();
    const add = (day: number, sets: TestSet[]) =>
      h.store.transaction(async (tx) => {
        const w = createLocalWriter({ ownerId: SAM, generateId: h.nextId });
        const id = h.nextId();
        const entryId = h.nextId();
        const at = `2026-12-${day}T10:00:00.000Z`;
        await w.createWorkout(tx, id, {
          title: "Push",
          startedAt: at,
          finishedAt: `2026-12-${day}T11:00:00.000Z`,
        });
        await w.createEntry(tx, entryId, {
          workoutId: id,
          exerciseId: BENCH,
          position: 0,
        });
        for (const [position, s] of sets.entries())
          await w.createSet(tx, h.nextId(), {
            workoutId: id,
            entryId,
            position,
            type: s.type ?? "normal",
            weightG: s.g ?? null,
            reps: s.reps ?? null,
            completedAt: at,
          });
        return id;
      });
    await add(10, [set("normal"), set("drop"), set("drop")]);
    const id = await add(17, [set("normal"), set("normal"), set("drop")]);
    const detail = await readSelfWorkoutDetail(h.db, {
      ownerId: SAM,
      workoutId: id,
    });
    expect(detail?.vsLastTime).toMatchObject({
      previousSets: 1,
      setsDelta: 1,
      repsDelta: 0,
      volumeDeltaG: 0,
    });
  });

  it("while a workout is open, by the set that's done or its drops", async () => {
    const h = await open();
    const planned = { planned: true };
    const { id } = await h.add({
      at: "2026-12-20T11:00:00.000Z",
      minutes: null,
      exercises: [
        [
          BENCH,
          [
            set("normal"),
            set("drop", planned),
            // Only the drop is done, which counts its own set and not the one above.
            set("normal", planned),
            set("drop"),
            set("normal", planned),
            set("drop", planned),
          ],
        ],
      ],
    });
    const home = await readSelfHome(h.db, { ownerId: SAM, nowMs: NOW_MS });
    expect(home.activeWorkout).toMatchObject({ doneSets: 2, totalSets: 3 });
    expect(
      await readSelfWorkoutDetail(h.db, { ownerId: SAM, workoutId: id }),
    ).toMatchObject({ completedSetCount: 2, totalSetCount: 3 });
  });

  it("while a workout is open, with a split set done once both its sides are", async () => {
    const h = await open();
    const at = "2026-12-20T11:00:00.000Z";
    const { id, setIds } = await h.add({
      at,
      minutes: null,
      exercises: [[BENCH, [set("normal"), set("drop"), set("normal")]]],
    });
    const split = setIds[0] as Uuid;
    const patch = (
      fields: Parameters<ReturnType<typeof h.writerFor>["patchSet"]>[2],
    ) =>
      h.store.transaction((tx) => h.writerFor(SAM).patchSet(tx, split, fields));
    const home = async () =>
      (await readSelfHome(h.db, { ownerId: SAM, nowMs: NOW_MS })).activeWorkout;
    const logged = async () =>
      (await readSelfWorkoutDetail(h.db, { ownerId: SAM, workoutId: id }))
        ?.completedSetCount;

    // The left side and the drop are logged, the right side is open.
    await patch({ side: "left", otherWeightG: 10_000, otherReps: 10 });
    expect(await home()).toMatchObject({ doneSets: 1, totalSets: 2 });
    expect(await logged()).toBe(2);
    await patch({ otherCompletedAt: at });
    expect(await home()).toMatchObject({ doneSets: 2, totalSets: 2 });
    expect(await logged()).toBe(2);
  });

  it("counts a set whose only logged side is stored second", () => {
    const half = {
      completedAt: null,
      otherCompletedAt: "2026-12-20T11:00:00.000Z",
    };
    expect(countLogged([[{ ...half, side: "left" }]])).toBe(1);
    // An even set has no other side, so a leftover time there means nothing.
    expect(countLogged([[{ ...half, side: null }]])).toBe(0);
  });

  it("for friends, on the boards and side by side", async () => {
    const h = await open();
    const at = "2026-12-18T10:00:00.000Z";
    await h.add({ at, exercises: [[BENCH, [set("normal")]]] });
    const { id } = await h.add({ owner: RIA, at, exercises: [[BENCH, FOUR]] });

    const detail = await readFriendWorkoutDetail(h.db, {
      workoutId: id,
      nowMs: NOW_MS,
    });
    expect(detail?.completedSetCount).toBe(4);
    expect(detail?.totalVolumeG).toBe(800_000);
    const profile = await readFriendProfile(h.db, {
      friendId: RIA,
      nowMs: NOW_MS,
    });
    expect(profile?.workouts[0]).toMatchObject({
      completedSetCount: 4,
      exercises: [{ completedSetCount: 4 }],
    });

    const compare = await readFriendCompare(h.db, {
      selfId: SAM,
      friendId: RIA,
      nowMs: NOW_MS,
      range: "30d",
    });
    expect(compare.friend).toMatchObject({
      totalCompletedSets: 4,
      totalVolumeG: 800_000,
      muscleDistribution: { chest: 4 },
    });
    expect(compare.sharedExercises[0]?.friend.completedSetCount).toBe(4);
    const activity = await readGroupActivityLeaderboard(h.db, {
      nowMs: NOW_MS,
    });
    expect(activity.entries.find((e) => e.owner.userId === RIA)).toMatchObject({
      totalSets: 4,
      totalVolumeG: 800_000,
    });
    const board = await readGroupExerciseLeaderboard(h.db, {
      exerciseId: BENCH,
      nowMs: NOW_MS,
    });
    expect(
      board.entries.find((e) => e.owner.userId === RIA)?.completedSetCount,
    ).toBe(4);
  });

  it("in routines", async () => {
    const h = await open();
    const { id } = await h.add({
      owner: RIA,
      at: "2026-12-18T10:00:00.000Z",
      exercises: [[BENCH, FOUR]],
    });
    const saved = await h.store.transaction((tx) =>
      saveFriendWorkoutAsRoutine(tx, h.writerFor(SAM), h.db, {
        ownerId: SAM,
        sourceWorkoutId: id,
        routineId: h.nextId(),
        nextId: h.nextId,
      }),
    );
    expect(saved.setCount).toBe(4);
    const { routines } = await readRoutines(h.db, { ownerId: SAM });
    expect(routines[0]?.setCount).toBe(4);
  });
});
