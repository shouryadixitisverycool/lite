import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import {
  createNodeSqliteDriver,
  EVEN_SET,
  type PullOwner,
  readExerciseProgress,
  readSelfHome,
  readSelfWorkoutDetail,
  readSelfWorkouts,
  type SqlDatabase,
  SqliteSyncStore,
  type StoredCustomExercise,
  type StoredExerciseEntry,
  type StoredReaction,
  type StoredWorkout,
  type StoredWorkoutSet,
  type Uuid,
} from "../index.ts";

const dbs: { db: DatabaseSync; store: SqliteSyncStore }[] = [];

afterEach(() => {
  while (dbs.length > 0) {
    const entry = dbs.pop();
    if (!entry) continue;
    entry.store.stopCheckpoints();
    if (entry.db.isOpen) entry.db.close();
  }
});

async function openMemory() {
  const db = new DatabaseSync(":memory:");
  const driver = createNodeSqliteDriver(db);
  const store = await SqliteSyncStore.open(driver);
  dbs.push({ db, store });
  return { db, driver, store };
}

const u = (n: number): Uuid =>
  `0193c8a1-0000-7000-8000-${n.toString(16).padStart(12, "0")}`;

const SAM = u(0x1);
const RIA = u(0x2);
const KAI = u(0x3);

// Seeded library exercises from packages/core/library/exercises.json
const LIB_BENCH = "fd716110-6a09-5a37-9f80-4fe1cfcb8e15"; // Barbell Bench Press - Medium Grip (chest)
const LIB_SQUAT = "d2bf3b97-9c80-50e3-be1f-85fc78b65e3c"; // Barbell Squat (quadriceps)
const LIB_DEADLIFT = "39f6fc48-8378-56b2-a730-3d9f09353008"; // Barbell Deadlift
const CUSTOM_ZERCHER = u(0x20);
const CUSTOM_PLANK = u(0x21);
const ROUTINE_PUSH = u(0x30);
const ROUTINE_LEGS = u(0x31);

const OWNERS: PullOwner[] = [
  { userId: SAM, self: true, displayName: "Sam", friendsSince: null },
  {
    userId: RIA,
    self: false,
    displayName: "Ria",
    friendsSince: "2026-01-01T00:00:00.000Z",
  },
  {
    userId: KAI,
    self: false,
    displayName: "Kai",
    friendsSince: "2026-02-01T00:00:00.000Z",
  },
];

const DAY_MS = 24 * 60 * 60 * 1000;
const NOW_MS = Date.parse("2026-12-21T09:00:00.000Z"); // Monday

const localIso = (
  year: number,
  month: number,
  day: number,
  hour = 12,
): string => new Date(year, month - 1, day, hour, 0, 0, 0).toISOString();

function makeWorkout(
  overrides: Partial<StoredWorkout> & Pick<StoredWorkout, "id" | "ownerId">,
): StoredWorkout {
  const startedAt =
    overrides.startedAt ?? new Date(NOW_MS - 2 * 3_600_000).toISOString();
  const finishedAt =
    "finishedAt" in overrides
      ? (overrides.finishedAt ?? null)
      : new Date(Date.parse(startedAt) + 3_600_000).toISOString();
  return {
    updatedAt: finishedAt ?? startedAt,
    title: "Workout",
    notes: null,
    startedAt,
    finishedAt,
    routineId: null,
    source: "app",
    private: false,
    syncError: false,
    ...overrides,
  };
}

function makeEntry(
  overrides: Partial<StoredExerciseEntry> &
    Pick<
      StoredExerciseEntry,
      "id" | "ownerId" | "workoutId" | "exerciseId" | "position"
    >,
): StoredExerciseEntry {
  return {
    supersetGroup: null,
    restSeconds: 120,
    notes: null,
    sides: null,
    syncError: false,
    ...overrides,
  };
}

function makeSet(
  overrides: Partial<StoredWorkoutSet> &
    Pick<
      StoredWorkoutSet,
      "id" | "ownerId" | "workoutId" | "entryId" | "position"
    >,
): StoredWorkoutSet {
  return {
    type: "normal",
    weightG: 100_000,
    reps: 5,
    durationS: null,
    distanceM: null,
    rpe: 8,
    completedAt: new Date(NOW_MS - 3_600_000).toISOString(),
    ...EVEN_SET,
    prKinds: [],
    syncError: false,
    ...overrides,
  };
}

function makeCustomExercise(
  overrides: Partial<StoredCustomExercise> &
    Pick<StoredCustomExercise, "id" | "ownerId" | "name">,
): StoredCustomExercise {
  return {
    updatedAt: new Date(NOW_MS - 30 * DAY_MS).toISOString(),
    kind: "weightReps",
    equipment: "barbell",
    primaryMuscles: ["quadriceps"],
    secondaryMuscles: [],
    archived: false,
    sides: 1,
    syncError: false,
    ...overrides,
  };
}

function makeReaction(
  overrides: Partial<StoredReaction> &
    Pick<
      StoredReaction,
      "id" | "ownerId" | "targetOwnerId" | "workoutId" | "setId"
    >,
): StoredReaction {
  return {
    emoji: "👏",
    updatedAt: new Date(NOW_MS - 1_800_000).toISOString(),
    removed: false,
    syncError: false,
    ...overrides,
  };
}

