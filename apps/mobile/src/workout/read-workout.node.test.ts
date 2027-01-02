import { DatabaseSync } from "node:sqlite";
import {
  ANY_SIDE_LOGGED_SQL,
  createLocalWriter,
  type SqlDatabase,
  SqliteSyncStore,
  type SqlRow,
  type SqlValue,
  settleSides,
  type Uuid,
} from "@lite/core";
import { describe, expect, it } from "vitest";
import { expoSqliteDriver } from "../data/expo-sqlite-driver";
import { fakeExpoDatabase } from "../data/fake-expo-database";
import { type LastSet, readLastTime, readLastTimeBatch } from "./last-time";
import { isDone } from "./parts";
import {
  createActiveWorkoutHistoryCache,
  readActiveWorkout,
  readRunningWorkout,
  shouldInvalidateWorkoutHistory,
  type WorkoutView,
} from "./read-workout";
import { createSetActions } from "./set-actions";

const ME: Uuid = "0193c8a1-0000-7000-8000-000000000001";
const FRIEND: Uuid = "0193c8a1-0000-7000-8000-000000000002";
const BENCH: Uuid = "0193c8a1-0000-7000-8000-0000000000b1";
const SQUAT: Uuid = "0193c8a1-0000-7000-8000-0000000000b2";
const CURL: Uuid = "0193c8a1-0000-7000-8000-0000000000b3";
const PULLUP: Uuid = "0193c8a1-0000-7000-8000-0000000000b4";
const ROW: Uuid = "0193c8a1-0000-7000-8000-0000000000b5";

let idCounter = 0;
const nextId = (): Uuid =>
  `0193c8a1-0000-7000-8000-${String(++idCounter).padStart(12, "0")}`;

interface RecordedQuery {
  sql: string;
  params: readonly SqlValue[];
}

function spyDb(db: SqlDatabase) {
  const queries: RecordedQuery[] = [];
  const wrapped: SqlDatabase = {
    exec: (sql) => db.exec(sql),
    run: (sql, params) => db.run(sql, params),
    get: (sql, params) => {
      queries.push({ sql, params: params ?? [] });
      return db.get(sql, params);
    },
    all: (sql, params) => {
      queries.push({ sql, params: params ?? [] });
      return db.all(sql, params);
    },
  };
  return {
    db: wrapped,
    queries,
    clear: () => {
      queries.length = 0;
    },
  };
}

/** Reference implementation matching the original unbatched per-entry SQL. */
async function readActiveWorkoutReference(
  db: SqlDatabase,
  ownerId: Uuid,
): Promise<WorkoutView | null> {
  const workout = await db.get<{
    id: Uuid;
    routineId: Uuid | null;
    title: string;
    notes: string | null;
    startedAt: string;
    private: number;
  }>(
    `SELECT id, routine_id AS routineId, title, notes, started_at AS startedAt, private FROM workouts
     WHERE owner_id = ? AND finished_at IS NULL
     ORDER BY started_at_ms DESC, id DESC LIMIT 1`,
    [ownerId],
  );
  if (!workout) return null;
  const entries = await db.all<{
    id: Uuid;
    exerciseId: Uuid;
    supersetGroup: number | null;
    restSeconds: number | null;
    notes: string | null;
    lastingNote: string | null;
    sides: 1 | 2 | null;
  }>(
    `SELECT e.id, e.exercise_id AS exerciseId, e.superset_group AS supersetGroup, e.rest_seconds AS restSeconds, e.notes, e.sides, n.text AS lastingNote
     FROM exercise_entries e
     LEFT JOIN exercise_notes n ON n.owner_id = ? AND n.exercise_id = e.exercise_id
     WHERE e.workout_id = ? ORDER BY e.position, e.id`,
    [ownerId, workout.id],
  );
  const sets = await db.all<{
    id: Uuid;
    entryId: Uuid;
    type: string;
    side: "left" | "right" | "leftOnly" | "rightOnly" | null;
    weightG: number | null;
    reps: number | null;
    durationS: number | null;
    completedAt: string | null;
    otherWeightG: number | null;
    otherReps: number | null;
    otherCompletedAt: string | null;
    prKinds: unknown;
  }>(
    `SELECT id, entry_id AS entryId, type, side, weight_g AS weightG, reps, duration_s AS durationS, completed_at AS completedAt,
       other_weight_g AS otherWeightG, other_reps AS otherReps, other_completed_at AS otherCompletedAt,
       pr_kinds_json AS prKinds
     FROM sets WHERE workout_id = ? ORDER BY position, id`,
    [workout.id],
  );
  const unsynced = await db.get<{ n: number }>(
    `SELECT COUNT(DISTINCT o.row_id) AS n FROM outbox o JOIN sets s ON s.id = o.row_id
     WHERE o.entity = 'set' AND s.workout_id = ? AND ${ANY_SIDE_LOGGED_SQL}`,
    [workout.id],
  );
  const views = [];
  for (const e of entries) {
    const rawLast = await db.all<LastSet>(
      `SELECT type, side, weight_g AS weightG, reps, completed_at AS completedAt,
         other_weight_g AS otherWeightG, other_reps AS otherReps, other_completed_at AS otherCompletedAt,
         duration_s AS durationS
       FROM sets s
       WHERE ${ANY_SIDE_LOGGED_SQL} AND entry_id = (
         SELECT e.id FROM exercise_entries e JOIN workouts w ON w.id = e.workout_id
         WHERE e.owner_id = ? AND e.exercise_id = ? AND e.workout_id <> ?
           AND EXISTS (SELECT 1 FROM sets s WHERE s.entry_id = e.id AND ${ANY_SIDE_LOGGED_SQL})
         ORDER BY w.started_at_ms DESC, e.position DESC
         LIMIT 1)
       ORDER BY position, id`,
      [ownerId, e.exerciseId, workout.id],
    );
    const lastTime = rawLast.map(
      (s) => ({ ...s, ...settleSides(s) }) as LastSet,
    );
    const own = await db.all<{ weightG: number }>(
      `WITH own AS (
         SELECT weight_g, other_weight_g FROM sets WHERE entry_id IN (
           SELECT id FROM exercise_entries WHERE owner_id = ? AND exercise_id = ?))
       SELECT weight_g AS weightG FROM own WHERE weight_g != 0
       UNION SELECT other_weight_g FROM own WHERE other_weight_g != 0`,
      [ownerId, e.exerciseId],
    );
    views.push({
      ...e,
      sets: sets
        .filter((s) => s.entryId === e.id)
        .map(({ entryId: _, prKinds, ...s }) => ({
          ...s,
          prKinds:
            typeof prKinds === "string" && prKinds.length > 0
              ? (JSON.parse(prKinds) as string[])
              : [],
        })),
      lastTime,
      ownWeightsG: own.map((w) => w.weightG).sort((a, b) => a - b),
    });
  }
  return {
    ...workout,
    private: workout.private === 1,
    entries: views,
    unsynced: unsynced?.n ?? 0,
  };
}

