import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import {
  computeWeeklyStreak,
  createNodeSqliteDriver,
  EVEN_SET,
  LIBRARY_EXERCISES,
  migrateSqliteSchema,
  type PullOwner,
  readFriendProfile,
  readFriendWorkouts,
  readIncomingReactions,
  readRecentFriendActivity,
  SQLITE_MIGRATIONS,
  SQLITE_SCHEMA_VERSION,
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
const ZED = u(0x4);

function libraryId(name: string): Uuid {
  const found = LIBRARY_EXERCISES.find((e) => e.name === name);
  if (!found) throw new Error(`no exercise ${name}`);
  return found.id;
}

// Seeded library exercises from packages/core/library/exercises.json
const LIB_BENCH = "fd716110-6a09-5a37-9f80-4fe1cfcb8e15"; // Barbell Bench Press - Medium Grip (chest)
const LIB_SQUAT = "d2bf3b97-9c80-50e3-be1f-85fc78b65e3c"; // Barbell Squat (quadriceps)
const LIB_DEADLIFT = "39f6fc48-8378-56b2-a730-3d9f09353008"; // Barbell Deadlift (glutes, hamstrings, quadriceps)
const LIB_PLANK = libraryId("Plank");
const CUSTOM_ZERCHER = u(0x20);
const CUSTOM_SEAL_ROW = u(0x21);
const UNKNOWN_EXERCISE = u(0x99);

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
  { userId: ZED, self: false, displayName: "Zed", friendsSince: null },
];

const DAY_MS = 24 * 60 * 60 * 1000;
const NOW_MS = Date.parse("2026-12-21T09:00:00.000Z"); // Monday

const localMs = (year: number, month: number, day: number, hour = 12): number =>
  new Date(year, month - 1, day, hour, 0, 0, 0).getTime();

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
    updatedAt: new Date(NOW_MS - DAY_MS).toISOString(),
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
    Pick<StoredReaction, "id" | "ownerId" | "workoutId" | "setId">,
): StoredReaction {
  return {
    emoji: "👏",
    targetOwnerId: SAM,
    updatedAt: new Date(NOW_MS - 1_800_000).toISOString(),
    removed: false,
    syncError: false,
    ...overrides,
  };
}

describe("migration v4 (reactions_target_active)", () => {
  it("migrates an existing v3 database to v4 and creates reactions_target_active", async () => {
    const raw = new DatabaseSync(":memory:");
    const driver = createNodeSqliteDriver(raw);
    const v3 = await migrateSqliteSchema(driver, SQLITE_MIGRATIONS.slice(0, 3));
    expect(v3).toEqual({ fromVersion: 0, toVersion: 3 });

    const upgraded = await migrateSqliteSchema(driver);
    expect(upgraded).toEqual({
      fromVersion: 3,
      toVersion: SQLITE_SCHEMA_VERSION,
    });
    const idx = raw
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'reactions_target_active'",
      )
      .get() as { name: string } | undefined;
    expect(idx?.name).toBe("reactions_target_active");
    raw.close();
  });
});

describe("computeWeeklyStreak", () => {
  it("returns zeroes when there are no workouts", () => {
    expect(computeWeeklyStreak([], localMs(2026, 12, 21, 9))).toEqual({
      currentStreakWeeks: 0,
      longestStreakWeeks: 0,
    });
  });

  it("keeps streak active on Monday morning when the previous week had a workout", () => {
    // 2026-12-21 is Monday morning; trained in the previous 3 consecutive weeks.
    const mondayMorning = localMs(2026, 12, 21, 7);
    const workouts = [
      localMs(2026, 12, 2, 18), // Wed W-3
      localMs(2026, 12, 10, 18), // Thu W-2
      localMs(2026, 12, 14, 18), // Mon W-1
      localMs(2026, 12, 19, 10), // Sat W-1 (same week, shouldn't double count)
    ];
    expect(computeWeeklyStreak(workouts, mondayMorning)).toEqual({
      currentStreakWeeks: 3,
      longestStreakWeeks: 3,
    });
  });

  it("includes the current week once trained and breaks current streak after a missed full week", () => {
    const now = localMs(2026, 12, 23, 18); // Wed Dec 23
    // 4-week historical streak in Oct/Nov, gap, then 2-week active streak ending today.
    const workouts = [
      localMs(2026, 10, 12), // W1
      localMs(2026, 10, 20), // W2
      localMs(2026, 10, 28), // W3
      localMs(2026, 11, 5), // W4
      // gap
      localMs(2026, 12, 15), // last week
      localMs(2026, 12, 22), // this week
    ];
    expect(computeWeeklyStreak(workouts, now)).toEqual({
      currentStreakWeeks: 2,
      longestStreakWeeks: 4,
    });

    // If last workout was 2 weeks ago (neither this week nor last week), current is 0.
    const broken = [localMs(2026, 12, 1), localMs(2026, 12, 8)];
    expect(computeWeeklyStreak(broken, now)).toEqual({
      currentStreakWeeks: 0,
      longestStreakWeeks: 2,
    });
  });

  it("handles year boundaries (Dec 31 -> Jan 1 in same week) and DST transitions", () => {
    // 2026-12-31 is Thursday, 2027-01-01 is Friday (same Mon-Sun week).
    // 2027-01-04 is Monday (next week).
    const now = localMs(2027, 1, 5, 10);
    expect(
      computeWeeklyStreak(
        [
          localMs(2026, 12, 22), // prev week
          localMs(2026, 12, 31), // Thu Dec 31
          localMs(2027, 1, 1), // Fri Jan 1 (same week as Dec 31!)
          localMs(2027, 1, 4), // Mon Jan 4 (next week)
        ],
        now,
      ),
    ).toEqual({
      currentStreakWeeks: 3,
      longestStreakWeeks: 3,
    });

    // Span March DST change (US/EU) cleanly across 4 consecutive weeks.
    const dstNow = localMs(2026, 3, 30, 12);
    expect(
      computeWeeklyStreak(
        [
          localMs(2026, 3, 2, 12),
          localMs(2026, 3, 9, 12),
          localMs(2026, 3, 16, 12),
          localMs(2026, 3, 23, 12),
        ],
        dstNow,
      ),
    ).toEqual({
      currentStreakWeeks: 4,
      longestStreakWeeks: 4,
    });
  });

  it("ignores non-finite timestamps and handles future-dated workouts safely", () => {
    const now = localMs(2026, 12, 21, 12);
    expect(
      computeWeeklyStreak(
        [Number.NaN, Number.POSITIVE_INFINITY, localMs(2026, 12, 15, 12)],
        now,
      ),
    ).toEqual({
      currentStreakWeeks: 1,
      longestStreakWeeks: 1,
    });
    // Workout skewed 2 weeks into the future shouldn't break current streak calculation.
    expect(
      computeWeeklyStreak(
        [
          localMs(2026, 12, 15, 12), // W-1
          localMs(2027, 1, 5, 12), // W+2 (clock skew)
        ],
        now,
      ),
    ).toEqual({
      currentStreakWeeks: 1,
      longestStreakWeeks: 1,
    });
  });
});

