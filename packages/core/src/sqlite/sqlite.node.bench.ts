import { existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  ALL_LIBRARY_EXERCISES,
  applyPullPageInTx,
  createLocalWriter,
  createNodeSqliteDriver,
  EVEN_SET,
  type LoadExerciseWorkoutsFrom,
  type LoadPriorExercisePrBests,
  type PullOwner,
  type PullResponse,
  type PullWorkout,
  patchSetAndRecomputeExercisePrs,
  readAchievements,
  readAchievementsEarnedByWorkout,
  readBoosts,
  readCustomExercises,
  readExerciseProgress,
  readExerciseWorkoutsFrom,
  readFriendCompare,
  readFriendProfile,
  readFriendWorkouts,
  readGroupActivityLeaderboard,
  readGroupExerciseLeaderboard,
  readGroupRecap,
  readInbox,
  readInboxUnreadCount,
  readIncomingActivity,
  readPriorExercisePrBests,
  readRecap,
  readRecentExerciseIds,
  readRecentFriendActivity,
  readRoutine,
  readRoutines,
  readSelfHome,
  readSelfWorkoutDetail,
  readSelfWorkouts,
  readWorkoutSocial,
  type SqlDatabase,
  SqliteSyncStore,
  type Uuid,
  type Weekday,
} from "../index.ts";

/**
 * Speed budgets from docs/ARCHITECTURE.md, measured on a real SQLite file
 * holding the same shape as the server perf dataset: 5 users, 3 years,
 * a workout every other day, about 50,000 sets in total.
 */
const BUDGET_SAVE_SET_MS = 20;
const BUDGET_HISTORICAL_PR_EDIT_MS = 50;
const BUDGET_FRIENDS_SCREEN_MS = 100;
const BUDGET_FRIEND_PROFILE_MS = 100;
const BUDGET_FRIEND_HISTORY_PAGE_MS = 25;
const BUDGET_SELF_HOME_MS = 100;
const BUDGET_SELF_HISTORY_PAGE_MS = 25;
const BUDGET_EXERCISE_PROGRESS_MS = 25;
const BUDGET_RECENT_FRIEND_ACTIVITY_MS = 50;
const BUDGET_INCOMING_ACTIVITY_MS = 20;
const BUDGET_INBOX_MS = 50;
const BUDGET_INBOX_COUNT_MS = 20;
const BUDGET_WORKOUT_SOCIAL_MS = 10;
const BUDGET_COMPARE_30D_MS = 20;
const BUDGET_COMPARE_ALL_MS = 200;
const BUDGET_LEADERBOARD_MS = 25;
const BUDGET_PULL_WORKOUT_MS = 20;
const BUDGET_EXERCISE_PICKER_SQL_MS = 10;
const BUDGET_ROUTINES_SCREEN_MS = 20;
const BUDGET_ACHIEVEMENTS_MS = 200;
const BUDGET_NEW_ACHIEVEMENTS_MS = 200;
const BUDGET_BOOSTS_MS = 200;
const BUDGET_MONTH_RECAP_MS = 25;
const BUDGET_YEAR_RECAP_MS = 100;
const BUDGET_GROUP_YEAR_RECAP_MS = 500;

const DAY_MS = 24 * 60 * 60 * 1000;
const NOW_MS = Date.parse("2026-12-15T09:00:00.000Z");
const YEARS = 3;
const ENTRIES_PER_WORKOUT = 6;
const SETS_PER_ENTRY = 3;
const SAMPLES = 200;

const SELF: Uuid = "0193c8a1-0000-7000-8000-000000000001";
const FRIENDS: Uuid[] = [2, 3, 4, 5].map(
  (n) => `0193c8a1-0000-7000-8000-00000000000${n}`,
);

let counter = 0;
function id(): Uuid {
  counter++;
  return `0193c8a1-0000-7000-8000-${counter.toString(16).padStart(12, "0")}`;
}

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

function p95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b);
  return sorted[Math.ceil(sorted.length * 0.95) - 1] ?? Number.NaN;
}

const dir = mkdtempSync(join(tmpdir(), "lite-core-bench-"));
const dbPath = join(dir, "bench.db");
let db: DatabaseSync;
let store: SqliteSyncStore;
let totalSets = 0;
const owners: PullOwner[] = [
  { userId: SELF, self: true, displayName: "Sam", friendsSince: null },
  ...FRIENDS.map((userId, i) => ({
    userId,
    self: false,
    displayName: `Friend ${i + 1}`,
    friendsSince: "2024-01-01T00:00:00.000Z",
  })),
];
let liveWorkoutId: Uuid;
let liveEntryId: Uuid;
let liveExerciseId: Uuid;
let sampleRoutineId: Uuid;
let friendWorkout: PullWorkout;
const timings: Record<string, number> = {};