describe("readSelfHome", () => {
  it("returns an empty home snapshot for a fresh user", async () => {
    const { driver } = await openMemory();
    const home = await readSelfHome(driver, { ownerId: SAM, nowMs: NOW_MS });
    expect(home).toEqual({
      serverClockOffsetMs: 0,
      streak: { currentStreakWeeks: 0, longestStreakWeeks: 0 },
      trainedDays: [],
      stats: {
        totalWorkouts: 0,
        workoutsLast30Days: 0,
        totalVolumeG: 0,
        totalCompletedSets: 0,
      },
      recentWorkouts: [],
    });
  });

  it("rejects non-finite nowMs", async () => {
    const { driver } = await openMemory();
    await expect(
      readSelfHome(driver, { ownerId: SAM, nowMs: Number.NaN }),
    ).rejects.toThrow(RangeError);
  });

  it("loads weekly streak, calendar days, aggregate stats, and recent workouts", async () => {
    const { driver, store } = await openMemory();
    const mondayNow = new Date(2026, 11, 21, 9, 0, 0, 0).getTime(); // Mon Dec 21
    const serverOffsetMs = 3_600_000; // +1h

    const wOld = u(0x101); // 40 days ago (outside 30d window, inside 90d calendar)
    const wWeekPrev2 = u(0x102); // Thu Dec 10 (W-2)
    const wWeekPrev1 = u(0x103); // Wed Dec 16 (W-1)
    const wActiveOlder = u(0x104); // older unfinished workout
    const wActiveNewest = u(0x105); // newer offline unfinished workout (updatedAt: null)
    const wFriend = u(0x106); // Ria's workout (must be excluded)

    await store.transaction(async (tx) => {
      await tx.setMetadata({
        owners: OWNERS,
        serverClockOffsetMs: serverOffsetMs,
      });
      await tx.upsertCustomExercise(
        makeCustomExercise({
          id: CUSTOM_ZERCHER,
          ownerId: SAM,
          name: "Zercher Squat",
        }),
      );

      // Finished workout 40 days ago (Nov 11)
      await tx.upsertWorkout(
        makeWorkout({
          id: wOld,
          ownerId: SAM,
          title: "Old Lower",
          startedAt: localIso(2026, 11, 11, 10),
        }),
      );
      await tx.upsertEntry(
        makeEntry({
          id: u(0x111),
          ownerId: SAM,
          workoutId: wOld,
          exerciseId: CUSTOM_ZERCHER,
          position: 0,
        }),
      );
      await tx.upsertSet(
        makeSet({
          id: u(0x121),
          ownerId: SAM,
          workoutId: wOld,
          entryId: u(0x111),
          position: 0,
          weightG: 80_000,
          reps: 5,
        }),
      );

      // Finished workout W-2 (Dec 10)
      await tx.upsertWorkout(
        makeWorkout({
          id: wWeekPrev2,
          ownerId: SAM,
          title: "Push W-2",
          startedAt: localIso(2026, 12, 10, 18),
        }),
      );
      await tx.upsertEntry(
        makeEntry({
          id: u(0x112),
          ownerId: SAM,
          workoutId: wWeekPrev2,
          exerciseId: LIB_BENCH,
          position: 0,
        }),
      );
      await tx.upsertSet(
        makeSet({
          id: u(0x122),
          ownerId: SAM,
          workoutId: wWeekPrev2,
          entryId: u(0x112),
          position: 0,
          weightG: 100_000,
          reps: 5,
        }),
      );

      // Finished workout W-1 (Dec 16) with a PR set and incoming reaction from Ria
      await tx.upsertWorkout(
        makeWorkout({
          id: wWeekPrev1,
          ownerId: SAM,
          title: "Push W-1",
          startedAt: localIso(2026, 12, 16, 18),
        }),
      );
      await tx.upsertEntry(
        makeEntry({
          id: u(0x113),
          ownerId: SAM,
          workoutId: wWeekPrev1,
          exerciseId: LIB_BENCH,
          position: 0,
        }),
      );
      await tx.upsertSet(
        makeSet({
          id: u(0x123),
          ownerId: SAM,
          workoutId: wWeekPrev1,
          entryId: u(0x113),
          position: 0,
          weightG: 105_000,
          reps: 5,
          prKinds: ["weight"],
        }),
      );
      await tx.upsertReaction(
        makeReaction({
          id: u(0x131),
          ownerId: RIA,
          targetOwnerId: SAM,
          workoutId: wWeekPrev1,
          setId: u(0x123),
        }),
      );

      // Older in-progress workout
      await tx.upsertWorkout(
        makeWorkout({
          id: wActiveOlder,
          ownerId: SAM,
          title: "Stale Draft",
          startedAt: localIso(2026, 12, 19, 10),
          finishedAt: null,
        }),
      );

      // Newest in-progress workout (never synced: updatedAt === null!)
      await tx.upsertWorkout(
        makeWorkout({
          id: wActiveNewest,
          ownerId: SAM,
          title: "Morning Session",
          startedAt: localIso(2026, 12, 21, 8),
          finishedAt: null,
          updatedAt: null,
        }),
      );
      await tx.upsertEntry(
        makeEntry({
          id: u(0x114),
          ownerId: SAM,
          workoutId: wActiveNewest,
          exerciseId: LIB_BENCH,
          position: 0,
        }),
      );
      await tx.upsertEntry(
        makeEntry({
          id: u(0x115),
          ownerId: SAM,
          workoutId: wActiveNewest,
          exerciseId: LIB_SQUAT,
          position: 1,
        }),
      );
      await tx.upsertSet(
        makeSet({
          id: u(0x124),
          ownerId: SAM,
          workoutId: wActiveNewest,
          entryId: u(0x114),
          position: 0,
          completedAt: localIso(2026, 12, 21, 8),
        }),
      );
      await tx.upsertSet(
        makeSet({
          id: u(0x125),
          ownerId: SAM,
          workoutId: wActiveNewest,
          entryId: u(0x114),
          position: 1,
          completedAt: null,
        }),
      );
      await tx.upsertSet(
        makeSet({
          id: u(0x126),
          ownerId: SAM,
          workoutId: wActiveNewest,
          entryId: u(0x115),
          position: 0,
          completedAt: null,
        }),
      );

      // Friend's finished workout must be ignored
      await tx.upsertWorkout(
        makeWorkout({
          id: wFriend,
          ownerId: RIA,
          title: "Ria Session",
          startedAt: localIso(2026, 12, 20, 12),
        }),
      );
      await tx.upsertEntry(
        makeEntry({
          id: u(0x116),
          ownerId: RIA,
          workoutId: wFriend,
          exerciseId: LIB_DEADLIFT,
          position: 0,
        }),
      );
      await tx.upsertSet(
        makeSet({
          id: u(0x127),
          ownerId: RIA,
          workoutId: wFriend,
          entryId: u(0x116),
          position: 0,
          weightG: 200_000,
          reps: 10,
        }),
      );
    });

    const home = await readSelfHome(driver, {
      ownerId: SAM,
      nowMs: mondayNow,
      calendarDays: 90,
      recentWorkoutsLimit: 2,
    });

    expect(home.serverClockOffsetMs).toBe(serverOffsetMs);
    // Mon Dec 21 with W-1 (Dec 16) and W-2 (Dec 10) trained -> 2-week active streak
    expect(home.streak).toEqual({
      currentStreakWeeks: 2,
      longestStreakWeeks: 2,
    });
    expect(home.trainedDays).toEqual([
      "2026-11-11",
      "2026-12-10",
      "2026-12-16",
    ]);
    expect(home.stats).toEqual({
      totalWorkouts: 3,
      workoutsLast30Days: 2,
      totalVolumeG: 80_000 * 5 + 100_000 * 5 + 105_000 * 5,
      totalCompletedSets: 3,
    });
    expect(home.recentWorkouts.map((w) => w.id)).toEqual([
      wWeekPrev1,
      wWeekPrev2,
    ]);
  });
});

