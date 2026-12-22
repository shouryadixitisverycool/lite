import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import {
  ACHIEVEMENTS,
  type Achievement,
  createNodeSqliteDriver,
  createSetActions,
  discardWorkout,
  finishWorkoutReturningAchievements,
  getLibraryExercise,
  loadedWeight,
  readAchievements,
  readAchievementsEarnedByWorkout,
  STRENGTH_EXERCISE_IDS,
  unitToGrams,
} from "../index.ts";
import {
  BENCH,
  CURL,
  DEADLIFT,
  openTrainingStore,
  PRESS,
  PULL_UP,
  RIA,
  SAM,
  SQUAT,
  type TestWorkout,
} from "./training-testing.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
// A Wednesday.
const NOW_MS = Date.parse("2026-12-16T12:00:00.000Z");

const originalTz = process.env.TZ;
afterEach(() => {
  if (originalTz === undefined) delete process.env.TZ;
  else process.env.TZ = originalTz;
});

async function open() {
  const db = createNodeSqliteDriver(new DatabaseSync(":memory:"));
  const h = await openTrainingStore(db);
  const all = (ownerId = SAM, nowMs = NOW_MS) =>
    h.store.read((q) => readAchievements(q, { ownerId, nowMs }));
  const get = async (id: string, ownerId = SAM, nowMs = NOW_MS) => {
    const found = (await all(ownerId, nowMs)).find((a) => a.id === id);
    if (!found) throw new Error(`no achievement ${id}`);
    return found;
  };
  return { ...h, db, all, get };
}

/** `count` workouts, `everyDays` apart, starting at noon UTC on `from`. */
function every(everyDays: number, count: number, from: string): TestWorkout[] {
  const start = Date.parse(`${from}T12:00:00.000Z`);
  return Array.from({ length: count }, (_, i) => ({
    at: new Date(start + i * everyDays * DAY_MS).toISOString(),
  }));
}

const earnedIds = (a: Achievement) =>
  a.tiers.filter((t) => t.earned !== null).map((t) => t.id);

describe("achievement definitions", () => {
  it("has unique IDs, rising tiers, and real exercises behind every lift", () => {
    const ids = ACHIEVEMENTS.flatMap((a) => [
      a.id,
      ...a.tiers.map((t) => t.id),
    ]);
    expect(new Set(ids).size).toBe(ids.length);
    for (const { tiers } of ACHIEVEMENTS) {
      const thresholds = tiers.map((t) => t.threshold);
      expect(thresholds).toEqual([...thresholds].sort((a, b) => a - b));
    }
    for (const [exerciseId, achievementId] of STRENGTH_EXERCISE_IDS) {
      expect(getLibraryExercise(exerciseId), achievementId).not.toBeNull();
      expect(ids).toContain(achievementId);
    }
  });
});

describe("loadedWeight", () => {
  it("tells kilo plates from pound plates", () => {
    expect(loadedWeight(100_000)).toEqual({ value: 100, unit: "kg" });
    expect(loadedWeight(102_500)).toEqual({ value: 102.5, unit: "kg" });
    expect(loadedWeight(unitToGrams(225, "lb"))).toEqual({
      value: 225,
      unit: "lb",
    });
    // Hevy exports two decimals of a kilo.
    expect(loadedWeight(61_230)).toEqual({ value: 135, unit: "lb" });
    expect(loadedWeight(120_200)).toEqual({ value: 265, unit: "lb" });
    expect(loadedWeight(60_100)).toEqual({ value: 132.5, unit: "lb" });
    expect(loadedWeight(123_600)).toEqual({ value: 272.5, unit: "lb" });
  });

  it("reads a weight that could be either as kilos off a 2.5 lb step", () => {
    expect(loadedWeight(100_700)).toEqual({ value: 100.7, unit: "kg" });
    expect(loadedWeight(unitToGrams(181, "lb"))).toEqual({
      value: 82.1,
      unit: "kg",
    });
    // Hevy's 312.5 lb is also a plain kilo load.
    expect(loadedWeight(141_750)).toEqual({ value: 141.75, unit: "kg" });
  });
});