describe("readFriendWorkouts (keyset pagination)", () => {
  it("paginates finished workouts newest-first with exact timestamp tie-breaking by id", async () => {
    const { store } = await openMemory();
    const tieTime = "2026-12-18T10:00:00.000Z";
    const wNewest = u(0x105);
    const wTieHigh = u(0x104);
    const wTieLow = u(0x103);
    const wOldest = u(0x102);
    const wInProgress = u(0x106);

    await store.transaction(async (tx) => {
      await tx.setMetadata({ owners: OWNERS });
      await tx.upsertCustomExercise(
        makeCustomExercise({
          id: CUSTOM_ZERCHER,
          ownerId: RIA,
          name: "Zercher Squat",
          primaryMuscles: ["quadriceps"],
        }),
      );

      for (const [wid, startedAt, title] of [
        [wNewest, "2026-12-20T10:00:00.000Z", "Newest"],
        [wTieHigh, tieTime, "Tie High"],
        [wTieLow, tieTime, "Tie Low"],
        [wOldest, "2026-12-10T10:00:00.000Z", "Oldest"],
      ] as const) {
        await tx.upsertWorkout(
          makeWorkout({ id: wid, ownerId: RIA, startedAt, title }),
        );
        const eid = u(Number.parseInt(wid.slice(-4), 16) + 0x1000);
        await tx.upsertEntry(
          makeEntry({
            id: eid,
            ownerId: RIA,
            workoutId: wid,
            exerciseId: wid === wOldest ? CUSTOM_ZERCHER : LIB_BENCH,
            position: 0,
          }),
        );
        await tx.upsertSet(
          makeSet({
            id: u(Number.parseInt(wid.slice(-4), 16) + 0x2000),
            ownerId: RIA,
            workoutId: wid,
            entryId: eid,
            position: 0,
            weightG: 100_000,
            reps: 5,
            prKinds: wid === wNewest ? ["weight"] : [],
          }),
        );
      }

      // In-progress workout must be excluded.
      await tx.upsertWorkout(
        makeWorkout({
          id: wInProgress,
          ownerId: RIA,
          startedAt: "2026-12-21T08:00:00.000Z",
          finishedAt: null,
        }),
      );
    });

    // Page 1 (limit 2): wNewest, wTieHigh
    const page1 = await store.getFriendWorkouts({ friendId: RIA, limit: 2 });
    expect(page1.workouts.map((w) => w.workout.id)).toEqual([
      wNewest,
      wTieHigh,
    ]);
    expect(page1.workouts[0]?.totalVolumeG).toBe(500_000);
    expect(page1.workouts[0]?.primaryMuscles).toEqual(["chest"]);
    expect(page1.nextCursor).toEqual({
      startedAtMs: Date.parse(tieTime),
      id: wTieHigh,
    });
    expect(page1.customExerciseNames).toEqual({});

    // Page 2 (limit 2): wTieLow, wOldest
    const page2 = await store.getFriendWorkouts({
      friendId: RIA,
      limit: 2,
      cursor: page1.nextCursor,
    });
    expect(page2.workouts.map((w) => w.workout.id)).toEqual([wTieLow, wOldest]);
    expect(page2.workouts[1]?.primaryMuscles).toEqual(["quadriceps"]);
    expect(page2.customExerciseNames).toEqual({
      [CUSTOM_ZERCHER]: "Zercher Squat",
    });
    expect(page2.nextCursor).toBeNull();

    // Zero limit returns empty cleanly.
    expect(await store.getFriendWorkouts({ friendId: RIA, limit: 0 })).toEqual({
      workouts: [],
      nextCursor: null,
      customExerciseNames: {},
    });

    // Invalid cursor fails loudly.
    await expect(
      store.getFriendWorkouts({
        friendId: RIA,
        cursor: { startedAtMs: Number.NaN, id: wNewest },
      }),
    ).rejects.toThrow("startedAtMs");

    // Non-friend (self or unknown) returns empty page, matching readFriendProfile.
    await store.transaction(async (tx) => {
      await tx.upsertWorkout(
        makeWorkout({
          id: u(0x199),
          ownerId: SAM,
          startedAt: "2026-12-20T12:00:00.000Z",
        }),
      );
    });
    expect(await store.getFriendWorkouts({ friendId: SAM })).toEqual({
      workouts: [],
      nextCursor: null,
      customExerciseNames: {},
    });
    expect(await store.getFriendWorkouts({ friendId: u(0x999) })).toEqual({
      workouts: [],
      nextCursor: null,
      customExerciseNames: {},
    });
  });
});