describe("readSelfWorkouts (keyset pagination)", () => {
  it("paginates finished workouts newest-first with exact timestamp tie-breaking and rich summaries", async () => {
    const { driver, store } = await openMemory();
    const tieTime = "2026-12-18T10:00:00.000Z";
    const wNewest = u(0x205);
    const wTieHigh = u(0x204);
    const wTieLow = u(0x203);
    const wOldest = u(0x202);
    const wActive = u(0x206);

    await store.transaction(async (tx) => {
      await tx.setMetadata({ owners: OWNERS });
      await tx.upsertCustomExercise(
        makeCustomExercise({
          id: CUSTOM_ZERCHER,
          ownerId: SAM,
          name: "Zercher Squat",
          primaryMuscles: ["quadriceps"],
        }),
      );

      await tx.upsertWorkout(
        makeWorkout({
          id: wNewest,
          ownerId: SAM,
          title: "Upper PR Day",
          notes: "Felt strong",
          startedAt: "2026-12-20T10:00:00.000Z",
          finishedAt: "2026-12-20T11:15:00.000Z",
          routineId: ROUTINE_PUSH,
          syncError: true,
        }),
      );
      await tx.upsertEntry(
        makeEntry({
          id: u(0x211),
          ownerId: SAM,
          workoutId: wNewest,
          exerciseId: LIB_BENCH,
          position: 0,
        }),
      );
      await tx.upsertEntry(
        makeEntry({
          id: u(0x212),
          ownerId: SAM,
          workoutId: wNewest,
          exerciseId: CUSTOM_ZERCHER,
          position: 1,
        }),
      );
      // Entry with 0 completed sets should be omitted from exercisesPreview
      await tx.upsertEntry(
        makeEntry({
          id: u(0x213),
          ownerId: SAM,
          workoutId: wNewest,
          exerciseId: LIB_DEADLIFT,
          position: 2,
        }),
      );
      await tx.upsertSet(
        makeSet({
          id: u(0x221),
          ownerId: SAM,
          workoutId: wNewest,
          entryId: u(0x211),
          position: 0,
          weightG: 100_000,
          reps: 5,
          prKinds: ["weight", "oneRm"],
        }),
      );
      await tx.upsertSet(
        makeSet({
          id: u(0x222),
          ownerId: SAM,
          workoutId: wNewest,
          entryId: u(0x211),
          position: 1,
          weightG: 100_000,
          reps: 5,
          prKinds: [],
        }),
      );
      await tx.upsertSet(
        makeSet({
          id: u(0x223),
          ownerId: SAM,
          workoutId: wNewest,
          entryId: u(0x212),
          position: 0,
          weightG: 90_000,
          reps: 8,
          prKinds: ["volume"],
        }),
      );
      // Incomplete set + reaction on it should NOT count
      await tx.upsertSet(
        makeSet({
          id: u(0x224),
          ownerId: SAM,
          workoutId: wNewest,
          entryId: u(0x213),
          position: 0,
          completedAt: null,
        }),
      );
      // Valid reaction from Ria on completed set
      await tx.upsertReaction(
        makeReaction({
          id: u(0x231),
          ownerId: RIA,
          targetOwnerId: SAM,
          workoutId: wNewest,
          setId: u(0x221),
        }),
      );
      // Removed reaction from Kai (must not count)
      await tx.upsertReaction(
        makeReaction({
          id: u(0x232),
          ownerId: KAI,
          targetOwnerId: SAM,
          workoutId: wNewest,
          setId: u(0x221),
          removed: true,
        }),
      );
      // Reaction on incomplete set (must not count)
      await tx.upsertReaction(
        makeReaction({
          id: u(0x233),
          ownerId: KAI,
          targetOwnerId: SAM,
          workoutId: wNewest,
          setId: u(0x224),
        }),
      );
      // Self reaction (must not count)
      await tx.upsertReaction(
        makeReaction({
          id: u(0x234),
          ownerId: SAM,
          targetOwnerId: SAM,
          workoutId: wNewest,
          setId: u(0x221),
        }),
      );

      for (const [wid, startedAt, title] of [
        [wTieHigh, tieTime, "Tie High"],
        [wTieLow, tieTime, "Tie Low"],
        [wOldest, "2026-12-10T10:00:00.000Z", "Oldest"],
      ] as const) {
        await tx.upsertWorkout(
          makeWorkout({ id: wid, ownerId: SAM, startedAt, title }),
        );
      }

      // Active workout should be excluded from history
      await tx.upsertWorkout(
        makeWorkout({
          id: wActive,
          ownerId: SAM,
          title: "In Progress",
          startedAt: "2026-12-21T08:00:00.000Z",
          finishedAt: null,
        }),
      );
    });

    const page1 = await readSelfWorkouts(driver, { ownerId: SAM, limit: 2 });
    expect(page1.workouts.map((w) => w.id)).toEqual([wNewest, wTieHigh]);
    expect(page1.nextCursor).not.toBeNull();
    expect(page1.customExerciseNames).toEqual({
      [CUSTOM_ZERCHER]: "Zercher Squat",
    });

    const first = page1.workouts[0];
    expect(first).toEqual({
      id: wNewest,
      title: "Upper PR Day",
      notes: "Felt strong",
      startedAt: "2026-12-20T10:00:00.000Z",
      finishedAt: "2026-12-20T11:15:00.000Z",
      durationMs: 75 * 60_000,
      routineId: ROUTINE_PUSH,
      totalSets: 3,
      totalVolumeG: 100_000 * 5 * 2 + 90_000 * 8,
      prCount: 2,
      primaryMuscles: ["chest", "quadriceps"],
      exercisesPreview: [
        {
          entryId: u(0x211),
          exerciseId: LIB_BENCH,
          exerciseName: "Barbell Bench Press - Medium Grip",
          sides: null,
          effectiveSides: 1,
          completedSetCount: 2,
        },
        {
          entryId: u(0x212),
          exerciseId: CUSTOM_ZERCHER,
          exerciseName: "Zercher Squat",
          sides: null,
          effectiveSides: 1,
          completedSetCount: 1,
        },
      ],
      commentCount: 0,
      private: false,
      reactionCount: 1,
      syncError: true,
    });

    const page2 = await readSelfWorkouts(driver, {
      ownerId: SAM,
      limit: 2,
      cursor: page1.nextCursor,
    });
    expect(page2.workouts.map((w) => w.id)).toEqual([wTieLow, wOldest]);
    expect(page2.nextCursor).toBeNull();

    // Zero limit returns empty cleanly
    const empty = await readSelfWorkouts(driver, { ownerId: SAM, limit: 0 });
    expect(empty).toEqual({
      workouts: [],
      nextCursor: null,
      customExerciseNames: {},
    });

    // Invalid cursor throws
    await expect(
      readSelfWorkouts(driver, {
        ownerId: SAM,
        cursor: { startedAtMs: Number.NaN, id: wNewest },
      }),
    ).rejects.toThrow();
  });
});

