import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createNodeSqliteDriver,
  type RecapPeriod,
  readGroupRecap,
  readRecap,
} from "../index.ts";
import {
  BENCH,
  CURL,
  DEV,
  openTrainingStore,
  RIA,
  SAM,
  SQUAT,
} from "./training-testing.ts";

const HOUR_MS = 60 * 60 * 1000;
const originalTz = process.env.TZ;
beforeAll(() => {
  // Half-hour offset, so a UTC boundary bug can't hide.
  process.env.TZ = "Asia/Kolkata";
});
afterAll(() => {
  if (originalTz === undefined) delete process.env.TZ;
  else process.env.TZ = originalTz;
});

const month = (year: number, m: number): RecapPeriod => ({
  kind: "month",
  year,
  month: m,
});

async function open() {
  const h = await openTrainingStore(
    createNodeSqliteDriver(new DatabaseSync(":memory:")),
  );
  return {
    ...h,
    recap: (period: RecapPeriod, now: string, ownerId = SAM) =>
      h.store.read((q) =>
        readRecap(q, { ownerId, period, nowMs: Date.parse(now) }),
      ),
    group: (period: RecapPeriod, now: string) =>
      h.store.read((q) =>
        readGroupRecap(q, { period, nowMs: Date.parse(now) }),
      ),
  };
}

