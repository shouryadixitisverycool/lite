import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import {
  applyPullPageInTx,
  type Boost,
  createNodeSqliteDriver,
  readAchievements,
  readBoosts,
  readGroupRecap,
} from "../index.ts";
import {
  BENCH,
  CURL,
  OWNERS,
  openTrainingStore,
  RIA,
  SAM,
  type TestWorkout,
} from "./training-testing.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
// Local noon on a Wednesday, whatever zone the tests run in.
const NOW_MS = new Date(2026, 11, 16, 12).getTime();
const ago = (days: number) => new Date(NOW_MS - days * DAY_MS).toISOString();
const bench = (g: number, reps: number): TestWorkout["exercises"] => [
  [BENCH, [{ g, reps }]],
];

async function open() {
  const h = await openTrainingStore(
    createNodeSqliteDriver(new DatabaseSync(":memory:")),
  );
  const boosts = (limit = 10) =>
    h.store.read((q) => readBoosts(q, { ownerId: SAM, nowMs: NOW_MS, limit }));
  const find = async <K extends Boost["kind"]>(kind: K) =>
    (await boosts()).find(
      (b): b is Extract<Boost, { kind: K }> => b.kind === kind,
    );
  return { ...h, boosts, find };
}

describe("readBoosts", () => {
  it("has nothing to say without history or before the first sync", async () => {
    const h = await open();
    expect(await h.boosts()).toEqual([]);
    await h.addAll(Array.from({ length: 9 }, (_, i) => ({ at: ago(i * 7) })));
    expect((await h.boosts()).length).toBeGreaterThan(0);
    await h.setMeta({ firstSyncDone: false });
    expect(await h.boosts()).toEqual([]);
  });

  it("points at a milestone one workout away", async () => {
    const h = await open();
    await h.addAll(Array.from({ length: 8 }, (_, i) => ({ at: ago(30 + i) })));
    expect(await h.find("milestone_near")).toBeUndefined();
    await h.add({ at: ago(20) });
    expect(await h.find("milestone_near")).toMatchObject({
      achievementId: "workouts",
      value: 9,
      next: { tierId: "workouts.10", remaining: 1 },
    });
  });

  it("points at the next plate only for a lift done lately", async () => {
    const h = await open();
    await h.add({ at: ago(100), exercises: bench(97_500, 1) });
    expect(await h.find("milestone_near")).toBeUndefined();
    await h.add({ at: ago(5), exercises: bench(60_000, 5) });
    expect(await h.find("milestone_near")).toMatchObject({
      achievementId: "bench_press",
      next: { tierId: "bench_press.100", unit: "kg", remaining: 2_500 },
    });
  });

  it("spots a lift within 3% of its record, and not one that is the record", async () => {
    const h = await open();
    const record = await h.add({ at: ago(90), exercises: bench(100_000, 5) });
    await h.add({ at: ago(10), exercises: bench(90_000, 5) });
    expect(await h.find("lift_near_record")).toBeUndefined();
    const recent = await h.add({ at: ago(3), exercises: bench(97_500, 5) });
    expect(await h.find("lift_near_record")).toMatchObject({
      exerciseId: BENCH,
      exerciseName: "Barbell Bench Press - Medium Grip",
      record: { weightG: 100_000, workoutId: record.id },
      recent: { weightG: 97_500, workoutId: recent.id },
      gapG: 2_917,
    });
    await h.add({ at: ago(1), exercises: bench(102_500, 5) });
    expect(await h.find("lift_near_record")).toBeUndefined();
  });

  it("calls the best week in months, counting back to the last one as good", async () => {
    const h = await open();
    await h.add({ at: ago(70), exercises: bench(100_000, 10) });
    await h.addAll(
      Array.from({ length: 9 }, (_, i) => ({
        at: ago(7 + i * 7),
        exercises: bench(50_000, 5),
      })),
    );
    expect(await h.find("best_week")).toBeUndefined();
    await h.add({ at: ago(1), exercises: bench(80_000, 5) });
    expect(await h.find("best_week")).toMatchObject({
      volumeG: 400_000,
      workouts: 1,
      sinceWeeks: 10,
      isBestEver: false,
    });
    await h.add({ at: ago(0), exercises: bench(100_000, 10) });
    expect(await h.find("best_week")).toMatchObject({
      sinceWeeks: 10,
      isBestEver: true,
    });
  });

  it("ignores a workout dated next week, and a first week back", async () => {
    const h = await open();
    await h.add({ at: ago(70), exercises: bench(100_000, 5) });
    await h.add({ at: ago(1), exercises: bench(80_000, 5) });
    expect(await h.find("best_week")).toBeUndefined();
    await h.addAll(
      Array.from({ length: 4 }, (_, i) => ({
        at: ago(7 + i * 7),
        exercises: bench(50_000, 5),
      })),
    );
    await h.add({ at: ago(-6), exercises: bench(200_000, 10) });
    expect(await h.find("best_week")).toMatchObject({
      volumeG: 400_000,
      workouts: 1,
      sinceWeeks: 10,
    });
  });

  it("doesn't call a light week the best after weeks without volume", async () => {
    const h = await open();
    await h.add({ at: ago(70), exercises: bench(100_000, 5) });
    await h.addAll(
      Array.from({ length: 6 }, (_, i) => ({
        at: ago(7 + i * 7),
        exercises: bench(0, 10),
      })),
    );
    await h.add({ at: ago(1), exercises: bench(5_000, 5) });
    expect(await h.find("best_week")).toBeUndefined();
  });

  it("doesn't count a workout dated next week toward a milestone", async () => {
    const h = await open();
    await h.addAll(Array.from({ length: 8 }, (_, i) => ({ at: ago(30 + i) })));
    await h.add({ at: ago(-6) });
    expect(await h.find("milestone_near")).toBeUndefined();
  });

  it("doesn't count a friend's workout dated later today", async () => {
    const h = await open();
    await h.add({ owner: RIA, at: new Date(NOW_MS + 3_600_000).toISOString() });
    expect(await h.find("friends_trained_today")).toBeUndefined();
    await h.add({ owner: RIA, at: new Date(NOW_MS).toISOString() });
    expect(await h.find("friends_trained_today")).toMatchObject({
      friends: [{ ownerId: RIA }],
    });
  });

  it("doesn't call a streak the longest when an earlier one tied it", async () => {
    const h = await open();
    await h.addAll([0, 7, 14, 21, 28].map((d) => ({ at: ago(d) })));
    await h.addAll([56, 63, 70, 77, 84].map((d) => ({ at: ago(d) })));
    expect(await h.find("longest_streak")).toBeUndefined();
    await h.add({ at: ago(35) });
    expect(await h.find("longest_streak")).toMatchObject({ weeks: 6 });
  });

  it("notices the longest streak, friends training today and new cheers", async () => {
    const h = await open();
    const mine = await h.addAll(
      Array.from({ length: 5 }, (_, i) => ({ at: ago(i * 7) })),
    );
    expect(await h.find("longest_streak")).toEqual({
      kind: "longest_streak",
      weeks: 5,
    });
    await h.add({
      owner: RIA,
      at: new Date(2026, 11, 16, 7).toISOString(),
      exercises: [[CURL, [{ g: 20_000, reps: 5 }]]],
    });
    expect(await h.find("friends_trained_today")).toEqual({
      kind: "friends_trained_today",
      friends: [{ ownerId: RIA, displayName: "Ria" }],
    });
    const workout = mine[1];
    if (!workout) throw new Error("missing workout");
    await h.react({ from: RIA, to: SAM, workout, at: ago(9) });
    expect(await h.find("recent_cheers")).toBeUndefined();
    await h.react({ from: RIA, to: SAM, workout, at: ago(2), whole: true });
    expect(await h.find("recent_cheers")).toEqual({
      kind: "recent_cheers",
      count: 1,
      from: [{ ownerId: RIA, displayName: "Ria" }],
      latestWorkoutId: workout.id,
    });
    expect(await h.boosts(2)).toHaveLength(2);
  });

  it("forgets a friend's workout everywhere once it goes private", async () => {
    const h = await open();
    const at = new Date(2026, 11, 16, 7).toISOString();
    await h.add({ at });
    const hers = await h.add({ owner: RIA, at });
    await h.react({ from: SAM, to: RIA, workout: hers, at, whole: true });
    const seen = () =>
      h.store.read(async (q) => {
        const achievements = await readAchievements(q, {
          ownerId: SAM,
          nowMs: NOW_MS,
        });
        const value = (id: string) =>
          achievements.find((a) => a.id === id)?.value;
        const group = await readGroupRecap(q, {
          period: { kind: "month", year: 2026, month: 12 },
          nowMs: NOW_MS,
        });
        const boosts = await readBoosts(q, {
          ownerId: SAM,
          nowMs: NOW_MS,
          limit: 10,
        });
        return {
          together: value("trained_together"),
          given: value("cheers_given"),
          recap: group.members.find((m) => m.owner.userId === RIA)?.recap.totals
            .workouts,
          today: boosts.some((b) => b.kind === "friends_trained_today"),
        };
      });
    expect(await seen()).toEqual({
      together: 1,
      given: 1,
      recap: 1,
      today: true,
    });
    // The test writes Ria's workout like a local one. A pulled one has no ops.
    await h.store.transaction(async (tx) => {
      const queued = await tx.listOutbox();
      await tx.deleteOutboxByOpIds(queued.map((op) => op.opId));
    });
    // What the server sends friends when a workout goes private.
    await h.store.transaction((tx) =>
      applyPullPageInTx(
        tx,
        {
          serverTime: new Date(NOW_MS).toISOString(),
          owners: OWNERS,
          profile: null,
          workouts: [],
          customExercises: [],
          routines: [],
          routineFolders: [],
          bodyWeights: [],
          people: [],
          deleted: [{ entity: "workout", id: hers.id, ownerId: RIA }],
          cursor: "c2",
          hasMore: false,
          reset: false,
        },
        {
          wasNoCursor: false,
          serverClockOffsetMs: 0,
          nowMs: 0,
          generateId: () => crypto.randomUUID(),
        },
      ),
    );
    expect(await seen()).toEqual({
      together: 0,
      given: 0,
      recap: 0,
      today: false,
    });
  });
});