describe("readFriendProfile", () => {
  it("returns null for unknown users and for self", async () => {
    const { store } = await openMemory();
    await store.transaction(async (tx) => {
      await tx.setMetadata({ owners: OWNERS });
    });

    expect(
      await store.getFriendProfile({ friendId: u(0x999), nowMs: NOW_MS }),
    ).toBeNull();
    expect(
      await store.getFriendProfile({ friendId: SAM, nowMs: NOW_MS }),
    ).toBeNull();
  });

  it("aggregates live status, streaks, trained days, stats, top PRs, and paginated history", async () => {
    const { store } = await openMemory();
    // Monday Dec 21, 2026 12:00 local time.
    const nowLocal = localMs(2026, 12, 21, 12);

    const wOld = u(0x201); // 100 days ago (outside 90-day calendar & 30-day window)
    const wPrev2 = u(0x202); // Dec 9 (W-2)
    const wPrev1 = u(0x203); // Dec 16 (W-1)
    const wAbandoned = u(0x204); // Abandoned unfinished workout 5 days ago
    const wLive = u(0x205); // Live right now with a PR set

    await store.transaction(async (tx) => {
      await tx.setMetadata({ owners: OWNERS });
      await tx.upsertCustomExercise(
        makeCustomExercise({
          id: CUSTOM_ZERCHER,
          ownerId: RIA,
          name: "Zercher Squat",
          primaryMuscles: ["quadriceps"],
        }),
      );

      // 1. Old finished workout (~100 days ago) with heavy Squat PR + warmup that must be ignored for PR.
      const oldMs = localMs(2026, 9, 10, 14);
      await tx.upsertWorkout(
        makeWorkout({
          id: wOld,
          ownerId: RIA,
          title: "Old Legs",
          startedAt: new Date(oldMs).toISOString(),
          finishedAt: new Date(oldMs + 3_600_000).toISOString(),
        }),
      );
      await tx.upsertEntry(
        makeEntry({
          id: u(0x211),
          ownerId: RIA,
          workoutId: wOld,
          exerciseId: LIB_SQUAT,
          position: 0,
        }),
      );
      await tx.upsertSet(
        makeSet({
          id: u(0x221),
          ownerId: RIA,
          workoutId: wOld,
          entryId: u(0x211),
          position: 0,
          type: "warmup",
          weightG: 300_000, // absurd warmup weight -> must NOT win topExercisePrs!
          reps: 5,
          completedAt: new Date(oldMs + 600_000).toISOString(),
        }),
      );
      await tx.upsertSet(
        makeSet({
          id: u(0x222),
          ownerId: RIA,
          workoutId: wOld,
          entryId: u(0x211),
          position: 1,
          type: "normal",
          weightG: 140_000,
          reps: 3, // e1RM = 140_000 * 1.1 = 154_000
          completedAt: new Date(oldMs + 1_200_000).toISOString(),
        }),
      );

      // 2. W-2 workout (Dec 9) with Bench Press.
      const w2Ms = localMs(2026, 12, 9, 17);
      await tx.upsertWorkout(
        makeWorkout({
          id: wPrev2,
          ownerId: RIA,
          title: "Push",
          startedAt: new Date(w2Ms).toISOString(),
          finishedAt: new Date(w2Ms + 3_600_000).toISOString(),
        }),
      );
      await tx.upsertEntry(
        makeEntry({
          id: u(0x212),
          ownerId: RIA,
          workoutId: wPrev2,
          exerciseId: LIB_BENCH,
          position: 0,
        }),
      );
      await tx.upsertSet(
        makeSet({
          id: u(0x223),
          ownerId: RIA,
          workoutId: wPrev2,
          entryId: u(0x212),
          position: 0,
          weightG: 100_000,
          reps: 5, // e1RM = 116_667
          completedAt: new Date(w2Ms + 900_000).toISOString(),
        }),
      );

      // 3. W-1 workout (Dec 16) with custom Zercher Squat.
      const w1Ms = localMs(2026, 12, 16, 17);
      await tx.upsertWorkout(
        makeWorkout({
          id: wPrev1,
          ownerId: RIA,
          title: "Custom Legs",
          startedAt: new Date(w1Ms).toISOString(),
          finishedAt: new Date(w1Ms + 3_600_000).toISOString(),
        }),
      );
      await tx.upsertEntry(
        makeEntry({
          id: u(0x213),
          ownerId: RIA,
          workoutId: wPrev1,
          exerciseId: CUSTOM_ZERCHER,
          position: 0,
        }),
      );
      await tx.upsertSet(
        makeSet({
          id: u(0x224),
          ownerId: RIA,
          workoutId: wPrev1,
          entryId: u(0x213),
          position: 0,
          weightG: 110_000,
          reps: 5, // e1RM = 128_333
          completedAt: new Date(w1Ms + 900_000).toISOString(),
        }),
      );

      // 4. Abandoned workout (unfinished, 5 days old) -> excluded from stats, streaks, calendar, PRs.
      const abMs = localMs(2026, 12, 17, 17);
      await tx.upsertWorkout(
        makeWorkout({
          id: wAbandoned,
          ownerId: RIA,
          title: "Abandoned",
          startedAt: new Date(abMs).toISOString(),
          finishedAt: null,
          updatedAt: new Date(abMs + 600_000).toISOString(),
        }),
      );
      await tx.upsertEntry(
        makeEntry({
          id: u(0x214),
          ownerId: RIA,
          workoutId: wAbandoned,
          exerciseId: LIB_DEADLIFT,
          position: 0,
        }),
      );
      await tx.upsertSet(
        makeSet({
          id: u(0x225),
          ownerId: RIA,
          workoutId: wAbandoned,
          entryId: u(0x214),
          position: 0,
          weightG: 250_000,
          reps: 1,
          completedAt: new Date(abMs + 300_000).toISOString(),
        }),
      );

      // 5. Live workout right now with a PR set.
      await tx.upsertWorkout(
        makeWorkout({
          id: wLive,
          ownerId: RIA,
          title: "Monday Live",
          startedAt: new Date(nowLocal - 30 * 60_000).toISOString(),
          finishedAt: null,
          updatedAt: new Date(nowLocal - 5 * 60_000).toISOString(),
        }),
      );
      await tx.upsertEntry(
        makeEntry({
          id: u(0x215),
          ownerId: RIA,
          workoutId: wLive,
          exerciseId: LIB_BENCH,
          position: 0,
        }),
      );
      await tx.upsertSet(
        makeSet({
          id: u(0x226),
          ownerId: RIA,
          workoutId: wLive,
          entryId: u(0x215),
          position: 0,
          weightG: 105_000,
          reps: 5,
          completedAt: new Date(nowLocal - 5 * 60_000).toISOString(),
          prKinds: ["weight"],
        }),
      );
    });

    const profile = await store.getFriendProfile({
      friendId: RIA,
      nowMs: nowLocal,
      limit: 2,
      calendarDays: 90,
    });

    expect(profile).not.toBeNull();
    expect(profile?.owner).toEqual(OWNERS[1]);
    expect(profile?.activity.kind).toBe("training_now");
    expect(profile?.liveWorkoutTitle).toBe("Monday Live");
    expect(profile?.livePrSets).toHaveLength(1);
    expect(profile?.livePrSets[0]?.set.id).toBe(u(0x226));

    // Active 2-week streak carried into Monday morning from W-2 & W-1.
    expect(profile?.streak).toEqual({
      currentStreakWeeks: 2,
      longestStreakWeeks: 2,
    });

    // Finished workouts inside the last 90 local days PLUS today's live workout
    // (matching readFriendsOverview week strip); NOT Sep 10, NOT abandoned Dec 17.
    expect(profile?.trainedDays).toEqual([
      "2026-12-09",
      "2026-12-16",
      "2026-12-21",
    ]);
    expect(profile?.calendarDays).toBe(90);

    // Aggregate stats across the 3 finished workouts (4 completed sets: 300k*5 + 140k*3 + 100k*5 + 110k*5 = 2_970_000).
    expect(profile?.stats).toEqual({
      totalWorkouts: 3,
      workoutsLast30Days: 2,
      totalCompletedSets: 4,
      totalVolumeG: 300_000 * 5 + 140_000 * 3 + 100_000 * 5 + 110_000 * 5,
    });

    // Top PRs ordered by e1RM DESC: Squat (154k), Zercher Squat (128.3k), Bench (116.7k).
    // Warmup set & abandoned deadlift are excluded.
    expect(profile?.topExercisePrs).toEqual([
      {
        exerciseId: LIB_SQUAT,
        exerciseName: "Barbell Squat",
        weightG: 140_000,
        reps: 3,
        estimated1RmG: 154_000,
        workoutId: wOld,
        setId: u(0x222),
        achievedAt: expect.any(String),
      },
      {
        exerciseId: CUSTOM_ZERCHER,
        exerciseName: "Zercher Squat",
        weightG: 110_000,
        reps: 5,
        estimated1RmG: 128_333,
        workoutId: wPrev1,
        setId: u(0x224),
        achievedAt: expect.any(String),
      },
      {
        exerciseId: LIB_BENCH,
        exerciseName: "Barbell Bench Press - Medium Grip",
        weightG: 100_000,
        reps: 5,
        estimated1RmG: 116_667,
        workoutId: wPrev2,
        setId: u(0x223),
        achievedAt: expect.any(String),
      },
    ]);

    // First page has 2 workouts + nextCursor pointing to wPrev2; customExerciseNames includes Zercher.
    expect(profile?.workouts.map((w) => w.workout.id)).toEqual([
      wPrev1,
      wPrev2,
    ]);
    expect(profile?.nextCursor).not.toBeNull();
    expect(profile?.customExerciseNames[CUSTOM_ZERCHER]).toBe("Zercher Squat");
    expect(profile?.ownerNames[SAM]).toBe("Sam");

    // Next page via readFriendWorkouts picks up wOld.
    const nextPage = await store.getFriendWorkouts({
      friendId: RIA,
      limit: 2,
      cursor: profile?.nextCursor,
    });
    expect(nextPage.workouts.map((w) => w.workout.id)).toEqual([wOld]);
    expect(nextPage.nextCursor).toBeNull();
  });

  it("lists the longest set of each timed exercise, apart from the lifts", async () => {
    const { store } = await openMemory();
    const wPublic = u(0x700);
    const wPrivate = u(0x701);
    const wOpen = u(0x702);
    const customHold = u(0x710);
    const run = LIBRARY_EXERCISES.find((e) => e.kind === "distanceDuration");
    if (!run) throw new Error("fixture");
    let next = 0x720;
    const achievedAt = (min: number) =>
      new Date(NOW_MS - 90 * 60_000 + min * 60_000).toISOString();

    await store.transaction(async (tx) => {
      await tx.setMetadata({ owners: OWNERS });
      await tx.upsertCustomExercise(
        makeCustomExercise({
          id: customHold,
          ownerId: RIA,
          name: "Towel Hang",
          kind: "duration",
        }),
      );
      const log = async (
        workoutId: Uuid,
        exerciseId: Uuid,
        position: number,
        sets: Partial<StoredWorkoutSet>[],
        ownerId = RIA,
      ) => {
        const entryId = u(next++);
        await tx.upsertEntry(
          makeEntry({ id: entryId, ownerId, workoutId, exerciseId, position }),
        );
        for (const [i, values] of sets.entries())
          await tx.upsertSet(
            makeSet({
              id: u(next++),
              ownerId,
              workoutId,
              entryId,
              position: i,
              weightG: null,
              reps: null,
              completedAt: achievedAt(i),
              ...values,
            }),
          );
      };
      await tx.upsertWorkout(makeWorkout({ id: wPublic, ownerId: RIA }));
      await log(wPublic, LIB_PLANK, 0, [
        { durationS: 60 },
        { durationS: 95, id: u(0x7f0) },
        { durationS: 95 }, // a tie, but later
        { durationS: 300, type: "warmup" },
        { durationS: 200, completedAt: null },
        { durationS: 0 },
      ]);
      await log(wPublic, customHold, 1, [{ durationS: 120, id: u(0x7f1) }]);
      // A run's time and a lift's aren't best times.
      await log(wPublic, run.id, 2, [{ durationS: 1500, distanceM: 5000 }]);
      await log(wPublic, LIB_BENCH, 3, [{ weightG: 100_000, reps: 5 }]);
      // The server never sends these. If one is here anyway, it stays out.
      await tx.upsertWorkout(
        makeWorkout({ id: wPrivate, ownerId: RIA, private: true }),
      );
      await log(wPrivate, LIB_PLANK, 0, [{ durationS: 600 }]);
      await log(wPrivate, LIB_SQUAT, 1, [{ weightG: 200_000, reps: 5 }]);
      await tx.upsertWorkout(
        makeWorkout({ id: wOpen, ownerId: RIA, finishedAt: null }),
      );
      await log(wOpen, LIB_PLANK, 0, [{ durationS: 500 }]);
      const wOther = u(0x703);
      await tx.upsertWorkout(makeWorkout({ id: wOther, ownerId: KAI }));
      await log(wOther, LIB_PLANK, 0, [{ durationS: 900 }], KAI);
    });

    const read = (topPrLimit?: number) =>
      store.getFriendProfile({ friendId: RIA, nowMs: NOW_MS, topPrLimit });
    const profile = await read();
    expect(profile?.topExerciseTimes).toEqual([
      {
        exerciseId: customHold,
        exerciseName: "Towel Hang",
        durationS: 120,
        workoutId: wPublic,
        setId: u(0x7f1),
        achievedAt: achievedAt(0),
      },
      {
        exerciseId: LIB_PLANK,
        exerciseName: "Plank",
        durationS: 95,
        workoutId: wPublic,
        setId: u(0x7f0),
        achievedAt: achievedAt(1),
      },
    ]);
    expect(profile?.topExercisePrs.map((pr) => pr.exerciseId)).toEqual([
      LIB_BENCH,
    ]);
    expect((await read(1))?.topExerciseTimes).toHaveLength(1);
    expect((await read(0))?.topExerciseTimes).toEqual([]);
  });

  it("handles a friend with zero workouts cleanly", async () => {
    const { store } = await openMemory();
    await store.transaction(async (tx) => {
      await tx.setMetadata({ owners: OWNERS });
    });

    const profile = await store.getFriendProfile({
      friendId: ZED,
      nowMs: NOW_MS,
    });
    expect(profile).not.toBeNull();
    expect(profile?.activity).toEqual({ kind: "none" });
    expect(profile?.liveWorkoutTitle).toBeNull();
    expect(profile?.livePrSets).toEqual([]);
    expect(profile?.streak).toEqual({
      currentStreakWeeks: 0,
      longestStreakWeeks: 0,
    });
    expect(profile?.trainedDays).toEqual([]);
    expect(profile?.stats).toEqual({
      totalWorkouts: 0,
      workoutsLast30Days: 0,
      totalVolumeG: 0,
      totalCompletedSets: 0,
    });
    expect(profile?.topExercisePrs).toEqual([]);
    expect(profile?.workouts).toEqual([]);
    expect(profile?.nextCursor).toBeNull();
  });

  it("matches readFriendsOverview on equal-timestamp precision ties, unparseable startedAt, cursor pagination, clock offset, and deterministic PR tie-breaks", async () => {
    const { store } = await openMemory();
    const { readFriendsOverview } = await import("./friends.ts");

    // Two finished workouts at the exact same instant with differing fraction digits:
    // selectFriendActivity breaks equal Date.parse by raw string DESC, so "Z" > ".000Z".
    const wMillisHighId = u(0x280);
    const wNoMillisLowId = u(0x270);
    const wEarlier = u(0x260);
    const wUnparseable = u(0x265);
    const wFuture = u(0x266);

    await store.transaction(async (tx) => {
      // Server clock runs +2 hours ahead of device clock.
      await tx.setMetadata({
        owners: OWNERS,
        serverClockOffsetMs: 2 * 3_600_000,
      });

      await tx.upsertWorkout(
        makeWorkout({
          id: wMillisHighId,
          ownerId: RIA,
          title: "Millis High ID",
          startedAt: "2026-12-20T10:00:00.000Z",
          finishedAt: "2026-12-20T11:00:00.000Z",
        }),
      );
      await tx.upsertWorkout(
        makeWorkout({
          id: wNoMillisLowId,
          ownerId: RIA,
          title: "No Millis Low ID",
          startedAt: "2026-12-20T10:00:00Z",
          finishedAt: "2026-12-20T11:00:00Z",
        }),
      );
      await tx.upsertWorkout(
        makeWorkout({
          id: wEarlier,
          ownerId: RIA,
          title: "Earlier PR",
          startedAt: "2026-12-10T10:00:00.000Z",
          finishedAt: "2026-12-10T11:00:00.000Z",
        }),
      );
      // Unparseable startedAt: counted in totalWorkouts, skipped in keyset workouts.
      await tx.upsertWorkout(
        makeWorkout({
          id: wUnparseable,
          ownerId: RIA,
          title: "Odd Date",
          startedAt: "not-a-date",
          finishedAt: "2026-12-12T11:00:00.000Z",
        }),
      );
      // Future-dated workout (beyond adjustedNowMs): excluded from workoutsLast30Days.
      await tx.upsertWorkout(
        makeWorkout({
          id: wFuture,
          ownerId: RIA,
          title: "Future Skew",
          startedAt: "2027-01-10T10:00:00.000Z",
          finishedAt: "2027-01-10T11:00:00.000Z",
        }),
      );

      // PR ranking:
      // 1) e1RM vs weight: 100kg x 10 (e1RM = 133_333) beats 120kg x 3 (e1RM = 132_000).
      // 2) Exact tie on 100kg x 10 across wEarlier and wMillisHighId -> earliest completedAt wins deterministically.
      // 3) Negative assisted weight (-20kg x 10) excluded from volume and PRs.
      const eEarlier = u(0x281);
      const eLater = u(0x282);
      await tx.upsertEntry(
        makeEntry({
          id: eEarlier,
          ownerId: RIA,
          workoutId: wEarlier,
          exerciseId: LIB_BENCH,
          position: 0,
        }),
      );
      await tx.upsertEntry(
        makeEntry({
          id: eLater,
          ownerId: RIA,
          workoutId: wMillisHighId,
          exerciseId: LIB_BENCH,
          position: 0,
        }),
      );
      await tx.upsertSet(
        makeSet({
          id: u(0x290), // inserted first with exact same weight, reps, AND completedAt as u(0x291); u(0x291) still wins by id DESC
          ownerId: RIA,
          workoutId: wEarlier,
          entryId: eEarlier,
          position: 1,
          weightG: 100_000,
          reps: 10,
          completedAt: "2026-12-10T10:20:00.000Z",
        }),
      );
      await tx.upsertSet(
        makeSet({
          id: u(0x291),
          ownerId: RIA,
          workoutId: wEarlier,
          entryId: eEarlier,
          position: 0,
          weightG: 100_000,
          reps: 10,
          completedAt: "2026-12-10T10:20:00.000Z",
        }),
      );
      await tx.upsertSet(
        makeSet({
          id: u(0x292),
          ownerId: RIA,
          workoutId: wMillisHighId,
          entryId: eLater,
          position: 0,
          weightG: 120_000,
          reps: 3,
          completedAt: "2026-12-20T10:15:00.000Z",
        }),
      );
      await tx.upsertSet(
        makeSet({
          id: u(0x293),
          ownerId: RIA,
          workoutId: wMillisHighId,
          entryId: eLater,
          position: 1,
          weightG: 100_000,
          reps: 10, // exact tie with u(0x291), later completedAt
          completedAt: "2026-12-20T10:25:00.000Z",
        }),
      );
      await tx.upsertSet(
        makeSet({
          id: u(0x294),
          ownerId: RIA,
          workoutId: wMillisHighId,
          entryId: eLater,
          position: 2,
          weightG: -20_000,
          reps: 10,
          completedAt: "2026-12-20T10:30:00.000Z",
        }),
      );
    });

    const overview = await store.read((db) =>
      readFriendsOverview(db, { nowMs: NOW_MS }),
    );
    const overviewRia = overview.friends.find((f) => f.owner.userId === RIA);
    const profile = await store.getFriendProfile({
      friendId: RIA,
      nowMs: NOW_MS,
      limit: 1,
    });
    expect(profile).not.toBeNull();
    // Exact parity between readFriendsOverview and readFriendProfile on activity!
    expect(profile?.activity).toEqual(overviewRia?.activity);
    expect(profile?.serverClockOffsetMs).toBe(2 * 3_600_000);
    // totalWorkouts counts all 5 finished rows; workoutsLast30Days excludes unparseable & future-dated.
    expect(profile?.stats.totalWorkouts).toBe(5);
    expect(profile?.stats.workoutsLast30Days).toBe(3);
    // Negative weight set excluded from volume: 100k*10 + 100k*10 + 120k*3 + 100k*10 = 3_360_000.
    expect(profile?.stats.totalVolumeG).toBe(3_360_000);

    // Top PR picked 100kg x 10 over 120kg x 3, and deterministically picked the EARLIEST achievement (wEarlier).
    expect(profile?.topExercisePrs).toEqual([
      {
        exerciseId: LIB_BENCH,
        exerciseName: "Barbell Bench Press - Medium Grip",
        weightG: 100_000,
        reps: 10,
        estimated1RmG: 133_333,
        workoutId: wEarlier,
        setId: u(0x291),
        achievedAt: "2026-12-10T10:20:00.000Z",
      },
    ]);

    // Passing a cursor to readFriendProfile preserves top-level activity and respects calendarDays=0 / topPrLimit=0.
    const page2Profile = await store.getFriendProfile({
      friendId: RIA,
      nowMs: NOW_MS,
      limit: 10,
      cursor: profile?.nextCursor,
      calendarDays: 0,
      topPrLimit: 0,
    });
    expect(page2Profile?.activity).toEqual(overviewRia?.activity);
    expect(page2Profile?.trainedDays).toEqual([]);
    expect(page2Profile?.calendarDays).toBe(0);
    expect(page2Profile?.topExercisePrs).toEqual([]);
    // Unparseable startedAt is excluded from paginated history.
    expect(
      page2Profile?.workouts.some((w) => w.workout.id === wUnparseable),
    ).toBe(false);
  });
});

