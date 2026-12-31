import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { expoSqliteDriver } from "../data/expo-sqlite-driver";
import { fakeExpoDatabase } from "../data/fake-expo-database";
import {
  BENCH,
  CURL,
  homeFixture,
  kg,
  ME,
  PLANK,
  PUSHUPS,
} from "./home.testing";
import { weightText } from "./lifts";
import { readHome } from "./read-home";

// Local time on purpose: Wednesday 17 June 2026, 18:00.
const NOW = new Date(2026, 5, 17, 18).getTime();

async function setup() {
  const t = await homeFixture(
    expoSqliteDriver(fakeExpoDatabase(new DatabaseSync(":memory:"))),
    NOW,
  );
  return {
    ...t,
    read: (nowMs = NOW) => t.store.read((db) => readHome(db, ME, nowMs)),
  };
}

/** What Home says for each: its kind, its name, and "name: weight, sets" per lift. */
const said = (home: Awaited<ReturnType<typeof readHome>>) =>
  home.sessions.map((s) => [
    s.kind,
    s.name,
    ...s.lifts.map((l) => `${weightText(l, "kg") ?? "-"}, ${l.sets}`),
  ]);

describe("readHome", () => {
  it("has nothing for a new account", async () => {
    const t = await setup();
    expect(await t.read()).toMatchObject({
      sessions: [],
      routines: [],
      recent: [],
      friends: 0,
    });
  });

  it("has today's routines, and none of tomorrow's", async () => {
    const t = await setup();
    await t.routine("Push", [3], [[BENCH, [kg(80, 5), kg(80, 6)]]]);
    await t.routine("Core", [3], [[PLANK, [{ durationS: 60 }]]]);
    await t.routine("Pull", [4], []);
    expect(said(await t.read())).toEqual([
      ["today", "Push", "80 kg, 2 sets of 5 to 6"],
      ["today", "Core", "-, 1 set of 1:00"],
    ]);
  });

  it("reads bodyweight, timed and empty plans, and leaves warm-ups and drops out of the count", async () => {
    const t = await setup();
    await t.routine(
      "Mixed",
      [3],
      [
        [PUSHUPS, [{ reps: 12 }, { reps: 12 }]],
        [PLANK, [{ durationS: 45 }, { durationS: 75 }]],
        [BENCH, [{}, {}, {}]],
        [CURL, []],
        [
          BENCH,
          [
            kg(100, 1, { type: "warmup" }),
            kg(80, 5),
            kg(60, 12, { type: "drop" }),
          ],
        ],
        [PUSHUPS, [kg(-20, 8)]],
      ],
    );
    expect(said(await t.read())[0]?.slice(2)).toEqual([
      "-, 2 sets of 12",
      "-, 2 sets of 45 s to 1:15",
      "-, 3 sets",
      "-, 0 sets",
      "80 kg, 1 set of 5",
      "20 kg help, 1 set of 8",
    ]);
  });

  it("counts both sides of a planned split set", async () => {
    const t = await setup();
    await t.routine(
      "Arms",
      [3],
      [[CURL, [kg(15, 8), kg(15, 8)]]],
      [
        {
          exerciseId: CURL,
          setNumber: 2,
          weightG: 15_000,
          reps: 8,
          rightWeightG: 17_500,
          rightReps: 10,
        },
      ],
    );
    expect(said(await t.read())).toEqual([
      ["today", "Arms", "17.5 kg, 2 sets of 8 to 10"],
    ]);
  });

  it("shows only the workout that runs, with last time's weight on a lift you haven't begun", async () => {
    const t = await setup();
    await t.routine("Push", [3], [[BENCH, [kg(80, 5)]]]);
    await t.workout("Old", [-50, -49], [[CURL, [kg(30, 10)]]]);
    await t.workout(
      " ",
      [-0.5],
      [
        [BENCH, [kg(82.5, 5), kg(90, 5, { done: false })]],
        [CURL, [{ done: false }]],
      ],
    );
    const home = await t.read();
    expect(said(home)).toEqual([
      [
        "running",
        "Workout",
        "82.5 kg, 1 of 2 sets done",
        "30 kg, 0 of 1 set done",
      ],
    ]);
    expect(home.sessions[0]?.lifts.map((l) => l.done)).toEqual([false, false]);
  });

  it("shows the planned weight on a lift you haven't begun, over last time's", async () => {
    const t = await setup();
    await t.workout("Old", [-50, -49], [[CURL, [kg(30, 10)]]]);
    await t.workout("Arms", [-0.5], [[CURL, [kg(32.5, 8, { done: false })]]]);
    expect(said(await t.read())).toEqual([
      ["running", "Arms", "32.5 kg, 0 of 1 set done"],
    ]);
  });

  it("keeps what's left today ahead of what you did", async () => {
    const t = await setup();
    const push = await t.routine("Push", [3], [[BENCH, [kg(80, 5)]]]);
    await t.routine("Core", [3], [[PLANK, [{ durationS: 60 }]]]);
    await t.workout(
      "Push",
      [-3, -2],
      [
        [BENCH, [kg(85, 5)]],
        [CURL, [kg(30, 8, { done: false })]],
      ],
      push,
    );
    expect(said(await t.read())).toEqual([
      ["today", "Core", "-, 1 set of 1:00"],
      // Nothing logged for the curl.
      ["done", "Push", "85 kg, 1 set of 5"],
    ]);
  });

  it("shows a routine you did twice today once, with the latest", async () => {
    const t = await setup();
    const push = await t.routine("Push", [3], [[BENCH, [kg(80, 5)]]]);
    await t.workout("Push", [-9, -8], [[BENCH, [kg(80, 5)]]], push);
    await t.workout("Push", [-3, -2], [[BENCH, [kg(85, 5)]]], push);
    // Not from a routine, so these are two workouts.
    await t.workout("Extra", [-7, -6], [[CURL, [kg(30, 8)]]]);
    await t.workout("Extra", [-5, -4], [[CURL, [kg(32.5, 8)]]]);
    expect(said(await t.read())).toEqual([
      ["done", "Push", "85 kg, 1 set of 5"],
      ["done", "Extra", "32.5 kg, 1 set of 8"],
      ["done", "Extra", "30 kg, 1 set of 8"],
    ]);
  });

  it("goes by the day a workout ended, and moves on at midnight", async () => {
    const t = await setup();
    await t.routine("Pull", [4], [[CURL, [kg(30, 10)]]]);
    // From yesterday 23:00 to today 01:00.
    await t.workout("Late", [-19, -17], [[BENCH, [kg(80, 5)]]]);
    expect(said(await t.read())).toEqual([
      ["done", "Late", "80 kg, 1 set of 5"],
    ]);
    const midnight = new Date(NOW).setHours(24, 0, 0, 0);
    expect(said(await t.read(midnight - 1))[0]?.[0]).toBe("done");
    expect(said(await t.read(midnight))).toEqual([
      ["today", "Pull", "30 kg, 1 set of 10"],
    ]);
  });

  it("shows the next planned one on a rest day, with its day", async () => {
    const t = await setup();
    await t.routine("Push", [1], []);
    await t.routine("Legs", [5], [[BENCH, [kg(80, 5)]]]);
    expect((await t.read()).sessions).toMatchObject([
      { kind: "next", name: "Legs", day: 5, upNext: true },
    ]);
  });

  it("shows the drawer's next one when no routine has a day", async () => {
    const t = await setup();
    const push = await t.routine("Push", [], []);
    const pull = await t.routine("Pull", [], []);
    expect((await t.read()).sessions).toMatchObject([
      { kind: "next", name: "Push", day: null, upNext: false },
    ]);
    await t.workout("Pull", [-60, -59], [[CURL, [kg(30, 8)]]], pull);
    await t.workout("Push", [-30, -29], [[BENCH, [kg(80, 5)]]], push);
    expect((await t.read()).sessions).toMatchObject([
      { kind: "next", name: "Pull", day: null, upNext: true },
    ]);
  });

  it("leaves a workout with nothing logged out", async () => {
    const t = await setup();
    await t.workout("Empty", [-3, -2], []);
    expect(await t.read()).toMatchObject({ sessions: [], recent: [] });
  });
});

describe("weightText", () => {
  it("follows your unit", async () => {
    const t = await setup();
    await t.routine("Push", [3], [[BENCH, [{ weightG: 102_058, reps: 5 }]]]);
    const lift = (await t.read()).sessions[0]?.lifts[0];
    if (!lift) throw new Error("no lift");
    expect(weightText(lift, "lb")).toBe("225 lb");
    expect(weightText({ ...lift, weightG: 0 }, "lb")).toBeNull();
  });
});