describe("readSelfWorkoutDetail", () => {
  it("loads finished and active workouts with all sets, reactions, and routine-aware vsLastTime", async () => {
    const { driver, store } = await openMemory();
    const wPush1 = u(0x301);
    const wLegs1 = u(0x302);
    const wPush2 = u(0x303);
    const wActive = u(0x304);
    const wFriend = u(0x305);

    await store.transaction(async (tx) => {
      await tx.setMetadata({ owners: OWNERS });
      await tx.upsertCustomExercise(
        makeCustomExercise({
          id: CUSTOM_ZERCHER,
          ownerId: SAM,
          name: "Zercher Squat",
        }),
      );

      // Push #1 (same routine as Push #2): 2 sets, 10 reps, 1,000,000 g volume
      await tx.upsertWorkout(
        makeWorkout({
          id: wPush1,
          ownerId: SAM,
          title: "Push A",
          startedAt: "2026-12-10T10:00:00.000Z",
          finishedAt: "2026-12-10T11:00:00.000Z",
          routineId: ROUTINE_PUSH,
        }),
      );
      await tx.upsertEntry(
        makeEntry({
          id: u(0x311),
          ownerId: SAM,
          workoutId: wPush1,
          exerciseId: LIB_BENCH,
          position: 0,
        }),
      );
      await tx.upsertSet(
        makeSet({
          id: u(0x321),
          ownerId: SAM,
          workoutId: wPush1,
          entryId: u(0x311),
          position: 0,
          weightG: 100_000,
          reps: 5,
        }),
      );
      await tx.upsertSet(
        makeSet({
          id: u(0x322),
          ownerId: SAM,
          workoutId: wPush1,
          entryId: u(0x311),
          position: 1,
          weightG: 100_000,
          reps: 5,
        }),
      );

      // Legs #1 (more recent than Push #1, different routine): 1 set, 8 reps, 800,000 g
      await tx.upsertWorkout(
        makeWorkout({
          id: wLegs1,
          ownerId: SAM,
          title: "Legs A",
          startedAt: "2026-12-15T10:00:00.000Z",
          finishedAt: "2026-12-15T10:45:00.000Z",
          routineId: ROUTINE_LEGS,
        }),
      );
      await tx.upsertEntry(
        makeEntry({
          id: u(0x312),
          ownerId: SAM,
          workoutId: wLegs1,
          exerciseId: CUSTOM_ZERCHER,
          position: 0,
        }),
      );
      await tx.upsertSet(
        makeSet({
          id: u(0x323),
          ownerId: SAM,
          workoutId: wLegs1,
          entryId: u(0x312),
          position: 0,
          weightG: 100_000,
          reps: 8,
        }),
      );

      // Push #2 (same routine as Push #1!): 3 completed sets, 15 reps, 1,500,000 g -> +50% vs Push #1
      await tx.upsertWorkout(
        makeWorkout({
          id: wPush2,
          ownerId: SAM,
          title: "Push A #2",
          notes: "Paused reps",
          startedAt: "2026-12-18T10:00:00.000Z",
          finishedAt: "2026-12-18T11:00:00.000Z",
          routineId: ROUTINE_PUSH,
        }),
      );
      await tx.upsertEntry(
        makeEntry({
          id: u(0x313),
          ownerId: SAM,
          workoutId: wPush2,
          exerciseId: LIB_BENCH,
          position: 0,
          notes: "Control eccentric",
          restSeconds: 180,
          supersetGroup: 1,
        }),
      );
      await tx.upsertSet(
        makeSet({
          id: u(0x324),
          ownerId: SAM,
          workoutId: wPush2,
          entryId: u(0x313),
          position: 0,
          weightG: 100_000,
          reps: 5,
          rpe: 8.5,
          prKinds: ["oneRm"],
        }),
      );
      await tx.upsertSet(
        makeSet({
          id: u(0x325),
          ownerId: SAM,
          workoutId: wPush2,
          entryId: u(0x313),
          position: 1,
          weightG: 100_000,
          reps: 5,
        }),
      );
      await tx.upsertSet(
        makeSet({
          id: u(0x326),
          ownerId: SAM,
          workoutId: wPush2,
          entryId: u(0x313),
          position: 2,
          weightG: 100_000,
          reps: 5,
        }),
      );
      await tx.upsertReaction(
        makeReaction({
          id: u(0x331),
          ownerId: RIA,
          targetOwnerId: SAM,
          workoutId: wPush2,
          setId: u(0x324),
          updatedAt: "2026-12-18T11:10:00.000Z",
        }),
      );

      // Active workout (no routineId) with both completed and incomplete sets
      await tx.upsertWorkout(
        makeWorkout({
          id: wActive,
          ownerId: SAM,
          title: "Freestyle",
          startedAt: "2026-12-20T10:00:00.000Z",
          finishedAt: null,
          routineId: null,
        }),
      );
      await tx.upsertEntry(
        makeEntry({
          id: u(0x314),
          ownerId: SAM,
          workoutId: wActive,
          exerciseId: CUSTOM_ZERCHER,
          position: 0,
        }),
      );
      await tx.upsertSet(
        makeSet({
          id: u(0x327),
          ownerId: SAM,
          workoutId: wActive,
          entryId: u(0x314),
          position: 0,
          weightG: 100_000,
          reps: 6,
          completedAt: "2026-12-20T10:05:00.000Z",
        }),
      );
      await tx.upsertSet(
        makeSet({
          id: u(0x328),
          ownerId: SAM,
          workoutId: wActive,
          entryId: u(0x314),
          position: 1,
          weightG: 100_000,
          reps: 6,
          completedAt: null,
        }),
      );
      // Reaction on incomplete set must stay hidden
      await tx.upsertReaction(
        makeReaction({
          id: u(0x332),
          ownerId: KAI,
          targetOwnerId: SAM,
          workoutId: wActive,
          setId: u(0x328),
        }),
      );

      // Friend's workout must not be readable via readSelfWorkoutDetail
      await tx.upsertWorkout(
        makeWorkout({
          id: wFriend,
          ownerId: RIA,
          title: "Ria Private",
        }),
      );
    });

    // Foreign or missing workout -> null
    expect(
      await readSelfWorkoutDetail(driver, { ownerId: SAM, workoutId: wFriend }),
    ).toBeNull();
    expect(
      await readSelfWorkoutDetail(driver, {
        ownerId: SAM,
        workoutId: u(0x999),
      }),
    ).toBeNull();

    // Push #2 compares against Push #1 via routineId
    const push2 = await readSelfWorkoutDetail(driver, {
      ownerId: SAM,
      workoutId: wPush2,
    });
    expect(push2).not.toBeNull();
    expect(push2?.durationMs).toBe(3_600_000);
    expect(push2?.completedSetCount).toBe(3);
    expect(push2?.totalSetCount).toBe(3);
    expect(push2?.totalCompletedReps).toBe(15);
    expect(push2?.totalVolumeG).toBe(1_500_000);
    expect(push2?.prCount).toBe(1);
    expect(push2?.entries[0]?.notes).toBe("Control eccentric");
    expect(push2?.entries[0]?.restSeconds).toBe(180);
    expect(push2?.entries[0]?.supersetGroup).toBe(1);
    expect(push2?.entries[0]?.sets[0]?.reactions).toEqual([
      {
        id: u(0x331),
        reactorId: RIA,
        displayName: "Ria",
        emoji: "👏",
        updatedAt: "2026-12-18T11:10:00.000Z",
      },
    ]);
    expect(push2?.vsLastTime).toEqual({
      previousWorkoutId: wPush1,
      previousTitle: "Push A",
      previousStartedAt: "2026-12-10T10:00:00.000Z",
      matchedBy: "routine",
      previousSets: 2,
      previousReps: 10,
      previousVolumeG: 1_000_000,
      setsDelta: 1,
      repsDelta: 5,
      volumeDeltaG: 500_000,
      volumePercentChange: 50,
    });

    // Active workout includes planned sets, hides reaction on incomplete set,
    // and has no comparison, because no earlier workout is like it
    const active = await readSelfWorkoutDetail(driver, {
      ownerId: SAM,
      workoutId: wActive,
    });
    expect(active).not.toBeNull();
    expect(active?.durationMs).toBeNull();
    expect(active?.completedSetCount).toBe(1);
    expect(active?.totalSetCount).toBe(2);
    expect(active?.entries[0]?.sets).toHaveLength(2);
    expect(active?.entries[0]?.sets[1]?.completedAt).toBeNull();
    expect(active?.entries[0]?.sets[1]?.reactions).toEqual([]);
    expect(active?.customExerciseNames).toEqual({
      [CUSTOM_ZERCHER]: "Zercher Squat",
    });
    expect(active?.ownerNames[RIA]).toBe("Ria");
    expect(active?.vsLastTime).toBeNull();

    // First-ever workout has vsLastTime: null
    const push1 = await readSelfWorkoutDetail(driver, {
      ownerId: SAM,
      workoutId: wPush1,
    });
    expect(push1?.vsLastTime).toBeNull();
  });

  it("matches by title without a routine, handles zero prior volume, and handles unparseable timestamps", async () => {
    const { driver, store } = await openMemory();
    const wZeroVol = u(0x360);
    const wSameTitle = u(0x361);
    const wBadDate = u(0x362);

    await store.transaction(async (tx) => {
      await tx.setMetadata({ owners: OWNERS });

      // Earlier finished workout with bodyweight/zero volume (reps only, weightG: null)
      await tx.upsertWorkout(
        makeWorkout({
          id: wZeroVol,
          ownerId: SAM,
          title: "Bodyweight",
          startedAt: "2026-12-10T10:00:00.000Z",
          finishedAt: "2026-12-10T10:30:00.000Z",
          routineId: ROUTINE_PUSH,
        }),
      );
      await tx.upsertEntry(
        makeEntry({
          id: u(0x370),
          ownerId: SAM,
          workoutId: wZeroVol,
          exerciseId: LIB_BENCH,
          position: 0,
        }),
      );
      await tx.upsertSet(
        makeSet({
          id: u(0x380),
          ownerId: SAM,
          workoutId: wZeroVol,
          entryId: u(0x370),
          position: 0,
          weightG: null,
          reps: 15,
        }),
      );

      // Newer workout with the same title and no routine
      await tx.upsertWorkout(
        makeWorkout({
          id: wSameTitle,
          ownerId: SAM,
          title: " Bodyweight",
          startedAt: "2026-12-15T10:00:00.000Z",
          finishedAt: "2026-12-15T11:00:00.000Z",
          routineId: null,
        }),
      );
      await tx.upsertEntry(
        makeEntry({
          id: u(0x371),
          ownerId: SAM,
          workoutId: wSameTitle,
          exerciseId: LIB_BENCH,
          position: 0,
        }),
      );
      await tx.upsertSet(
        makeSet({
          id: u(0x381),
          ownerId: SAM,
          workoutId: wSameTitle,
          entryId: u(0x371),
          position: 0,
          weightG: 100_000,
          reps: 5,
        }),
      );

      // Finished workout with unparseable startedAt
      await tx.upsertWorkout(
        makeWorkout({
          id: wBadDate,
          ownerId: SAM,
          title: "Corrupt Date",
          startedAt: "not-a-date",
          finishedAt: "2026-12-16T11:00:00.000Z",
        }),
      );
    });

    const detail = await readSelfWorkoutDetail(driver, {
      ownerId: SAM,
      workoutId: wSameTitle,
    });
    expect(detail?.vsLastTime).toEqual({
      previousWorkoutId: wZeroVol,
      previousTitle: "Bodyweight",
      previousStartedAt: "2026-12-10T10:00:00.000Z",
      matchedBy: "title",
      previousSets: 1,
      previousReps: 15,
      previousVolumeG: 0,
      setsDelta: 0,
      repsDelta: -10,
      volumeDeltaG: 500_000,
      volumePercentChange: null,
    });

    const badDetail = await readSelfWorkoutDetail(driver, {
      ownerId: SAM,
      workoutId: wBadDate,
    });
    expect(badDetail?.durationMs).toBeNull();
    expect(badDetail?.vsLastTime).toBeNull();

    // Unparseable startedAt counts in totalWorkouts on home, but is skipped by keyset pagination
    const home = await readSelfHome(driver, { ownerId: SAM, nowMs: NOW_MS });
    expect(home.stats.totalWorkouts).toBe(3);
    const page = await readSelfWorkouts(driver, { ownerId: SAM, limit: 10 });
    expect(page.workouts.map((w) => w.id)).toEqual([wSameTitle, wZeroVol]);
  });
});