describe("readRecap", () => {
  it("adds up a finished month and compares it with the one before", async () => {
    const h = await open();
    await h.add({
      at: "2026-10-10T10:00:00+05:30",
      exercises: [[BENCH, [{ g: 50_000, reps: 10 }]]],
    });
    const heavy = await h.add({
      at: "2026-11-02T10:00:00+05:30",
      minutes: 90,
      exercises: [
        [
          BENCH,
          [
            { g: 140_000, reps: 5, type: "warmup" },
            { g: 80_000, reps: 5, pr: true },
            { g: 82_500, reps: 1 },
          ],
        ],
        [SQUAT, [{ g: 100_000, reps: 5 }]],
      ],
    });
    // Same estimated max later in the month: the first one keeps the spot.
    await h.add({
      at: "2026-11-09T10:00:00+05:30",
      exercises: [[BENCH, [{ g: 80_000, reps: 5 }]]],
    });
    await h.add({
      at: "2026-11-10T10:00:00+05:30",
      exercises: [[CURL, [{ g: 20_000, reps: 10 }]]],
    });

    const recap = await h.recap(month(2026, 11), "2026-12-16T12:00:00Z");
    expect(recap.status).toBe("complete");
    expect(recap.isEmpty).toBe(false);
    expect(recap.isFirst).toBe(false);
    expect(recap.totals).toEqual({
      workouts: 3,
      durationMs: 3.5 * HOUR_MS,
      volumeG: 700_000 + 400_000 + 82_500 + 500_000 + 400_000 + 200_000,
      sets: 6,
      records: 1,
    });
    expect(recap.previous?.totals.workouts).toBe(1);
    expect(recap.previous?.change.workouts).toEqual({ delta: 2, percent: 200 });
    expect(recap.previous?.change.records).toEqual({ delta: 1, percent: null });
    expect(
      recap.bestLifts.map((l) => [l.exerciseId, l.weightG, l.reps, l.oneRmG]),
    ).toEqual([
      [SQUAT, 100_000, 5, 116_667],
      [BENCH, 80_000, 5, 93_333],
      [CURL, 20_000, 10, 26_667],
    ]);
    expect(recap.bestLifts[1]?.workoutId).toBe(heavy.id);
    expect(recap.topExercises[0]).toMatchObject({
      exerciseId: BENCH,
      exerciseName: "Barbell Bench Press - Medium Grip",
      workouts: 2,
      sets: 4,
    });
    expect(recap.exerciseCount).toBe(3);
    expect(recap.muscles[0]).toEqual({
      muscle: "chest",
      sets: 4,
      share: 4 / 6,
    });
    expect(recap.trainedDays).toEqual([
      "2026-11-02",
      "2026-11-09",
      "2026-11-10",
    ]);
    expect(recap.longestStreakWeeks).toBe(2);
    expect(recap.busiestDay).toMatchObject({ date: "2026-11-02", sets: 4 });
    expect(recap.busiestWeekday).toEqual({ weekday: 1, workouts: 2 });
  });

  it("counts per-side lifts twice in volume but not in the lift itself", async () => {
    const h = await open();
    const lunge = h.nextId();
    await h.store.transaction((tx) =>
      h.writerFor(SAM).createCustomExercise(tx, lunge, {
        name: "Rope lunge",
        kind: "weightReps",
        sides: 2,
      }),
    );
    const set = [{ g: 10_000, reps: 10 }];
    await h.add({
      at: "2026-11-10T10:00:00+05:30",
      // Default 2, overridden to 1, and a barbell lift overridden to 2.
      exercises: [
        [lunge, set],
        [lunge, set, 1],
        [CURL, set, 2],
      ],
    });
    const recap = await h.recap(month(2026, 11), "2026-12-16T12:00:00Z");
    expect(recap.totals.volumeG).toBe(500_000);
    expect(recap.topExercises.map((e) => [e.exerciseId, e.volumeG])).toEqual([
      [lunge, 300_000],
      [CURL, 200_000],
    ]);
    expect(recap.bestLifts.map((l) => l.weightG)).toEqual([10_000, 10_000]);
  });

  it("cuts months and years at local midnight", async () => {
    const h = await open();
    // 23:30 on December 31 and 00:30 on January 1 in Kolkata, both Dec 31 in UTC.
    await h.add({ at: "2025-12-31T23:30:00+05:30" });
    await h.add({ at: "2026-01-01T00:30:00+05:30" });
    const now = "2027-02-01T12:00:00Z";
    expect((await h.recap(month(2025, 12), now)).totals.workouts).toBe(1);
    const january = await h.recap(month(2026, 1), now);
    expect(january.trainedDays).toEqual(["2026-01-01"]);
    expect(january.previous?.period).toEqual(month(2025, 12));
    const year = await h.recap({ kind: "year", year: 2026 }, now);
    expect(year.totals.workouts).toBe(1);
    expect(year.previous?.totals.workouts).toBe(1);
  });

  it("compares a month still going with the same stretch of the last one", async () => {
    const h = await open();
    await h.add({ at: "2026-10-31T10:00:00+05:30" });
    await h.add({ at: "2026-11-10T10:00:00+05:30" });
    await h.add({ at: "2026-11-25T10:00:00+05:30" });
    await h.add({ at: "2026-12-05T10:00:00+05:30" });
    const recap = await h.recap(month(2026, 12), "2026-12-16T12:00:00+05:30");
    expect(recap.status).toBe("partial");
    expect(recap.previous?.endMs).toBe(Date.parse("2026-11-16T12:00:00+05:30"));
    expect(recap.previous?.totals.workouts).toBe(1);

    // February has no 30th: all of it is compared, and none of March.
    const march = await h.recap(month(2026, 3), "2026-03-30T12:00:00+05:30");
    expect(march.previous).toBeNull();
    await h.add({ at: "2026-01-05T10:00:00+05:30" });
    const again = await h.recap(month(2026, 3), "2026-03-30T12:00:00+05:30");
    expect(again.previous?.endMs).toBe(again.startMs);
    // 2023 had no February 29, so the stretch ends with February 28.
    const leap = await h.recap(
      { kind: "year", year: 2024 },
      "2024-02-29T18:00:00+05:30",
    );
    expect(leap.previous).toBeNull();
    await h.add({ at: "2022-06-01T10:00:00+05:30" });
    const leapAgain = await h.recap(
      { kind: "year", year: 2024 },
      "2024-02-29T18:00:00+05:30",
    );
    expect(leapAgain.previous?.endMs).toBe(
      Date.parse("2023-03-01T00:00:00+05:30"),
    );
  });

  it("handles the first ever, an empty and an upcoming period", async () => {
    const h = await open();
    const now = "2026-12-16T12:00:00+05:30";
    const none = await h.recap(month(2026, 11), now);
    expect(none).toMatchObject({
      isEmpty: true,
      isFirst: false,
      previous: null,
      bestLifts: [],
      muscles: [],
      busiestDay: null,
      busiestWeekday: null,
      longestStreakWeeks: 0,
      cheers: [],
    });
    await h.add({ at: "2026-11-10T10:00:00+05:30" });
    const first = await h.recap(month(2026, 11), now);
    expect(first).toMatchObject({ isFirst: true, previous: null });
    await h.setMeta({ firstSyncDone: false });
    expect(await h.recap(month(2026, 11), now)).toMatchObject({
      isFirst: false,
      historyComplete: false,
    });
    await h.setMeta({ firstSyncDone: true });
    const quiet = await h.recap(month(2026, 12), now);
    expect(quiet).toMatchObject({ isEmpty: true, isFirst: false });
    expect(quiet.previous?.change.workouts).toEqual({
      delta: -1,
      percent: -100,
    });
    expect(await h.recap(month(2027, 1), now)).toMatchObject({
      status: "upcoming",
      previous: null,
    });
    await expect(h.recap(month(2026, 13), now)).rejects.toThrow(RangeError);
  });

  it("ranks who reacted to you, by the workouts in the period", async () => {
    const h = await open();
    const old = await h.add({ at: "2026-10-10T10:00:00+05:30" });
    const a = await h.add({ at: "2026-11-10T10:00:00+05:30" });
    const b = await h.add({ at: "2026-11-12T10:00:00+05:30" });
    const at = "2026-12-01T10:00:00.000Z";
    for (const [from, workout] of [
      [DEV, old],
      [DEV, a],
      [RIA, a],
      [RIA, b],
    ] as const) {
      await h.react({ from, to: SAM, workout, at });
    }
    const now = "2026-12-16T12:00:00Z";
    expect((await h.recap(month(2026, 11), now)).cheers).toEqual([
      { ownerId: RIA, displayName: "Ria", count: 2 },
      { ownerId: DEV, displayName: "Dev", count: 1 },
    ]);
    expect((await h.recap(month(2026, 11), now, RIA)).cheers).toBeNull();
    await h.react({ from: DEV, to: SAM, workout: a, at, whole: true });
    await h.react({ from: DEV, to: SAM, workout: b, at, whole: true });
    expect((await h.recap(month(2026, 11), now)).cheers?.[0]).toEqual({
      ownerId: DEV,
      displayName: "Dev",
      count: 3,
    });
  });
});

