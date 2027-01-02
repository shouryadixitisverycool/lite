import { DatabaseSync } from "node:sqlite";
import { createLocalWriter, type SqlDatabase } from "@lite/core";
import { describe, expect, it } from "vitest";
import { expoSqliteDriver } from "../data/expo-sqlite-driver";
import { fakeExpoDatabase } from "../data/fake-expo-database";
import { readActiveWorkout } from "../workout/read-workout";
import {
  BENCH,
  CURL,
  homeFixture,
  kg,
  ME,
  PLANK,
  PUSHUPS,
} from "./home.testing";
import { runningLifts, weightText } from "./lifts";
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

  it("matches readActiveWorkout + runningLifts across warmups, drops, split sets, help weights, PRs, custom lifts, and empty entries without querying ownWeightsG", async () => {
    const t = await setup();
    const customId = "0193c8a1-0000-7000-8000-000000099901";
    let seq = 5000;
    const genId = () =>
      `0193c8a1-0000-7000-8000-${String(++seq).padStart(12, "0")}`;
    const writer = createLocalWriter({ ownerId: ME, generateId: genId });
    const iso = (h: number) => new Date(NOW + h * 3_600_000).toISOString();

    await t.store.transaction(async (tx) => {
      await tx.upsertCustomExercise({
        id: customId,
        ownerId: ME,
        updatedAt: iso(-60),
        name: "Cable Fly",
        kind: "weightReps",
        equipment: "cable",
        primaryMuscles: ["chest"],
        secondaryMuscles: [],
        archived: false,
        sides: 1,
        syncError: false,
      });
    });

    // Previous finished workout with weights for every exercise so lastTime fallback is observable.
    await t.workout(
      "Prior",
      [-48, -47],
      [
        [BENCH, [kg(95, 5)]],
        [CURL, [kg(35, 10)]],
        [PUSHUPS, [kg(-15, 8)]],
        [customId, [kg(22.5, 12)]],
      ],
    );

    // Active workout covering every edge case in runningLifts.
    await t.store.transaction(async (tx) => {
      const wid = genId();
      await writer.createWorkout(tx, wid, {
        title: "Full Body",
        startedAt: iso(-0.5),
      });

      // 1. Logged weighted working set + drop + PR -> skips lastTime.
      const e1 = genId();
      await writer.createEntry(tx, e1, {
        workoutId: wid,
        exerciseId: BENCH,
        position: 0,
      });
      await writer.createSet(tx, genId(), {
        workoutId: wid,
        entryId: e1,
        position: 0,
        weightG: 100_000,
        reps: 5,
        completedAt: iso(-0.4),
        prKinds: ["weight"],
      });
      await writer.createSet(tx, genId(), {
        workoutId: wid,
        entryId: e1,
        position: 1,
        type: "drop",
        weightG: 80_000,
        reps: 8,
        completedAt: iso(-0.39),
      });

      // 2. Warmup logged with weight + unlogged unweighted working set -> heaviest(logged) wins, skips lastTime.
      const e2 = genId();
      await writer.createEntry(tx, e2, {
        workoutId: wid,
        exerciseId: CURL,
        position: 1,
      });
      await writer.createSet(tx, genId(), {
        workoutId: wid,
        entryId: e2,
        position: 0,
        type: "warmup",
        weightG: 20_000,
        reps: 10,
        completedAt: iso(-0.35),
      });
      await writer.createSet(tx, genId(), {
        workoutId: wid,
        entryId: e2,
        position: 1,
        type: "normal",
        weightG: null,
        reps: null,
        completedAt: null,
      });

      // 3. Unlogged warmup with weight + unlogged unweighted working set -> heaviest(logged) and heaviest(sets) are null -> MUST fall back to lastTime!
      const e3 = genId();
      await writer.createEntry(tx, e3, {
        workoutId: wid,
        exerciseId: CURL,
        position: 2,
      });
      await writer.createSet(tx, genId(), {
        workoutId: wid,
        entryId: e3,
        position: 0,
        type: "warmup",
        weightG: 15_000,
        reps: 10,
        completedAt: null,
      });
      await writer.createSet(tx, genId(), {
        workoutId: wid,
        entryId: e3,
        position: 1,
        type: "normal",
        weightG: null,
        reps: null,
        completedAt: null,
      });

      // 4. Split set: left logged, right planned heavier -> not done yet, shows heaviest logged weight.
      const e4 = genId();
      await writer.createEntry(tx, e4, {
        workoutId: wid,
        exerciseId: customId,
        position: 3,
      });
      const s4 = genId();
      await writer.createSet(tx, s4, {
        workoutId: wid,
        entryId: e4,
        position: 0,
        weightG: 18_000,
        reps: 10,
        completedAt: iso(-0.3),
      });
      await writer.patchSet(tx, s4, {
        side: "left",
        otherWeightG: 25_000,
        otherReps: 10,
        otherCompletedAt: null,
      });

      // 5. Negative help weight planned -> skips lastTime (negative is a number, not null).
      const e5 = genId();
      await writer.createEntry(tx, e5, {
        workoutId: wid,
        exerciseId: PUSHUPS,
        position: 4,
      });
      await writer.createSet(tx, genId(), {
        workoutId: wid,
        entryId: e5,
        position: 0,
        weightG: -20_000,
        reps: 8,
        completedAt: null,
      });

      // 6. Empty entry (0 sets) -> falls back to lastTime.
      const e6 = genId();
      await writer.createEntry(tx, e6, {
        workoutId: wid,
        exerciseId: customId,
        position: 5,
      });

      // 7. Planned weightG: 0 -> skips lastTime (0 is a number, not null).
      const e7 = genId();
      await writer.createEntry(tx, e7, {
        workoutId: wid,
        exerciseId: PUSHUPS,
        position: 6,
      });
      await writer.createSet(tx, genId(), {
        workoutId: wid,
        entryId: e7,
        position: 0,
        weightG: 0,
        reps: 12,
        completedAt: null,
      });

      // 8. Split set with weightG: null and otherWeightG: 25_000 -> skips lastTime.
      const e8 = genId();
      await writer.createEntry(tx, e8, {
        workoutId: wid,
        exerciseId: customId,
        position: 7,
      });
      const s8 = genId();
      await writer.createSet(tx, s8, {
        workoutId: wid,
        entryId: e8,
        position: 0,
        weightG: null,
        reps: null,
        completedAt: null,
      });
      await writer.patchSet(tx, s8, {
        side: "left",
        otherWeightG: 25_000,
        otherReps: 8,
        otherCompletedAt: null,
      });
    });

    const queries: string[] = [];
    const data = await t.store.read((db) => {
      const spy: SqlDatabase = {
        ...db,
        get: (sql, params) => {
          queries.push(sql);
          return db.get(sql, params);
        },
        all: (sql, params) => {
          queries.push(sql);
          return db.all(sql, params);
        },
      };
      return readHome(spy, ME, NOW);
    });

    const expectedLifts = await t.store.read(async (db) => {
      const active = await readActiveWorkout(db, ME);
      if (!active) throw new Error("expected active workout");
      return runningLifts(active, data.customs);
    });

    expect(data.sessions).toHaveLength(1);
    expect(data.sessions[0]?.kind).toBe("running");
    expect(data.sessions[0]?.lifts).toEqual(expectedLifts);

    // Must never query ownWeightsG, exercise_notes, or outbox during readHome.
    expect(queries.some((sql) => sql.includes("WITH own AS"))).toBe(false);
    expect(queries.some((sql) => sql.includes("exercise_notes"))).toBe(false);
    expect(queries.some((sql) => sql.includes("FROM outbox"))).toBe(false);
    // Only entries 3 (CURL) and 6 (customId) need readLastTime -> exactly 2 calls.
    expect(
      queries.filter((sql) => sql.includes("e.workout_id <> ?")),
    ).toHaveLength(2);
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
