import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import {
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
    const logged = async () =>
      (await readSelfWorkoutDetail(h.db, { ownerId: SAM, workoutId: id }))
        ?.completedSetCount;

    // The left side and the drop are logged, the right side is open.
    await patch({ side: "left", otherWeightG: 10_000, otherReps: 10 });
    expect(await logged()).toBe(2);
    await patch({ otherCompletedAt: at });
    expect(await logged()).toBe(2);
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

  it("matches groupSets across all drop-set edge cases, tied positions, and custom two-sided lifts", async () => {
    const h = await open();
    const { countLogged, groupSets } = await import("../workout/drops.ts");
    const { readFinishedSetTotals, readWorkoutSetTotals } = await import(
      "./volume.ts"
    );
    const CUSTOM_2 = h.nextId();
    await h.store.transaction((tx) =>
      tx.upsertCustomExercise({
        id: CUSTOM_2,
        ownerId: SAM,
        updatedAt: "2026-12-18T09:00:00.000Z",
        name: "Single-arm Press",
        kind: "weightReps",
        equipment: "dumbbell",
        primaryMuscles: ["shoulders"],
        secondaryMuscles: [],
        archived: false,
        sides: 2,
        syncError: false,
      }),
    );

    const patterns: ReadonlyArray<
      ReadonlyArray<{ pos: number; type: SetType; done: boolean }>
    > = [
      // Leading drops: open, done, open, done -> 1 logged group.
      [
        { pos: 0, type: "drop", done: false },
        { pos: 1, type: "drop", done: true },
        { pos: 2, type: "drop", done: false },
        { pos: 3, type: "drop", done: true },
      ],
      // Uncompleted head with multiple completed drops -> 1 logged group.
      [
        { pos: 0, type: "normal", done: false },
        { pos: 1, type: "drop", done: false },
        { pos: 2, type: "drop", done: true },
        { pos: 3, type: "drop", done: true },
      ],
      // Completed head followed by uncompleted head + completed drop + completed head + drops -> 3 groups.
      [
        { pos: 0, type: "normal", done: true },
        { pos: 1, type: "drop", done: true },
        { pos: 2, type: "normal", done: false },
        { pos: 3, type: "drop", done: true },
        { pos: 4, type: "failure", done: true },
        { pos: 5, type: "drop", done: false },
        { pos: 6, type: "drop", done: true },
      ],
      // Tied positions broken by id ascending: normal(open) < drop(done) < drop(done) -> 1 group.
      [
        { pos: 5, type: "normal", done: false },
        { pos: 5, type: "drop", done: true },
        { pos: 5, type: "drop", done: true },
      ],
      // All uncompleted -> 0 logged groups.
      [
        { pos: 0, type: "drop", done: false },
        { pos: 1, type: "normal", done: false },
      ],
    ];

    const at = "2026-12-18T10:00:00.000Z";
    const workoutId = h.nextId();
    let expectedGroups = 0;
    let expectedVolume = 0;
    await h.store.transaction(async (tx) => {
      const w = h.writerFor(SAM);
      await w.createWorkout(tx, workoutId, {
        title: "Edge Drops",
        startedAt: at,
        finishedAt: "2026-12-18T11:00:00.000Z",
      });
      for (const [idx, pattern] of patterns.entries()) {
        const entryId = h.nextId();
        const exerciseId = idx % 2 === 0 ? BENCH : CUSTOM_2;
        const sides = idx % 2 === 0 ? 1 : 2;
        await w.createEntry(tx, entryId, {
          workoutId,
          exerciseId,
          position: idx,
        });
        const built: {
          id: Uuid;
          position: number;
          type: SetType;
          completedAt: string | null;
        }[] = [];
        for (const item of pattern) {
          const sid = h.nextId();
          const completedAt = item.done ? at : null;
          await w.createSet(tx, sid, {
            workoutId,
            entryId,
            position: item.pos,
            type: item.type,
            weightG: 10_000,
            reps: 5,
            completedAt,
          });
          built.push({
            id: sid,
            position: item.pos,
            type: item.type,
            completedAt,
          });
          if (item.done) expectedVolume += 10_000 * 5 * sides;
        }
        built.sort(
          (a, b) =>
            a.position - b.position || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
        );
        expectedGroups += countLogged(groupSets(built));
      }
    });

    const finished = await readFinishedSetTotals(h.db, SAM);
    expect(finished).toEqual({
      completedSets: expectedGroups,
      volumeG: expectedVolume,
    });
    const oneWorkout = await readWorkoutSetTotals(h.db, SAM, workoutId);
    expect(oneWorkout.completedSets).toBe(expectedGroups);
    expect(oneWorkout.volumeG).toBe(expectedVolume);
    const recap = await readRecap(h.db, {
      ownerId: SAM,
      period: { kind: "month", year: 2026, month: 12 },
      nowMs: NOW_MS,
    });
    expect(recap.totals.sets).toBe(expectedGroups);
    expect(recap.totals.volumeG).toBe(expectedVolume);
  });

  it("readFinishedSetTotals resolves a two-sided custom exercise owned by another user", async () => {
    const h = await open();
    const { readFinishedSetTotals, readWorkoutSetTotals } = await import(
      "./volume.ts"
    );
    const FRIEND_CUSTOM_2 = h.nextId();
    const at = "2026-12-18T10:00:00.000Z";
    const workoutId = h.nextId();
    const entryId = h.nextId();

    await h.store.transaction(async (tx) => {
      // Custom exercise belongs to RIA, referenced by SAM's workout (e.g., copied before sync).
      await tx.upsertCustomExercise({
        id: FRIEND_CUSTOM_2,
        ownerId: RIA,
        updatedAt: "2026-12-18T09:00:00.000Z",
        name: "Friend Split Squat",
        kind: "weightReps",
        equipment: "dumbbell",
        primaryMuscles: ["quads"],
        secondaryMuscles: [],
        archived: false,
        sides: 2,
        syncError: false,
      });
      const w = h.writerFor(SAM);
      await w.createWorkout(tx, workoutId, {
        title: "Copied",
        startedAt: at,
        finishedAt: at,
      });
      await w.createEntry(tx, entryId, {
        workoutId,
        exerciseId: FRIEND_CUSTOM_2,
        position: 0,
      });
      await w.createSet(tx, h.nextId(), {
        workoutId,
        entryId,
        position: 0,
        weightG: 20_000,
        reps: 5,
        completedAt: at,
      });
    });

    const finished = await readFinishedSetTotals(h.db, SAM);
    const oneWorkout = await readWorkoutSetTotals(h.db, SAM, workoutId);
    // 20,000 g * 5 reps * 2 sides = 200,000 g-reps.
    expect(finished).toEqual({ completedSets: 1, volumeG: 200_000 });
    expect(oneWorkout.volumeG).toBe(200_000);
  });
});