describe("readAchievements", () => {
  it("is all zeros without history, and leaves empty workouts out", async () => {
    const h = await open();
    await h.add({ at: "2026-12-01T10:00:00Z", exercises: [] });
    await h.add({
      at: "2026-12-02T10:00:00Z",
      exercises: [[BENCH, [{ g: 100_000, reps: 5, planned: true }]]],
    });
    await h.add({ at: "2026-12-03T10:00:00Z", minutes: null });
    for (const a of await h.all()) {
      expect(a.value, a.id).toBe(0);
      expect(a.tiersEarned, a.id).toBe(0);
    }
  });

  it("names the workout that reached each tier, and what is left to the next", async () => {
    const h = await open();
    const added = await h.addAll(every(7, 12, "2026-09-02"));
    const workouts = await h.get("workouts");
    expect(workouts.value).toBe(12);
    expect(workouts.tiers[1]).toMatchObject({
      id: "workouts.10",
      earned: {
        workoutId: added[9]?.id,
        earnedAt: "2026-11-04T12:00:00.000Z",
      },
    });
    expect(workouts.next).toMatchObject({
      tierId: "workouts.25",
      remaining: 13,
      fraction: 12 / 25,
    });
  });

  it("gives the same answer whatever order rows arrived in and wherever the phone is", async () => {
    // Late Sunday in UTC is Monday morning in Kolkata.
    const history = every(3, 40, "2026-08-02").map((w, i) => ({
      at: new Date(Date.parse(w.at) + (i % 2) * 11 * 3_600_000).toISOString(),
      exercises: [
        [SQUAT, [{ g: 60_000 + i * 2_500, reps: 5, pr: i % 4 === 0 }]],
      ] as TestWorkout["exercises"],
    }));
    const strip = (list: Achievement[]) =>
      list.map((a) => [
        a.id,
        a.value,
        a.tiers.map((t) => [t.id, t.earned?.earnedAt]),
      ]);
    process.env.TZ = "Asia/Kolkata";
    const a = await open();
    await a.addAll(history);
    const inKolkata = strip(await a.all());
    process.env.TZ = "America/Los_Angeles";
    const b = await open();
    await b.addAll([...history].reverse());
    expect(strip(await b.all())).toEqual(inKolkata);
  });

  it("counts weeks in a row, keeps earned tiers after a break, and restarts progress", async () => {
    const h = await open();
    // 9 weeks, then 5 weeks off, then this week.
    await h.addAll(every(7, 9, "2026-09-09"));
    await h.add({ at: "2026-12-15T12:00:00Z" });
    const streak = await h.get("week_streak");
    expect(earnedIds(streak)).toEqual(["week_streak.4", "week_streak.8"]);
    expect(streak.value).toBe(1);
    expect(streak.next).toMatchObject({
      tierId: "week_streak.12",
      remaining: 11,
    });
    expect((await h.get("weeks_trained")).value).toBe(10);
    expect((await h.get("comeback")).tiersEarned).toBe(1);

    const later = await h.get("week_streak", SAM, NOW_MS + 21 * DAY_MS);
    expect(later.value).toBe(0);
    expect(later.tiersEarned).toBe(2);
  });

  it("judges lifts by the plates on the bar, in kilos or pounds", async () => {
    const h = await open();
    const lb = (n: number) => unitToGrams(n, "lb");
    await h.add({
      at: "2026-12-01T10:00:00Z",
      exercises: [
        // Heavier than 100 kg, but not 225 lb.
        [
          BENCH,
          [
            { g: lb(221), reps: 3 },
            { g: lb(315), reps: 3, type: "warmup" },
          ],
        ],
        [SQUAT, [{ g: 100_000, reps: 1 }]],
        [DEADLIFT, [{ g: 140_000, reps: 0 }]],
        [PRESS, [{ g: 59_500, reps: 5 }]],
      ],
    });
    const bench = await h.get("bench_press");
    expect(earnedIds(bench).at(-1)).toBe("bench_press.80");
    expect(bench.next).toMatchObject({
      tierId: "bench_press.100",
      unit: "lb",
      threshold: lb(225),
      remaining: lb(225) - lb(221),
    });
    const squat = await h.get("squat");
    expect(squat.tiers[1]).toMatchObject({
      id: "squat.100",
      unit: "kg",
      threshold: 100_000,
    });
    expect(squat.tiersEarned).toBe(2);
    expect((await h.get("deadlift")).value).toBe(0);
    expect((await h.get("overhead_press")).tiersEarned).toBe(1);

    await h.add({
      at: "2026-12-03T10:00:00Z",
      exercises: [[BENCH, [{ g: lb(225), reps: 1 }]]],
    });
    expect(earnedIds(await h.get("bench_press")).at(-1)).toBe(
      "bench_press.100",
    );
  });

  it("counts full pull-ups, weighted or not, but not assisted ones", async () => {
    const h = await open();
    await h.add({
      at: "2026-12-01T10:00:00Z",
      exercises: [[PULL_UP, [{ g: -20_000, reps: 12 }, { reps: 4 }]]],
    });
    expect((await h.get("pull_ups")).value).toBe(4);
    await h.add({
      at: "2026-12-02T10:00:00Z",
      exercises: [[PULL_UP, [{ g: 10_000, reps: 6 }]]],
    });
    expect((await h.get("pull_ups")).value).toBe(6);
  });

  it("counts volume, distance, records, variety and a whole-body week", async () => {
    const h = await open();
    const run = h.nextId();
    await h.store.transaction((tx) =>
      h.writerFor(SAM).createCustomExercise(tx, run, {
        name: "Canal run",
        kind: "distanceDuration",
        primaryMuscles: ["quadriceps"],
      }),
    );
    // Chest, shoulders, arms and back on Tuesday, legs on Thursday.
    await h.add({
      at: "2026-12-08T10:00:00Z",
      exercises: [
        [BENCH, [{ g: 50_000, reps: 10, pr: true }]],
        [PRESS, [{ g: 30_000, reps: 10, pr: true }]],
        [CURL, [{ g: 20_000, reps: 10, pr: true }]],
        [PULL_UP, [{ reps: 8 }]],
      ],
    });
    expect((await h.get("whole_body_week")).value).toBe(0);
    const legs = await h.add({
      at: "2026-12-10T10:00:00Z",
      exercises: [[run, [{ m: 12_000 }]]],
    });
    expect((await h.get("whole_body_week")).tiers[0]?.earned?.workoutId).toBe(
      legs.id,
    );
    expect((await h.get("volume")).value).toBe(1_000_000);
    expect((await h.get("distance")).tiersEarned).toBe(1);
    expect((await h.get("records")).value).toBe(3);
    expect((await h.get("triple_record")).value).toBe(1);
    expect((await h.get("exercises_tried")).value).toBe(5);
  });

  it("counts cheers and shared workouts for you, and leaves both out for a friend", async () => {
    const h = await open();
    const mine = await h.add({ at: "2026-12-08T10:00:00Z" });
    // 30 minutes of overlap, 5 minutes, and a workout nobody finished in time.
    const hers = await h.add({ owner: RIA, at: "2026-12-08T10:30:00Z" });
    await h.add({ at: "2026-12-09T10:00:00Z" });
    await h.add({ owner: RIA, at: "2026-12-09T10:55:00Z" });
    await h.add({ at: "2026-12-10T10:00:00Z" });
    await h.add({ owner: RIA, at: "2026-12-10T08:00:00Z", minutes: 12 * 60 });
    // A friend's workout with nothing done in it isn't training together.
    await h.add({ at: "2026-12-11T10:00:00Z" });
    await h.add({ owner: RIA, at: "2026-12-11T10:00:00Z", exercises: [] });
    const at = "2026-12-11T09:00:00.000Z";
    await h.react({ from: RIA, to: SAM, workout: mine, at });
    await h.react({ from: RIA, to: SAM, workout: mine, at, removed: true });
    await h.react({ from: SAM, to: RIA, workout: hers, at });

    expect((await h.get("trained_together")).value).toBe(1);
    expect((await h.get("cheers_received")).tiers[0]?.earned).toEqual({
      workoutId: mine.id,
      earnedAt: at,
    });
    expect((await h.get("cheers_given")).tiers[0]?.earned?.workoutId).toBe(
      hers.id,
    );

    // Reactions to the whole workout count too, next to one on a set of it.
    await h.react({ from: RIA, to: SAM, workout: mine, at, whole: true });
    await h.react({ from: SAM, to: RIA, workout: hers, at, whole: true });
    expect((await h.get("cheers_received")).value).toBe(2);
    expect((await h.get("cheers_given")).value).toBe(2);

    const friend = await h.all(RIA);
    expect(friend.map((a) => a.id)).toEqual(
      ACHIEVEMENTS.filter((a) => a.scope === "everyone").map((a) => a.id),
    );
    expect(friend.find((a) => a.id === "workouts")?.value).toBe(3);
  });

  it("reads through indexes only", async () => {
    const raw = new DatabaseSync(":memory:");
    const db = createNodeSqliteDriver(raw);
    await openTrainingStore(db);
    const statements = new Set<string>();
    await readAchievements(
      {
        ...db,
        all: (sql, params) => {
          statements.add(sql);
          return db.all(sql, params);
        },
      },
      { ownerId: SAM, nowMs: NOW_MS },
    );
    expect(statements.size).toBeGreaterThan(4);
    for (const sql of statements) {
      const params = (sql.match(/\?/g) ?? []).map(() => "x");
      for (const row of raw
        .prepare(`EXPLAIN QUERY PLAN ${sql}`)
        .all(...params)) {
        expect(String(row.detail)).not.toMatch(
          /^SCAN (?!owners|sync_meta|entry_totals)/,
        );
      }
    }
  });
});

