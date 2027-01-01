import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import {
  createLocalWriter,
  createNodeSqliteDriver,
  EVEN_SET,
  localDayBoundaries,
  type PullOwner,
  reactionId,
  readFriendBodies,
  readFriendsOverview,
  readFriendWorkoutDetail,
  type SqlDatabase,
  SqliteSyncStore,
  type StoredCustomExercise,
  type StoredExerciseEntry,
  type StoredReaction,
  type StoredWorkout,
  type StoredWorkoutSet,
  toggleReaction,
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
const LIB_BENCH = u(0x10);
const CUSTOM_ZERCHER = u(0x20);
const CUSTOM_SEAL_ROW = u(0x21);
const CUSTOM_ARCHIVED = u(0x22);
const CUSTOM_UNREFERENCED = u(0x23);

const OWNERS: PullOwner[] = [
  { userId: SAM, self: true, displayName: "Sam", friendsSince: null },
  {
    userId: RIA,
    self: false,
    displayName: "Ria",
    friendsSince: "2026-12-01T00:00:00.000Z",
  },
  {
    userId: KAI,
    self: false,
    displayName: "Kai",
    friendsSince: "2026-12-02T00:00:00.000Z",
  },
  { userId: ZED, self: false, displayName: "Zed", friendsSince: null },
];

const NOW_MS = Date.parse("2026-12-15T12:00:00.000Z");
const hoursAgo = (h: number): string =>
  new Date(NOW_MS - h * 3_600_000).toISOString();

function makeWorkout(
  overrides: Partial<StoredWorkout> & Pick<StoredWorkout, "id" | "ownerId">,
): StoredWorkout {
  return {
    updatedAt: hoursAgo(1),
    title: "Workout",
    notes: null,
    startedAt: hoursAgo(2),
    finishedAt: hoursAgo(1),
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
    completedAt: hoursAgo(1.5),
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
    updatedAt: hoursAgo(24),
    kind: "weight_reps",
    equipment: "barbell",
    primaryMuscles: ["quads"],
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
    targetOwnerId: RIA,
    updatedAt: hoursAgo(0.5),
    removed: false,
    syncError: false,
    ...overrides,
  };
}

describe("readFriendWorkoutDetail", () => {
  it("loads a live in-progress workout, filtering incomplete sets and empty entries", async () => {
    const { store } = await openMemory();
    const workoutId = u(0x100);
    const entry1 = u(0x101);
    const entry2Hidden = u(0x102);
    const set1 = u(0x110);
    const set2Incomplete = u(0x111);
    const set3HiddenEntry = u(0x112);

    await store.transaction(async (tx) => {
      // Server clock runs 30 min behind the device.
      await tx.setMetadata({
        serverClockOffsetMs: -30 * 60_000,
        owners: OWNERS,
      });
      await tx.upsertCustomExercise(
        makeCustomExercise({
          id: CUSTOM_ZERCHER,
          ownerId: RIA,
          name: "Zercher Squat",
        }),
      );
      await tx.upsertCustomExercise(
        makeCustomExercise({
          id: CUSTOM_SEAL_ROW,
          ownerId: RIA,
          name: "Seal Row",
        }),
      );
      // Updated 3h10m ago by device clock = 2h40m ago by server clock (live).
      await tx.upsertWorkout(
        makeWorkout({
          id: workoutId,
          ownerId: RIA,
          title: "Lower",
          startedAt: hoursAgo(3.5),
          finishedAt: null,
          updatedAt: hoursAgo(3 + 1 / 6),
        }),
      );
      await tx.upsertEntry(
        makeEntry({
          id: entry1,
          ownerId: RIA,
          workoutId,
          exerciseId: CUSTOM_ZERCHER,
          position: 0,
        }),
      );
      // Entry with only incomplete sets should be filtered out (pull visibility rule).
      await tx.upsertEntry(
        makeEntry({
          id: entry2Hidden,
          ownerId: RIA,
          workoutId,
          exerciseId: CUSTOM_SEAL_ROW,
          position: 1,
        }),
      );
      await tx.upsertSet(
        makeSet({
          id: set1,
          ownerId: RIA,
          workoutId,
          entryId: entry1,
          position: 0,
          completedAt: hoursAgo(3.3),
        }),
      );
      await tx.upsertSet(
        makeSet({
          id: set2Incomplete,
          ownerId: RIA,
          workoutId,
          entryId: entry1,
          position: 1,
          completedAt: null,
        }),
      );
      await tx.upsertSet(
        makeSet({
          id: set3HiddenEntry,
          ownerId: RIA,
          workoutId,
          entryId: entry2Hidden,
          position: 0,
          completedAt: null,
        }),
      );
    });

    const detail = await store.read((db) =>
      readFriendWorkoutDetail(db, { workoutId, nowMs: NOW_MS }),
    );
    expect(detail).not.toBeNull();
    expect(detail?.workout.id).toBe(workoutId);
    expect(detail?.owner).toEqual(OWNERS[1]);
    expect(detail?.isTrainingNow).toBe(true);
    expect(detail?.serverClockOffsetMs).toBe(-30 * 60_000);
    expect(detail?.durationMs).toBeNull();
    expect(detail?.completedSetCount).toBe(1);
    expect(detail?.entries).toHaveLength(1);
    expect(detail?.entries[0]?.entry.id).toBe(entry1);
    expect(detail?.entries[0]?.customExerciseName).toBe("Zercher Squat");
    expect(detail?.entries[0]?.sets.map((s) => s.set.id)).toEqual([set1]);
    expect(detail?.customExerciseNames).toEqual({
      [CUSTOM_ZERCHER]: "Zercher Squat",
    });
    expect(detail?.ownerNames).toEqual({
      [SAM]: "Sam",
      [RIA]: "Ria",
      [KAI]: "Kai",
      [ZED]: "Zed",
    });

    // Respects a narrower custom windowMs.
    const narrow = await store.getFriendWorkoutDetail({
      workoutId,
      nowMs: NOW_MS,
      windowMs: 2 * 3_600_000,
    });
    expect(narrow?.isTrainingNow).toBe(false);
  });

  it('handles a "Just started" live workout with 0 completed sets', async () => {
    const { store } = await openMemory();
    const workoutId = u(0x200);
    const entryId = u(0x201);

    await store.transaction(async (tx) => {
      await tx.setMetadata({ owners: OWNERS });
      await tx.upsertWorkout(
        makeWorkout({
          id: workoutId,
          ownerId: RIA,
          title: "Push",
          startedAt: hoursAgo(0.1),
          finishedAt: null,
          updatedAt: hoursAgo(0.05),
        }),
      );
      await tx.upsertEntry(
        makeEntry({
          id: entryId,
          ownerId: RIA,
          workoutId,
          exerciseId: LIB_BENCH,
          position: 0,
        }),
      );
      await tx.upsertSet(
        makeSet({
          id: u(0x202),
          ownerId: RIA,
          workoutId,
          entryId,
          position: 0,
          completedAt: null,
        }),
      );
    });

    const detail = await store.getFriendWorkoutDetail({
      workoutId,
      nowMs: NOW_MS,
    });
    expect(detail).not.toBeNull();
    expect(detail?.isTrainingNow).toBe(true);
    expect(detail?.durationMs).toBeNull();
    expect(detail?.completedSetCount).toBe(0);
    expect(detail?.entries).toEqual([]);
    expect(detail?.customExerciseNames).toEqual({});
  });

  it("loads a finished workout with multiple exercises, custom names, and ordered reactions", async () => {
    const { store } = await openMemory();
    const workoutId = u(0x300);
    const entryA = u(0x301);
    const entryB = u(0x302);
    const entryC = u(0x303);
    const setA1 = u(0x310);
    const setA2 = u(0x311);
    const setB1 = u(0x312);
    const setC1 = u(0x313);

    await store.transaction(async (tx) => {
      await tx.setMetadata({ owners: OWNERS });
      await tx.upsertCustomExercise(
        makeCustomExercise({
          id: CUSTOM_ZERCHER,
          ownerId: RIA,
          name: "Zercher Squat",
        }),
      );
      await tx.upsertCustomExercise(
        makeCustomExercise({
          id: CUSTOM_ARCHIVED,
          ownerId: RIA,
          name: "Old Press",
          archived: true,
        }),
      );
      await tx.upsertCustomExercise(
        makeCustomExercise({
          id: CUSTOM_UNREFERENCED,
          ownerId: RIA,
          name: "Unrelated Lift",
        }),
      );
      await tx.upsertWorkout(
        makeWorkout({
          id: workoutId,
          ownerId: RIA,
          title: "Full Body",
          startedAt: "2026-12-14T10:00:00.000Z",
          finishedAt: "2026-12-14T11:15:00.000Z",
          updatedAt: "2026-12-14T11:15:00.000Z",
        }),
      );
      // Insert entries out of position order; entryA and entryB share position 0
      // to verify (position, id) ordering.
      await tx.upsertEntry(
        makeEntry({
          id: entryC,
          ownerId: RIA,
          workoutId,
          exerciseId: CUSTOM_ARCHIVED,
          position: 1,
        }),
      );
      await tx.upsertEntry(
        makeEntry({
          id: entryB,
          ownerId: RIA,
          workoutId,
          exerciseId: CUSTOM_ZERCHER,
          position: 0,
        }),
      );
      await tx.upsertEntry(
        makeEntry({
          id: entryA,
          ownerId: RIA,
          workoutId,
          exerciseId: LIB_BENCH,
          position: 0,
        }),
      );

      // Insert sets out of order as well.
      await tx.upsertSet(
        makeSet({
          id: setA2,
          ownerId: RIA,
          workoutId,
          entryId: entryA,
          position: 1,
          prKinds: ["weight"],
        }),
      );
      await tx.upsertSet(
        makeSet({
          id: setA1,
          ownerId: RIA,
          workoutId,
          entryId: entryA,
          position: 0,
        }),
      );
      await tx.upsertSet(
        makeSet({
          id: setB1,
          ownerId: RIA,
          workoutId,
          entryId: entryB,
          position: 0,
        }),
      );
      await tx.upsertSet(
        makeSet({
          id: setC1,
          ownerId: RIA,
          workoutId,
          entryId: entryC,
          position: 0,
        }),
      );

      // Reactions on setA2: pending (null) should sort last; fractional seconds
      // sort numerically (00Z before 00.500Z); removed reaction is excluded.
      await tx.upsertReaction(
        makeReaction({
          id: u(0x320),
          ownerId: SAM,
          workoutId,
          setId: setA2,
          updatedAt: null,
        }),
      );
      await tx.upsertReaction(
        makeReaction({
          id: u(0x321),
          ownerId: KAI,
          workoutId,
          setId: setA2,
          updatedAt: "2026-12-14T12:00:00.500Z",
        }),
      );
      await tx.upsertReaction(
        makeReaction({
          id: u(0x322),
          ownerId: ZED,
          workoutId,
          setId: setA2,
          updatedAt: "2026-12-14T12:00:00Z",
        }),
      );
      await tx.upsertReaction(
        makeReaction({
          id: u(0x323),
          ownerId: u(0x5),
          workoutId,
          setId: setA2,
          updatedAt: "2026-12-14T11:30:00.000Z",
          removed: true,
        }),
      );
    });

    const detail = await store.getFriendWorkoutDetail({
      workoutId,
      nowMs: NOW_MS,
    });
    expect(detail).not.toBeNull();
    expect(detail?.isTrainingNow).toBe(false);
    expect(detail?.durationMs).toBe(75 * 60_000);
    expect(detail?.completedSetCount).toBe(4);
    expect(detail?.entries.map((e) => e.entry.id)).toEqual([
      entryA,
      entryB,
      entryC,
    ]);
    expect(detail?.entries.map((e) => e.customExerciseName)).toEqual([
      null,
      "Zercher Squat",
      "Old Press",
    ]);
    expect(detail?.entries[0]?.sets.map((s) => s.set.id)).toEqual([
      setA1,
      setA2,
    ]);
    expect(detail?.entries[0]?.sets[0]?.reactions).toEqual([]);
    expect(detail?.entries[0]?.sets[1]?.reactions.map((r) => r.id)).toEqual([
      u(0x322),
      u(0x321),
      u(0x320),
    ]);
    expect(detail?.customExerciseNames).toEqual({
      [CUSTOM_ZERCHER]: "Zercher Squat",
      [CUSTOM_ARCHIVED]: "Old Press",
    });
  });

  it("returns null durationMs when finished workout timestamps do not parse", async () => {
    const { store } = await openMemory();
    const workoutId = u(0x350);
    await store.transaction(async (tx) => {
      await tx.setMetadata({ owners: OWNERS });
      await tx.upsertWorkout(
        makeWorkout({
          id: workoutId,
          ownerId: RIA,
          startedAt: "not-a-date",
          finishedAt: "2026-12-14T11:00:00.000Z",
        }),
      );
    });

    const detail = await store.getFriendWorkoutDetail({
      workoutId,
      nowMs: NOW_MS,
    });
    expect(detail?.durationMs).toBeNull();
  });

  it("returns null for unknown, self-owned, or non-friend workouts", async () => {
    const { store } = await openMemory();
    const selfWorkoutId = u(0x400);
    const strangerWorkoutId = u(0x401);

    await store.transaction(async (tx) => {
      await tx.setMetadata({ owners: OWNERS });
      await tx.upsertWorkout(makeWorkout({ id: selfWorkoutId, ownerId: SAM }));
      await tx.upsertWorkout(
        makeWorkout({ id: strangerWorkoutId, ownerId: u(0x999) }),
      );
    });

    expect(
      await store.getFriendWorkoutDetail({
        workoutId: u(0x404),
        nowMs: NOW_MS,
      }),
    ).toBeNull();
    expect(
      await store.getFriendWorkoutDetail({
        workoutId: selfWorkoutId,
        nowMs: NOW_MS,
      }),
    ).toBeNull();
    expect(
      await store.getFriendWorkoutDetail({
        workoutId: strangerWorkoutId,
        nowMs: NOW_MS,
      }),
    ).toBeNull();
  });
});

describe("readFriendsOverview enhancements", () => {
  it("builds the default week-strip days from server time", async () => {
    const { store } = await openMemory();
    // The server's clock is an hour past the device's next local midnight, so
    // device and server disagree on which day it is, in any time zone.
    const nowMs = Date.parse("2026-12-15T21:30:00.000Z");
    const d = new Date(nowMs);
    const nextMidnight = new Date(
      d.getFullYear(),
      d.getMonth(),
      d.getDate() + 1,
    ).getTime();
    const offset = nextMidnight - nowMs + 3_600_000;
    expect(localDayBoundaries(nowMs + offset)).not.toEqual(
      localDayBoundaries(nowMs),
    );
    await store.transaction(async (tx) => {
      await tx.setMetadata({ owners: OWNERS, serverClockOffsetMs: offset });
    });
    const overview = await store.read((db) =>
      readFriendsOverview(db, { nowMs }),
    );
    expect(overview.dayBoundariesMs).toEqual(
      localDayBoundaries(nowMs + offset),
    );
  });

  it("still rejects explicit boundaries that aren't ascending", async () => {
    const { store } = await openMemory();
    await expect(
      store.read((db) =>
        readFriendsOverview(db, { nowMs: 0, dayBoundariesMs: [2, 1] }),
      ),
    ).rejects.toThrow("strictly ascending");
  });

  it("returns customExerciseNames for referenced exercises and ownerNames including self", async () => {
    const { store } = await openMemory();
    const liveWorkoutId = u(0x500);
    const liveEntryId = u(0x501);
    const finishedWorkoutId = u(0x510);
    const finishedEntry1 = u(0x511);
    const finishedEntry2 = u(0x512);

    await store.transaction(async (tx) => {
      await tx.setMetadata({ owners: OWNERS });
      await tx.upsertCustomExercise(
        makeCustomExercise({
          id: CUSTOM_ZERCHER,
          ownerId: RIA,
          name: "Zercher Squat",
        }),
      );
      await tx.upsertCustomExercise(
        makeCustomExercise({
          id: CUSTOM_SEAL_ROW,
          ownerId: KAI,
          name: "Seal Row",
        }),
      );
      await tx.upsertCustomExercise(
        makeCustomExercise({
          id: CUSTOM_UNREFERENCED,
          ownerId: RIA,
          name: "Never Referenced",
        }),
      );

      // Ria is training now on CUSTOM_ZERCHER.
      await tx.upsertWorkout(
        makeWorkout({
          id: liveWorkoutId,
          ownerId: RIA,
          startedAt: hoursAgo(0.5),
          finishedAt: null,
          updatedAt: hoursAgo(0.1),
        }),
      );
      await tx.upsertEntry(
        makeEntry({
          id: liveEntryId,
          ownerId: RIA,
          workoutId: liveWorkoutId,
          exerciseId: CUSTOM_ZERCHER,
          position: 0,
        }),
      );
      await tx.upsertSet(
        makeSet({
          id: u(0x502),
          ownerId: RIA,
          workoutId: liveWorkoutId,
          entryId: liveEntryId,
          position: 0,
          completedAt: hoursAgo(0.1),
        }),
      );

      // Kai has a finished workout using LIB_BENCH and CUSTOM_SEAL_ROW (PR).
      await tx.upsertWorkout(
        makeWorkout({
          id: finishedWorkoutId,
          ownerId: KAI,
          startedAt: hoursAgo(24),
          finishedAt: hoursAgo(23),
          updatedAt: hoursAgo(23),
        }),
      );
      await tx.upsertEntry(
        makeEntry({
          id: finishedEntry1,
          ownerId: KAI,
          workoutId: finishedWorkoutId,
          exerciseId: LIB_BENCH,
          position: 0,
        }),
      );
      await tx.upsertEntry(
        makeEntry({
          id: finishedEntry2,
          ownerId: KAI,
          workoutId: finishedWorkoutId,
          exerciseId: CUSTOM_SEAL_ROW,
          position: 1,
        }),
      );
      await tx.upsertSet(
        makeSet({
          id: u(0x513),
          ownerId: KAI,
          workoutId: finishedWorkoutId,
          entryId: finishedEntry1,
          position: 0,
        }),
      );
      await tx.upsertSet(
        makeSet({
          id: u(0x514),
          ownerId: KAI,
          workoutId: finishedWorkoutId,
          entryId: finishedEntry2,
          position: 0,
          prKinds: ["weight"],
        }),
      );
    });

    const overview = await store.getFriendsOverview({ nowMs: NOW_MS });
    expect(overview.ownerNames).toEqual({
      [SAM]: "Sam",
      [RIA]: "Ria",
      [KAI]: "Kai",
      [ZED]: "Zed",
    });
    expect(overview.customExerciseNames).toEqual({
      [CUSTOM_ZERCHER]: "Zercher Squat",
      [CUSTOM_SEAL_ROW]: "Seal Row",
    });
    expect(overview.friends.map((f) => f.owner.displayName)).toEqual([
      "Ria",
      "Kai",
      "Zed",
    ]);
  });

  it("computes totalVolumeG, primaryMuscles (frequency desc + first-appearance tie-break), and live metadata", async () => {
    const { store } = await openMemory();
    const LIB_BENCH_REAL = "fd716110-6a09-5a37-9f80-4fe1cfcb8e15"; // chest
    const LIB_SQUAT_REAL = "d2bf3b97-9c80-50e3-be1f-85fc78b65e3c"; // quadriceps
    const LIB_CURL_REAL = "03082274-26d7-551f-9c5a-c02f7ec532eb"; // biceps

    const liveWorkoutId = u(0x800);
    const liveEntryPr = u(0x801);
    const liveEntryCurrent = u(0x802);
    const livePrSetId = u(0x803);
    const liveCurrentSetId = u(0x804);

    const finishedWorkoutId = u(0x810);
    const finEntry1 = u(0x811); // biceps (1)
    const finEntry2 = u(0x812); // chest (1)
    const finEntry3 = u(0x813); // custom: chest + shoulders (chest -> 2, shoulders -> 1)
    const finEntry4Incomplete = u(0x814); // squat (0 completed sets -> must NOT affect primaryMuscles)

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
      await tx.upsertCustomExercise(
        makeCustomExercise({
          id: CUSTOM_SEAL_ROW,
          ownerId: RIA,
          name: "Incline Chest Press",
          primaryMuscles: ["Chest", "chest", "Shoulders"],
        }),
      );

      // Live workout with an earlier PR set on a custom exercise + reaction.
      await tx.upsertWorkout(
        makeWorkout({
          id: liveWorkoutId,
          ownerId: RIA,
          title: "Live Push Day",
          startedAt: hoursAgo(0.5),
          finishedAt: null,
          updatedAt: hoursAgo(0.05),
        }),
      );
      await tx.upsertEntry(
        makeEntry({
          id: liveEntryPr,
          ownerId: RIA,
          workoutId: liveWorkoutId,
          exerciseId: CUSTOM_ZERCHER,
          position: 0,
        }),
      );
      await tx.upsertEntry(
        makeEntry({
          id: liveEntryCurrent,
          ownerId: RIA,
          workoutId: liveWorkoutId,
          exerciseId: LIB_BENCH_REAL,
          position: 1,
        }),
      );
      await tx.upsertSet(
        makeSet({
          id: livePrSetId,
          ownerId: RIA,
          workoutId: liveWorkoutId,
          entryId: liveEntryPr,
          position: 0,
          weightG: 120_000,
          reps: 3,
          completedAt: hoursAgo(0.3),
          prKinds: ["weight"],
        }),
      );
      await tx.upsertSet(
        makeSet({
          id: liveCurrentSetId,
          ownerId: RIA,
          workoutId: liveWorkoutId,
          entryId: liveEntryCurrent,
          position: 0,
          weightG: 80_000,
          reps: 8,
          completedAt: hoursAgo(0.05),
          prKinds: [],
        }),
      );
      await tx.upsertReaction(
        makeReaction({
          id: u(0x805),
          ownerId: SAM,
          targetOwnerId: RIA,
          workoutId: liveWorkoutId,
          setId: livePrSetId,
        }),
      );
      await tx.upsertReaction(
        makeReaction({
          id: u(0x806),
          ownerId: SAM,
          targetOwnerId: RIA,
          workoutId: liveWorkoutId,
          setId: null,
          emoji: "🔥",
        }),
      );

      // Finished workout testing volume edge cases & primaryMuscles ordering.
      await tx.upsertWorkout(
        makeWorkout({
          id: finishedWorkoutId,
          ownerId: RIA,
          title: "Upper Volume",
          startedAt: hoursAgo(24),
          finishedAt: hoursAgo(23),
          updatedAt: hoursAgo(23),
        }),
      );
      await tx.upsertEntry(
        makeEntry({
          id: finEntry1,
          ownerId: RIA,
          workoutId: finishedWorkoutId,
          exerciseId: LIB_CURL_REAL,
          position: 0,
        }),
      );
      await tx.upsertEntry(
        makeEntry({
          id: finEntry2,
          ownerId: RIA,
          workoutId: finishedWorkoutId,
          exerciseId: LIB_BENCH_REAL,
          position: 1,
        }),
      );
      await tx.upsertEntry(
        makeEntry({
          id: finEntry3,
          ownerId: RIA,
          workoutId: finishedWorkoutId,
          exerciseId: CUSTOM_SEAL_ROW,
          position: 2,
        }),
      );
      await tx.upsertEntry(
        makeEntry({
          id: finEntry4Incomplete,
          ownerId: RIA,
          workoutId: finishedWorkoutId,
          exerciseId: LIB_SQUAT_REAL,
          position: 3,
        }),
      );

      // Volume sets:
      // 1) 20_000 * 10 * 2 = 400_000 (included, a dumbbell curl counts both arms)
      // 2) -10_000 * 10 (assisted negative weight -> excluded)
      // 3) 0 * 10 (zero weight -> excluded)
      // 4) 100_000 * 0 (zero reps -> excluded)
      // 5) null weight (bodyweight -> excluded)
      // 6) 100_000 * 5 = 500_000 (included)
      // 7) 80_000 * 8 = 640_000 (included)
      // 8) incomplete 200_000 * 5 (excluded)
      // Total volume = 1_540_000 gram-reps.
      await tx.upsertSet(
        makeSet({
          id: u(0x820),
          ownerId: RIA,
          workoutId: finishedWorkoutId,
          entryId: finEntry1,
          position: 0,
          weightG: 20_000,
          reps: 10,
        }),
      );
      await tx.upsertSet(
        makeSet({
          id: u(0x821),
          ownerId: RIA,
          workoutId: finishedWorkoutId,
          entryId: finEntry1,
          position: 1,
          weightG: -10_000,
          reps: 10,
        }),
      );
      await tx.upsertSet(
        makeSet({
          id: u(0x822),
          ownerId: RIA,
          workoutId: finishedWorkoutId,
          entryId: finEntry1,
          position: 2,
          weightG: 0,
          reps: 10,
        }),
      );
      await tx.upsertSet(
        makeSet({
          id: u(0x823),
          ownerId: RIA,
          workoutId: finishedWorkoutId,
          entryId: finEntry2,
          position: 0,
          weightG: 100_000,
          reps: 0,
        }),
      );
      await tx.upsertSet(
        makeSet({
          id: u(0x824),
          ownerId: RIA,
          workoutId: finishedWorkoutId,
          entryId: finEntry2,
          position: 1,
          weightG: null,
          reps: 12,
        }),
      );
      await tx.upsertSet(
        makeSet({
          id: u(0x825),
          ownerId: RIA,
          workoutId: finishedWorkoutId,
          entryId: finEntry2,
          position: 2,
          weightG: 100_000,
          reps: 5,
        }),
      );
      await tx.upsertSet(
        makeSet({
          id: u(0x826),
          ownerId: RIA,
          workoutId: finishedWorkoutId,
          entryId: finEntry3,
          position: 0,
          weightG: 80_000,
          reps: 8,
        }),
      );
      await tx.upsertSet(
        makeSet({
          id: u(0x827),
          ownerId: RIA,
          workoutId: finishedWorkoutId,
          entryId: finEntry4Incomplete,
          position: 0,
          weightG: 200_000,
          reps: 5,
          completedAt: null,
        }),
      );
    });

    const overview = await store.getFriendsOverview({ nowMs: NOW_MS });
    const ria = overview.friends.find((f) => f.owner.userId === RIA);
    const kai = overview.friends.find((f) => f.owner.userId === KAI);

    expect(ria?.activity.kind).toBe("training_now");
    // The live workout's own reactions, apart from its set's.
    expect(ria?.liveReactions.map((r) => r.emoji)).toEqual(["🔥"]);
    expect(kai?.liveReactions).toEqual([]);
    expect(ria?.liveWorkoutTitle).toBe("Live Push Day");
    expect(ria?.livePrSets).toHaveLength(1);
    expect(ria?.livePrSets[0]?.set.id).toBe(livePrSetId);
    expect(ria?.livePrSets[0]?.exerciseId).toBe(CUSTOM_ZERCHER);
    expect(ria?.livePrSets[0]?.reactions).toHaveLength(1);
    // Custom exercise name for live PR set is included in customExerciseNames.
    expect(overview.customExerciseNames[CUSTOM_ZERCHER]).toBe("Zercher Squat");

    // Non-live friend has null liveWorkoutTitle and empty livePrSets.
    expect(kai?.liveWorkoutTitle).toBeNull();
    expect(kai?.livePrSets).toEqual([]);

    // Finished summary volume & primaryMuscles: chest (2), biceps (1, first), shoulders (1, second).
    expect(ria?.lastWorkout?.totalVolumeG).toBe(1_540_000);
    expect(ria?.lastWorkout?.primaryMuscles).toEqual([
      "chest",
      "biceps",
      "shoulders",
    ]);

    // FriendWorkoutDetail matches totalVolumeG & primaryMuscles.
    const detail = await store.getFriendWorkoutDetail({
      workoutId: finishedWorkoutId,
      nowMs: NOW_MS,
    });
    expect(detail?.totalVolumeG).toBe(1_540_000);
    expect(detail?.primaryMuscles).toEqual(["chest", "biceps", "shoulders"]);
  });
});