describe("readRecentFriendActivity", () => {
  it("returns bounded chronological finished workouts across friends and excludes self, live, and old workouts", async () => {
    const { store } = await openMemory();
    const wRiaNew = u(0x301);
    const wKaiMid = u(0x302);
    const wRiaOlder = u(0x303);
    const wTooOld = u(0x304);
    const wSelf = u(0x305);
    const wLive = u(0x306);
    const wFuture = u(0x307);

    await store.transaction(async (tx) => {
      await tx.setMetadata({ owners: OWNERS });
      await tx.upsertCustomExercise(
        makeCustomExercise({
          id: CUSTOM_SEAL_ROW,
          ownerId: KAI,
          name: "Seal Row",
          primaryMuscles: ["lats"],
        }),
      );

      const seed = async (
        id: Uuid,
        ownerId: Uuid,
        daysAgo: number,
        exerciseId: Uuid,
        finished = true,
      ) => {
        const start = new Date(NOW_MS - daysAgo * DAY_MS).toISOString();
        await tx.upsertWorkout(
          makeWorkout({
            id,
            ownerId,
            startedAt: start,
            finishedAt: finished
              ? new Date(Date.parse(start) + 3_600_000).toISOString()
              : null,
          }),
        );
        const eid = u(Number.parseInt(id.slice(-4), 16) + 0x3000);
        await tx.upsertEntry(
          makeEntry({
            id: eid,
            ownerId,
            workoutId: id,
            exerciseId,
            position: 0,
          }),
        );
        await tx.upsertSet(
          makeSet({
            id: u(Number.parseInt(id.slice(-4), 16) + 0x4000),
            ownerId,
            workoutId: id,
            entryId: eid,
            position: 0,
          }),
        );
      };

      await seed(wRiaNew, RIA, 1, LIB_BENCH);
      await seed(wKaiMid, KAI, 3, CUSTOM_SEAL_ROW);
      await seed(wRiaOlder, RIA, 10, LIB_SQUAT);
      await seed(wTooOld, KAI, 20, LIB_BENCH); // outside 14-day window
      await seed(wFuture, KAI, -10, LIB_BENCH); // future-dated clock skew -> excluded
      await seed(wSelf, SAM, 0.5, LIB_BENCH); // self -> excluded
      await seed(wLive, RIA, 0.05, LIB_BENCH, false); // unfinished -> excluded
    });

    const recent = await store.getRecentFriendActivity({
      nowMs: NOW_MS,
      days: 14,
      limit: 2,
    });
    expect(recent.items.map((i) => i.summary.workout.id)).toEqual([
      wRiaNew,
      wKaiMid,
    ]);
    expect(recent.items.map((i) => i.owner.userId)).toEqual([RIA, KAI]);
    expect(recent.items[1]?.summary.primaryMuscles).toEqual(["lats"]);
    expect(recent.customExerciseNames).toEqual({
      [CUSTOM_SEAL_ROW]: "Seal Row",
    });
    expect(recent.ownerNames[SAM]).toBe("Sam");

    // Larger limit includes wRiaOlder but still excludes wTooOld, wSelf, wLive.
    const allRecent = await store.getRecentFriendActivity({
      nowMs: NOW_MS,
      days: 14,
      limit: 20,
    });
    expect(allRecent.items.map((i) => i.summary.workout.id)).toEqual([
      wRiaNew,
      wKaiMid,
      wRiaOlder,
    ]);

    // Non-positive days / limit return empty cleanly.
    expect(
      (await store.getRecentFriendActivity({ nowMs: NOW_MS, days: 0 })).items,
    ).toEqual([]);
    expect(
      (await store.getRecentFriendActivity({ nowMs: NOW_MS, limit: 0 })).items,
    ).toEqual([]);
  });

  it("applies serverClockOffsetMs to the recent cutoff and tie-breaks equal timestamps by id DESC", async () => {
    const { store } = await openMemory();
    const wHighId = u(0x390);
    const wLowId = u(0x380);
    const tieTime = new Date(NOW_MS - 13 * DAY_MS).toISOString();

    await store.transaction(async (tx) => {
      // Server clock is 2 days ahead of device clock -> cutoff is NOW_MS - 12d (so 13d ago is excluded if days=14!).
      await tx.setMetadata({
        owners: OWNERS,
        serverClockOffsetMs: 2 * DAY_MS,
      });
      await tx.upsertWorkout(
        makeWorkout({ id: wLowId, ownerId: RIA, startedAt: tieTime }),
      );
      await tx.upsertWorkout(
        makeWorkout({ id: wHighId, ownerId: KAI, startedAt: tieTime }),
      );
    });

    // With +2d offset, 14-day cutoff is NOW_MS - 12d -> 13d-old workouts are outside.
    const shiftedOut = await store.getRecentFriendActivity({
      nowMs: NOW_MS,
      days: 14,
    });
    expect(shiftedOut.items).toEqual([]);
    expect(shiftedOut.serverClockOffsetMs).toBe(2 * DAY_MS);

    // With 16-day window, both tied workouts appear ordered by id DESC (wHighId before wLowId).
    const shiftedIn = await store.getRecentFriendActivity({
      nowMs: NOW_MS,
      days: 16,
    });
    expect(shiftedIn.items.map((i) => i.summary.workout.id)).toEqual([
      wHighId,
      wLowId,
    ]);
  });
});