describe("readExerciseProgress", () => {
  it("returns chronological points filtered by range while keeping all-time PR summary across all sessions", async () => {
    const { driver, store } = await openMemory();
    const w400d = u(0x401); // > 1y ago (highest weight ever: 140 kg x 1)
    const w250d = u(0x402); // between 6m and 1y ago
    const w120d = u(0x403); // between 3m and 6m ago
    const w30d = u(0x404); // within 3m (two entries of LIB_BENCH merged + warmup)
    const wActive = u(0x405); // unfinished -> excluded
    const wFriend = u(0x406); // friend -> excluded

    await store.transaction(async (tx) => {
      await tx.setMetadata({ owners: OWNERS });

      // 400 days ago: 140kg x 1 (all-time best weight: 140kg, e1RM: 140kg)
      await tx.upsertWorkout(
        makeWorkout({
          id: w400d,
          ownerId: SAM,
          startedAt: new Date(NOW_MS - 400 * DAY_MS).toISOString(),
        }),
      );
      await tx.upsertEntry(
        makeEntry({
          id: u(0x411),
          ownerId: SAM,
          workoutId: w400d,
          exerciseId: LIB_BENCH,
          position: 0,
        }),
      );
      await tx.upsertSet(
        makeSet({
          id: u(0x421),
          ownerId: SAM,
          workoutId: w400d,
          entryId: u(0x411),
          position: 0,
          weightG: 140_000,
          reps: 1,
        }),
      );

      // 250 days ago: 100kg x 10 (e1RM = 133.33kg, set volume = 1,000,000g)
      await tx.upsertWorkout(
        makeWorkout({
          id: w250d,
          ownerId: SAM,
          startedAt: new Date(NOW_MS - 250 * DAY_MS).toISOString(),
        }),
      );
      await tx.upsertEntry(
        makeEntry({
          id: u(0x412),
          ownerId: SAM,
          workoutId: w250d,
          exerciseId: LIB_BENCH,
          position: 0,
        }),
      );
      await tx.upsertSet(
        makeSet({
          id: u(0x422),
          ownerId: SAM,
          workoutId: w250d,
          entryId: u(0x412),
          position: 0,
          weightG: 100_000,
          reps: 10,
        }),
      );

      // 120 days ago: 110kg x 5
      await tx.upsertWorkout(
        makeWorkout({
          id: w120d,
          ownerId: SAM,
          startedAt: new Date(NOW_MS - 120 * DAY_MS).toISOString(),
        }),
      );
      await tx.upsertEntry(
        makeEntry({
          id: u(0x413),
          ownerId: SAM,
          workoutId: w120d,
          exerciseId: LIB_BENCH,
          position: 0,
        }),
      );
      await tx.upsertSet(
        makeSet({
          id: u(0x423),
          ownerId: SAM,
          workoutId: w120d,
          entryId: u(0x413),
          position: 0,
          weightG: 110_000,
          reps: 5,
        }),
      );

      // 30 days ago: warmup 150kg x 1 (excluded from bests, included in totalVolumeG)
      // + working set 120kg x 6 (e1RM = 144kg -> all-time best e1RM!)
      // + second entry in same workout 100kg x 8
      await tx.upsertWorkout(
        makeWorkout({
          id: w30d,
          ownerId: SAM,
          startedAt: new Date(NOW_MS - 30 * DAY_MS).toISOString(),
        }),
      );
      await tx.upsertEntry(
        makeEntry({
          id: u(0x414),
          ownerId: SAM,
          workoutId: w30d,
          exerciseId: LIB_BENCH,
          position: 0,
        }),
      );
      await tx.upsertEntry(
        makeEntry({
          id: u(0x415),
          ownerId: SAM,
          workoutId: w30d,
          exerciseId: LIB_BENCH,
          position: 1,
        }),
      );
      await tx.upsertSet(
        makeSet({
          id: u(0x424),
          ownerId: SAM,
          workoutId: w30d,
          entryId: u(0x414),
          position: 0,
          type: "warmup",
          weightG: 150_000,
          reps: 1,
        }),
      );
      await tx.upsertSet(
        makeSet({
          id: u(0x425),
          ownerId: SAM,
          workoutId: w30d,
          entryId: u(0x414),
          position: 1,
          weightG: 120_000,
          reps: 6,
        }),
      );
      await tx.upsertSet(
        makeSet({
          id: u(0x426),
          ownerId: SAM,
          workoutId: w30d,
          entryId: u(0x415),
          position: 0,
          weightG: 100_000,
          reps: 8,
        }),
      );

      // Unfinished & friend workouts (excluded)
      await tx.upsertWorkout(
        makeWorkout({
          id: wActive,
          ownerId: SAM,
          startedAt: new Date(NOW_MS - DAY_MS).toISOString(),
          finishedAt: null,
        }),
      );
      await tx.upsertEntry(
        makeEntry({
          id: u(0x416),
          ownerId: SAM,
          workoutId: wActive,
          exerciseId: LIB_BENCH,
          position: 0,
        }),
      );
      await tx.upsertSet(
        makeSet({
          id: u(0x427),
          ownerId: SAM,
          workoutId: wActive,
          entryId: u(0x416),
          position: 0,
          weightG: 300_000,
          reps: 5,
        }),
      );

      await tx.upsertWorkout(
        makeWorkout({
          id: wFriend,
          ownerId: RIA,
          startedAt: new Date(NOW_MS - 2 * DAY_MS).toISOString(),
        }),
      );
      await tx.upsertEntry(
        makeEntry({
          id: u(0x417),
          ownerId: RIA,
          workoutId: wFriend,
          exerciseId: LIB_BENCH,
          position: 0,
        }),
      );
      await tx.upsertSet(
        makeSet({
          id: u(0x428),
          ownerId: RIA,
          workoutId: wFriend,
          entryId: u(0x417),
          position: 0,
          weightG: 250_000,
          reps: 5,
        }),
      );
    });

    const p3m = await readExerciseProgress(driver, {
      ownerId: SAM,
      exerciseId: LIB_BENCH,
      nowMs: NOW_MS,
      range: "3m",
    });
    expect(p3m.points).toEqual([
      {
        workoutId: w30d,
        startedAt: new Date(NOW_MS - 30 * DAY_MS).toISOString(),
        bestWeightG: 120_000,
        bestOneRmG: 144_000,
        totalVolumeG: 150_000 * 1 + 120_000 * 6 + 100_000 * 8,
        bestReps: 8,
        bestDurationS: null,
        bestDistanceM: null,
      },
    ]);
    // All-time summary spans all 4 finished sessions even when range === "3m"
    expect(p3m.summary).toEqual({
      bestWeightG: 140_000,
      bestOneRmG: 144_000,
      bestSetVolumeG: 1_000_000,
      bestDurationS: null,
      bestDistanceM: null,
      totalSessions: 4,
    });

    const p6m = await readExerciseProgress(driver, {
      ownerId: SAM,
      exerciseId: LIB_BENCH,
      nowMs: NOW_MS,
      range: "6m",
    });
    expect(p6m.points.map((p) => p.workoutId)).toEqual([w120d, w30d]);

    const p1y = await readExerciseProgress(driver, {
      ownerId: SAM,
      exerciseId: LIB_BENCH,
      nowMs: NOW_MS,
      range: "1y",
    });
    expect(p1y.points.map((p) => p.workoutId)).toEqual([w250d, w120d, w30d]);

    const pAll = await readExerciseProgress(driver, {
      ownerId: SAM,
      exerciseId: LIB_BENCH,
      nowMs: NOW_MS,
      range: "all",
    });
    expect(pAll.sinceMs).toBeNull();
    expect(pAll.points.map((p) => p.workoutId)).toEqual([
      w400d,
      w250d,
      w120d,
      w30d,
    ]);
  });

  it("tracks duration and distance metrics for non-weighted exercises", async () => {
    const { driver, store } = await openMemory();
    const wRun = u(0x450);

    await store.transaction(async (tx) => {
      await tx.upsertCustomExercise(
        makeCustomExercise({
          id: CUSTOM_PLANK,
          ownerId: SAM,
          name: "Timed Carry",
          kind: "distanceDuration",
        }),
      );
      await tx.upsertWorkout(
        makeWorkout({
          id: wRun,
          ownerId: SAM,
          startedAt: new Date(NOW_MS - 5 * DAY_MS).toISOString(),
        }),
      );
      await tx.upsertEntry(
        makeEntry({
          id: u(0x451),
          ownerId: SAM,
          workoutId: wRun,
          exerciseId: CUSTOM_PLANK,
          position: 0,
        }),
      );
      await tx.upsertSet(
        makeSet({
          id: u(0x452),
          ownerId: SAM,
          workoutId: wRun,
          entryId: u(0x451),
          position: 0,
          weightG: null,
          reps: null,
          durationS: 90,
          distanceM: 400,
        }),
      );
      await tx.upsertSet(
        makeSet({
          id: u(0x453),
          ownerId: SAM,
          workoutId: wRun,
          entryId: u(0x451),
          position: 1,
          weightG: null,
          reps: null,
          durationS: 120,
          distanceM: 350,
        }),
      );
      // Longer and further than the working sets, but a warm-up.
      await tx.upsertSet(
        makeSet({
          id: u(0x454),
          ownerId: SAM,
          workoutId: wRun,
          entryId: u(0x451),
          position: 2,
          type: "warmup",
          weightG: null,
          reps: null,
          durationS: 300,
          distanceM: 900,
        }),
      );
    });

    const progress = await readExerciseProgress(driver, {
      ownerId: SAM,
      exerciseId: CUSTOM_PLANK,
      nowMs: NOW_MS,
      range: "3m",
    });
    expect(progress.points).toEqual([
      {
        workoutId: wRun,
        startedAt: new Date(NOW_MS - 5 * DAY_MS).toISOString(),
        bestWeightG: null,
        bestOneRmG: null,
        totalVolumeG: 0,
        bestReps: null,
        bestDurationS: 120,
        bestDistanceM: 400,
      },
    ]);
    expect(progress.summary).toEqual({
      bestWeightG: null,
      bestOneRmG: null,
      bestSetVolumeG: null,
      bestDurationS: 120,
      bestDistanceM: 400,
      totalSessions: 1,
    });

    // The all-time bests hold when the range has no sessions.
    const later = await readExerciseProgress(driver, {
      ownerId: SAM,
      exerciseId: CUSTOM_PLANK,
      nowMs: NOW_MS + 200 * DAY_MS,
      range: "3m",
    });
    expect(later.points).toEqual([]);
    expect(later.summary).toEqual(progress.summary);
  });

  it("applies serverClockOffsetMs to bounded ranges and handles future-skewed and unparseable startedAt sessions", async () => {
    const { driver, store } = await openMemory();
    const wEdge = u(0x460); // 91 days before NOW_MS, but inside 90d when offset is -2 days
    const wFuture = u(0x461); // 2 days after adjustedNowMs (clock skew)
    const wBadDate = u(0x462); // unparseable startedAt

    await store.transaction(async (tx) => {
      await tx.setMetadata({
        owners: OWNERS,
        serverClockOffsetMs: -2 * DAY_MS,
      });

      for (const [wid, startedAt, weightG] of [
        [wEdge, new Date(NOW_MS - 91 * DAY_MS).toISOString(), 100_000],
        [wFuture, new Date(NOW_MS + 1 * DAY_MS).toISOString(), 110_000],
        [wBadDate, "bad-timestamp", 120_000],
      ] as const) {
        await tx.upsertWorkout(
          makeWorkout({
            id: wid,
            ownerId: SAM,
            startedAt,
            finishedAt: new Date(NOW_MS).toISOString(),
          }),
        );
        const eid = u(Number.parseInt(wid.slice(-4), 16) + 0x1000);
        await tx.upsertEntry(
          makeEntry({
            id: eid,
            ownerId: SAM,
            workoutId: wid,
            exerciseId: LIB_BENCH,
            position: 0,
          }),
        );
        await tx.upsertSet(
          makeSet({
            id: u(Number.parseInt(wid.slice(-4), 16) + 0x2000),
            ownerId: SAM,
            workoutId: wid,
            entryId: eid,
            position: 0,
            weightG,
            reps: 5,
          }),
        );
      }
    });

    const p3m = await readExerciseProgress(driver, {
      ownerId: SAM,
      exerciseId: LIB_BENCH,
      nowMs: NOW_MS,
      range: "3m",
    });
    expect(p3m.serverClockOffsetMs).toBe(-2 * DAY_MS);
    // Only wEdge falls in [NOW_MS - 92d, NOW_MS - 2d]
    expect(p3m.points.map((p) => p.workoutId)).toEqual([wEdge]);
    // All-time summary spans all 3 finished sessions
    expect(p3m.summary).toEqual({
      bestWeightG: 120_000,
      bestOneRmG: 140_000,
      bestSetVolumeG: 600_000,
      bestDurationS: null,
      bestDistanceM: null,
      totalSessions: 3,
    });

    // "all" includes future and unparseable sessions (unparseable sorted last)
    const pAll = await readExerciseProgress(driver, {
      ownerId: SAM,
      exerciseId: LIB_BENCH,
      nowMs: NOW_MS,
      range: "all",
    });
    expect(pAll.points.map((p) => p.workoutId)).toEqual([
      wEdge,
      wFuture,
      wBadDate,
    ]);
  });
});