describe("toggleReaction", () => {
  it("creates, unreacts, and re-reacts with expected local rows and outbox ops", async () => {
    const { store } = await openMemory();
    const workoutId = u(0x600);
    const entryId = u(0x601);
    const setId = u(0x602);
    const expectedId = reactionId(SAM, setId);
    const writer = createLocalWriter({ ownerId: SAM });

    await store.transaction(async (tx) => {
      await tx.setMetadata({ owners: OWNERS });
      await tx.upsertWorkout(makeWorkout({ id: workoutId, ownerId: RIA }));
      await tx.upsertEntry(
        makeEntry({
          id: entryId,
          ownerId: RIA,
          workoutId,
          exerciseId: LIB_BENCH,
          position: 0,
        }),
      );
      await tx.upsertSet(
        makeSet({ id: setId, ownerId: RIA, workoutId, entryId, position: 0 }),
      );
    });

    // 1. Create reaction
    const first = await store.transaction((tx) =>
      toggleReaction(tx, writer, {
        ownerId: SAM,
        targetOwnerId: RIA,
        workoutId,
        setId,
      }),
    );
    expect(first).toEqual({ id: expectedId, reacted: true, emoji: "👏" });

    const afterCreate = await store.transaction(async (tx) => ({
      row: await tx.getReaction(expectedId),
      outbox: await tx.listOutbox(),
    }));
    expect(afterCreate.row).toEqual({
      id: expectedId,
      ownerId: SAM,
      targetOwnerId: RIA,
      updatedAt: null,
      workoutId,
      setId,
      emoji: "👏",
      removed: false,
      syncError: false,
    });
    expect(afterCreate.outbox).toHaveLength(1);
    expect(afterCreate.outbox[0]).toMatchObject({
      entity: "reaction",
      rowId: expectedId,
      kind: "upsert",
      fields: { workoutId, setId, removed: false },
    });

    // Visible in readFriendWorkoutDetail right away.
    const detailReacted = await store.getFriendWorkoutDetail({
      workoutId,
      nowMs: NOW_MS,
    });
    expect(detailReacted?.entries[0]?.sets[0]?.reactions).toEqual([
      afterCreate.row,
    ]);

    // 2. Unreact (removed: true)
    const second = await store.transaction((tx) =>
      toggleReaction(tx, writer, {
        ownerId: SAM,
        targetOwnerId: RIA,
        workoutId,
        setId,
      }),
    );
    expect(second).toEqual({
      id: expectedId,
      reacted: false,
      emoji: "👏",
    });

    const afterUnreact = await store.transaction(async (tx) => ({
      row: await tx.getReaction(expectedId),
      outbox: await tx.listOutbox(),
    }));
    expect(afterUnreact.row?.removed).toBe(true);
    expect(afterUnreact.outbox).toHaveLength(2);
    expect(afterUnreact.outbox[1]).toMatchObject({
      entity: "reaction",
      rowId: expectedId,
      kind: "upsert",
      fields: { removed: true },
    });

    const detailUnreacted = await store.getFriendWorkoutDetail({
      workoutId,
      nowMs: NOW_MS,
    });
    expect(detailUnreacted?.entries[0]?.sets[0]?.reactions).toEqual([]);

    // 3. Re-react (removed: false)
    const third = await store.transaction((tx) =>
      toggleReaction(tx, writer, {
        ownerId: SAM,
        targetOwnerId: RIA,
        workoutId,
        setId,
      }),
    );
    expect(third).toEqual({ id: expectedId, reacted: true, emoji: "👏" });

    const afterRereact = await store.transaction(async (tx) => ({
      row: await tx.getReaction(expectedId),
      outbox: await tx.listOutbox(),
    }));
    expect(afterRereact.row?.removed).toBe(false);
    expect(afterRereact.outbox).toHaveLength(3);
    expect(afterRereact.outbox[2]).toMatchObject({
      entity: "reaction",
      rowId: expectedId,
      kind: "upsert",
      fields: { removed: false },
    });
  });

  it("rejects reacting to your own set without writing to the store or outbox", async () => {
    const { store } = await openMemory();
    const writer = createLocalWriter({ ownerId: SAM });

    await expect(
      store.transaction((tx) =>
        toggleReaction(tx, writer, {
          ownerId: SAM,
          targetOwnerId: SAM.toUpperCase(),
          workoutId: u(0x650),
          setId: u(0x651),
        }),
      ),
    ).rejects.toThrow("Cannot react to your own workout");

    const outbox = await store.transaction((tx) => tx.listOutbox());
    expect(outbox).toEqual([]);
  });
});