describe("readIncomingReactions", () => {
  it("returns active incoming reactions newest first and filters removed, self, deleted, and uncompleted sets", async () => {
    const { store } = await openMemory();
    const wSelf = u(0x400);
    const wFriend = u(0x401);
    const eLib = u(0x410);
    const eCustom = u(0x411);
    const eUnknown = u(0x412);
    const eFriend = u(0x413);

    const sCompletedLib = u(0x420);
    const sCompletedCustom = u(0x421);
    const sCompletedUnknown = u(0x422);
    const sUncompleted = u(0x423);
    const sDeletedId = u(0x424); // never inserted
    const sFriend = u(0x425);

    const rNewest = u(0x430);
    const rMiddle = u(0x431);
    const rOldest = u(0x432);
    const rRemoved = u(0x433);
    const rSelf = u(0x434);
    const rUncompleted = u(0x435);
    const rDeletedSet = u(0x436);
    const rOtherOwnerWorkout = u(0x437);

    await store.transaction(async (tx) => {
      await tx.setMetadata({ owners: OWNERS });
      await tx.upsertCustomExercise(
        makeCustomExercise({
          id: CUSTOM_ZERCHER,
          ownerId: SAM,
          name: "Zercher Squat",
        }),
      );

      await tx.upsertWorkout(
        makeWorkout({
          id: wSelf,
          ownerId: SAM,
          title: "Sam Push",
          startedAt: "2026-12-20T10:00:00.000Z",
        }),
      );
      await tx.upsertEntry(
        makeEntry({
          id: eLib,
          ownerId: SAM,
          workoutId: wSelf,
          exerciseId: LIB_BENCH,
          position: 0,
        }),
      );
      await tx.upsertEntry(
        makeEntry({
          id: eCustom,
          ownerId: SAM,
          workoutId: wSelf,
          exerciseId: CUSTOM_ZERCHER,
          position: 1,
        }),
      );
      await tx.upsertEntry(
        makeEntry({
          id: eUnknown,
          ownerId: SAM,
          workoutId: wSelf,
          exerciseId: UNKNOWN_EXERCISE,
          position: 2,
        }),
      );

      await tx.upsertSet(
        makeSet({
          id: sCompletedLib,
          ownerId: SAM,
          workoutId: wSelf,
          entryId: eLib,
          position: 0,
          weightG: 100_000,
          reps: 5,
          prKinds: ["weight", "oneRm"],
        }),
      );
      await tx.upsertSet(
        makeSet({
          id: sCompletedCustom,
          ownerId: SAM,
          workoutId: wSelf,
          entryId: eCustom,
          position: 0,
          weightG: 120_000,
          reps: 3,
          prKinds: ["weight"],
        }),
      );
      await tx.upsertSet(
        makeSet({
          id: sCompletedUnknown,
          ownerId: SAM,
          workoutId: wSelf,
          entryId: eUnknown,
          position: 0,
          weightG: null,
          reps: 15,
          durationS: 90,
          distanceM: 400,
          prKinds: ["reps"],
        }),
      );
      await tx.upsertSet(
        makeSet({
          id: sUncompleted,
          ownerId: SAM,
          workoutId: wSelf,
          entryId: eLib,
          position: 1,
          completedAt: null,
        }),
      );

      // Friend workout (targetOwnerId mismatched or different workout owner).
      await tx.upsertWorkout(makeWorkout({ id: wFriend, ownerId: RIA }));
      await tx.upsertEntry(
        makeEntry({
          id: eFriend,
          ownerId: RIA,
          workoutId: wFriend,
          exerciseId: LIB_BENCH,
          position: 0,
        }),
      );
      await tx.upsertSet(
        makeSet({
          id: sFriend,
          ownerId: RIA,
          workoutId: wFriend,
          entryId: eFriend,
          position: 0,
        }),
      );

      // Active valid incoming reactions (out of timestamp order).
      await tx.upsertReaction(
        makeReaction({
          id: rOldest,
          ownerId: ZED,
          targetOwnerId: SAM,
          workoutId: wSelf,
          setId: sCompletedUnknown,
          updatedAt: "2026-12-20T12:00:00.000Z",
        }),
      );
      await tx.upsertReaction(
        makeReaction({
          id: rNewest,
          ownerId: RIA,
          targetOwnerId: SAM,
          workoutId: wSelf,
          setId: sCompletedLib,
          updatedAt: "2026-12-20T14:00:00.000Z",
        }),
      );
      await tx.upsertReaction(
        makeReaction({
          id: rMiddle,
          ownerId: KAI,
          targetOwnerId: SAM,
          workoutId: wSelf,
          setId: sCompletedCustom,
          updatedAt: "2026-12-20T13:00:00.000Z",
        }),
      );

      // Filtered out cases:
      await tx.upsertReaction(
        makeReaction({
          id: rRemoved,
          ownerId: RIA,
          targetOwnerId: SAM,
          workoutId: wSelf,
          setId: sCompletedCustom,
          updatedAt: "2026-12-20T15:00:00.000Z",
          removed: true,
        }),
      );
      await tx.upsertReaction(
        makeReaction({
          id: rSelf,
          ownerId: SAM,
          targetOwnerId: SAM,
          workoutId: wSelf,
          setId: sCompletedLib,
          updatedAt: "2026-12-20T15:00:00.000Z",
        }),
      );
      await tx.upsertReaction(
        makeReaction({
          id: rUncompleted,
          ownerId: RIA,
          targetOwnerId: SAM,
          workoutId: wSelf,
          setId: sUncompleted,
          updatedAt: "2026-12-20T15:00:00.000Z",
        }),
      );
      await tx.upsertReaction(
        makeReaction({
          id: rDeletedSet,
          ownerId: RIA,
          targetOwnerId: SAM,
          workoutId: wSelf,
          setId: sDeletedId,
          updatedAt: "2026-12-20T15:00:00.000Z",
        }),
      );
      await tx.upsertReaction(
        makeReaction({
          id: rOtherOwnerWorkout,
          ownerId: KAI,
          targetOwnerId: SAM, // bogus targetOwnerId pointing to Ria's workout
          workoutId: wFriend,
          setId: sFriend,
          updatedAt: "2026-12-20T15:00:00.000Z",
        }),
      );
    });

    const incoming = await store.getIncomingReactions({ ownerId: SAM });
    expect(incoming).toEqual([
      {
        id: rNewest,
        reactorId: RIA,
        displayName: "Ria",
        workoutId: wSelf,
        workoutTitle: "Sam Push",
        workoutStartedAt: "2026-12-20T10:00:00.000Z",
        setId: sCompletedLib,
        exerciseId: LIB_BENCH,
        exerciseName: "Barbell Bench Press - Medium Grip",
        weightG: 100_000,
        reps: 5,
        durationS: null,
        distanceM: null,
        prKinds: ["weight", "oneRm"],
        updatedAt: "2026-12-20T14:00:00.000Z",
      },
      {
        id: rMiddle,
        reactorId: KAI,
        displayName: "Kai",
        workoutId: wSelf,
        workoutTitle: "Sam Push",
        workoutStartedAt: "2026-12-20T10:00:00.000Z",
        setId: sCompletedCustom,
        exerciseId: CUSTOM_ZERCHER,
        exerciseName: "Zercher Squat",
        weightG: 120_000,
        reps: 3,
        durationS: null,
        distanceM: null,
        prKinds: ["weight"],
        updatedAt: "2026-12-20T13:00:00.000Z",
      },
      {
        id: rOldest,
        reactorId: ZED,
        displayName: "Zed",
        workoutId: wSelf,
        workoutTitle: "Sam Push",
        workoutStartedAt: "2026-12-20T10:00:00.000Z",
        setId: sCompletedUnknown,
        exerciseId: UNKNOWN_EXERCISE,
        exerciseName: null,
        weightG: null,
        reps: 15,
        durationS: 90,
        distanceM: 400,
        prKinds: ["reps"],
        updatedAt: "2026-12-20T12:00:00.000Z",
      },
    ]);

    // Respects limit.
    const limited = await store.getIncomingReactions({
      ownerId: SAM,
      limit: 2,
    });
    expect(limited.map((r) => r.id)).toEqual([rNewest, rMiddle]);

    // Zero limit returns empty.
    expect(
      await store.getIncomingReactions({ ownerId: SAM, limit: 0 }),
    ).toEqual([]);
  });

  it("handles missing reactor owner, exact updatedAt ties (id DESC), null updatedAt last, and case-insensitive self filter", async () => {
    const { store } = await openMemory();
    const wSelf = u(0x450);
    const eSelf = u(0x451);
    const sSelf = u(0x452);
    const STRANGER = u(0x499);
    const rTieHigh = u(0x462);
    const rTieLow = u(0x461);
    const rNullTs = u(0x460);
    const rUpperSelf = u(0x463);

    await store.transaction(async (tx) => {
      await tx.setMetadata({ owners: OWNERS });
      await tx.upsertWorkout(makeWorkout({ id: wSelf, ownerId: SAM }));
      await tx.upsertEntry(
        makeEntry({
          id: eSelf,
          ownerId: SAM,
          workoutId: wSelf,
          exerciseId: LIB_BENCH,
          position: 0,
        }),
      );
      await tx.upsertSet(
        makeSet({
          id: sSelf,
          ownerId: SAM,
          workoutId: wSelf,
          entryId: eSelf,
          position: 0,
        }),
      );
      // Reactor not present in `owners` -> displayName is null.
      await tx.upsertReaction(
        makeReaction({
          id: rTieHigh,
          ownerId: STRANGER,
          targetOwnerId: SAM,
          workoutId: wSelf,
          setId: sSelf,
          updatedAt: "2026-12-20T12:00:00.000Z",
        }),
      );
      await tx.upsertReaction(
        makeReaction({
          id: rTieLow,
          ownerId: RIA,
          targetOwnerId: SAM,
          workoutId: wSelf,
          setId: sSelf,
          updatedAt: "2026-12-20T12:00:00.000Z",
        }),
      );
      await tx.upsertReaction(
        makeReaction({
          id: rNullTs,
          ownerId: KAI,
          targetOwnerId: SAM,
          workoutId: wSelf,
          setId: sSelf,
          updatedAt: null,
        }),
      );
      // Uppercase self ownerId must still be excluded.
      await tx.upsertReaction(
        makeReaction({
          id: rUpperSelf,
          ownerId: SAM.toUpperCase(),
          targetOwnerId: SAM,
          workoutId: wSelf,
          setId: sSelf,
          updatedAt: "2026-12-20T13:00:00.000Z",
        }),
      );
    });

    const incoming = await store.getIncomingReactions({ ownerId: SAM });
    expect(incoming.map((r) => [r.id, r.displayName, r.updatedAt])).toEqual([
      [rTieHigh, null, "2026-12-20T12:00:00.000Z"],
      [rTieLow, "Ria", "2026-12-20T12:00:00.000Z"],
      [rNullTs, "Kai", null],
    ]);
  });
});

