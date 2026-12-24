import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import {
  type CompareRange,
  createLocalWriter,
  createNodeSqliteDriver,
  EVEN_SET,
  epley1RM,
  libraryExerciseId,
  type PullOwner,
  readFriendCompare,
  readGroupActivityLeaderboard,
  readGroupExerciseLeaderboard,
  type SqlDatabase,
  SqliteSyncStore,
  type Uuid,
} from "../index.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const NOW_MS = Date.parse("2026-12-15T12:00:00.000Z");

const SAM: Uuid = "0193c8a1-0000-7000-8000-000000000001";
const RIA: Uuid = "0193c8a1-0000-7000-8000-000000000002";
const DEV: Uuid = "0193c8a1-0000-7000-8000-000000000003";
const KIM: Uuid = "0193c8a1-0000-7000-8000-000000000004";

const EX_BENCH = libraryExerciseId("Barbell_Bench_Press_-_Medium_Grip");
const EX_SQUAT = libraryExerciseId("Barbell_Squat");
const EX_DEADLIFT = libraryExerciseId("Barbell_Deadlift");
const EX_PULLUPS = libraryExerciseId("Pullups");

const OWNERS: PullOwner[] = [
  { userId: SAM, self: true, displayName: "Sam", friendsSince: null },
  {
    userId: RIA,
    self: false,
    displayName: "Ria",
    friendsSince: "2025-01-01T00:00:00.000Z",
  },
  {
    userId: DEV,
    self: false,
    displayName: "Dev",
    friendsSince: "2025-02-01T00:00:00.000Z",
  },
  {
    userId: KIM,
    self: false,
    displayName: "Kim",
    friendsSince: "2025-03-01T00:00:00.000Z",
  },
];

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

function makeIdGen(): () => Uuid {
  let seq = 0;
  return () => `0193c8a1-9000-7000-8000-${String(++seq).padStart(12, "0")}`;
}

async function openSeededStore(serverClockOffsetMs = 0) {
  const raw = new DatabaseSync(":memory:");
  const driver = createNodeSqliteDriver(raw);
  const store = await SqliteSyncStore.open(driver);
  const nextId = makeIdGen();

  await store.transaction(async (tx) => {
    await tx.setMetadata({
      cursor: "c1",
      firstSyncDone: true,
      lastProtocolVersion: 1,
      serverClockOffsetMs,
      owners: OWNERS,
    });
  });

  const writerFor = (ownerId: Uuid) =>
    createLocalWriter({ ownerId, generateId: nextId });

  return { raw, driver, store, nextId, writerFor };
}