beforeAll(async () => {
  db = new DatabaseSync(dbPath);
  store = await SqliteSyncStore.open(createNodeSqliteDriver(db));

  await store.transaction(async (tx) => {
    await tx.setMetadata({
      cursor: "bench",
      firstSyncDone: true,
      lastProtocolVersion: 1,
      serverClockOffsetMs: 0,
      owners,
    });
    // Mostly library exercises, half of them counted per side, plus the first
    // user's six custom ones.
    const weighted = ALL_LIBRARY_EXERCISES.filter(
      (e) => e.kind === "weightReps",
    );
    const customExerciseIds = Array.from({ length: 6 }, () => id());
    const exerciseIds = [
      ...weighted.filter((e) => e.sides === 2).slice(0, 12),
      ...weighted.filter((e) => e.sides !== 2).slice(0, 12),
    ]
      .map((e) => e.id)
      .concat(customExerciseIds);
    for (const [ownerIndex, owner] of owners.entries()) {
      const days = YEARS * 365;
      for (let day = days; day >= 1; day -= 2) {
        const startedMs = NOW_MS - day * DAY_MS + ownerIndex * 3_600_000;
        const workoutId = id();
        await tx.upsertWorkout({
          id: workoutId,
          ownerId: owner.userId,
          updatedAt: iso(startedMs + 3_600_000),
          title: "Upper",
          notes: null,
          startedAt: iso(startedMs),
          finishedAt: iso(startedMs + 3_600_000),
          routineId: null,
          source: "app",
          private: false,
          syncError: false,
        });
        for (let e = 0; e < ENTRIES_PER_WORKOUT; e++) {
          const entryId = id();
          await tx.upsertEntry({
            id: entryId,
            ownerId: owner.userId,
            workoutId,
            exerciseId: exerciseIds[(day + e) % exerciseIds.length] as Uuid,
            position: e,
            supersetGroup: null,
            restSeconds: 120,
            notes: null,
            sides: null,
            syncError: false,
          });
          for (let s = 0; s < SETS_PER_ENTRY; s++) {
            const setId = id();
            // Every 50th set is a PR, and so is the top set of every
            // exercise in each user's latest workout, so the friends screen
            // also runs its reactions lookup.
            const isLatest = day - 2 < 1;
            const isPr = (day + e + s) % 50 === 0 || (isLatest && s === 2);
            await tx.upsertSet({
              id: setId,
              ownerId: owner.userId,
              workoutId,
              entryId,
              position: s,
              type: "normal",
              weightG: 60_000 + s * 2_500,
              reps: 8,
              durationS: null,
              distanceM: null,
              rpe: 8,
              completedAt: iso(startedMs + (e * 3 + s + 1) * 180_000),
              ...EVEN_SET,
              prKinds: isPr ? ["weight"] : [],
              syncError: false,
            });
            totalSets++;
            if (isPr && owner.userId !== SELF) {
              await tx.upsertReaction({
                id: id(),
                ownerId: SELF,
                targetOwnerId: owner.userId,
                updatedAt: iso(startedMs + DAY_MS),
                workoutId,
                setId,
                emoji: "👏",
                removed: false,
                syncError: false,
              });
            }
            if (isPr && owner.userId === SELF) {
              await tx.upsertReaction({
                id: id(),
                ownerId: FRIENDS[day % FRIENDS.length] as Uuid,
                targetOwnerId: SELF,
                updatedAt: iso(startedMs + DAY_MS),
                workoutId,
                setId,
                emoji: "👏",
                removed: false,
                syncError: false,
              });
            }
          }
        }
      }
    }

    // Every friend has abandoned workouts that never finished, one a week
    // for 3 years. The friends screen must not read them.
    for (const friend of FRIENDS) {
      for (let week = 1; week <= YEARS * 52; week++) {
        const startedMs = NOW_MS - week * 7 * DAY_MS - 12 * 3_600_000;
        await tx.upsertWorkout({
          id: id(),
          ownerId: friend,
          updatedAt: iso(startedMs + 600_000),
          title: "Abandoned",
          notes: null,
          startedAt: iso(startedMs),
          finishedAt: null,
          routineId: null,
          source: "app",
          private: false,
          syncError: false,
        });
      }
    }

    // Two friends are mid-workout right now.
    for (const friend of FRIENDS.slice(0, 2)) {
      const workoutId = id();
      const entryId = id();
      await tx.upsertWorkout({
        id: workoutId,
        ownerId: friend,
        updatedAt: iso(NOW_MS - 10 * 60_000),
        title: "Legs",
        notes: null,
        startedAt: iso(NOW_MS - 40 * 60_000),
        finishedAt: null,
        routineId: null,
        source: "app",
        private: false,
        syncError: false,
      });
      await tx.upsertEntry({
        id: entryId,
        ownerId: friend,
        workoutId,
        exerciseId: exerciseIds[0] as Uuid,
        position: 0,
        supersetGroup: null,
        restSeconds: null,
        notes: null,
        sides: null,
        syncError: false,
      });
    }

    // Self has a workout open to log into.
    liveWorkoutId = id();
    liveEntryId = id();
    liveExerciseId = exerciseIds[1] as Uuid;
    await tx.upsertWorkout({
      id: liveWorkoutId,
      ownerId: SELF,
      updatedAt: null,
      title: "Today",
      notes: null,
      startedAt: iso(NOW_MS - 20 * 60_000),
      finishedAt: null,
      routineId: null,
      source: "app",
      private: false,
      syncError: false,
    });
    await tx.upsertEntry({
      id: liveEntryId,
      ownerId: SELF,
      workoutId: liveWorkoutId,
      exerciseId: liveExerciseId,
      position: 0,
      supersetGroup: null,
      restSeconds: null,
      notes: null,
      sides: null,
      syncError: false,
    });

    // Seed custom exercises per user for picker benchmarks.
    for (const owner of owners) {
      for (let c = 0; c < 30; c++) {
        await tx.upsertCustomExercise({
          id: (owner.userId === SELF && customExerciseIds[c]) || id(),
          ownerId: owner.userId,
          updatedAt: iso(NOW_MS - c * DAY_MS),
          name: `Custom Exercise ${String(c).padStart(2, "0")}`,
          kind: "weightReps",
          equipment: c % 2 === 0 ? "barbell" : "dumbbell",
          primaryMuscles: ["chest"],
          secondaryMuscles: ["triceps"],
          archived: c >= 25,
          sides: c % 2 === 0 ? 1 : 2,
          syncError: false,
        });
      }
    }

    // Seed routine folders and routines across owners for routines benchmarks.
    for (const owner of owners) {
      const folderCount = owner.userId === SELF ? 5 : 2;
      const routineCount = owner.userId === SELF ? 25 : 5;
      const folderIds: Uuid[] = [];
      for (let f = 0; f < folderCount; f++) {
        const folderId = id();
        folderIds.push(folderId);
        await tx.upsertRoutineFolder({
          id: folderId,
          ownerId: owner.userId,
          updatedAt: iso(NOW_MS - f * DAY_MS),
          name: `Folder ${f + 1}`,
          position: f,
          syncError: false,
        });
      }
      for (let r = 0; r < routineCount; r++) {
        const routineId = id();
        if (owner.userId === SELF && r === 0) {
          sampleRoutineId = routineId;
        }
        const folderId =
          r < routineCount - 5
            ? (folderIds[r % folderIds.length] ?? null)
            : null;
        await tx.upsertRoutine({
          id: routineId,
          ownerId: owner.userId,
          updatedAt: iso(NOW_MS - r * DAY_MS),
          name: `Routine ${String(r + 1).padStart(2, "0")}`,
          folderId,
          position: r,
          weekdays: r % 2 === 0 ? [((r % 7) + 1) as Weekday] : [],
          rightSides: [],
          notes: r % 3 === 0 ? "Control eccentric" : null,
          exercises: Array.from({ length: 6 }, (_, exIdx) => ({
            exerciseId: exerciseIds[(r + exIdx) % exerciseIds.length] as Uuid,
            supersetGroup: exIdx < 2 ? 1 : null,
            restSeconds: 120,
            notes: null,
            sets: Array.from({ length: 3 }, (_, sIdx) => ({
              type: sIdx === 0 ? "warmup" : "normal",
              weightG: 60_000 + sIdx * 10_000,
              reps: 8,
              durationS: null,
              distanceM: null,
            })),
          })),
          syncError: false,
        });
      }
    }
  });

  // The friend workout the pull benchmark keeps replacing: their latest.
  const latest = await store.read(async (q) =>
    q.get(
      "SELECT id FROM workouts WHERE owner_id = ? AND finished_at IS NOT NULL ORDER BY started_at_ms DESC LIMIT 1",
      [FRIENDS[2] as Uuid],
    ),
  );
  const latestId = String(latest?.id);
  const latestRows = await store.read(async (q) => ({
    workout: await q.get("SELECT * FROM workouts WHERE id = ?", [latestId]),
    entries: await q.all(
      "SELECT * FROM exercise_entries WHERE workout_id = ? ORDER BY position",
      [latestId],
    ),
    sets: await q.all(
      "SELECT * FROM sets WHERE workout_id = ? ORDER BY position",
      [latestId],
    ),
  }));
  const w = latestRows.workout as Record<string, unknown>;
  friendWorkout = {
    id: latestId,
    ownerId: FRIENDS[2] as Uuid,
    updatedAt: String(w.updated_at),
    title: String(w.title),
    notes: null,
    startedAt: String(w.started_at),
    finishedAt: String(w.finished_at),
    routineId: null,
    source: "app",
    private: false,
    reactions: [],
    comments: [],
    entries: latestRows.entries.map((e) => ({
      id: String(e.id),
      exerciseId: String(e.exercise_id),
      position: Number(e.position),
      supersetGroup: null,
      restSeconds: 120,
      notes: null,
      sets: latestRows.sets
        .filter((s) => s.entry_id === e.id)
        .map((s) => ({
          id: String(s.id),
          position: Number(s.position),
          type: "normal",
          weightG: Number(s.weight_g),
          reps: Number(s.reps),
          durationS: null,
          distanceM: null,
          rpe: 8,
          completedAt: String(s.completed_at),
          prKinds: JSON.parse(String(s.pr_kinds_json)) as string[],
        })),
    })),
  };
}, 120_000);