describe("EXPLAIN QUERY PLAN for friend profile, history, activity & incoming reactions", () => {
  it("executes every new query with zero SCAN on data tables", async () => {
    const { db, driver, store } = await openMemory();
    const wRia1 = u(0x501);
    const wRia2 = u(0x502);
    const wSelf = u(0x503);

    await store.transaction(async (tx) => {
      await tx.setMetadata({ owners: OWNERS });
      await tx.upsertCustomExercise(
        makeCustomExercise({
          id: CUSTOM_ZERCHER,
          ownerId: RIA,
          name: "Zercher Squat",
        }),
      );

      for (const [wid, daysAgo] of [
        [wRia1, 1],
        [wRia2, 5],
      ] as const) {
        const start = new Date(NOW_MS - daysAgo * DAY_MS).toISOString();
        await tx.upsertWorkout(
          makeWorkout({ id: wid, ownerId: RIA, startedAt: start }),
        );
        const eid = u(Number.parseInt(wid.slice(-4), 16) + 0x5000);
        await tx.upsertEntry(
          makeEntry({
            id: eid,
            ownerId: RIA,
            workoutId: wid,
            exerciseId: CUSTOM_ZERCHER,
            position: 0,
          }),
        );
        await tx.upsertSet(
          makeSet({
            id: u(Number.parseInt(wid.slice(-4), 16) + 0x6000),
            ownerId: RIA,
            workoutId: wid,
            entryId: eid,
            position: 0,
            prKinds: ["weight"],
          }),
        );
      }

      await tx.upsertWorkout(makeWorkout({ id: wSelf, ownerId: SAM }));
      await tx.upsertEntry(
        makeEntry({
          id: u(0x510),
          ownerId: SAM,
          workoutId: wSelf,
          exerciseId: LIB_BENCH,
          position: 0,
        }),
      );
      await tx.upsertSet(
        makeSet({
          id: u(0x511),
          ownerId: SAM,
          workoutId: wSelf,
          entryId: u(0x510),
          position: 0,
          prKinds: ["weight"],
        }),
      );
      await tx.upsertReaction(
        makeReaction({
          id: u(0x512),
          ownerId: RIA,
          targetOwnerId: SAM,
          workoutId: wSelf,
          setId: u(0x511),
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

    const profile = await readFriendProfile(recording, {
      friendId: RIA,
      nowMs: NOW_MS,
      limit: 1,
    });
    expect(profile?.nextCursor).not.toBeNull();
    await readFriendWorkouts(recording, {
      friendId: RIA,
      limit: 1,
      cursor: profile?.nextCursor,
    });
    await readRecentFriendActivity(recording, {
      nowMs: NOW_MS,
      days: 14,
      limit: 10,
    });
    const incoming = await readIncomingReactions(recording, {
      ownerId: SAM,
      limit: 10,
    });
    expect(incoming).toHaveLength(1);

    expect(statements.length).toBeGreaterThan(5);
    for (const sql of new Set(statements)) {
      const placeholders = (sql.match(/\?/g) ?? []).map(() => "x");
      const plan = db
        .prepare(`EXPLAIN QUERY PLAN ${sql}`)
        .all(...placeholders) as { detail: string }[];
      for (const { detail } of plan) {
        // Reject SCAN on any table or alias (e.g. `SCAN w`, `SCAN s`,
        // `SCAN workouts`). Only tiny metadata tables (`owners`, `people`, `sync_meta`)
        // are allowed.
        const isForbiddenScan =
          /^SCAN\s+/.test(detail) &&
          !/^SCAN\s+(?:owners|people|sync_meta)\b/.test(detail);
        expect(isForbiddenScan, `${detail}\n  in ${sql}`).toBe(false);
        if (detail.includes("workouts_owner_in_progress")) {
          expect(detail, sql).toContain("updated_at_ms>?");
        }
        // Incoming reactions must stream from reactions_target_active without sorting.
        if (sql.includes("reactions_target_active")) {
          expect(detail, sql).not.toContain("TEMP B-TREE FOR ORDER BY");
        }
        // Paginated workouts & recent activity must stream from workouts_owner_finished without sorting.
        if (
          sql.includes("workouts_owner_finished") &&
          sql.includes("ORDER BY started_at_ms DESC")
        ) {
          expect(detail, sql).not.toContain("TEMP B-TREE FOR ORDER BY");
        }
      }
    }
  });
});