describe("readFriendCompare", () => {
  it("computes side-by-side totals, muscle distribution (library + custom), and shared exercises", async () => {
    const h = await openSeededStore();
    const samWriter = h.writerFor(SAM);
    const riaWriter = h.writerFor(RIA);
    const samCustomId = h.nextId();
    const riaCustomId = h.nextId();

    await h.store.transaction(async (tx) => {
      await samWriter.createCustomExercise(tx, samCustomId, {
        name: "Hip Thrust Machine",
        kind: "weightReps",
        primaryMuscles: ["glutes", "hamstrings"],
      });
      await riaWriter.createCustomExercise(tx, riaCustomId, {
        name: "Cable Lateral Raise",
        kind: "weightReps",
        primaryMuscles: ["shoulders"],
      });

      // Sam workout 1 (5 days ago, 60 min): Bench (1 warmup + 2 normal) + Squat (1 normal) + Custom (2 normal)
      const sw1 = h.nextId();
      await samWriter.createWorkout(tx, sw1, {
        title: "Sam Upper/Lower",
        startedAt: iso(NOW_MS - 5 * DAY_MS),
        finishedAt: iso(NOW_MS - 5 * DAY_MS + HOUR_MS),
      });
      const seBench = h.nextId();
      await samWriter.createEntry(tx, seBench, {
        workoutId: sw1,
        exerciseId: EX_BENCH,
        position: 0,
      });
      // Warmup 150 kg x 10 must NOT become bestWeightG/bestOneRmG, but counts as completed set & volume
      await samWriter.createSet(tx, h.nextId(), {
        workoutId: sw1,
        entryId: seBench,
        position: 0,
        type: "warmup",
        weightG: 150_000,
        reps: 10,
        completedAt: iso(NOW_MS - 5 * DAY_MS + 5 * 60_000),
      });
      // Best 1RM set: 100 kg x 5 -> Epley 116_667 g
      const samBestBenchSetId = h.nextId();
      await samWriter.createSet(tx, samBestBenchSetId, {
        workoutId: sw1,
        entryId: seBench,
        position: 1,
        type: "normal",
        weightG: 100_000,
        reps: 5,
        rpe: 8.5,
        completedAt: iso(NOW_MS - 5 * DAY_MS + 10 * 60_000),
      });
      // Heaviest single: 110 kg x 1 -> Epley 110_000 g (bestWeightG = 110_000, bestOneRmG stays 116_667!)
      await samWriter.createSet(tx, h.nextId(), {
        workoutId: sw1,
        entryId: seBench,
        position: 2,
        type: "normal",
        weightG: 110_000,
        reps: 1,
        completedAt: iso(NOW_MS - 5 * DAY_MS + 15 * 60_000),
      });
      // Incomplete set -> must be ignored completely!
      await samWriter.createSet(tx, h.nextId(), {
        workoutId: sw1,
        entryId: seBench,
        position: 3,
        weightG: 200_000,
        reps: 10,
        completedAt: null,
      });

      const seSquat = h.nextId();
      await samWriter.createEntry(tx, seSquat, {
        workoutId: sw1,
        exerciseId: EX_SQUAT,
        position: 1,
      });
      await samWriter.createSet(tx, h.nextId(), {
        workoutId: sw1,
        entryId: seSquat,
        position: 0,
        weightG: 120_000,
        reps: 5,
        completedAt: iso(NOW_MS - 5 * DAY_MS + 25 * 60_000),
      });

      const seCustom = h.nextId();
      await samWriter.createEntry(tx, seCustom, {
        workoutId: sw1,
        exerciseId: samCustomId,
        position: 2,
      });
      // Negative weight (assisted) should not subtract from volume or become bestWeight.
      await samWriter.createSet(tx, h.nextId(), {
        workoutId: sw1,
        entryId: seCustom,
        position: 0,
        weightG: -20_000,
        reps: 10,
        completedAt: iso(NOW_MS - 5 * DAY_MS + 35 * 60_000),
      });
      await samWriter.createSet(tx, h.nextId(), {
        workoutId: sw1,
        entryId: seCustom,
        position: 1,
        weightG: 80_000,
        reps: 10,
        completedAt: iso(NOW_MS - 5 * DAY_MS + 40 * 60_000),
      });

      // Sam in-progress workout -> must be ignored by readFriendCompare!
      const swLive = h.nextId();
      await samWriter.createWorkout(tx, swLive, {
        title: "Sam Live",
        startedAt: iso(NOW_MS - 30 * 60_000),
        finishedAt: null,
      });
      const seLive = h.nextId();
      await samWriter.createEntry(tx, seLive, {
        workoutId: swLive,
        exerciseId: EX_DEADLIFT,
        position: 0,
      });
      await samWriter.createSet(tx, h.nextId(), {
        workoutId: swLive,
        entryId: seLive,
        position: 0,
        weightG: 200_000,
        reps: 5,
        completedAt: iso(NOW_MS - 10 * 60_000),
      });

      // Ria workout 1 (2 days ago, 45 min): Bench (1 normal), Squat (3 normal), Custom (1 normal)
      const rw1 = h.nextId();
      await riaWriter.createWorkout(tx, rw1, {
        title: "Ria Full Body",
        startedAt: iso(NOW_MS - 2 * DAY_MS),
        finishedAt: iso(NOW_MS - 2 * DAY_MS + 45 * 60_000),
      });
      const reBench = h.nextId();
      await riaWriter.createEntry(tx, reBench, {
        workoutId: rw1,
        exerciseId: EX_BENCH,
        position: 0,
      });
      await riaWriter.createSet(tx, h.nextId(), {
        workoutId: rw1,
        entryId: reBench,
        position: 0,
        weightG: 80_000,
        reps: 6,
        completedAt: iso(NOW_MS - 2 * DAY_MS + 10 * 60_000),
      });

      const reSquat = h.nextId();
      await riaWriter.createEntry(tx, reSquat, {
        workoutId: rw1,
        exerciseId: EX_SQUAT,
        position: 1,
      });
      for (let i = 0; i < 3; i++) {
        await riaWriter.createSet(tx, h.nextId(), {
          workoutId: rw1,
          entryId: reSquat,
          position: i,
          weightG: 100_000 + i * 5_000,
          reps: 5,
          completedAt: iso(NOW_MS - 2 * DAY_MS + (20 + i) * 60_000),
        });
      }

      const reCustom = h.nextId();
      await riaWriter.createEntry(tx, reCustom, {
        workoutId: rw1,
        exerciseId: riaCustomId,
        position: 2,
      });
      await riaWriter.createSet(tx, h.nextId(), {
        workoutId: rw1,
        entryId: reCustom,
        position: 0,
        weightG: 10_000,
        reps: 15,
        completedAt: iso(NOW_MS - 2 * DAY_MS + 35 * 60_000),
      });
    });

    const result = await readFriendCompare(h.driver, {
      selfId: SAM,
      friendId: RIA,
      nowMs: NOW_MS,
      range: "30d",
    });

    expect(result.range).toBe("30d");
    expect(result.self.owner?.displayName).toBe("Sam");
    expect(result.self.workoutCount).toBe(1);
    expect(result.self.durationMs).toBe(HOUR_MS);
    expect(result.self.totalCompletedSets).toBe(6);
    // Volume: 150k*10 + 100k*5 + 110k*1 + 120k*5 + 0 (-20k*10) + 80k*10 = 3_510_000
    expect(result.self.totalVolumeG).toBe(3_510_000);
    expect(result.self.muscleDistribution).toEqual({
      chest: 3,
      quadriceps: 1,
      glutes: 2,
      hamstrings: 2,
    });

    expect(result.friend.owner?.displayName).toBe("Ria");
    expect(result.friend.workoutCount).toBe(1);
    expect(result.friend.durationMs).toBe(45 * 60_000);
    expect(result.friend.totalCompletedSets).toBe(5);
    // Volume: 80k*6 + 100k*5 + 105k*5 + 110k*5 + 10k*15 = 2_205_000
    expect(result.friend.totalVolumeG).toBe(2_205_000);
    expect(result.friend.muscleDistribution).toEqual({
      chest: 1,
      quadriceps: 3,
      shoulders: 1,
    });

    // Shared exercises: Bench (3+1=4 sets) and Squat (1+3=4 sets).
    // Both have 4 combined sets; Squat's maxLastMs is later (20+2=22 min vs 10 min) -> Squat first!
    expect(result.sharedExercises.map((e) => e.exerciseId)).toEqual([
      EX_SQUAT,
      EX_BENCH,
    ]);
    const benchComp = result.sharedExercises.find(
      (e) => e.exerciseId === EX_BENCH,
    );
    expect(benchComp?.exerciseName).toContain("Bench Press");
    expect(benchComp?.self.bestWeightG).toBe(110_000);
    expect(benchComp?.self.bestOneRmG).toBe(Math.round(epley1RM(100_000, 5)));
    expect(benchComp?.self.bestSet).toMatchObject({
      weightG: 100_000,
      reps: 5,
      rpe: 8.5,
      type: "normal",
    });
    expect(benchComp?.friend.bestWeightG).toBe(80_000);
    expect(benchComp?.friend.bestOneRmG).toBe(Math.round(epley1RM(80_000, 6)));

    h.raw.close();
  });

  it("respects CompareRange boundaries (30d, 3m, 1y, all) and serverClockOffsetMs", async () => {
    // Device clock is 2 hours behind server -> serverClockOffsetMs = +2h.
    const offsetMs = 2 * HOUR_MS;
    const h = await openSeededStore(offsetMs);
    const samWriter = h.writerFor(SAM);
    const riaWriter = h.writerFor(RIA);
    const effectiveNowMs = NOW_MS + offsetMs;

    const addWorkout = async (
      writer: ReturnType<typeof h.writerFor>,
      startedMs: number,
      weightG: number,
    ) => {
      await h.store.transaction(async (tx) => {
        const w = h.nextId();
        await writer.createWorkout(tx, w, {
          title: "Session",
          startedAt: iso(startedMs),
          finishedAt: iso(startedMs + HOUR_MS),
        });
        const e = h.nextId();
        await writer.createEntry(tx, e, {
          workoutId: w,
          exerciseId: EX_BENCH,
          position: 0,
        });
        await writer.createSet(tx, h.nextId(), {
          workoutId: w,
          entryId: e,
          position: 0,
          weightG,
          reps: 5,
          completedAt: iso(startedMs + 10 * 60_000),
        });
      });
    };

    // 1. Inside 30d (29 days before effectiveNowMs)
    await addWorkout(samWriter, effectiveNowMs - 29 * DAY_MS, 80_000);
    // 2. Just outside 30d by 1 hour (30d + 1h before effectiveNowMs -> would have been inside 30d if offset were ignored!)
    await addWorkout(samWriter, effectiveNowMs - 30 * DAY_MS - HOUR_MS, 90_000);
    // 3. Inside 1y, outside 3m (120 days ago)
    await addWorkout(samWriter, effectiveNowMs - 120 * DAY_MS, 100_000);
    // 4. Outside 1y (400 days ago)
    await addWorkout(samWriter, effectiveNowMs - 400 * DAY_MS, 120_000);
    // 5. Future-dated workout (+1 hour past effectiveNowMs): excluded from
    // bounded ranges (30d/3m/1y) and activity leaderboard, included in "all".
    await addWorkout(samWriter, effectiveNowMs + HOUR_MS, 150_000);

    await addWorkout(riaWriter, effectiveNowMs - 10 * DAY_MS, 70_000);

    const expectCounts: Array<[CompareRange, number, number]> = [
      ["30d", 1, 80_000],
      ["3m", 2, 90_000],
      ["1y", 3, 100_000],
      ["all", 5, 150_000],
    ];
    for (const [range, count, bestWeightG] of expectCounts) {
      const res = await readFriendCompare(h.driver, {
        selfId: SAM,
        friendId: RIA,
        nowMs: NOW_MS,
        range,
      });
      expect(res.serverClockOffsetMs).toBe(offsetMs);
      expect(res.self.workoutCount, range).toBe(count);
      expect(res.sharedExercises[0]?.self.bestWeightG, range).toBe(bestWeightG);
    }

    // Exercise leaderboard also respects serverClockOffsetMs and excludes future workouts on bounded ranges.
    const lb30d = await readGroupExerciseLeaderboard(h.driver, {
      exerciseId: EX_BENCH,
      nowMs: NOW_MS,
      range: "30d",
    });
    expect(lb30d.serverClockOffsetMs).toBe(offsetMs);
    expect(lb30d.entries.find((e) => e.owner.userId === SAM)?.bestWeightG).toBe(
      80_000,
    );
    const lbAll = await readGroupExerciseLeaderboard(h.driver, {
      exerciseId: EX_BENCH,
      nowMs: NOW_MS,
      range: "all",
    });
    expect(lbAll.entries.find((e) => e.owner.userId === SAM)?.bestWeightG).toBe(
      150_000,
    );

    // Activity leaderboard respects serverClockOffsetMs and excludes future workouts too.
    const act30d = await readGroupActivityLeaderboard(h.driver, {
      nowMs: NOW_MS,
      days: 30,
    });
    expect(act30d.serverClockOffsetMs).toBe(offsetMs);
    expect(
      act30d.entries.find((e) => e.owner.userId === SAM)?.workoutCount,
    ).toBe(1);

    h.raw.close();
  });

  it("handles selfId===friendId, missing owners, max protocol bounds, corrupt muscles JSON, and validates inputs", async () => {
    const h = await openSeededStore();
    const samWriter = h.writerFor(SAM);
    const corruptCustomId = h.nextId();
    const unknownOwnerId: Uuid = "0193c8a1-0000-7000-8000-999999999999";

    await h.store.transaction(async (tx) => {
      await samWriter.createCustomExercise(tx, corruptCustomId, {
        name: "Corrupt Muscles",
        kind: "weightReps",
        primaryMuscles: ["chest"],
      });
      const w = h.nextId();
      await samWriter.createWorkout(tx, w, {
        title: "Max Bounds",
        startedAt: iso(NOW_MS - DAY_MS),
        finishedAt: iso(NOW_MS - DAY_MS + HOUR_MS),
      });
      const e1 = h.nextId();
      await samWriter.createEntry(tx, e1, {
        workoutId: w,
        exerciseId: EX_BENCH,
        position: 0,
      });
      // Max protocol values: weightG = 1_000_000, reps = 1_000 -> must not overflow 63-bit score!
      await samWriter.createSet(tx, h.nextId(), {
        workoutId: w,
        entryId: e1,
        position: 0,
        weightG: 1_000_000,
        reps: 1_000,
        completedAt: iso(NOW_MS - DAY_MS + 10 * 60_000),
      });
      const e2 = h.nextId();
      await samWriter.createEntry(tx, e2, {
        workoutId: w,
        exerciseId: corruptCustomId,
        position: 1,
      });
      await samWriter.createSet(tx, h.nextId(), {
        workoutId: w,
        entryId: e2,
        position: 0,
        weightG: 50_000,
        reps: 10,
        completedAt: iso(NOW_MS - DAY_MS + 20 * 60_000),
      });
    });

    // Inject malformed JSON into primary_muscles_json to verify resilient parsing.
    h.raw
      .prepare(
        "UPDATE custom_exercises SET primary_muscles_json = 'not-json' WHERE id = ?",
      )
      .run(corruptCustomId);

    const selfVsSelf = await readFriendCompare(h.driver, {
      selfId: SAM,
      friendId: SAM,
      nowMs: NOW_MS,
      range: "all",
    });
    expect(selfVsSelf.self.workoutCount).toBe(1);
    expect(selfVsSelf.friend.workoutCount).toBe(1);
    expect(selfVsSelf.sharedExercises).toHaveLength(2);
    const bench = selfVsSelf.sharedExercises.find(
      (e) => e.exerciseId === EX_BENCH,
    );
    expect(bench?.self.bestWeightG).toBe(1_000_000);
    expect(bench?.self.bestOneRmG).toBe(Math.round(epley1RM(1_000_000, 1_000)));

    const missingFriend = await readFriendCompare(h.driver, {
      selfId: SAM,
      friendId: unknownOwnerId,
      nowMs: NOW_MS,
      range: "30d",
    });
    expect(missingFriend.friend.owner).toBeNull();
    expect(missingFriend.friend.workoutCount).toBe(0);
    expect(missingFriend.sharedExercises).toEqual([]);

    await expect(
      readFriendCompare(h.driver, {
        selfId: SAM,
        friendId: RIA,
        nowMs: Number.NaN,
        range: "30d",
      }),
    ).rejects.toBeInstanceOf(RangeError);
    await expect(
      readFriendCompare(h.driver, {
        selfId: SAM,
        friendId: RIA,
        nowMs: NOW_MS,
        range: "7d" as CompareRange,
      }),
    ).rejects.toBeInstanceOf(RangeError);
    await expect(
      readGroupExerciseLeaderboard(h.driver, {
        exerciseId: EX_BENCH,
        nowMs: Number.POSITIVE_INFINITY,
      }),
    ).rejects.toBeInstanceOf(RangeError);

    h.raw.close();
  });
});