describe("vsLastTime with no workout like it", () => {
  it.each([
    ["a routine's first run, also with an old title", "Push", ROUTINE_LEGS],
    ["another title", "Legs", null],
    ["the default title", "Workout", null],
    ["an empty title", " ", null],
  ])("has no comparison for %s", async (_, title, routineId) => {
    const { driver, store } = await openMemory();
    await store.transaction(async (tx) => {
      for (const [i, old] of ["Push", "Workout", ""].entries())
        await tx.upsertWorkout(
          makeWorkout({
            id: u(0x390 + i),
            ownerId: SAM,
            title: old,
            startedAt: `2026-12-1${i}T10:00:00.000Z`,
            finishedAt: `2026-12-1${i}T11:00:00.000Z`,
            routineId: old === "Push" ? ROUTINE_PUSH : null,
          }),
        );
      await tx.upsertWorkout(
        makeWorkout({
          id: u(0x399),
          ownerId: SAM,
          title,
          startedAt: "2026-12-15T10:00:00.000Z",
          finishedAt: "2026-12-15T11:00:00.000Z",
          routineId,
        }),
      );
    });
    const detail = await readSelfWorkoutDetail(driver, {
      ownerId: SAM,
      workoutId: u(0x399),
    });
    expect(detail).not.toBeNull();
    expect(detail?.vsLastTime).toBeNull();
  });
});

