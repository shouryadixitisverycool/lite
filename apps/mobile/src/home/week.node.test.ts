import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { expoSqliteDriver } from "../data/expo-sqlite-driver";
import { fakeExpoDatabase } from "../data/fake-expo-database";
import { weekStrip } from "../history/logic";
import {
  BENCH,
  CURL,
  homeFixture,
  kg,
  ME,
  PLANK,
  PUSHUPS,
} from "./home.testing";
import { readHome } from "./read-home";
import { homeWeek } from "./week";

// Local time on purpose: Wednesday 17 June 2026, 18:00.
const NOW = new Date(2026, 5, 17, 18).getTime();
const bench: [typeof BENCH, ReturnType<typeof kg>[]] = [BENCH, [kg(80, 5)]];

async function setup() {
  const t = await homeFixture(
    expoSqliteDriver(fakeExpoDatabase(new DatabaseSync(":memory:"))),
    NOW,
  );
  return {
    ...t,
    week: async (nowMs = NOW) => {
      const data = await t.store.read((db) => readHome(db, ME, nowMs));
      return homeWeek(data, weekStrip(data.home.trainedDays, nowMs));
    },
  };
}
const said = ({ rows }: ReturnType<typeof homeWeek>) =>
  rows.map((r) => `${r.day.name}: ${r.name}, ${r.kind}, ${r.lifts}`);