describe("readGroupExerciseLeaderboard", () => {
  it("ranks owners by best epley1RM with exact tie-breaking, omits non-participants, and handles bodyweight/warmups", async () => {
    const h = await openSeededStore();

    const logSets = async (
      ownerId: Uuid,
      exerciseId: Uuid,
      startedMs: number,
      sets: Array<{
        type?: "normal" | "warmup";
        weightG: number | null;
        reps: number | null;
      }>,
    ) => {
      const writer = h.writerFor(ownerId);
      await h.store.transaction(async (tx) => {
        const w = h.nextId();
        await writer.createWorkout(tx, w, {
          title: "Lift",
          startedAt: iso(startedMs),
          finishedAt: iso(startedMs + HOUR_MS),
        });
        const e = h.nextId();
        await writer.createEntry(tx, e, {
          workoutId: w,
          exerciseId,
          position: 0,
        });
        for (let i = 0; i < sets.length; i++) {
          const s = sets[i];
          if (!s) continue;
          await writer.createSet(tx, h.nextId(), {
            workoutId: w,
            entryId: e,
            position: i,
            type: s.type ?? "normal",
            weightG: s.weightG,
            reps: s.reps,
            completedAt: iso(startedMs + (i + 1) * 60_000),
          });
        }
      });
    };

    // Exact Epley tie on EX_BENCH:
    // Sam: 50 kg x 3 -> scaled 50_000 * 33 = 1_650_000 (bestWeight 50_000)
    // Ria: 55 kg x 1 -> scaled 55_000 * 30 = 1_650_000 (bestWeight 55_000 -> wins tie-break over Sam, distinct rank because bestWeightG differs!)
    // Dev: 55 kg x 1 -> exact tie with Ria on both 1RM and bestWeight -> shares rank 1!
    // Kim: only warmup set (200 kg x 10) -> ranks last with null bestOneRmG/bestWeightG/bestSet.
    await logSets(SAM, EX_BENCH, NOW_MS - 3 * DAY_MS, [
      { weightG: 50_000, reps: 3 },
      { weightG: 40_000, reps: 5 },
    ]);
    await logSets(RIA, EX_BENCH, NOW_MS - 2 * DAY_MS, [
      { weightG: 55_000, reps: 1 },
      { weightG: 50_000, reps: 2 },
    ]);
    await logSets(DEV, EX_BENCH, NOW_MS - 5 * DAY_MS, [
      { weightG: 55_000, reps: 1 },
    ]);
    await logSets(KIM, EX_BENCH, NOW_MS - 1 * DAY_MS, [
      { type: "warmup", weightG: 200_000, reps: 10 },
    ]);

    // Old heavy lift for Sam (200 days ago) to test range filtering.
    await logSets(SAM, EX_BENCH, NOW_MS - 200 * DAY_MS, [
      { weightG: 100_000, reps: 5 },
    ]);

    const board30d = await readGroupExerciseLeaderboard(h.driver, {
      exerciseId: EX_BENCH,
      nowMs: NOW_MS,
      range: "30d",
    });

    expect(
      board30d.entries.map((e) => ({
        rank: e.rank,
        name: e.owner.displayName,
        bestOneRmG: e.bestOneRmG,
        bestWeightG: e.bestWeightG,
        completedSetCount: e.completedSetCount,
      })),
    ).toEqual([
      {
        rank: 1,
        name: "Ria",
        bestOneRmG: 55_000,
        bestWeightG: 55_000,
        completedSetCount: 2,
      },
      {
        rank: 1,
        name: "Dev",
        bestOneRmG: 55_000,
        bestWeightG: 55_000,
        completedSetCount: 1,
      },
      {
        rank: 3,
        name: "Sam",
        bestOneRmG: 55_000,
        bestWeightG: 50_000,
        completedSetCount: 2,
      },
      {
        rank: 4,
        name: "Kim",
        bestOneRmG: null,
        bestWeightG: null,
        completedSetCount: 1,
      },
    ]);
    expect(board30d.entries[3]?.bestSet).toBeNull();

    // Default range is "all" -> Sam's 100 kg x 5 from 200d ago takes rank 1!
    const boardAll = await readGroupExerciseLeaderboard(h.driver, {
      exerciseId: EX_BENCH,
      nowMs: NOW_MS,
    });
    expect(boardAll.range).toBe("all");
    expect(boardAll.entries[0]?.owner.displayName).toBe("Sam");
    expect(boardAll.entries[0]?.bestOneRmG).toBe(
      Math.round(epley1RM(100_000, 5)),
    );
    expect(boardAll.entries[0]?.completedSetCount).toBe(3);

    // Bodyweight reps-only exercise: Ria logs 1 set of 20 reps, Sam logs 4 sets
    // of max 12 reps, Dev ties Sam at 12 reps -> Ria #1, Sam & Dev share #2!
    await logSets(SAM, EX_PULLUPS, NOW_MS - 1 * DAY_MS, [
      { weightG: null, reps: 10 },
      { weightG: null, reps: 12 },
      { weightG: null, reps: 11 },
      { weightG: null, reps: 9 },
    ]);
    await logSets(RIA, EX_PULLUPS, NOW_MS - 1 * DAY_MS, [
      { weightG: null, reps: 20 },
    ]);
    await logSets(DEV, EX_PULLUPS, NOW_MS - 2 * DAY_MS, [
      { weightG: null, reps: 12 },
    ]);
    // In-progress workout with a massive bench press must be excluded from leaderboard!
    await h.store.transaction(async (tx) => {
      const liveW = h.nextId();
      await h.writerFor(KIM).createWorkout(tx, liveW, {
        title: "Live Bench",
        startedAt: iso(NOW_MS - 10 * 60_000),
        finishedAt: null,
      });
      const liveE = h.nextId();
      await h.writerFor(KIM).createEntry(tx, liveE, {
        workoutId: liveW,
        exerciseId: EX_BENCH,
        position: 0,
      });
      await h.writerFor(KIM).createSet(tx, h.nextId(), {
        workoutId: liveW,
        entryId: liveE,
        position: 0,
        weightG: 300_000,
        reps: 10,
        completedAt: iso(NOW_MS - 5 * 60_000),
      });
    });

    const boardAfterLive = await readGroupExerciseLeaderboard(h.driver, {
      exerciseId: EX_BENCH,
      nowMs: NOW_MS,
      range: "30d",
    });
    expect(
      boardAfterLive.entries.find((e) => e.owner.userId === KIM)?.bestOneRmG,
    ).toBeNull();

    const bwBoard = await readGroupExerciseLeaderboard(h.driver, {
      exerciseId: EX_PULLUPS,
      nowMs: NOW_MS,
    });
    expect(
      bwBoard.entries.map((e) => ({
        rank: e.rank,
        name: e.owner.displayName,
        reps: e.bestSet?.reps,
        sets: e.completedSetCount,
      })),
    ).toEqual([
      { rank: 1, name: "Ria", reps: 20, sets: 1 },
      { rank: 2, name: "Sam", reps: 12, sets: 4 },
      { rank: 2, name: "Dev", reps: 12, sets: 1 },
    ]);

    // Duration/distance exercise leaderboard ranks by duration then distance.
    const EX_PLANK: Uuid = "0193c8a1-0000-7000-8000-0000000000dd";
    await h.store.transaction(async (tx) => {
      for (const [ownerId, durationS] of [
        [SAM, 90],
        [RIA, 180],
      ] as const) {
        const w = h.nextId();
        const writer = h.writerFor(ownerId);
        await writer.createWorkout(tx, w, {
          title: "Core",
          startedAt: iso(NOW_MS - DAY_MS),
          finishedAt: iso(NOW_MS - DAY_MS + 30 * 60_000),
        });
        const e = h.nextId();
        await writer.createEntry(tx, e, {
          workoutId: w,
          exerciseId: EX_PLANK,
          position: 0,
        });
        await writer.createSet(tx, h.nextId(), {
          workoutId: w,
          entryId: e,
          position: 0,
          durationS,
          completedAt: iso(NOW_MS - DAY_MS + 10 * 60_000),
        });
      }
    });
    const durBoard = await readGroupExerciseLeaderboard(h.driver, {
      exerciseId: EX_PLANK,
      nowMs: NOW_MS,
    });
    expect(
      durBoard.entries.map((e) => [
        e.rank,
        e.owner.displayName,
        e.bestSet?.durationS,
      ]),
    ).toEqual([
      [1, "Ria", 180],
      [2, "Sam", 90],
    ]);

    // Assisted bodyweight exercise: unassisted > less assistance (-5 kg) > more assistance (-20 kg).
    const EX_ASSISTED: Uuid = "0193c8a1-0000-7000-8000-0000000000ee";
    await logSets(SAM, EX_ASSISTED, NOW_MS - DAY_MS, [
      { weightG: -20_000, reps: 8 },
    ]);
    await logSets(RIA, EX_ASSISTED, NOW_MS - DAY_MS, [
      { weightG: -5_000, reps: 8 },
    ]);
    await logSets(DEV, EX_ASSISTED, NOW_MS - DAY_MS, [
      { weightG: null, reps: 5 },
    ]);
    await logSets(KIM, EX_ASSISTED, NOW_MS - DAY_MS, [
      { weightG: -5_000, reps: 10 },
    ]);
    const assistedBoard = await readGroupExerciseLeaderboard(h.driver, {
      exerciseId: EX_ASSISTED,
      nowMs: NOW_MS,
    });
    expect(
      assistedBoard.entries.map((e) => ({
        rank: e.rank,
        name: e.owner.displayName,
        weightG: e.bestSet?.weightG,
        reps: e.bestSet?.reps,
      })),
    ).toEqual([
      { rank: 1, name: "Dev", weightG: null, reps: 5 },
      { rank: 2, name: "Kim", weightG: -5_000, reps: 10 },
      { rank: 3, name: "Ria", weightG: -5_000, reps: 8 },
      { rank: 4, name: "Sam", weightG: -20_000, reps: 8 },
    ]);

    h.raw.close();
  });
});