describe("EXPLAIN QUERY PLAN for self-history queries", () => {
  it("executes every query with zero SCAN on data tables and uses required indexes", async () => {
    const { db, driver, store } = await openMemory();
    const w1 = u(0x501);
    const w2 = u(0x502);
    const wActive = u(0x503);

    await store.transaction(async (tx) => {
      await tx.setMetadata({ owners: OWNERS });
      await tx.upsertCustomExercise(
        makeCustomExercise({
          id: CUSTOM_ZERCHER,
          ownerId: SAM,
          name: "Zercher Squat",
        }),
      );

      for (const [wid, daysAgo, routineId] of [
        [w1, 10, ROUTINE_PUSH],
        [w2, 2, ROUTINE_PUSH],
      ] as const) {
        const start = new Date(NOW_MS - daysAgo * DAY_MS).toISOString();
        await tx.upsertWorkout(
          makeWorkout({
            id: wid,
            ownerId: SAM,
            title: "Push",
            startedAt: start,
            routineId,
          }),
        );
        const eid = u(Number.parseInt(wid.slice(-4), 16) + 0x5000);
        await tx.upsertEntry(
          makeEntry({
            id: eid,
            ownerId: SAM,
            workoutId: wid,
            exerciseId: CUSTOM_ZERCHER,
            position: 0,
          }),
        );
        const sid = u(Number.parseInt(wid.slice(-4), 16) + 0x6000);
        await tx.upsertSet(
          makeSet({
            id: sid,
            ownerId: SAM,
            workoutId: wid,
            entryId: eid,
            position: 0,
            prKinds: ["weight"],
          }),
        );
        await tx.upsertReaction(
          makeReaction({
            id: u(Number.parseInt(wid.slice(-4), 16) + 0x7000),
            ownerId: RIA,
            targetOwnerId: SAM,
            workoutId: wid,
            setId: sid,
          }),
        );
      }

      await tx.upsertWorkout(
        makeWorkout({
          id: wActive,
          ownerId: SAM,
          title: "Push",
          startedAt: new Date(NOW_MS - 1_800_000).toISOString(),
          finishedAt: null,
          routineId: null,
        }),
      );
      await tx.upsertEntry(
        makeEntry({
          id: u(0x510),
          ownerId: SAM,
          workoutId: wActive,
          exerciseId: LIB_BENCH,
          position: 0,
        }),
      );
      await tx.upsertSet(
        makeSet({
          id: u(0x511),
          ownerId: SAM,
          workoutId: wActive,
          entryId: u(0x510),
          position: 0,
          completedAt: null,
        }),
      );
    });

    const statements: string[] = [];
    const recording: SqlDatabase = {
      ...driver,
      get: (sql, params) => {
        statements.push(sql);
        return driver.get(sql, params);
      },
      all: (sql, params) => {
        statements.push(sql);
        return driver.all(sql, params);
      },
    };

    const home = await readSelfHome(recording, {
      ownerId: SAM,
      nowMs: NOW_MS,
      recentWorkoutsLimit: 5,
    });
    expect(home.recentWorkouts.length).toBeGreaterThan(0);

    const page1 = await readSelfWorkouts(recording, {
      ownerId: SAM,
      limit: 1,
    });
    expect(page1.nextCursor).not.toBeNull();
    await readSelfWorkouts(recording, {
      ownerId: SAM,
      limit: 1,
      cursor: page1.nextCursor,
    });

    const detailRoutine = await readSelfWorkoutDetail(recording, {
      ownerId: SAM,
      workoutId: w2,
    });
    expect(detailRoutine?.vsLastTime?.previousWorkoutId).toBe(w1);

    const detailActive = await readSelfWorkoutDetail(recording, {
      ownerId: SAM,
      workoutId: wActive,
    });
    expect(detailActive?.vsLastTime?.previousWorkoutId).toBe(w2);

    const progress = await readExerciseProgress(recording, {
      ownerId: SAM,
      exerciseId: CUSTOM_ZERCHER,
      nowMs: NOW_MS,
      range: "3m",
    });
    expect(progress.points).toHaveLength(2);

    expect(statements.length).toBeGreaterThan(8);
    let sawExerciseIndex = false;
    for (const sql of new Set(statements)) {
      const placeholders = (sql.match(/\?/g) ?? []).map(() => "x");
      const plan = db
        .prepare(`EXPLAIN QUERY PLAN ${sql}`)
        .all(...placeholders) as { detail: string }[];
      for (const { detail } of plan) {
        const isForbiddenScan =
          /^SCAN\s+/.test(detail) &&
          !/^SCAN\s+(?:owners|people|sync_meta)\b/.test(detail);
        expect(isForbiddenScan, `${detail}\n  in ${sql}`).toBe(false);
        if (detail.includes("exercise_entries_owner_exercise")) {
          sawExerciseIndex = true;
        }
        if (sql.includes("exercise_entries_owner_exercise")) {
          expect(detail, sql).not.toContain("TEMP B-TREE");
        }
        if (
          sql.includes("FROM exercise_entries WHERE workout_id = ?") ||
          sql.includes("FROM sets WHERE workout_id = ?")
        ) {
          expect(detail, sql).not.toContain("TEMP B-TREE FOR ORDER BY");
        }
        if (sql.includes("reactions_target_active")) {
          expect(detail, sql).not.toContain("TEMP B-TREE FOR ORDER BY");
        }
        if (
          sql.includes("workouts_owner_finished") &&
          sql.includes("ORDER BY started_at_ms DESC")
        ) {
          expect(detail, sql).not.toContain("TEMP B-TREE FOR ORDER BY");
        }
      }
    }
    expect(sawExerciseIndex).toBe(true);
  });

  it("skips scanning finished sets when includeTotals is false", async () => {
    const { db, driver, store } = await openMemory();
    const w1 = u(0x601);
    const e1 = u(0x602);
    const startedAt = new Date(NOW_MS - 2 * DAY_MS).toISOString();
    const finishedAt = new Date(NOW_MS - 2 * DAY_MS + 3_600_000).toISOString();
    await store.transaction(async (tx) => {
      await tx.upsertWorkout(
        makeWorkout({
          id: w1,
          ownerId: SAM,
          title: "Push",
          startedAt,
          finishedAt,
        }),
      );
      await tx.upsertEntry(
        makeEntry({
          id: e1,
          ownerId: SAM,
          workoutId: w1,
          exerciseId: LIB_BENCH,
          position: 0,
        }),
      );
      await tx.upsertSet(
        makeSet({
          id: u(0x603),
          ownerId: SAM,
          workoutId: w1,
          entryId: e1,
          position: 0,
          weightG: 100_000,
          reps: 5,
          completedAt: startedAt,
        }),
      );
    });

    const full = await readSelfHome(driver, {
      ownerId: SAM,
      nowMs: NOW_MS,
      calendarDays: 7,
      recentWorkoutsLimit: 5,
    });
    expect(full.stats.totalVolumeG).toBe(500_000);
    expect(full.stats.totalCompletedSets).toBe(1);

    const statements: string[] = [];
    const recording: SqlDatabase = {
      ...driver,
      get: (sql, params) => {
        statements.push(sql);
        return driver.get(sql, params);
      },
      all: (sql, params) => {
        statements.push(sql);
        return driver.all(sql, params);
      },
    };
    const fast = await readSelfHome(recording, {
      ownerId: SAM,
      nowMs: NOW_MS,
      calendarDays: 7,
      recentWorkoutsLimit: 5,
      includeTotals: false,
    });

    expect(fast).toEqual({
      ...full,
      stats: {
        totalWorkouts: full.stats.totalWorkouts,
        workoutsLast30Days: full.stats.workoutsLast30Days,
      },
    });
    expect("totalVolumeG" in fast.stats).toBe(false);
    expect("totalCompletedSets" in fast.stats).toBe(false);
    expect(statements.some((sql) => sql.includes("completed_sets"))).toBe(
      false,
    );
    db.close();
  });
});