describe("EXPLAIN QUERY PLAN", () => {
  it("executes readFriendWorkoutDetail and readFriendsOverview with zero SCAN on data tables", async () => {
    const { db, driver, store } = await openMemory();
    const liveWorkoutId = u(0x700);
    const liveEntryId = u(0x701);
    const finishedWorkoutId = u(0x710);
    const finishedEntryId = u(0x711);
    const finishedSetId = u(0x712);

    await store.transaction(async (tx) => {
      await tx.setMetadata({ owners: OWNERS });
      await tx.upsertCustomExercise(
        makeCustomExercise({
          id: CUSTOM_ZERCHER,
          ownerId: RIA,
          name: "Zercher Squat",
        }),
      );
      await tx.upsertCustomExercise(
        makeCustomExercise({
          id: CUSTOM_SEAL_ROW,
          ownerId: RIA,
          name: "Seal Row",
        }),
      );
      await tx.upsertWorkout(
        makeWorkout({
          id: liveWorkoutId,
          ownerId: RIA,
          startedAt: hoursAgo(0.5),
          finishedAt: null,
          updatedAt: hoursAgo(0.1),
        }),
      );
      await tx.upsertEntry(
        makeEntry({
          id: liveEntryId,
          ownerId: RIA,
          workoutId: liveWorkoutId,
          exerciseId: CUSTOM_ZERCHER,
          position: 0,
        }),
      );
      await tx.upsertSet(
        makeSet({
          id: u(0x702),
          ownerId: RIA,
          workoutId: liveWorkoutId,
          entryId: liveEntryId,
          position: 0,
        }),
      );

      await tx.upsertWorkout(
        makeWorkout({
          id: finishedWorkoutId,
          ownerId: RIA,
          startedAt: hoursAgo(24),
          finishedAt: hoursAgo(23),
          updatedAt: hoursAgo(23),
        }),
      );
      await tx.upsertEntry(
        makeEntry({
          id: finishedEntryId,
          ownerId: RIA,
          workoutId: finishedWorkoutId,
          exerciseId: CUSTOM_SEAL_ROW,
          position: 0,
        }),
      );
      await tx.upsertSet(
        makeSet({
          id: finishedSetId,
          ownerId: RIA,
          workoutId: finishedWorkoutId,
          entryId: finishedEntryId,
          position: 0,
          prKinds: ["weight"],
        }),
      );
      await tx.upsertReaction(
        makeReaction({
          id: u(0x713),
          ownerId: SAM,
          workoutId: finishedWorkoutId,
          setId: finishedSetId,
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

    const overview = await readFriendsOverview(recording, { nowMs: NOW_MS });
    expect(overview.customExerciseNames).toEqual({
      [CUSTOM_ZERCHER]: "Zercher Squat",
      [CUSTOM_SEAL_ROW]: "Seal Row",
    });

    const detail = await readFriendWorkoutDetail(recording, {
      workoutId: finishedWorkoutId,
      nowMs: NOW_MS,
    });
    expect(detail?.completedSetCount).toBe(1);
    expect(detail?.entries[0]?.sets[0]?.reactions).toHaveLength(1);
    expect(detail?.customExerciseNames).toEqual({
      [CUSTOM_SEAL_ROW]: "Seal Row",
    });

    expect(statements.some((s) => s.includes("custom_exercises"))).toBe(true);
    for (const sql of new Set(statements)) {
      const placeholders = (sql.match(/\?/g) ?? []).map(() => "x");
      const plan = db
        .prepare(`EXPLAIN QUERY PLAN ${sql}`)
        .all(...placeholders) as { detail: string }[];
      for (const { detail: planDetail } of plan) {
        const isForbiddenScan =
          /^SCAN\s+/.test(planDetail) &&
          !/^SCAN\s+(?:owners|sync_meta)\b/.test(planDetail);
        expect(isForbiddenScan, `${planDetail}\n  in ${sql}`).toBe(false);
        expect(
          planDetail.includes("workouts_owner_started (owner_id=?)"),
          `${planDetail}\n  in ${sql}`,
        ).toBe(false);
        if (planDetail.includes("workouts_owner_in_progress")) {
          expect(planDetail, sql).toContain("updated_at_ms>?");
        }
        if (!sql.includes("LIMIT 1")) {
          expect(
            planDetail.includes("workouts_owner_finished (owner_id=?)"),
            `${planDetail}\n  in ${sql}`,
          ).toBe(false);
        }
      }
    }
  });
});

describe("readFriendBodies", () => {
  const minAgo = (m: number) => hoursAgo(m / 60);
  const log = async (
    store: SqliteSyncStore,
    base: number,
    workout: Partial<StoredWorkout> & Pick<StoredWorkout, "ownerId">,
    exercises: [Uuid, ...Partial<StoredWorkoutSet>[]][],
  ) => {
    const { ownerId } = workout;
    const workoutId = u(base);
    await store.transaction(async (tx) => {
      await tx.setMetadata({ serverClockOffsetMs: 0, owners: OWNERS });
      await tx.upsertWorkout(makeWorkout({ id: workoutId, ...workout }));
      let n = base;
      for (const [position, [exerciseId, ...sets]] of exercises.entries()) {
        const entryId = u(++n);
        await tx.upsertEntry(
          makeEntry({ id: entryId, ownerId, workoutId, exerciseId, position }),
        );
        for (const [i, set] of sets.entries())
          await tx.upsertSet(
            makeSet({
              id: u(++n),
              ownerId,
              workoutId,
              entryId,
              position: i,
              ...set,
            }),
          );
      }
    });
    return workoutId;
  };
  const custom = (store: SqliteSyncStore) =>
    store.transaction((tx) =>
      tx.upsertCustomExercise(
        makeCustomExercise({
          id: CUSTOM_ZERCHER,
          ownerId: RIA,
          name: "Zercher Squat",
          primaryMuscles: ["quadriceps"],
          secondaryMuscles: ["glutes"],
        }),
      ),
    );

  it("gives the lift of a friend who is training, and their recent work", async () => {
    const { driver, store } = await openMemory();
    await custom(store);
    const live = await log(
      store,
      0x700,
      { ownerId: RIA, finishedAt: null, updatedAt: minAgo(1) },
      [
        [
          CUSTOM_ZERCHER,
          { type: "warmup", weightG: 20_000, completedAt: minAgo(20) },
          { weightG: 60_000, completedAt: minAgo(10) },
          { weightG: 70_000, completedAt: minAgo(3) },
          { weightG: 80_000, completedAt: null },
        ],
      ],
    );
    await log(
      store,
      0x720,
      { ownerId: RIA, startedAt: hoursAgo(49), finishedAt: hoursAgo(48) },
      [[CUSTOM_ZERCHER, { completedAt: hoursAgo(48) }]],
    );
    const { friendIds, bodies } = await readFriendBodies(driver, {
      nowMs: NOW_MS,
    });
    expect(friendIds).toEqual([RIA, KAI, ZED]);
    expect(bodies[RIA]?.lift).toMatchObject({
      workoutId: live,
      exercise: { name: "Zercher Squat", equipment: "barbell" },
      set: { weightG: 70_000 },
      ageMs: 3 * 60_000,
    });
    expect(bodies[RIA]?.work).toEqual(
      expect.arrayContaining([
        {
          primaryMuscles: ["quadriceps"],
          secondaryMuscles: ["glutes"],
          sets: 2,
          ageMs: 3 * 60_000,
        },
        expect.objectContaining({ sets: 1, ageMs: 48 * 3_600_000 }),
      ]),
    );
    expect(bodies[KAI]).toEqual({ work: [], lift: null });
    const one = await readFriendBodies(driver, {
      nowMs: NOW_MS,
      friendId: KAI,
    });
    expect(Object.keys(one.bodies)).toEqual([KAI]);
    expect(one.friendIds).toEqual([RIA, KAI, ZED]);
  });

  it("leaves out private, abandoned and old workouts, and your own", async () => {
    const { driver, store } = await openMemory();
    await custom(store);
    const sets: [Uuid, ...Partial<StoredWorkoutSet>[]][] = [
      [CUSTOM_ZERCHER, { completedAt: minAgo(3) }],
    ];
    await log(
      store,
      0x700,
      { ownerId: RIA, finishedAt: null, updatedAt: minAgo(1), private: true },
      sets,
    );
    await log(store, 0x710, { ownerId: RIA, private: true }, sets);
    await log(
      store,
      0x720,
      { ownerId: KAI, finishedAt: null, updatedAt: hoursAgo(5) },
      sets,
    );
    await log(
      store,
      0x730,
      {
        ownerId: ZED,
        startedAt: hoursAgo(24 * 10),
        finishedAt: hoursAgo(24 * 10 - 1),
      },
      sets,
    );
    await log(store, 0x740, { ownerId: SAM }, sets);
    const { bodies } = await readFriendBodies(driver, { nowMs: NOW_MS });
    const none = { work: [], lift: null };
    expect(bodies).toEqual({ [RIA]: none, [KAI]: none, [ZED]: none });
    // Nor does the week show a private day.
    const { friends } = await readFriendsOverview(driver, { nowMs: NOW_MS });
    const ria = friends.find((f) => f.owner.userId === RIA);
    expect(ria?.trainedDays).not.toContain(true);
  });

  it("goes by the server's clock, and says nothing before the first set", async () => {
    const { driver, store } = await openMemory();
    await custom(store);
    await log(
      store,
      0x700,
      { ownerId: RIA, finishedAt: null, updatedAt: minAgo(1) },
      [[CUSTOM_ZERCHER, { completedAt: minAgo(10) }]],
    );
    await log(
      store,
      0x710,
      { ownerId: KAI, finishedAt: null, updatedAt: minAgo(1) },
      [[CUSTOM_ZERCHER, { completedAt: null }]],
    );
    await store.transaction((tx) =>
      tx.setMetadata({ serverClockOffsetMs: 5 * 60_000 }),
    );
    const { bodies } = await readFriendBodies(driver, { nowMs: NOW_MS });
    expect(bodies[RIA]?.lift?.ageMs).toBe(15 * 60_000);
    expect(bodies[KAI]).toEqual({ work: [], lift: null });
  });
});
