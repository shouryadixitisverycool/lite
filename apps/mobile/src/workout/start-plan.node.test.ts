import { DatabaseSync } from "node:sqlite";
import {
  createLocalWriter,
  type RoutineSummary,
  SqliteSyncStore,
  type Uuid,
  type Weekday,
} from "@lite/core";
import { describe, expect, it } from "vitest";
import { expoSqliteDriver } from "../data/expo-sqlite-driver";
import { fakeExpoDatabase } from "../data/fake-expo-database";
import { inRotation, planStart, readRoutinesToStart } from "./start-plan";

// Local time on purpose: Monday 15 June 2026, 18:00.
const NOW = new Date(2026, 5, 15, 18).getTime();
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

const routine = (id: string, ...weekdays: Weekday[]): RoutineSummary => ({
  id,
  name: id,
  folderId: null,
  position: 0,
  notes: null,
  updatedAt: null,
  exerciseCount: 0,
  setCount: 0,
  exerciseIds: [],
  weekdays,
  syncError: false,
});
const plan = (
  routines: RoutineSummary[],
  finished: Record<string, number> = {},
  nowMs = NOW,
) => {
  const p = planStart(
    {
      list: { folders: [], routines },
      finishedMs: new Map(Object.entries(finished)),
    },
    nowMs,
  );
  return {
    today: p.today.map((r) => r.id),
    others: p.others.map((r) => r.id),
    upNext: p.upNext,
  };
};

describe("inRotation", () => {
  const order = (ids: string[], finished: Record<string, number>) =>
    inRotation(
      ids.map((id) => ({ id })),
      new Map(Object.entries(finished)),
    ).map((r) => r.id);

  it("puts legs next after push and then pull, whatever the weekday", () => {
    expect(
      order(["push", "pull", "legs"], {
        push: NOW - 2 * DAY,
        pull: NOW - DAY,
        legs: NOW - 4 * DAY,
      }),
    ).toEqual(["legs", "push", "pull"]);
  });

  it("puts one never done after those in use, and one you stopped using last", () => {
    expect(
      order(["old", "new", "push", "pull"], {
        old: NOW - 60 * DAY,
        push: NOW - DAY,
        pull: NOW - 3 * DAY,
      }),
    ).toEqual(["pull", "push", "new", "old"]);
  });

  it("counts back from your latest workout, so a long break changes nothing", () => {
    expect(
      order(["push", "new", "pull"], {
        push: NOW - 90 * DAY,
        pull: NOW - 92 * DAY,
      }),
    ).toEqual(["pull", "push", "new"]);
  });

  it("keeps the order it got when none was ever done", () => {
    expect(order(["b", "a", "c"], {})).toEqual(["b", "a", "c"]);
  });
});

describe("planStart", () => {
  it("has the one planned today, with the rest in rotation", () => {
    expect(
      plan([routine("push", 1), routine("pull", 2), routine("legs", 4)], {
        push: NOW - 7 * DAY,
        pull: NOW - 3 * DAY,
        legs: NOW - 5 * DAY,
      }),
    ).toEqual({ today: ["push"], others: ["legs", "pull"], upNext: null });
  });

  it("leaves only what isn't done when several are planned", () => {
    expect(
      plan([routine("push", 1), routine("core", 1)], { push: NOW - HOUR }),
    ).toEqual({ today: ["core"], others: ["push"], upNext: null });
  });

  it("suggests the next one once today's is done, and puts that one last", () => {
    expect(
      plan([routine("push", 1), routine("pull"), routine("legs")], {
        push: NOW - HOUR,
        pull: NOW - DAY,
        legs: NOW - 2 * DAY,
      }),
    ).toEqual({
      today: [],
      others: ["legs", "pull", "push"],
      upNext: "legs",
    });
  });

  it("suggests nothing without a finished routine, or with everything done today", () => {
    expect(plan([routine("push"), routine("pull")]).upNext).toBeNull();
    expect(plan([routine("push")], { push: NOW - HOUR })).toEqual({
      today: [],
      others: ["push"],
      upNext: null,
    });
    expect(plan([])).toEqual({ today: [], others: [], upNext: null });
  });

  it("goes by the phone's own day, right up to midnight", () => {
    const midnight = new Date(NOW).setHours(24, 0, 0, 0);
    const every = routine("push", 1, 2, 3, 4, 5, 6, 7);
    const finished = { push: midnight - 1 };
    expect(plan([every], finished, midnight - 1).today).toEqual([]);
    expect(plan([every], finished, midnight).today).toEqual(["push"]);
  });
});

describe("readRoutinesToStart", () => {
  it("has the latest finish of each routine, from your own finished workouts", async () => {
    const ME: Uuid = "0193c8a1-0000-7000-8000-000000000001";
    const FRIEND: Uuid = "0193c8a1-0000-7000-8000-000000000002";
    let n = 100;
    const id = (): Uuid =>
      `0193c8a1-0000-7000-8000-${String(++n).padStart(12, "0")}`;
    const db = expoSqliteDriver(fakeExpoDatabase(new DatabaseSync(":memory:")));
    const store = await SqliteSyncStore.open(db);
    const push = id();
    const pull = id();
    const legs = id();
    const at = (hour: number) => new Date(NOW + hour * HOUR).toISOString();
    await store.transaction(async (tx) => {
      const writer = createLocalWriter({ ownerId: ME, generateId: id });
      for (const [position, routineId] of [push, pull, legs].entries())
        await writer.createRoutine(tx, routineId, {
          name: "R",
          folderId: null,
          position,
          notes: null,
          exercises: [],
        });
      const workout = (
        ownerId: Uuid,
        routineId: Uuid | null,
        startedAt: string,
        finishedAt: string | null,
      ) =>
        tx.upsertWorkout({
          id: id(),
          ownerId,
          updatedAt: startedAt,
          title: "W",
          notes: null,
          startedAt,
          finishedAt,
          routineId,
          source: "app",
          private: false,
          syncError: false,
        });
      await workout(ME, push, at(-50), at(-49));
      await workout(ME, push, at(-5), at(-4));
      // More than it looks back through, but none is from a routine.
      for (let i = 0; i < 201; i++) await workout(ME, null, at(-3), at(-2));
      await workout(ME, pull, at(-1), null);
      await workout(FRIEND, legs, at(-9), at(-8));
    });
    const { list, finishedMs } = await store.read((r) =>
      readRoutinesToStart(r, ME),
    );
    expect(list.routines.map((r) => r.id)).toEqual([push, pull, legs]);
    expect([...finishedMs]).toEqual([[push, NOW - 4 * HOUR]]);
  });
});