afterAll(() => {
  store?.stopCheckpoints();
  db?.close();
  rmSync(dir, { recursive: true, force: true });
  console.log(
    `SQLite p95 over ${SAMPLES} runs, ${totalSets} sets: ${JSON.stringify(timings)}`,
  );
});

describe("SQLite speed budgets (docs/ARCHITECTURE.md)", () => {
  it(`saves a set and its outbox row in one transaction, p95 < ${BUDGET_SAVE_SET_MS} ms`, async () => {
    const writer = createLocalWriter({ ownerId: SELF, generateId: id });
    const samples: number[] = [];
    for (let i = 0; i < SAMPLES; i++) {
      const started = performance.now();
      await store.transaction((tx) =>
        writer.createSet(tx, id(), {
          workoutId: liveWorkoutId,
          entryId: liveEntryId,
          position: i,
          weightG: 100_000,
          reps: 5,
          completedAt: iso(NOW_MS),
        }),
      );
      samples.push(performance.now() - started);
    }
    timings.saveSetMs = Number(p95(samples).toFixed(3));
    expect(p95(samples)).toBeLessThan(BUDGET_SAVE_SET_MS);
  });

  it(`completes and edits sets via patchSetAndRecomputeExercisePrs, p95 < ${BUDGET_SAVE_SET_MS} ms`, async () => {
    const writer = createLocalWriter({ ownerId: SELF, generateId: id });
    const driver = createNodeSqliteDriver(db);
    const loadPriorBest: LoadPriorExercisePrBests = (_tx, q) =>
      readPriorExercisePrBests(driver, q);
    const loadExerciseWorkoutsFrom: LoadExerciseWorkoutsFrom = (_tx, q) =>
      readExerciseWorkoutsFrom(driver, q);
    const prWorkoutId = id();
    const prEntryId = id();
    const setIds: Uuid[] = [];
    await store.transaction(async (tx) => {
      await writer.createWorkout(tx, prWorkoutId, {
        title: "PR Bench",
        startedAt: iso(NOW_MS - 10 * 60_000),
      });
      await writer.createEntry(tx, prEntryId, {
        workoutId: prWorkoutId,
        exerciseId: liveExerciseId,
        position: 0,
      });
      for (let i = 0; i < 10; i++) {
        const setId = id();
        setIds.push(setId);
        await writer.createSet(tx, setId, {
          workoutId: prWorkoutId,
          entryId: prEntryId,
          position: i,
          weightG: 100_000 + i * 500,
          reps: 5,
          completedAt: null,
        });
      }
    });

    const samples: number[] = [];
    for (let i = 0; i < SAMPLES; i++) {
      const targetId = setIds[i % setIds.length] as Uuid;
      const completedAt = iso(NOW_MS + i * 1_000);
      const started = performance.now();
      await store.transaction(async (tx) => {
        const existing = await tx.getSet(targetId);
        if (!existing) throw new Error("missing set");
        await patchSetAndRecomputeExercisePrs(tx, writer, existing, {
          patch:
            existing.completedAt === null
              ? { completedAt }
              : { weightG: 100_000 + i * 250 },
          alwaysIncludePrKinds: existing.completedAt === null,
          loadPriorBest,
          loadExerciseWorkoutsFrom,
        });
      });
      samples.push(performance.now() - started);
    }
    timings.saveSetWithPrMs = Number(p95(samples).toFixed(3));
    expect(p95(samples)).toBeLessThan(BUDGET_SAVE_SET_MS);
  });

  it(`edits an earlier workout with many later workouts via patchSetAndRecomputeExercisePrs, p95 < ${BUDGET_HISTORICAL_PR_EDIT_MS} ms`, async () => {
    const writer = createLocalWriter({ ownerId: SELF, generateId: id });
    const driver = createNodeSqliteDriver(db);
    const loadPriorBest: LoadPriorExercisePrBests = (_tx, q) =>
      readPriorExercisePrBests(driver, q);
    const loadExerciseWorkoutsFrom: LoadExerciseWorkoutsFrom = (_tx, q) =>
      readExerciseWorkoutsFrom(driver, q);

    // Pick a seeded workout of SELF for liveExerciseId ~1 year before NOW_MS
    // so dozens of strictly later workouts containing liveExerciseId are
    // read and recomputed on each edit.
    const row = await store.read((q) =>
      q.get(
        `SELECT s.id AS set_id, w.id AS workout_id, w.started_at
         FROM exercise_entries e
         JOIN workouts w ON w.id = e.workout_id
         JOIN sets s ON s.entry_id = e.id
         WHERE e.owner_id = ?
           AND e.exercise_id = ?
           AND +w.owner_id = ?
           AND w.started_at_ms <= ?
           AND s.completed_at IS NOT NULL
         ORDER BY w.started_at_ms DESC
         LIMIT 1`,
        [SELF, liveExerciseId, SELF, NOW_MS - 365 * DAY_MS],
      ),
    );
    const historicalSetId = String(row?.set_id);
    const laterCount = (
      await readExerciseWorkoutsFrom(driver, {
        ownerId: SELF,
        exerciseId: liveExerciseId,
        fromStartedAt: String(row?.started_at),
        excludeWorkoutId: String(row?.workout_id),
      })
    ).length;
    expect(laterCount).toBeGreaterThan(25);

    const samples: number[] = [];
    for (let i = 0; i < 40; i++) {
      const weightG = i % 2 === 0 ? 250_000 : 60_000;
      const started = performance.now();
      await store.transaction(async (tx) => {
        const existing = await tx.getSet(historicalSetId);
        if (!existing) throw new Error("missing historical set");
        await patchSetAndRecomputeExercisePrs(tx, writer, existing, {
          patch: { weightG },
          alwaysIncludePrKinds: false,
          loadPriorBest,
          loadExerciseWorkoutsFrom,
        });
      });
      samples.push(performance.now() - started);
    }
    timings.editHistoricalSetWithPrMs = Number(p95(samples).toFixed(3));
    expect(p95(samples)).toBeLessThan(BUDGET_HISTORICAL_PR_EDIT_MS);
  });

  it(`opens the friends screen from cache, p95 < ${BUDGET_FRIENDS_SCREEN_MS} ms`, async () => {
    const samples: number[] = [];
    let friendsWithHistory = 0;
    let liveFriends = 0;
    for (let i = 0; i < SAMPLES; i++) {
      const started = performance.now();
      const overview = await store.getFriendsOverview({ nowMs: NOW_MS });
      samples.push(performance.now() - started);
      friendsWithHistory = overview.friends.filter((f) => f.lastWorkout).length;
      liveFriends = overview.friends.filter(
        (f) => f.activity.kind === "training_now",
      ).length;
    }
    expect(friendsWithHistory).toBe(FRIENDS.length);
    const sample = await store.getFriendsOverview({ nowMs: NOW_MS });
    for (const friend of sample.friends) {
      expect(friend.lastWorkout?.prSets.length).toBe(ENTRIES_PER_WORKOUT);
      expect(friend.lastWorkout?.prSets[0]?.reactions).toHaveLength(1);
    }
    expect(liveFriends).toBe(2);
    timings.friendsScreenMs = Number(p95(samples).toFixed(3));
    expect(p95(samples)).toBeLessThan(BUDGET_FRIENDS_SCREEN_MS);
  });

  it(`loads a friend profile, paginated history, and recent activity within budgets`, async () => {
    const friendId = FRIENDS[0] as Uuid;
    const profileSamples: number[] = [];
    const pageSamples: number[] = [];
    const recentSamples: number[] = [];

    const firstProfile = await store.getFriendProfile({
      friendId,
      nowMs: NOW_MS,
      limit: 20,
    });
    expect(firstProfile).not.toBeNull();
    expect(firstProfile?.stats.totalWorkouts).toBeGreaterThan(500);
    expect(firstProfile?.topExercisePrs.length).toBe(10);
    expect(firstProfile?.nextCursor).not.toBeNull();

    for (let i = 0; i < 40; i++) {
      const t0 = performance.now();
      const profile = await store.getFriendProfile({
        friendId,
        nowMs: NOW_MS,
        limit: 20,
      });
      profileSamples.push(performance.now() - t0);
      expect(profile?.workouts).toHaveLength(20);

      const t1 = performance.now();
      const page = await store.getFriendWorkouts({
        friendId,
        limit: 20,
        cursor: firstProfile?.nextCursor,
      });
      pageSamples.push(performance.now() - t1);
      expect(page.workouts).toHaveLength(20);

      const t2 = performance.now();
      const recent = await store.getRecentFriendActivity({
        nowMs: NOW_MS,
        days: 14,
        limit: 20,
      });
      recentSamples.push(performance.now() - t2);
      expect(recent.items).toHaveLength(20);
    }

    timings.friendProfileMs = Number(p95(profileSamples).toFixed(3));
    timings.friendHistoryPageMs = Number(p95(pageSamples).toFixed(3));
    timings.recentFriendActivityMs = Number(p95(recentSamples).toFixed(3));

    expect(p95(profileSamples)).toBeLessThan(BUDGET_FRIEND_PROFILE_MS);
    expect(p95(pageSamples)).toBeLessThan(BUDGET_FRIEND_HISTORY_PAGE_MS);
    expect(p95(recentSamples)).toBeLessThan(BUDGET_RECENT_FRIEND_ACTIVITY_MS);
  });

  it(`loads self home, paginated self history, and exercise progress on 50k sets within budgets`, async () => {
    const driver = createNodeSqliteDriver(db);
    const selfHomeSamples: number[] = [];
    const selfHistoryPageSamples: number[] = [];
    const exerciseProgressSamples: number[] = [];

    const firstPage = await readSelfWorkouts(driver, {
      ownerId: SELF,
      limit: 20,
    });
    expect(firstPage.workouts).toHaveLength(20);
    expect(firstPage.nextCursor).not.toBeNull();

    for (let i = 0; i < 40; i++) {
      const t0 = performance.now();
      const home = await readSelfHome(driver, {
        ownerId: SELF,
        nowMs: NOW_MS,
        recentWorkoutsLimit: 5,
      });
      // Home also reads your routines, to offer today's.
      await readRoutines(driver, { ownerId: SELF });
      selfHomeSamples.push(performance.now() - t0);
      expect(home.stats.totalWorkouts).toBeGreaterThan(500);

      const t1 = performance.now();
      const page = await readSelfWorkouts(driver, {
        ownerId: SELF,
        limit: 20,
        cursor: firstPage.nextCursor,
      });
      selfHistoryPageSamples.push(performance.now() - t1);
      expect(page.workouts).toHaveLength(20);

      const t2 = performance.now();
      const progress = await readExerciseProgress(driver, {
        ownerId: SELF,
        exerciseId: liveExerciseId,
        nowMs: NOW_MS,
        range: "all",
      });
      exerciseProgressSamples.push(performance.now() - t2);
      expect(progress.points.length).toBeGreaterThan(50);
    }

    timings.selfHomeMs = Number(p95(selfHomeSamples).toFixed(3));
    timings.selfHistoryPageMs = Number(p95(selfHistoryPageSamples).toFixed(3));
    timings.exerciseProgressMs = Number(
      p95(exerciseProgressSamples).toFixed(3),
    );

    expect(p95(selfHomeSamples)).toBeLessThan(BUDGET_SELF_HOME_MS);
    expect(p95(selfHistoryPageSamples)).toBeLessThan(
      BUDGET_SELF_HISTORY_PAGE_MS,
    );
    expect(p95(exerciseProgressSamples)).toBeLessThan(
      BUDGET_EXERCISE_PROGRESS_MS,
    );
  });

  it(`reads friend compare and group leaderboards on 49k sets within budget`, async () => {
    const driver = createNodeSqliteDriver(db);
    const friendId = FRIENDS[0] as Uuid;

    // Warm up SQLite page cache and JS JIT before recording samples.
    for (let i = 0; i < 3; i++) {
      await readFriendCompare(driver, {
        selfId: SELF,
        friendId,
        nowMs: NOW_MS,
        range: "30d",
      });
      await readFriendCompare(driver, {
        selfId: SELF,
        friendId,
        nowMs: NOW_MS,
        range: "all",
      });
      await readGroupExerciseLeaderboard(driver, {
        exerciseId: liveExerciseId,
        nowMs: NOW_MS,
        range: "all",
      });
      await readGroupActivityLeaderboard(driver, {
        nowMs: NOW_MS,
        days: 30,
      });
    }

    const compare30dSamples: number[] = [];
    const compareAllSamples: number[] = [];
    const exerciseBoardSamples: number[] = [];
    const activityBoardSamples: number[] = [];

    for (let i = 0; i < 100; i++) {
      const t0 = performance.now();
      const cmp30 = await readFriendCompare(driver, {
        selfId: SELF,
        friendId,
        nowMs: NOW_MS,
        range: "30d",
      });
      compare30dSamples.push(performance.now() - t0);
      expect(cmp30.self.workoutCount).toBeGreaterThan(0);
      expect(cmp30.sharedExercises.length).toBeGreaterThan(0);

      const t2 = performance.now();
      const exBoard = await readGroupExerciseLeaderboard(driver, {
        exerciseId: liveExerciseId,
        nowMs: NOW_MS,
        range: "all",
      });
      exerciseBoardSamples.push(performance.now() - t2);
      expect(exBoard.entries).toHaveLength(owners.length);

      const t3 = performance.now();
      const actBoard = await readGroupActivityLeaderboard(driver, {
        nowMs: NOW_MS,
        days: 30,
      });
      activityBoardSamples.push(performance.now() - t3);
      expect(actBoard.entries).toHaveLength(owners.length);
    }

    for (let i = 0; i < 40; i++) {
      const t1 = performance.now();
      const cmpAll = await readFriendCompare(driver, {
        selfId: SELF,
        friendId,
        nowMs: NOW_MS,
        range: "all",
      });
      compareAllSamples.push(performance.now() - t1);
      expect(cmpAll.self.workoutCount).toBeGreaterThan(500);
      expect(cmpAll.sharedExercises.length).toBeGreaterThan(0);
    }

    timings.compare30dMs = Number(p95(compare30dSamples).toFixed(3));
    timings.compareAllMs = Number(p95(compareAllSamples).toFixed(3));
    timings.exerciseLeaderboardMs = Number(
      p95(exerciseBoardSamples).toFixed(3),
    );
    timings.activityLeaderboardMs = Number(
      p95(activityBoardSamples).toFixed(3),
    );

    expect(p95(compare30dSamples)).toBeLessThan(BUDGET_COMPARE_30D_MS);
    expect(p95(compareAllSamples)).toBeLessThan(BUDGET_COMPARE_ALL_MS);
    expect(p95(exerciseBoardSamples)).toBeLessThan(BUDGET_LEADERBOARD_MS);
    expect(p95(activityBoardSamples)).toBeLessThan(BUDGET_LEADERBOARD_MS);
  }, 30_000);

  it("reads achievements, recaps and boosts within budgets, through indexes only", async () => {
    const driver = createNodeSqliteDriver(db);
    const month = { kind: "month", year: 2026, month: 11 } as const;
    const year = { kind: "year", year: 2026 } as const;
    const latest = await readSelfWorkouts(driver, { ownerId: SELF, limit: 1 });
    const workoutId = latest.workouts[0]?.id as Uuid;
    const own = { ownerId: SELF, nowMs: NOW_MS };
    const reads: ReadonlyArray<
      [
        name: string,
        budgetMs: number,
        read: (q: SqlDatabase) => Promise<unknown>,
      ]
    > = [
      [
        "achievementsMs",
        BUDGET_ACHIEVEMENTS_MS,
        (q) => readAchievements(q, own),
      ],
      [
        "friendAchievementsMs",
        BUDGET_ACHIEVEMENTS_MS,
        (q) =>
          readAchievements(q, { ownerId: FRIENDS[0] as Uuid, nowMs: NOW_MS }),
      ],
      [
        "newAchievementsMs",
        BUDGET_NEW_ACHIEVEMENTS_MS,
        (q) => readAchievementsEarnedByWorkout(q, { ...own, workoutId }),
      ],
      ["boostsMs", BUDGET_BOOSTS_MS, (q) => readBoosts(q, own)],
      [
        "monthRecapMs",
        BUDGET_MONTH_RECAP_MS,
        (q) => readRecap(q, { ...own, period: month }),
      ],
      [
        "yearRecapMs",
        BUDGET_YEAR_RECAP_MS,
        (q) => readRecap(q, { ...own, period: year }),
      ],
      [
        "groupYearRecapMs",
        BUDGET_GROUP_YEAR_RECAP_MS,
        (q) => readGroupRecap(q, { period: year, nowMs: NOW_MS }),
      ],
    ];

    const achievements = await readAchievements(driver, own);
    expect(
      achievements.find((a) => a.id === "workouts")?.value,
    ).toBeGreaterThan(500);
    const group = await readGroupRecap(driver, { period: year, nowMs: NOW_MS });
    expect(group.members.every((m) => m.recap.totals.workouts > 150)).toBe(
      true,
    );

    for (const [name, budgetMs, read] of reads) {
      const samples: number[] = [];
      for (let i = 0; i < 43; i++) {
        const started = performance.now();
        await read(driver);
        // The first three warm the page cache and the JIT.
        if (i >= 3) samples.push(performance.now() - started);
      }
      timings[name] = Number(p95(samples).toFixed(3));
      expect(p95(samples), name).toBeLessThan(budgetMs);

      const statements = new Set<string>();
      await read({
        ...driver,
        get: (sql, params) => {
          statements.add(sql);
          return driver.get(sql, params);
        },
        all: (sql, params) => {
          statements.add(sql);
          return driver.all(sql, params);
        },
      });
      for (const sql of statements) {
        const placeholders = (sql.match(/\?/g) ?? []).map(() => "x");
        const plan = db
          .prepare(`EXPLAIN QUERY PLAN ${sql}`)
          .all(...placeholders) as { detail: string }[];
        for (const { detail } of plan) {
          expect(detail, sql).not.toMatch(
            /^SCAN\s+(?!(?:owners|sync_meta|entry_totals)\b)/,
          );
        }
      }
    }
  }, 60_000);

  it(`reads custom and recent exercises for the picker, p95 < ${BUDGET_EXERCISE_PICKER_SQL_MS} ms`, async () => {
    const driver = createNodeSqliteDriver(db);
    const customSamples: number[] = [];
    const recentSamples: number[] = [];
    for (let i = 0; i < SAMPLES; i++) {
      const t0 = performance.now();
      const custom = await readCustomExercises(driver, SELF);
      customSamples.push(performance.now() - t0);
      expect(custom).toHaveLength(25);

      const t1 = performance.now();
      const recent = await readRecentExerciseIds(driver, SELF, 20);
      recentSamples.push(performance.now() - t1);
      expect(recent).toHaveLength(20);
    }
    timings.readCustomExercisesMs = Number(p95(customSamples).toFixed(3));
    timings.readRecentExerciseIdsMs = Number(p95(recentSamples).toFixed(3));
    expect(p95(customSamples)).toBeLessThan(BUDGET_EXERCISE_PICKER_SQL_MS);
    expect(p95(recentSamples)).toBeLessThan(BUDGET_EXERCISE_PICKER_SQL_MS);
  });

  it(`opens the routines screen from cache, p95 < ${BUDGET_ROUTINES_SCREEN_MS} ms`, async () => {
    const driver = createNodeSqliteDriver(db);
    const samples: number[] = [];
    for (let i = 0; i < SAMPLES; i++) {
      const started = performance.now();
      const view = await readRoutines(driver, { ownerId: SELF });
      samples.push(performance.now() - started);
      expect(view.folders).toHaveLength(5);
      expect(view.routines).toHaveLength(25);
    }
    timings.routinesScreenMs = Number(p95(samples).toFixed(3));
    expect(p95(samples)).toBeLessThan(BUDGET_ROUTINES_SCREEN_MS);
  });

  it(`pulls and applies one changed friend workout, p95 < ${BUDGET_PULL_WORKOUT_MS} ms`, async () => {
    const samples: number[] = [];
    for (let i = 0; i < SAMPLES; i++) {
      const workout: PullWorkout = {
        ...friendWorkout,
        title: `Upper ${i}`,
        updatedAt: iso(NOW_MS + i * 1000),
      };
      const page: PullResponse = {
        serverTime: iso(NOW_MS),
        owners,
        profile: null,
        workouts: [workout],
        customExercises: [],
        routines: [],
        routineFolders: [],
        bodyWeights: [],
        people: [],
        deleted: [],
        cursor: `bench-${i}`,
        hasMore: false,
        reset: false,
      };
      const started = performance.now();
      await store.transaction((tx) =>
        applyPullPageInTx(tx, page, {
          wasNoCursor: false,
          serverClockOffsetMs: 0,
          nowMs: 0,
          generateId: () => crypto.randomUUID(),
        }),
      );
      samples.push(performance.now() - started);
    }
    const stored = await store.read((q) =>
      q.get("SELECT title FROM workouts WHERE id = ?", [friendWorkout.id]),
    );
    expect(stored?.title).toBe(`Upper ${SAMPLES - 1}`);
    timings.pullWorkoutMs = Number(p95(samples).toFixed(3));
    expect(p95(samples)).toBeLessThan(BUDGET_PULL_WORKOUT_MS);
  });

  it("keeps WAL bounded over a long session with idle checkpoints and empties on background", async () => {
    // Truncate the seed WAL first so the session starts clean.
    await store.onBackground();
    const walSize = () => {
      const p = `${dbPath}-wal`;
      return existsSync(p) ? statSync(p).size : 0;
    };
    expect(walSize()).toBe(0);

    const writer = createLocalWriter({ ownerId: SELF, generateId: id });
    let peakWalBytes = 0;
    // 20 workouts x 25 sets = 500 live sets with a PASSIVE checkpoint between
    // workouts, matching the idle timer firing between sets/workouts.
    for (let w = 0; w < 20; w++) {
      for (let s = 0; s < 25; s++) {
        await store.transaction((tx) =>
          writer.createSet(tx, id(), {
            workoutId: liveWorkoutId,
            entryId: liveEntryId,
            position: SAMPLES + w * 25 + s,
            weightG: 100_000,
            reps: 5,
            completedAt: iso(NOW_MS + (w * 25 + s) * 60_000),
          }),
        );
        peakWalBytes = Math.max(peakWalBytes, walSize());
      }
      const cp = await store.checkpointNow("PASSIVE");
      expect(cp.busy).toBe(false);
    }
    const walAfterSessionBytes = walSize();
    const bg = await store.onBackground();
    expect(bg.busy).toBe(false);
    const walAfterBackgroundBytes = walSize();

    timings.longSessionPeakWalKiB = Number((peakWalBytes / 1024).toFixed(1));
    timings.longSessionEndWalKiB = Number(
      (walAfterSessionBytes / 1024).toFixed(1),
    );
    expect(peakWalBytes).toBeLessThan(8 * 1024 * 1024);
    expect(walAfterBackgroundBytes).toBe(0);
  });

  it("reads a workout's reactions and comments and the activity list within budgets", async () => {
    // About three years of a chatty group: every workout of yours has a
    // reaction and two comments from each friend. Rolled back at the end.
    const stranger = id();
    const authors = [...FRIENDS, stranger];
    db.exec("BEGIN");
    try {
      const mine = db
        .prepare(
          "SELECT id, started_at_ms AS at FROM workouts WHERE owner_id = ? ORDER BY started_at_ms",
        )
        .all(SELF) as { id: string; at: number }[];
      const reaction = db.prepare(
        `INSERT INTO reactions (id, owner_id, target_owner_id, updated_at, updated_at_ms, workout_id, set_id, emoji)
         VALUES (?, ?, ?, ?, ?, ?, NULL, '🔥')`,
      );
      const comment = db.prepare(
        `INSERT INTO comments (id, owner_id, target_owner_id, workout_id, text, created_at, created_at_ms)
         VALUES (?, ?, ?, ?, 'Strong session', ?, ?)`,
      );
      for (const workout of mine) {
        for (const author of authors) {
          const at = Number(workout.at) + 3_600_000;
          reaction.run(id(), author, SELF, iso(at), at, workout.id);
          for (let i = 0; i < 2; i++)
            comment.run(id(), author, SELF, workout.id, iso(at + i), at + i);
        }
      }
      // You answer on every workout of a friend, and they answer you.
      const theirs = db
        .prepare(
          "SELECT id, started_at_ms AS at FROM workouts WHERE owner_id = ?",
        )
        .all(FRIENDS[0] as string) as { id: string; at: number }[];
      for (const { id: workoutId, at: startedAt } of theirs)
        for (const [i, by] of [SELF, FRIENDS[0] as string].entries()) {
          const at = Number(startedAt) + 3_600_000 + i;
          comment.run(id(), by, FRIENDS[0] as string, workoutId, iso(at), at);
        }
      db.prepare(
        "INSERT INTO people (user_id, display_name) VALUES (?, 'Robin')",
      ).run(stranger);
      // A month unread, which is far more than anyone leaves.
      db.prepare("UPDATE sync_meta SET activity_seen_ms = ?").run(
        NOW_MS - 30 * DAY_MS,
      );

      const statements = new Set<string>();
      const driver = createNodeSqliteDriver(db);
      const recording: SqlDatabase = {
        ...driver,
        get: (sql, params) => {
          statements.add(sql);
          return driver.get(sql, params);
        },
        all: (sql, params) => {
          statements.add(sql);
          return driver.all(sql, params);
        },
      };
      const socialSamples: number[] = [];
      const activitySamples: number[] = [];
      const inboxSamples: number[] = [];
      const countSamples: number[] = [];
      const inboxOptions = { ownerId: SELF, nowMs: NOW_MS };
      for (let i = 0; i < SAMPLES; i++) {
        const workout = mine[(i * 7) % mine.length];
        if (!workout) throw new Error("no workouts");
        const t0 = performance.now();
        const social = await readWorkoutSocial(recording, {
          workoutId: workout.id,
          viewerId: SELF,
        });
        socialSamples.push(performance.now() - t0);
        expect(social?.comments).toHaveLength(authors.length * 2);
        expect(social?.reactions.map((r) => r.displayName)).toContain("Robin");

        const t1 = performance.now();
        const activity = await readIncomingActivity(recording, {
          ownerId: SELF,
          limit: 30,
        });
        activitySamples.push(performance.now() - t1);
        expect(activity.items).toHaveLength(30);
        expect(activity.unreadCount).toBeGreaterThan(0);

        const t2 = performance.now();
        const inbox = await readInbox(driver, inboxOptions);
        inboxSamples.push(performance.now() - t2);
        const t3 = performance.now();
        const count = await readInboxUnreadCount(driver, inboxOptions);
        countSamples.push(performance.now() - t3);
        expect(count).toBe(inbox.unreadCount);
        expect(inbox.items.some((x) => x.kind === "answer")).toBe(true);
      }
      timings.workoutSocialMs = Number(p95(socialSamples).toFixed(3));
      timings.incomingActivityMs = Number(p95(activitySamples).toFixed(3));
      timings.inboxMs = Number(p95(inboxSamples).toFixed(3));
      timings.inboxCountMs = Number(p95(countSamples).toFixed(3));
      expect(p95(inboxSamples)).toBeLessThan(BUDGET_INBOX_MS);
      expect(p95(countSamples)).toBeLessThan(BUDGET_INBOX_COUNT_MS);
      expect(p95(socialSamples)).toBeLessThan(BUDGET_WORKOUT_SOCIAL_MS);
      expect(p95(activitySamples)).toBeLessThan(BUDGET_INCOMING_ACTIVITY_MS);

      for (const sql of statements) {
        const plan = db
          .prepare(`EXPLAIN QUERY PLAN ${sql}`)
          .all(...(sql.match(/\?/g) ?? []).map(() => "x")) as {
          detail: string;
        }[];
        for (const { detail } of plan) {
          const isForbiddenScan =
            /^SCAN\s+/.test(detail) &&
            !/^SCAN\s+(?:owners|sync_meta|CONSTANT ROW)\b/.test(detail);
          expect(isForbiddenScan, `${detail}\n  in ${sql}`).toBe(false);
        }
      }
    } finally {
      db.exec("ROLLBACK");
    }
  });

  it("answers every friends-screen query with an index search, never a table scan", async () => {
    const statements: string[] = [];
    const driver = createNodeSqliteDriver(db);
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
    const { readFriendsOverview } = await import("./friends.ts");
    await readFriendsOverview(recording, { nowMs: NOW_MS });
    await readPriorExercisePrBests(recording, {
      ownerId: SELF,
      exerciseId: liveExerciseId,
      beforeStartedAt: iso(NOW_MS),
      excludeWorkoutId: liveWorkoutId,
    });
    await readExerciseWorkoutsFrom(recording, {
      ownerId: SELF,
      exerciseId: liveExerciseId,
      fromStartedAt: iso(NOW_MS),
      excludeWorkoutId: liveWorkoutId,
    });
    const profileStatements: string[] = [];
    const profileRecording: SqlDatabase = {
      ...driver,
      get: (sql, params) => {
        profileStatements.push(sql);
        return driver.get(sql, params);
      },
      all: (sql, params) => {
        profileStatements.push(sql);
        return driver.all(sql, params);
      },
    };
    const profile = await readFriendProfile(profileRecording, {
      friendId: FRIENDS[0] as Uuid,
      nowMs: NOW_MS,
      limit: 20,
    });
    await readFriendWorkouts(profileRecording, {
      friendId: FRIENDS[0] as Uuid,
      limit: 20,
      cursor: profile?.nextCursor,
    });
    await readRecentFriendActivity(profileRecording, {
      nowMs: NOW_MS,
      days: 14,
      limit: 20,
    });
    await readRoutines(profileRecording, { ownerId: SELF });
    await readRoutine(profileRecording, {
      ownerId: SELF,
      routineId: sampleRoutineId,
    });

    const selfStatements: string[] = [];
    const selfRecording: SqlDatabase = {
      ...driver,
      get: (sql, params) => {
        selfStatements.push(sql);
        return driver.get(sql, params);
      },
      all: (sql, params) => {
        selfStatements.push(sql);
        return driver.all(sql, params);
      },
    };
    const selfHome = await readSelfHome(selfRecording, {
      ownerId: SELF,
      nowMs: NOW_MS,
      recentWorkoutsLimit: 5,
    });
    const selfPage = await readSelfWorkouts(selfRecording, {
      ownerId: SELF,
      limit: 20,
    });
    await readSelfWorkouts(selfRecording, {
      ownerId: SELF,
      limit: 20,
      cursor: selfPage.nextCursor,
    });
    if (selfHome.recentWorkouts[0]) {
      await readSelfWorkoutDetail(selfRecording, {
        ownerId: SELF,
        workoutId: selfHome.recentWorkouts[0].id,
      });
    }
    await readExerciseProgress(selfRecording, {
      ownerId: SELF,
      exerciseId: liveExerciseId,
      nowMs: NOW_MS,
      range: "all",
    });

    for (const sql of new Set(selfStatements)) {
      const placeholders = (sql.match(/\?/g) ?? []).map(() => "x");
      const plan = db
        .prepare(`EXPLAIN QUERY PLAN ${sql}`)
        .all(...placeholders) as { detail: string }[];
      for (const { detail } of plan) {
        const isForbiddenScan =
          /^SCAN\s+/.test(detail) &&
          !/^SCAN\s+(?:owners|sync_meta)\b/.test(detail);
        expect(isForbiddenScan, `${detail}\n  in ${sql}`).toBe(false);
        if (sql.includes("exercise_entries_owner_exercise")) {
          expect(detail, sql).not.toContain("TEMP B-TREE");
        }
        if (
          sql.includes("workouts_owner_finished") &&
          sql.includes("ORDER BY started_at_ms DESC")
        ) {
          expect(detail, sql).not.toContain("TEMP B-TREE FOR ORDER BY");
        }
      }
    }

    for (const sql of new Set(profileStatements)) {
      const placeholders = (sql.match(/\?/g) ?? []).map(() => "x");
      const plan = db
        .prepare(`EXPLAIN QUERY PLAN ${sql}`)
        .all(...placeholders) as { detail: string }[];
      for (const { detail } of plan) {
        // Alias-aware check: catches `SCAN w`, `SCAN s`, `SCAN workouts`, etc.
        const isForbiddenScan =
          /^SCAN\s+/.test(detail) &&
          !/^SCAN\s+(?:owners|sync_meta)\b/.test(detail);
        expect(isForbiddenScan, `${detail}\n  in ${sql}`).toBe(false);
        if (detail.includes("workouts_owner_in_progress")) {
          expect(detail, sql).toContain("updated_at_ms>?");
        }
        if (
          sql.includes("workouts_owner_finished") &&
          sql.includes("ORDER BY started_at_ms DESC")
        ) {
          expect(detail, sql).not.toContain("TEMP B-TREE FOR ORDER BY");
        }
      }
    }
    for (const sql of new Set(statements)) {
      const placeholders = (sql.match(/\?/g) ?? []).map(() => "x");
      const plan = db
        .prepare(`EXPLAIN QUERY PLAN ${sql}`)
        .all(...placeholders) as { detail: string }[];
      for (const { detail } of plan) {
        const isForbiddenScan =
          /^SCAN\s+/.test(detail) &&
          !/^SCAN\s+(?:owners|sync_meta)\b/.test(detail);
        expect(isForbiddenScan, `${detail}\n  in ${sql}`).toBe(false);
        // Seeking workouts_owner_started by owner alone reads a friend's
        // whole history. Only range lookups on it are allowed.
        expect(
          detail.includes("workouts_owner_started (owner_id=?)"),
          `${detail}\n  in ${sql}`,
        ).toBe(false);
        // In-progress workouts are read by update-time range, never all of
        // a friend's unfinished rows.
        if (detail.includes("workouts_owner_in_progress")) {
          expect(detail, sql).toContain("updated_at_ms>?");
        }
        // The same goes for finished workouts, except the LIMIT 1 lookup of
        // the newest start time, which stops at the first row.
        if (!sql.includes("LIMIT 1")) {
          expect(
            detail.includes("workouts_owner_finished (owner_id=?)"),
            `${detail}\n  in ${sql}`,
          ).toBe(false);
        }
      }
    }
  });
});