async function openTestDb() {
  const raw = new DatabaseSync(":memory:");
  const db: SqlDatabase = expoSqliteDriver(fakeExpoDatabase(raw));
  const store = await SqliteSyncStore.open(db);
  const writerFor = (ownerId: Uuid) =>
    createLocalWriter({ ownerId, generateId: nextId });
  const writer = writerFor(ME);
  const actions = createSetActions({ writer, db });
  return { raw, db, store, writer, writerFor, actions };
}

describe("readActiveWorkout parity and batching", () => {
  it("matches unbatched reference across duplicates, split sets, help weights, zeros/nulls, tie-breaks and cross-owner rows", async () => {
    const { store, writer, writerFor, actions } = await openTestDb();
    const friendWriter = writerFor(FRIEND);

    // 1. Historical finished workout with negative help weights, zeros, nulls, and split sets.
    const w1 = nextId();
    const t1 = "2026-12-01T09:00:00.000Z";
    await store.transaction(async (tx) => {
      await writer.createWorkout(tx, w1, { title: "Past 1", startedAt: t1 });
      const eBench = nextId();
      await writer.createEntry(tx, eBench, {
        workoutId: w1,
        exerciseId: BENCH,
        position: 0,
      });
      await writer.createSet(tx, nextId(), {
        workoutId: w1,
        entryId: eBench,
        position: 0,
        weightG: 60_000,
        reps: 8,
        completedAt: t1,
      });
      await writer.createSet(tx, nextId(), {
        workoutId: w1,
        entryId: eBench,
        position: 1,
        weightG: 0,
        reps: 10,
        completedAt: t1,
      });
      await writer.createSet(tx, nextId(), {
        workoutId: w1,
        entryId: eBench,
        position: 2,
        weightG: null,
        reps: 12,
        completedAt: null,
      });

      const ePullup = nextId();
      await writer.createEntry(tx, ePullup, {
        workoutId: w1,
        exerciseId: PULLUP,
        position: 1,
      });
      await writer.createSet(tx, nextId(), {
        workoutId: w1,
        entryId: ePullup,
        position: 0,
        weightG: -35_000,
        reps: 10,
        completedAt: t1,
      });
      await writer.createSet(tx, nextId(), {
        workoutId: w1,
        entryId: ePullup,
        position: 1,
        weightG: -20_000,
        reps: 8,
        completedAt: t1,
      });
      await writer.createSet(tx, nextId(), {
        workoutId: w1,
        entryId: ePullup,
        position: 2,
        weightG: 5_000,
        reps: 5,
        completedAt: t1,
      });

      // Split set with only other side logged (unrepaired row: must settle to right and keep both weights).
      const eCurl = nextId();
      await writer.createEntry(tx, eCurl, {
        workoutId: w1,
        exerciseId: CURL,
        position: 2,
      });
      const sCurlSplit = nextId();
      await writer.createSet(tx, sCurlSplit, {
        workoutId: w1,
        entryId: eCurl,
        position: 0,
        side: "left",
        weightG: 20_000,
        reps: 8,
        completedAt: t1,
        otherWeightG: 18_000,
        otherReps: 7,
        otherCompletedAt: t1,
      });
      await writer.createSet(tx, nextId(), {
        workoutId: w1,
        entryId: eCurl,
        position: 1,
        side: "left",
        weightG: 0,
        reps: 8,
        completedAt: null,
        otherWeightG: 0,
        otherReps: 8,
        otherCompletedAt: null,
      });
      await actions.finishWorkout(tx, w1, "2026-12-01T10:00:00.000Z");
      const curlRow = await tx.getSet(sCurlSplit);
      if (curlRow) await tx.upsertSet({ ...curlRow, completedAt: null });
    });

    // 2. Prior workout with BENCH twice (position 0 and position 2): higher position wins.
    //    Also SQUAT with logged set in an unfinished workout (must count as lastTime).
    const w2 = nextId();
    const t2 = "2026-12-05T09:00:00.000Z";
    await store.transaction(async (tx) => {
      await writer.createWorkout(tx, w2, { title: "Past 2", startedAt: t2 });
      const eBenchA = nextId();
      await writer.createEntry(tx, eBenchA, {
        workoutId: w2,
        exerciseId: BENCH,
        position: 0,
      });
      await writer.createSet(tx, nextId(), {
        workoutId: w2,
        entryId: eBenchA,
        position: 0,
        weightG: 65_000,
        reps: 6,
        completedAt: t2,
      });
      const eSquat = nextId();
      await writer.createEntry(tx, eSquat, {
        workoutId: w2,
        exerciseId: SQUAT,
        position: 1,
      });
      await writer.createSet(tx, nextId(), {
        workoutId: w2,
        entryId: eSquat,
        position: 0,
        weightG: 100_000,
        reps: 5,
        completedAt: t2,
      });
      const eBenchB = nextId();
      await writer.createEntry(tx, eBenchB, {
        workoutId: w2,
        exerciseId: BENCH,
        position: 2,
      });
      await writer.createSet(tx, nextId(), {
        workoutId: w2,
        entryId: eBenchB,
        position: 0,
        weightG: 72_500,
        reps: 4,
        completedAt: t2,
      });
    });

    // 3. Newer unfinished workout with unlogged-only entries for BENCH and CURL (must fall back!).
    const w3 = nextId();
    const t3 = "2026-12-08T09:00:00.000Z";
    await store.transaction(async (tx) => {
      await writer.createWorkout(tx, w3, {
        title: "Unlogged attempt",
        startedAt: t3,
      });
      const eBenchEmpty = nextId();
      await writer.createEntry(tx, eBenchEmpty, {
        workoutId: w3,
        exerciseId: BENCH,
        position: 0,
      });
      await writer.createSet(tx, nextId(), {
        workoutId: w3,
        entryId: eBenchEmpty,
        position: 0,
        weightG: 80_000,
        reps: 5,
        completedAt: null,
      });
      const eCurlEmpty = nextId();
      await writer.createEntry(tx, eCurlEmpty, {
        workoutId: w3,
        exerciseId: CURL,
        position: 1,
      });
      // Zero sets under eCurlEmpty.
      void eCurlEmpty;
    });

    // 4. Friend's workout with same exercises and distinct weights (must never leak).
    const wFriend = nextId();
    const tFriend = "2026-12-09T09:00:00.000Z";
    await store.transaction(async (tx) => {
      await friendWriter.createWorkout(tx, wFriend, {
        title: "Friend",
        startedAt: tFriend,
      });
      const eF = nextId();
      await friendWriter.createEntry(tx, eF, {
        workoutId: wFriend,
        exerciseId: BENCH,
        position: 0,
      });
      await friendWriter.createSet(tx, nextId(), {
        workoutId: wFriend,
        entryId: eF,
        position: 0,
        weightG: 140_000,
        reps: 3,
        completedAt: tFriend,
      });
    });

    // 5. Active workout with duplicate BENCH entries + PULLUP + CURL + SQUAT + brand-new ROW.
    const wActive = nextId();
    const tActive = "2026-12-10T09:00:00.000Z";
    await store.transaction(async (tx) => {
      await writer.setExerciseNote(tx, BENCH, "Pin 5");
      await writer.createWorkout(tx, wActive, {
        title: "Today",
        startedAt: tActive,
      });
      const e1 = nextId();
      await writer.createEntry(tx, e1, {
        workoutId: wActive,
        exerciseId: BENCH,
        position: 0,
      });
      await writer.createSet(tx, nextId(), {
        workoutId: wActive,
        entryId: e1,
        position: 0,
        weightG: 75_000,
        reps: 5,
        completedAt: tActive,
      });
      const e2 = nextId();
      await writer.createEntry(tx, e2, {
        workoutId: wActive,
        exerciseId: PULLUP,
        position: 1,
      });
      await writer.createSet(tx, nextId(), {
        workoutId: wActive,
        entryId: e2,
        position: 0,
        weightG: -15_000,
        reps: 10,
        completedAt: null,
      });
      const e3 = nextId();
      await writer.createEntry(tx, e3, {
        workoutId: wActive,
        exerciseId: CURL,
        position: 2,
      });
      await writer.createSet(tx, nextId(), {
        workoutId: wActive,
        entryId: e3,
        position: 0,
        side: "left",
        weightG: 22_000,
        reps: 8,
        completedAt: tActive,
        otherWeightG: 24_000,
        otherReps: 8,
        otherCompletedAt: null,
      });
      const e4 = nextId();
      await writer.createEntry(tx, e4, {
        workoutId: wActive,
        exerciseId: SQUAT,
        position: 3,
      });
      await writer.createSet(tx, nextId(), {
        workoutId: wActive,
        entryId: e4,
        position: 0,
        weightG: 0,
        reps: null,
        completedAt: null,
      });
      const e5 = nextId();
      await writer.createEntry(tx, e5, {
        workoutId: wActive,
        exerciseId: ROW,
        position: 4,
      });
      await writer.createSet(tx, nextId(), {
        workoutId: wActive,
        entryId: e5,
        position: 0,
        weightG: null,
        reps: null,
        completedAt: null,
      });
      // Duplicate BENCH entry in the same active workout with another weight.
      const e6 = nextId();
      await writer.createEntry(tx, e6, {
        workoutId: wActive,
        exerciseId: BENCH,
        position: 5,
      });
      await writer.createSet(tx, nextId(), {
        workoutId: wActive,
        entryId: e6,
        position: 0,
        weightG: 77_500,
        reps: 3,
        completedAt: null,
      });
    });

    const reference = await store.read((d) =>
      readActiveWorkoutReference(d, ME),
    );
    const cache = createActiveWorkoutHistoryCache();
    const cold = await store.read((d) =>
      readActiveWorkout(d, ME, { historyCache: cache }),
    );
    const warm = await store.read((d) =>
      readActiveWorkout(d, ME, { historyCache: cache }),
    );
    const uncached = await store.read((d) => readActiveWorkout(d, ME));

    expect(cold).toEqual(reference);
    expect(warm).toEqual(reference);
    expect(uncached).toEqual(reference);

    // Spot-check key invariants explicitly.
    // BENCH fell back past unlogged w3 to w2's position=2 entry (72.5 kg), and merged both active entries + history (no friend 140 kg, no 0).
    expect(cold?.entries[0]?.lastTime.map((s) => s.weightG)).toEqual([72_500]);
    expect(cold?.entries[0]?.ownWeightsG).toEqual([
      60_000, 65_000, 72_500, 75_000, 77_500, 80_000,
    ]);
    expect(cold?.entries[5]?.ownWeightsG).toEqual(
      cold?.entries[0]?.ownWeightsG,
    );
    expect(cold?.entries[1]?.ownWeightsG).toEqual([
      -35_000, -20_000, -15_000, 5_000,
    ]);
    expect(cold?.entries[2]?.lastTime).toMatchObject([
      { side: "right", weightG: 18_000, reps: 7 },
    ]);
    expect(cold?.entries[2]?.ownWeightsG).toEqual([
      18_000, 20_000, 22_000, 24_000,
    ]);
    expect(cold?.entries[3]?.lastTime.map((s) => s.weightG)).toEqual([100_000]);
    expect(cold?.entries[4]?.lastTime).toEqual([]);
    expect(cold?.entries[4]?.ownWeightsG).toEqual([]);

    // Mutating returned arrays must not corrupt cached copies.
    cold?.entries[0]?.lastTime.splice(0);
    cold?.entries[0]?.ownWeightsG.push(999_000);
    const afterMutation = await store.read((d) =>
      readActiveWorkout(d, ME, { historyCache: cache }),
    );
    expect(afterMutation).toEqual(reference);

    // readLastTime single-exercise matches readLastTimeBatch.
    const singleBench = await store.read((d) =>
      readLastTime(d, ME, BENCH, wActive),
    );
    expect(singleBench).toEqual(reference?.entries[0]?.lastTime);
  });

  it("caches history across in-workout edits, fetches only newly added exercises, and reflects weight edits/clears immediately", async () => {
    const { db, store, writer, actions } = await openTestDb();
    const spied = spyDb(db);

    const wPast = nextId();
    const tPast = "2026-12-01T09:00:00.000Z";
    await store.transaction(async (tx) => {
      await writer.createWorkout(tx, wPast, {
        title: "Past",
        startedAt: tPast,
      });
      const eBench = nextId();
      await writer.createEntry(tx, eBench, {
        workoutId: wPast,
        exerciseId: BENCH,
        position: 0,
      });
      await writer.createSet(tx, nextId(), {
        workoutId: wPast,
        entryId: eBench,
        position: 0,
        weightG: 60_000,
        reps: 8,
        completedAt: tPast,
      });
      const eSquat = nextId();
      await writer.createEntry(tx, eSquat, {
        workoutId: wPast,
        exerciseId: SQUAT,
        position: 1,
      });
      await writer.createSet(tx, nextId(), {
        workoutId: wPast,
        entryId: eSquat,
        position: 0,
        weightG: 100_000,
        reps: 5,
        completedAt: tPast,
      });
      await actions.finishWorkout(tx, wPast, "2026-12-01T10:00:00.000Z");
    });

    const wActive = nextId();
    const tActive = "2026-12-10T09:00:00.000Z";
    const sBench = nextId();
    await store.transaction(async (tx) => {
      await writer.createWorkout(tx, wActive, {
        title: "Today",
        startedAt: tActive,
      });
      const eBench = nextId();
      await writer.createEntry(tx, eBench, {
        workoutId: wActive,
        exerciseId: BENCH,
        position: 0,
      });
      await writer.createSet(tx, sBench, {
        workoutId: wActive,
        entryId: eBench,
        position: 0,
        weightG: 60_000,
        reps: 8,
        completedAt: null,
      });
    });

    const cache = createActiveWorkoutHistoryCache();

    // Cold read: 4 current-workout queries + 2 lastTime queries + 1 ownWeights query = 7.
    spied.clear();
    const v1 = await readActiveWorkout(spied.db, ME, { historyCache: cache });
    expect(spied.queries.length).toBe(7);
    expect(v1?.entries[0]?.ownWeightsG).toEqual([60_000]);

    // Warm read after editing current set weight to a brand-new weight (65 kg): 4 queries, 0 history SQL.
    await store.transaction((tx) =>
      writer.patchSet(tx, sBench, { weightG: 65_000 }),
    );
    spied.clear();
    const v2 = await readActiveWorkout(spied.db, ME, { historyCache: cache });
    expect(spied.queries.length).toBe(4);
    expect(v2?.entries[0]?.ownWeightsG).toEqual([60_000, 65_000]);

    // Clearing weight removes 65 kg (not in history) while keeping 60 kg (present in history).
    await store.transaction((tx) =>
      writer.patchSet(tx, sBench, { weightG: null }),
    );
    spied.clear();
    const v3 = await readActiveWorkout(spied.db, ME, { historyCache: cache });
    expect(spied.queries.length).toBe(4);
    expect(v3?.entries[0]?.ownWeightsG).toEqual([60_000]);

    // Adding a brand-new exercise mid-workout queries history ONLY for SQUAT, not BENCH.
    await store.transaction((tx) =>
      actions.addExercise(tx, wActive, SQUAT, {
        entryId: nextId(),
        setId: nextId(),
      }),
    );
    spied.clear();
    const v4 = await readActiveWorkout(spied.db, ME, { historyCache: cache });
    expect(spied.queries.length).toBe(7);
    const historyJsonParams = spied.queries
      .slice(4)
      .flatMap((q) => q.params)
      .filter((p): p is string => typeof p === "string" && p.startsWith("["));
    expect(historyJsonParams).toContain(JSON.stringify([SQUAT]));
    expect(historyJsonParams.some((p) => p.includes(BENCH))).toBe(false);
    expect(v4?.entries[1]?.lastTime.map((s) => s.weightG)).toEqual([100_000]);
    expect(v4?.entries[1]?.ownWeightsG).toEqual([100_000]);

    // Subsequent read hits cache for both BENCH and SQUAT: 4 queries.
    spied.clear();
    await readActiveWorkout(spied.db, ME, { historyCache: cache });
    expect(spied.queries.length).toBe(4);
  });

  it("invalidates properly on historical edits, workout switches, owner switches, concurrent invalidation and sync failures", async () => {
    const { db, store, writer, writerFor, actions } = await openTestDb();

    const wPast = nextId();
    const sPast = nextId();
    const tPast = "2026-12-01T09:00:00.000Z";
    await store.transaction(async (tx) => {
      await writer.createWorkout(tx, wPast, {
        title: "Past",
        startedAt: tPast,
      });
      const eBench = nextId();
      await writer.createEntry(tx, eBench, {
        workoutId: wPast,
        exerciseId: BENCH,
        position: 0,
      });
      await writer.createSet(tx, sPast, {
        workoutId: wPast,
        entryId: eBench,
        position: 0,
        weightG: 60_000,
        reps: 8,
        completedAt: tPast,
      });
      await actions.finishWorkout(tx, wPast, "2026-12-01T10:00:00.000Z");
    });

    const wActive = nextId();
    const tActive = "2026-12-10T09:00:00.000Z";
    await store.transaction(async (tx) => {
      await writer.createWorkout(tx, wActive, {
        title: "Active 1",
        startedAt: tActive,
      });
      const eBench = nextId();
      await writer.createEntry(tx, eBench, {
        workoutId: wActive,
        exerciseId: BENCH,
        position: 0,
      });
      await writer.createSet(tx, nextId(), {
        workoutId: wActive,
        entryId: eBench,
        position: 0,
        weightG: null,
        reps: null,
        completedAt: null,
      });
    });

    const cache = createActiveWorkoutHistoryCache();

    const full = await store.read((d) =>
      readActiveWorkout(d, ME, { historyCache: cache }),
    );
    expect(full?.entries[0]?.lastTime.map((s) => s.weightG)).toEqual([60_000]);
    expect(full?.entries[0]?.ownWeightsG).toEqual([60_000]);

    // Simulate a pull or finished-workout edit updating historical weight from 60 kg to 62.5 kg.
    await store.transaction((tx) =>
      writer.patchSet(tx, sPast, { weightG: 62_500 }),
    );
    cache.invalidate();
    const refreshed = await store.read((d) =>
      readActiveWorkout(d, ME, { historyCache: cache }),
    );
    expect(refreshed?.entries[0]?.lastTime.map((s) => s.weightG)).toEqual([
      62_500,
    ]);
    expect(refreshed?.entries[0]?.ownWeightsG).toEqual([62_500]);

    // Concurrent invalidation while a read is in flight must NOT write stale history back.
    cache.invalidate();
    let releaseQuery = () => {};
    let hitHistoryQuery = false;
    const pausedDb: SqlDatabase = {
      exec: (sql) => db.exec(sql),
      run: (sql, params) => db.run(sql, params),
      get: (sql, params) => db.get(sql, params),
      all: async <T extends SqlRow = SqlRow>(
        sql: string,
        params?: readonly SqlValue[],
      ) => {
        const rows = await db.all<T>(sql, params);
        if (!hitHistoryQuery && sql.includes("json_each")) {
          hitHistoryQuery = true;
          await new Promise<void>((resolve) => {
            releaseQuery = resolve;
          });
        }
        return rows;
      },
    };
    const inFlight = readActiveWorkout(pausedDb, ME, { historyCache: cache });
    // Wait a tick for pausedDb to pause mid-history-read.
    await new Promise((r) => setTimeout(r, 10));
    expect(hitHistoryQuery).toBe(true);
    // Mutate history and invalidate cache while inFlight is still running!
    await store.transaction((tx) =>
      writer.patchSet(tx, sPast, { weightG: 67_500 }),
    );
    cache.invalidate();
    releaseQuery();
    await inFlight;
    // Next read must see 67.5 kg (cache was not poisoned by the stale in-flight read).
    const afterRace = await store.read((d) =>
      readActiveWorkout(d, ME, { historyCache: cache }),
    );
    expect(afterRace?.entries[0]?.lastTime.map((s) => s.weightG)).toEqual([
      67_500,
    ]);
    expect(afterRace?.entries[0]?.ownWeightsG).toEqual([67_500]);

    // Switching active workouts automatically resets the cache without manual invalidate.
    await store.transaction(async (tx) => {
      await actions.finishWorkout(tx, wActive, "2026-12-10T10:00:00.000Z");
    });
    expect(
      await store.read((d) =>
        readActiveWorkout(d, ME, { historyCache: cache }),
      ),
    ).toBeNull();

    const wActive2 = nextId();
    await store.transaction(async (tx) => {
      await writer.patchSet(tx, sPast, { weightG: 70_000 });
      await writer.createWorkout(tx, wActive2, {
        title: "Active 2",
        startedAt: "2026-12-11T09:00:00.000Z",
      });
      const eBench = nextId();
      await writer.createEntry(tx, eBench, {
        workoutId: wActive2,
        exerciseId: BENCH,
        position: 0,
      });
      await writer.createSet(tx, nextId(), {
        workoutId: wActive2,
        entryId: eBench,
        position: 0,
        weightG: null,
        reps: null,
        completedAt: null,
      });
    });
    const nextView = await store.read((d) =>
      readActiveWorkout(d, ME, { historyCache: cache }),
    );
    expect(nextView?.id).toBe(wActive2);
    expect(nextView?.entries[0]?.lastTime.map((s) => s.weightG)).toEqual([
      70_000,
    ]);

    // Switching owners automatically resets the cache.
    const friendWriter = writerFor(FRIEND);
    const wFriend = nextId();
    await store.transaction(async (tx) => {
      await friendWriter.createWorkout(tx, wFriend, {
        title: "Friend Active",
        startedAt: "2026-12-11T10:00:00.000Z",
      });
      const eF = nextId();
      await friendWriter.createEntry(tx, eF, {
        workoutId: wFriend,
        exerciseId: BENCH,
        position: 0,
      });
      await friendWriter.createSet(tx, nextId(), {
        workoutId: wFriend,
        entryId: eF,
        position: 0,
        weightG: 90_000,
        reps: 5,
        completedAt: null,
      });
    });
    const friendView = await store.read((d) =>
      readActiveWorkout(d, FRIEND, { historyCache: cache }),
    );
    expect(friendView?.id).toBe(wFriend);
    expect(friendView?.entries[0]?.lastTime).toEqual([]);
    expect(friendView?.entries[0]?.ownWeightsG).toEqual([90_000]);
  });

  it("readRunningWorkout matches readActiveWorkout summary in 2 queries", async () => {
    const { db, store, writer } = await openTestDb();
    const spied = spyDb(db);

    expect(await readRunningWorkout(spied.db, ME)).toBeNull();

    const wId = nextId();
    const sDone = nextId();
    const sOpen = nextId();
    const sHalfSplit = nextId();
    const sDoneSplit = nextId();
    const t0 = "2026-12-12T09:00:00.000Z";
    await store.transaction(async (tx) => {
      await writer.createWorkout(tx, wId, { title: "Upper", startedAt: t0 });
      const eId = nextId();
      await writer.createEntry(tx, eId, {
        workoutId: wId,
        exerciseId: BENCH,
        position: 0,
      });
      await writer.createSet(tx, sDone, {
        workoutId: wId,
        entryId: eId,
        position: 0,
        weightG: 60_000,
        reps: 8,
        completedAt: t0,
      });
      await writer.createSet(tx, sOpen, {
        workoutId: wId,
        entryId: eId,
        position: 1,
        weightG: 60_000,
        reps: 8,
        completedAt: null,
      });
      await writer.createSet(tx, sHalfSplit, {
        workoutId: wId,
        entryId: eId,
        position: 2,
        side: "left",
        weightG: 20_000,
        reps: 8,
        completedAt: t0,
        otherWeightG: 20_000,
        otherReps: 8,
        otherCompletedAt: null,
      });
      await writer.createSet(tx, sDoneSplit, {
        workoutId: wId,
        entryId: eId,
        position: 3,
        side: "left",
        weightG: 20_000,
        reps: 8,
        completedAt: t0,
        otherWeightG: 20_000,
        otherReps: 8,
        otherCompletedAt: t0,
      });
    });

    spied.clear();
    const summary = await readRunningWorkout(spied.db, ME);
    expect(spied.queries.length).toBe(2);

    const full = await store.read((d) => readActiveWorkout(d, ME));
    if (!full || !summary) throw new Error("expected active workout");
    expect(summary).toEqual({
      id: full.id,
      title: full.title,
      startedAt: full.startedAt,
      openSetIds: new Set(
        full.entries.flatMap((e) =>
          e.sets.filter((s) => !isDone(s)).map((s) => s.id),
        ),
      ),
    });
    expect([...summary.openSetIds].sort()).toEqual([sHalfSplit, sOpen].sort());
  });

  it("uses indexed query plans with zero table scans before and after ANALYZE", async () => {
    const { raw, db, store, writer, writerFor, actions } = await openTestDb();
    const exercises = [BENCH, SQUAT, CURL, PULLUP, ROW];

    // Seed enough multi-owner history so ANALYZE produces realistic sqlite_stat1 stats.
    const baseMs = Date.parse("2025-01-01T09:00:00.000Z");
    await store.transaction(async (tx) => {
      for (const owner of [ME, FRIEND]) {
        const w = writerFor(owner);
        for (let i = 0; i < 40; i++) {
          const startedAt = new Date(baseMs + i * 86_400_000).toISOString();
          const wid = nextId();
          await w.createWorkout(tx, wid, { title: `W${i}`, startedAt });
          for (let j = 0; j < 3; j++) {
            const eid = nextId();
            const exId = exercises[(i + j) % exercises.length];
            if (!exId) continue;
            await w.createEntry(tx, eid, {
              workoutId: wid,
              exerciseId: exId,
              position: j,
            });
            await w.createSet(tx, nextId(), {
              workoutId: wid,
              entryId: eid,
              position: 0,
              weightG: 50_000 + i * 500,
              reps: 8,
              completedAt: startedAt,
            });
          }
          if (owner === ME)
            await actions.finishWorkout(
              tx,
              wid,
              new Date(baseMs + i * 86_400_000 + 3_600_000).toISOString(),
            );
        }
      }
      // Add an unlogged newer workout for ROW so the fallback EXISTS path also runs.
      const unloggedW = nextId();
      await writer.createWorkout(tx, unloggedW, {
        title: "Empty newer",
        startedAt: "2026-12-01T09:00:00.000Z",
      });
      await writer.createEntry(tx, nextId(), {
        workoutId: unloggedW,
        exerciseId: ROW,
        position: 0,
      });
      // Active workout with all 5 exercises.
      const activeW = nextId();
      await writer.createWorkout(tx, activeW, {
        title: "Active",
        startedAt: "2026-12-15T09:00:00.000Z",
      });
      for (const [pos, exId] of exercises.entries()) {
        const eid = nextId();
        await writer.createEntry(tx, eid, {
          workoutId: activeW,
          exerciseId: exId,
          position: pos,
        });
        await writer.createSet(tx, nextId(), {
          workoutId: activeW,
          entryId: eid,
          position: 0,
          weightG: 60_000,
          reps: 8,
          completedAt: "2026-12-15T09:05:00.000Z",
        });
      }
    });

    const assertNoTableScans = async (phase: string) => {
      const spied = spyDb(db);
      const cache = createActiveWorkoutHistoryCache();
      await readActiveWorkout(spied.db, ME, { historyCache: cache });
      await readActiveWorkout(spied.db, ME, { historyCache: cache });
      await readRunningWorkout(spied.db, ME);
      await readLastTimeBatch(spied.db, ME, exercises, nextId());

      const usedIndexes = new Set<string>();
      for (const q of spied.queries) {
        const plan = await db.all<{ detail: string }>(
          `EXPLAIN QUERY PLAN ${q.sql}`,
          q.params,
        );
        for (const step of plan) {
          const d = step.detail;
          if (d.startsWith("SCAN ")) {
            // Only json_each virtual table scans are allowed; never a real data table scan.
            expect(d, `${phase}: unexpected table scan in ${q.sql}`).toMatch(
              /^SCAN (ids|json_each) VIRTUAL TABLE/,
            );
          }
          for (const idx of [
            "workouts_owner_in_progress",
            "exercise_entries_workout",
            "exercise_entries_owner_exercise",
            "sets_workout",
            "sets_entry",
            "outbox_row_id",
          ]) {
            if (d.includes(idx)) usedIndexes.add(idx);
          }
        }
      }
      expect(usedIndexes).toEqual(
        new Set([
          "workouts_owner_in_progress",
          "exercise_entries_workout",
          "exercise_entries_owner_exercise",
          "sets_workout",
          "sets_entry",
          "outbox_row_id",
        ]),
      );
    };

    await assertNoTableScans("before ANALYZE");
    raw.exec("ANALYZE");
    await assertNoTableScans("after ANALYZE");
  });

  it("invalidates history cache on partial pull, cycle_backoff, and blocked events (not push-only cycles)", async () => {
    expect(
      shouldInvalidateWorkoutHistory({
        type: "cycle_succeeded",
        pushedOps: 2,
        rejectedOps: 0,
        pulledRows: 0,
        pulledPages: 0,
      }),
    ).toBe(false);
    expect(
      shouldInvalidateWorkoutHistory({
        type: "cycle_succeeded",
        pushedOps: 0,
        rejectedOps: 0,
        pulledRows: 3,
        pulledPages: 1,
      }),
    ).toBe(true);
    expect(
      shouldInvalidateWorkoutHistory({
        type: "pull_progress",
        progress: {
          pagesApplied: 1,
          rowsApplied: 0,
          setsApplied: 0,
          hasMore: true,
        },
      }),
    ).toBe(false);
    expect(
      shouldInvalidateWorkoutHistory({
        type: "pull_progress",
        progress: {
          pagesApplied: 1,
          rowsApplied: 5,
          setsApplied: 2,
          hasMore: true,
        },
      }),
    ).toBe(true);
    expect(
      shouldInvalidateWorkoutHistory({
        type: "cycle_backoff",
        attempt: 1,
        delayMs: 1_000,
        reason: "timeout",
        failure: { kind: "unreachable", timedOut: true },
      }),
    ).toBe(true);
    expect(
      shouldInvalidateWorkoutHistory({
        type: "blocked",
        block: { kind: "unauthorized" },
      }),
    ).toBe(true);

    // End-to-end simulation: page 1 commits a historical edit, page 2 fails -> cycle_backoff.
    const { store, writer, actions } = await openTestDb();
    const wPast = nextId();
    const sPast = nextId();
    const wActive = nextId();
    const tPast = "2026-12-01T09:00:00.000Z";
    const tActive = "2026-12-10T09:00:00.000Z";
    await store.transaction(async (tx) => {
      await writer.createWorkout(tx, wPast, {
        title: "Past",
        startedAt: tPast,
      });
      const ePast = nextId();
      await writer.createEntry(tx, ePast, {
        workoutId: wPast,
        exerciseId: BENCH,
        position: 0,
      });
      await writer.createSet(tx, sPast, {
        workoutId: wPast,
        entryId: ePast,
        position: 0,
        weightG: 60_000,
        reps: 8,
        completedAt: tPast,
      });
      await actions.finishWorkout(tx, wPast, "2026-12-01T10:00:00.000Z");

      await writer.createWorkout(tx, wActive, {
        title: "Active",
        startedAt: tActive,
      });
      const eAct = nextId();
      await writer.createEntry(tx, eAct, {
        workoutId: wActive,
        exerciseId: BENCH,
        position: 0,
      });
      await writer.createSet(tx, nextId(), {
        workoutId: wActive,
        entryId: eAct,
        position: 0,
        weightG: null,
        reps: null,
        completedAt: null,
      });
    });

    const cache = createActiveWorkoutHistoryCache();
    const before = await store.read((d) =>
      readActiveWorkout(d, ME, { historyCache: cache }),
    );
    expect(before?.entries[0]?.lastTime.map((s) => s.weightG)).toEqual([
      60_000,
    ]);

    // Page 1 commits weight 70 kg, then cycle fails with cycle_backoff.
    await store.transaction((tx) =>
      writer.patchSet(tx, sPast, { weightG: 70_000 }),
    );
    const ev = {
      type: "cycle_backoff" as const,
      attempt: 1,
      delayMs: 1_000,
      reason: "page 2 failed",
      failure: { kind: "unreachable" as const, timedOut: true },
    };
    if (shouldInvalidateWorkoutHistory(ev)) cache.invalidate();
    const after = await store.read((d) =>
      readActiveWorkout(d, ME, { historyCache: cache }),
    );
    expect(after?.entries[0]?.lastTime.map((s) => s.weightG)).toEqual([70_000]);
    expect(after?.entries[0]?.ownWeightsG).toEqual([70_000]);
  });

  it("matches reference on tied started_at_ms (unlogged vs logged) and NULL started_at_ms", async () => {
    const { db, store, writer, actions } = await openTestDb();
    const tiedAt = "2026-12-05T09:00:00.000Z";
    const wNull = nextId();
    const wLogged = nextId();
    const wUnlogged = nextId();
    const wActive = nextId();

    await store.transaction(async (tx) => {
      // Unparseable startedAt -> started_at_ms IS NULL.
      await writer.createWorkout(tx, wNull, {
        title: "Null Start",
        startedAt: "not-a-date",
      });
      const eNull = nextId();
      await writer.createEntry(tx, eNull, {
        workoutId: wNull,
        exerciseId: SQUAT,
        position: 0,
      });
      await writer.createSet(tx, nextId(), {
        workoutId: wNull,
        entryId: eNull,
        position: 0,
        weightG: 90_000,
        reps: 5,
        completedAt: "2026-12-01T09:00:00.000Z",
      });

      // Two workouts with identical started_at_ms: one logged, one unlogged at higher position.
      await writer.createWorkout(tx, wLogged, {
        title: "Tied Logged",
        startedAt: tiedAt,
      });
      const eLogged = nextId();
      await writer.createEntry(tx, eLogged, {
        workoutId: wLogged,
        exerciseId: BENCH,
        position: 0,
      });
      await writer.createSet(tx, nextId(), {
        workoutId: wLogged,
        entryId: eLogged,
        position: 0,
        weightG: 80_000,
        reps: 6,
        completedAt: tiedAt,
      });
      await actions.finishWorkout(tx, wLogged, "2026-12-05T10:00:00.000Z");

      await writer.createWorkout(tx, wUnlogged, {
        title: "Tied Unlogged",
        startedAt: tiedAt,
      });
      const eUnlogged = nextId();
      await writer.createEntry(tx, eUnlogged, {
        workoutId: wUnlogged,
        exerciseId: BENCH,
        position: 5,
      });
      await writer.createSet(tx, nextId(), {
        workoutId: wUnlogged,
        entryId: eUnlogged,
        position: 0,
        weightG: 120_000,
        reps: 1,
        completedAt: null,
      });

      await writer.createWorkout(tx, wActive, {
        title: "Active",
        startedAt: "2026-12-10T09:00:00.000Z",
      });
      for (const [pos, ex] of [
        [0, BENCH],
        [1, SQUAT],
      ] as const) {
        const eid = nextId();
        await writer.createEntry(tx, eid, {
          workoutId: wActive,
          exerciseId: ex,
          position: pos,
        });
        await writer.createSet(tx, nextId(), {
          workoutId: wActive,
          entryId: eid,
          position: 0,
          weightG: null,
          reps: null,
          completedAt: null,
        });
      }
    });

    const expected = await readActiveWorkoutReference(db, ME);
    const actual = await readActiveWorkout(db, ME);
    expect(actual).toEqual(expected);
    expect(actual?.entries[0]?.lastTime.map((s) => s.weightG)).toEqual([
      80_000,
    ]);
    expect(actual?.entries[1]?.lastTime.map((s) => s.weightG)).toEqual([
      90_000,
    ]);
  });
});