describe("readGroupRecap", () => {
  it("puts everyone side by side with shared days and highlights", async () => {
    const h = await open();
    await h.add({ at: "2026-11-10T10:00:00+05:30" });
    await h.add({ at: "2026-11-11T10:00:00+05:30" });
    await h.add({ owner: RIA, at: "2026-11-10T19:00:00+05:30" });
    await h.add({
      owner: RIA,
      at: "2026-11-20T19:00:00+05:30",
      exercises: [[SQUAT, [{ g: 100_000, reps: 5, pr: true }]]],
    });
    const group = await h.group(month(2026, 11), "2026-12-16T12:00:00Z");
    expect(group.members.map((m) => m.owner.userId)).toEqual([SAM, RIA, DEV]);
    expect(group.members[2]?.recap.isEmpty).toBe(true);
    expect(group.totals.workouts).toBe(4);
    expect(group.sharedDays).toEqual(["2026-11-10"]);
    const top = Object.fromEntries(
      group.highlights.map((x) => [x.kind, x.ownerIds]),
    );
    expect(top.workouts).toEqual([SAM, RIA]);
    expect(top.records).toEqual([RIA]);
    const empty = await h.group(month(2026, 9), "2026-12-16T12:00:00Z");
    expect(empty).toMatchObject({ isEmpty: true, highlights: [] });
  });

  it("leaves out your private workouts, which friends' phones can't count", async () => {
    const h = await open();
    await h.add({ at: "2026-10-10T10:00:00+05:30", private: true });
    await h.add({ at: "2026-11-10T10:00:00+05:30" });
    await h.add({ at: "2026-11-11T10:00:00+05:30", private: true });
    await h.add({ at: "2026-11-12T10:00:00+05:30", private: true });
    await h.add({ owner: RIA, at: "2026-11-11T19:00:00+05:30" });
    await h.add({ owner: RIA, at: "2026-11-20T19:00:00+05:30" });
    const now = "2026-12-16T12:00:00Z";
    const group = await h.group(month(2026, 11), now);
    expect(group.totals.workouts).toBe(3);
    expect(group.sharedDays).toEqual([]);
    expect(
      group.highlights.find((x) => x.kind === "workouts")?.ownerIds,
    ).toEqual([RIA]);
    expect(group.members[0]?.recap).toMatchObject({
      previous: null,
      isFirst: true,
    });
    const own = await h.recap(month(2026, 11), now);
    expect(own.totals.workouts).toBe(3);
    expect(own.previous?.totals.workouts).toBe(1);
  });
});