describe("readGroupActivityLeaderboard", () => {
  it("ranks all owners (including 0-workout friends) by workout count then volume over trailing days", async () => {
    const h = await openSeededStore();

    const addFinishedWorkout = async (
      ownerId: Uuid,
      daysAgo: number,
      durationMin: number,
      sets: Array<{ weightG: number; reps: number; completed?: boolean }>,
    ) => {
      const writer = h.writerFor(ownerId);
      const startedMs = NOW_MS - daysAgo * DAY_MS;
      await h.store.transaction(async (tx) => {
        const w = h.nextId();
        await writer.createWorkout(tx, w, {
          title: "Workout",
          startedAt: iso(startedMs),
          finishedAt: iso(startedMs + durationMin * 60_000),
        });
        const e = h.nextId();
        await writer.createEntry(tx, e, {
          workoutId: w,
          exerciseId: EX_BENCH,
          position: 0,
        });
        for (let i = 0; i < sets.length; i++) {
          const s = sets[i];
          if (!s) continue;
          await writer.createSet(tx, h.nextId(), {
            workoutId: w,
            entryId: e,
            position: i,
            weightG: s.weightG,
            reps: s.reps,
            completedAt:
              s.completed === false ? null : iso(startedMs + (i + 1) * 60_000),
          });
        }
      });
    };

    // Sam: 2 workouts in last 30d, volume 1_000_000
    await addFinishedWorkout(SAM, 2, 60, [{ weightG: 100_000, reps: 5 }]);
    await addFinishedWorkout(SAM, 10, 45, [
      { weightG: 100_000, reps: 5 },
      { weightG: 200_000, reps: 10, completed: false }, // incomplete -> ignored
    ]);
    // Sam old workout (40 days ago) -> outside default 30d window
    await addFinishedWorkout(SAM, 40, 60, [{ weightG: 200_000, reps: 10 }]);

    // Ria: 2 workouts in last 30d, volume 1_600_000 -> beats Sam on volume!
    await addFinishedWorkout(RIA, 1, 50, [{ weightG: 80_000, reps: 10 }]);
    await addFinishedWorkout(RIA, 5, 50, [{ weightG: 80_000, reps: 10 }]);

    // Dev: 3 workouts in last 30d, lower volume 300_000 -> rank 1 on workoutCount!
    await addFinishedWorkout(DEV, 1, 30, [{ weightG: 20_000, reps: 5 }]);
    await addFinishedWorkout(DEV, 4, 30, [{ weightG: 20_000, reps: 5 }]);
    await addFinishedWorkout(DEV, 8, 30, [{ weightG: 20_000, reps: 5 }]);

    // Kim: only an unfinished workout -> appears at bottom with zeros.
    await h.store.transaction(async (tx) => {
      await h.writerFor(KIM).createWorkout(tx, h.nextId(), {
        title: "Unfinished",
        startedAt: iso(NOW_MS - 1 * DAY_MS),
        finishedAt: null,
      });
    });

    const board = await readGroupActivityLeaderboard(h.driver, {
      nowMs: NOW_MS,
    });
    expect(board.days).toBe(30);
    expect(
      board.entries.map((e) => ({
        rank: e.rank,
        name: e.owner.displayName,
        workoutCount: e.workoutCount,
        totalSets: e.totalSets,
        totalVolumeG: e.totalVolumeG,
        durationMs: e.durationMs,
      })),
    ).toEqual([
      {
        rank: 1,
        name: "Dev",
        workoutCount: 3,
        totalSets: 3,
        totalVolumeG: 300_000,
        durationMs: 90 * 60_000,
      },
      {
        rank: 2,
        name: "Ria",
        workoutCount: 2,
        totalSets: 2,
        totalVolumeG: 1_600_000,
        durationMs: 100 * 60_000,
      },
      {
        rank: 3,
        name: "Sam",
        workoutCount: 2,
        totalSets: 2,
        totalVolumeG: 1_000_000,
        durationMs: 105 * 60_000,
      },
      {
        rank: 4,
        name: "Kim",
        workoutCount: 0,
        totalSets: 0,
        totalVolumeG: 0,
        durationMs: 0,
      },
    ]);

    // Custom 7-day window drops Sam's 10d and Dev's 8d workouts.
    const board7d = await readGroupActivityLeaderboard(h.driver, {
      nowMs: NOW_MS,
      days: 7,
    });
    expect(
      board7d.entries.map((e) => [e.owner.displayName, e.workoutCount]),
    ).toEqual([
      ["Ria", 2],
      ["Dev", 2],
      ["Sam", 1],
      ["Kim", 0],
    ]);

    // Orphan set (parent entry missing) must NOT inflate activity totals.
    const samWorkouts = h.raw
      .prepare(
        "SELECT id FROM workouts WHERE owner_id = ? AND finished_at IS NOT NULL LIMIT 1",
      )
      .all(SAM) as Array<{ id: string }>;
    await h.store.transaction(async (tx) => {
      await tx.upsertSet({
        id: h.nextId(),
        ownerId: SAM,
        workoutId: String(samWorkouts[0]?.id),
        entryId: h.nextId(),
        position: 99,
        type: "normal",
        weightG: 500_000,
        reps: 10,
        durationS: null,
        distanceM: null,
        rpe: null,
        completedAt: iso(NOW_MS - 2 * DAY_MS),
        ...EVEN_SET,
        prKinds: [],
        syncError: false,
      });
    });
    const boardAfterOrphan = await readGroupActivityLeaderboard(h.driver, {
      nowMs: NOW_MS,
    });
    expect(
      boardAfterOrphan.entries.find((e) => e.owner.userId === SAM)
        ?.totalVolumeG,
    ).toBe(1_000_000);

    await expect(
      readGroupActivityLeaderboard(h.driver, { nowMs: NOW_MS, days: 0 }),
    ).rejects.toBeInstanceOf(RangeError);
    await expect(
      readGroupActivityLeaderboard(h.driver, { nowMs: Number.NaN, days: 30 }),
    ).rejects.toBeInstanceOf(RangeError);

    h.raw.close();
  });
});