describe("homeWeek", () => {
  it("is empty for a new account", async () => {
    const t = await setup();
    expect(await t.week()).toEqual({
      rows: [],
      done: 0,
      of: null,
      earlier: [],
    });
  });

  it("has what you did and what's planned, in the order of the days", async () => {
    const t = await setup();
    const push = await t.routine("Push", [1, 5], [bench]);
    await t.routine("Core", [3, 7], [[PLANK, [{ durationS: 60 }]]]);
    await t.workout("Push", [-56, -55], [bench, [CURL, [kg(30, 8)]]], push);
    await t.workout("Old", [-24 * 7, -24 * 7 + 1], [bench]);
    const week = await t.week();
    expect(said(week)).toEqual([
      "Monday: Push, done, 2",
      "Wednesday: Core, planned, 1",
      "Friday: Push, planned, 1",
      "Sunday: Core, planned, 1",
    ]);
    expect(week).toMatchObject({ done: 1, of: 4 });
    expect(week.earlier.map((w) => w.title)).toEqual(["Old"]);
    // The first lift, and the muscles of both.
    expect(week.rows[0]?.show?.id).toBe(BENCH);
    expect(week.rows[0]?.muscles).toEqual(["biceps", "chest"]);
  });

  it("drops a planned day that went by without it", async () => {
    const t = await setup();
    await t.routine("Push", [1, 2, 5], [bench]);
    expect(said(await t.week())).toEqual(["Friday: Push, planned, 1"]);
  });

  it("has every workout of a day, the first one first, and no plan you did today", async () => {
    const t = await setup();
    const push = await t.routine("Push", [3], [bench]);
    await t.routine("Core", [3], []);
    await t.workout("Push", [-9, -8], [bench], push);
    await t.workout(" ", [-3, -2], [[PUSHUPS, [{ reps: 12 }]]]);
    const week = await t.week();
    expect(said(week)).toEqual([
      "Wednesday: Push, done, 1",
      "Wednesday: Workout, done, 1",
      "Wednesday: Core, planned, 0",
    ]);
    expect(week).toMatchObject({ done: 2, of: 3 });
    expect(week.rows[2]?.show).toBeNull();
  });

  it("counts the one that runs for its routine, by the routine and not its name", async () => {
    const t = await setup();
    const push = await t.routine("Push", [3], [bench]);
    await t.routine("Heavy", [3], [bench]);
    await t.workout(
      "Heavy",
      [-1],
      [[BENCH, [kg(80, 5, { done: false })]]],
      push,
    );
    const week = await t.week();
    expect(said(week)).toEqual([
      "Wednesday: Heavy, running, 1",
      "Wednesday: Heavy, planned, 1",
    ]);
    expect(week).toMatchObject({ done: 0, of: 2 });
  });

  it("lists a routine you did twice in a day twice, and counts it once", async () => {
    const t = await setup();
    const push = await t.routine("Push", [3, 5], [bench]);
    await t.workout("Push", [-9, -8], [bench], push);
    await t.workout("Push", [-3, -2], [bench], push);
    const twice = await t.week();
    expect(said(twice)).toEqual([
      "Wednesday: Push, done, 1",
      "Wednesday: Push, done, 1",
      "Friday: Push, planned, 1",
    ]);
    expect(twice).toMatchObject({ done: 1, of: 2 });
    // A third time, still running.
    await t.workout("Push", [-1], [bench], push);
    expect(await t.week()).toMatchObject({ done: 1, of: 2 });
  });

  it("counts a routine again on another day, and each workout without one", async () => {
    const t = await setup();
    const push = await t.routine("Push", [3], [bench]);
    await t.workout("Push", [-33, -32], [bench], push);
    await t.workout("Push", [-9, -8], [bench], push);
    await t.workout("Extra", [-7, -6], [bench]);
    await t.workout("Extra", [-5, -4], [bench]);
    expect(await t.week()).toMatchObject({ done: 4, of: 4 });
  });

  it("counts every workout when no routine has a day", async () => {
    const t = await setup();
    const push = await t.routine("Push", [], [bench]);
    await t.workout("Push", [-9, -8], [bench], push);
    await t.workout("Push", [-3, -2], [bench], push);
    expect(await t.week()).toMatchObject({ done: 2, of: null });
  });

  it("has nothing to count towards when no routine has a day", async () => {
    const t = await setup();
    await t.routine("Push", [], [bench]);
    await t.workout("Push", [-9, -8], [bench]);
    expect(await t.week()).toMatchObject({ done: 1, of: null });
  });

  it("puts a workout past midnight on the day it began, and doesn't ask for it again", async () => {
    const t = await setup();
    const push = await t.routine("Push", [3], [bench]);
    // From Tuesday 23:00 to Wednesday 01:00.
    await t.workout("Push", [-19, -17], [bench], push);
    expect(said(await t.week())).toEqual(["Tuesday: Push, done, 1"]);
  });

  it("starts over on Monday", async () => {
    const t = await setup();
    await t.routine("Push", [1], [bench]);
    await t.workout("Pull", [-2, -1], [[CURL, [kg(30, 8)]]]);
    const monday = await t.week(new Date(2026, 5, 22).getTime());
    expect(said(monday)).toEqual(["Monday: Push, planned, 1"]);
    expect(monday.earlier.map((w) => w.title)).toEqual(["Pull"]);
  });

  it("holds a week with two workouts a day", async () => {
    const t = await setup();
    const sunday = new Date(2026, 5, 21, 23).getTime();
    const hours = (day: number, hour: number) =>
      (new Date(2026, 5, day, hour).getTime() - NOW) / 3_600_000;
    for (let day = 13; day <= 21; day++)
      for (const hour of [7, 17])
        await t.workout(
          "Any",
          [hours(day, hour), hours(day, hour + 1)],
          [bench],
        );
    const week = await t.week(sunday);
    expect(week.done).toBe(14);
    // Home shows the first two.
    expect(week.earlier.length).toBeGreaterThanOrEqual(2);
  });

  it("holds a week with four workouts a day", async () => {
    const t = await setup();
    const sunday = new Date(2026, 5, 21, 23).getTime();
    const hours = (day: number, hour: number) =>
      (new Date(2026, 5, day, hour).getTime() - NOW) / 3_600_000;
    for (let day = 14; day <= 21; day++)
      for (const hour of [7, 11, 15, 19])
        await t.workout(
          "Any",
          [hours(day, hour), hours(day, hour + 1)],
          [bench],
        );
    expect((await t.week(sunday)).done).toBe(28);
  });
});