describe("finishing a workout", () => {
  const finishedAt = "2026-12-16T11:00:00.000Z";

  async function finish(
    h: Awaited<ReturnType<typeof open>>,
    workoutId: string,
  ) {
    return finishWorkoutReturningAchievements(h.store, h.writerFor(SAM), {
      ownerId: SAM,
      workoutId,
      finishedAt,
      nowMs: NOW_MS,
    });
  }

  it("returns what that workout added, one item per achievement, once", async () => {
    const h = await open();
    await h.addAll(every(2, 9, "2026-11-20"));
    const today = await h.add({
      at: "2026-12-16T10:00:00Z",
      minutes: null,
      exercises: [
        [
          BENCH,
          [
            { g: 80_000, reps: 5 },
            { g: 140_000, reps: 1, planned: true },
          ],
        ],
      ],
    });
    const { finished, newAchievements } = await finish(h, today.id);
    expect(finished).toBe(true);
    // Bench goes from nothing to 80 kg: the top tier only. The unticked 140 is gone.
    expect(newAchievements.map((a) => a.tier.id)).toEqual([
      "workouts.10",
      "bench_press.80",
    ]);
    expect(newAchievements[0]?.tier.earned.workoutId).toBe(today.id);
    expect(await finish(h, today.id)).toEqual({
      finished: false,
      newAchievements: [],
    });
  });

  it("never celebrates imported history, only what the finish adds to it", async () => {
    const h = await open();
    const today = await h.add({ at: "2026-12-16T10:00:00Z", minutes: null });
    // 60 workouts land while today's is still going.
    await h.addAll(every(3, 60, "2026-06-12"));
    expect((await finish(h, today.id)).newAchievements).toEqual([]);
    expect((await h.get("workouts")).tiersEarned).toBe(4);
  });

  it("stays quiet until the first sync has brought the whole history", async () => {
    const h = await open();
    await h.setMeta({ firstSyncDone: false });
    const today = await h.add({ at: "2026-12-16T10:00:00Z", minutes: null });
    expect(await finish(h, today.id)).toEqual({
      finished: true,
      newAchievements: [],
    });
  });

  it("keeps the finish when reading achievements fails", async () => {
    const h = await open();
    const today = await h.add({ at: "2026-12-16T10:00:00Z", minutes: null });
    const boom = new Error("disk");
    const errors: unknown[] = [];
    h.store.read = () => Promise.reject(boom);
    const result = await finishWorkoutReturningAchievements(
      h.store,
      h.writerFor(SAM),
      {
        ownerId: SAM,
        workoutId: today.id,
        finishedAt,
        nowMs: NOW_MS,
        onAchievementsError: (error) => errors.push(error),
      },
    );
    expect(result).toEqual({ finished: true, newAchievements: [] });
    expect(errors).toEqual([boom]);
    const row = await h.db.get(
      "SELECT finished_at FROM workouts WHERE id = ?",
      [today.id],
    );
    expect(row?.finished_at).toBe(finishedAt);
  });

  it("works after a finish made through SetActions", async () => {
    const h = await open();
    const today = await h.add({ at: "2026-12-16T10:00:00Z", minutes: null });
    const actions = createSetActions({
      writer: h.writerFor(SAM),
      detectPrKinds: async () => [],
      lookupPreviousPerformance: async () => new Map(),
    });
    await h.store.transaction((tx) =>
      actions.finishWorkout(tx, today.id, finishedAt),
    );
    const added = await h.store.read((q) =>
      readAchievementsEarnedByWorkout(q, {
        ownerId: SAM,
        workoutId: today.id,
        nowMs: NOW_MS,
      }),
    );
    expect(added.map((a) => a.tier.id)).toEqual(["workouts.1"]);
  });

  it("moves an achievement to the next workout that earns it when the first is deleted", async () => {
    const h = await open();
    const heavy: TestWorkout["exercises"] = [
      [SQUAT, [{ g: 100_000, reps: 3 }]],
    ];
    const first = await h.add({ at: "2026-12-01T10:00:00Z", exercises: heavy });
    const second = await h.add({
      at: "2026-12-05T10:00:00Z",
      exercises: heavy,
    });
    const remove = (workoutId: string) =>
      h.store.transaction((tx) =>
        discardWorkout(tx, h.writerFor(SAM), h.db, { ownerId: SAM, workoutId }),
      );
    expect((await h.get("squat")).tiers[1]?.earned?.workoutId).toBe(first.id);
    await remove(first.id);
    expect((await h.get("squat")).tiers[1]?.earned?.workoutId).toBe(second.id);
    await remove(second.id);
    expect((await h.get("squat")).tiersEarned).toBe(0);
  });
});