describe("compare & leaderboard EXPLAIN QUERY PLAN", () => {
  it("executes zero full table scans across all compare and leaderboard queries", async () => {
    const h = await openSeededStore();
    const samWriter = h.writerFor(SAM);
    const riaWriter = h.writerFor(RIA);
    const customId = h.nextId();

    await h.store.transaction(async (tx) => {
      await samWriter.createCustomExercise(tx, customId, {
        name: "Split Squat",
        kind: "weightReps",
        primaryMuscles: ["quadriceps"],
      });
      for (const [writer, exId] of [
        [samWriter, EX_BENCH],
        [samWriter, customId],
        [riaWriter, EX_BENCH],
      ] as const) {
        const w = h.nextId();
        await writer.createWorkout(tx, w, {
          title: "Plan Test",
          startedAt: iso(NOW_MS - 2 * DAY_MS),
          finishedAt: iso(NOW_MS - 2 * DAY_MS + HOUR_MS),
        });
        const e = h.nextId();
        await writer.createEntry(tx, e, {
          workoutId: w,
          exerciseId: exId,
          position: 0,
        });
        await writer.createSet(tx, h.nextId(), {
          workoutId: w,
          entryId: e,
          position: 0,
          weightG: 80_000,
          reps: 8,
          completedAt: iso(NOW_MS - 2 * DAY_MS + 10 * 60_000),
        });
      }
    });

    const statements: string[] = [];
    const recording: SqlDatabase = {
      ...h.driver,
      get: (sql, params) => {
        statements.push(sql);
        return h.driver.get(sql, params);
      },
      all: (sql, params) => {
        statements.push(sql);
        return h.driver.all(sql, params);
      },
    };

    await readFriendCompare(recording, {
      selfId: SAM,
      friendId: RIA,
      nowMs: NOW_MS,
      range: "30d",
    });
    await readFriendCompare(recording, {
      selfId: SAM,
      friendId: RIA,
      nowMs: NOW_MS,
      range: "all",
    });
    await readGroupExerciseLeaderboard(recording, {
      exerciseId: EX_BENCH,
      nowMs: NOW_MS,
      range: "30d",
    });
    await readGroupExerciseLeaderboard(recording, {
      exerciseId: EX_BENCH,
      nowMs: NOW_MS,
      range: "all",
    });
    await readGroupActivityLeaderboard(recording, {
      nowMs: NOW_MS,
      days: 30,
    });

    let sawOwnerExerciseIdx = false;

    for (const sql of new Set(statements)) {
      const placeholders = (sql.match(/\?/g) ?? []).map(() => "x");
      const plan = h.raw
        .prepare(`EXPLAIN QUERY PLAN ${sql}`)
        .all(...placeholders) as Array<{ detail: string }>;
      const details = plan.map((p) => p.detail);

      for (const detail of details) {
        // Reject SCAN on any table or alias (e.g. `SCAN w`, `SCAN s`,
        // `SCAN workouts`). Only tiny metadata tables (`owners`, `sync_meta`)
        // are allowed.
        const isForbiddenScan =
          /^SCAN\s+/.test(detail) &&
          !/^SCAN\s+(?:owners|sync_meta)\b/.test(detail);
        expect(isForbiddenScan, `${detail}\n  in ${sql}`).toBe(false);
        if (detail.includes("exercise_entries_owner_exercise")) {
          sawOwnerExerciseIdx = true;
        }
      }
    }
    expect(sawOwnerExerciseIdx).toBe(true);

    h.raw.close();
  });
});
