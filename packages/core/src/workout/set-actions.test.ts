import { describe, expect, it } from "vitest";
import { LIBRARY_EXERCISES } from "../library/catalog.ts";
import type { ExerciseKind, PrKind, Uuid } from "../protocol/types.ts";
import { MemorySyncStore } from "../sync/memory-store.ts";
import {
  createLocalWriter,
  EVEN_SET,
  type StoredWorkoutSet,
} from "../sync/store.ts";
import { S, SAM, seedWorkout } from "../watch/test-helpers.ts";
import {
  fillFromPrevious,
  type LookupPreviousPerformance,
  type PreviousPerformance,
  type PreviousPerformanceQuery,
} from "./previous-performance.ts";
import {
  createSetActions,
  RepsMissingError,
  TimeMissingError,
} from "./set-actions.ts";
import { SideMissingError, SideNotFoundError } from "./split-sets.ts";

const AT = "2026-12-15T09:30:00.000Z";

/** A lookup that answers from a fixed table keyed by setNumber and records every call. */
function stubLookup(bySetNumber: Record<number, Partial<PreviousPerformance>>) {
  const calls: Array<{ workoutId: Uuid; queries: PreviousPerformanceQuery[] }> =
    [];
  const lookup: LookupPreviousPerformance = async (_tx, workoutId, queries) => {
    calls.push({ workoutId, queries: [...queries] });
    const out = new Map<Uuid, PreviousPerformance>();
    for (const q of queries) {
      const p = bySetNumber[q.setNumber];
      if (p) {
        out.set(q.setId, {
          ...EVEN_SET,
          weightG: null,
          reps: null,
          completedAt: null,
          durationS: null,
          ...p,
        });
      }
    }
    return out;
  };
  return { lookup, calls };
}

async function setup(
  previous: Record<number, Partial<PreviousPerformance>>,
  sets: Array<{
    weightG: number | null;
    reps: number | null;
    durationS?: number | null;
  }>,
  kind?: ExerciseKind,
) {
  const store = new MemorySyncStore();
  const writer = createLocalWriter({ ownerId: SAM, now: () => 0 });
  const { lookup, calls } = stubLookup(previous);
  const prSeen: StoredWorkoutSet[] = [];
  const actions = createSetActions({
    writer,
    lookupPreviousPerformance: lookup,
    detectPrKinds: async (_tx, set): Promise<PrKind[]> => {
      prSeen.push(set);
      return (set.weightG ?? 0) >= 100_000 ? ["weight"] : [];
    },
  });
  const fx = await seedWorkout(store, writer, {
    entries: [{ name: "Bench", sets: sets.length, kind }],
  });
  await store.transaction(async (tx) => {
    for (const [n, v] of sets.entries()) {
      await writer.patchSet(tx, S(fx, 0, n), v);
    }
  });
  const row = (n: number) => store.listSets().find((s) => s.id === S(fx, 0, n));
  const lastOp = (n: number) =>
    store
      .getOutbox()
      .filter((o) => o.rowId === S(fx, 0, n))
      .at(-1);
  return { store, writer, actions, calls, prSeen, fx, row, lastOp };
}

describe("completeSet fills empty weight and reps from the previous performance", () => {
  it("fills both when both are empty, and PR detection sees the filled values", async () => {
    const t = await setup({ 1: { weightG: 100_000, reps: 5 } }, [
      { weightG: null, reps: null },
    ]);
    await t.store.transaction((tx) =>
      t.actions.completeSet(tx, S(t.fx, 0, 0), AT),
    );
    expect(t.row(0)).toMatchObject({
      weightG: 100_000,
      reps: 5,
      completedAt: AT,
      prKinds: ["weight"],
    });
    expect(t.prSeen.at(-1)).toMatchObject({ weightG: 100_000, reps: 5 });
    expect(t.lastOp(0)?.fields).toEqual({
      completedAt: AT,
      prKinds: ["weight"],
      weightG: 100_000,
      reps: 5,
    });
    expect(t.calls).toEqual([
      {
        workoutId: t.fx.workoutId,
        queries: [
          {
            setId: S(t.fx, 0, 0),
            exerciseId: t.fx.exerciseIds[0],
            setNumber: 1,
          },
        ],
      },
    ]);
  });

  it("fills only the empty field", async () => {
    const t = await setup({ 1: { weightG: 80_000, reps: 6 } }, [
      { weightG: 70_000, reps: null },
    ]);
    await t.store.transaction((tx) =>
      t.actions.completeSet(tx, S(t.fx, 0, 0), AT),
    );
    expect(t.row(0)).toMatchObject({ weightG: 70_000, reps: 6 });
    expect(t.lastOp(0)?.fields).toEqual({
      completedAt: AT,
      prKinds: [],
      reps: 6,
    });
  });

  it("never overwrites entered values, including zero, and skips the lookup", async () => {
    const t = await setup({ 1: { weightG: 80_000, reps: 6 } }, [
      { weightG: 0, reps: 0 },
    ]);
    await t.store.transaction((tx) =>
      t.actions.completeSet(tx, S(t.fx, 0, 0), AT),
    );
    expect(t.row(0)).toMatchObject({ weightG: 0, reps: 0 });
    expect(t.calls).toEqual([]);
    expect(t.lastOp(0)?.fields).toEqual({ completedAt: AT, prKinds: [] });
  });

  it("asks for the set's 1-based place in position order", async () => {
    const t = await setup({}, [
      { weightG: 1, reps: 1 },
      { weightG: 1, reps: 1 },
      { weightG: null, reps: 1 },
    ]);
    // Reorder so the empty set (created third) sits second: positions 0, 20, 10.
    await t.store.transaction(async (tx) => {
      await t.writer.patchSet(tx, S(t.fx, 0, 1), { position: 20 });
      await t.writer.patchSet(tx, S(t.fx, 0, 2), { position: 10 });
    });
    await t.store.transaction((tx) =>
      t.actions.completeSet(tx, S(t.fx, 0, 2), AT),
    );
    expect(t.calls.at(-1)?.queries[0]?.setNumber).toBe(2);
  });

  it("refuses a set with no reps and no previous performance, and writes nothing", async () => {
    const t = await setup({}, [{ weightG: 60_000, reps: null }]);
    const opsBefore = t.store.getOutbox().length;
    await expect(
      t.store.transaction((tx) => t.actions.completeSet(tx, S(t.fx, 0, 0), AT)),
    ).rejects.toBeInstanceOf(RepsMissingError);
    expect(t.row(0)).toMatchObject({ reps: null, completedAt: null });
    expect(t.store.getOutbox()).toHaveLength(opsBefore);
  });

  it("never fills or asks for a time outside timed exercises", async () => {
    for (const kind of [
      "weightReps",
      "weightDuration",
      "distanceDuration",
    ] as const) {
      const t = await setup(
        { 1: { weightG: 50_000, reps: 5, durationS: 60 } },
        [{ weightG: null, reps: null }],
        kind,
      );
      await t.store.transaction((tx) =>
        t.actions.completeSet(tx, S(t.fx, 0, 0), AT),
      );
      expect(t.lastOp(0)?.fields).toEqual({
        completedAt: AT,
        prKinds: [],
        weightG: 50_000,
        reps: 5,
      });
    }
  });

  it("uncompleteSet keeps filled values", async () => {
    const t = await setup({ 1: { weightG: 50_000, reps: 10 } }, [
      { weightG: null, reps: null },
    ]);
    await t.store.transaction(async (tx) => {
      await t.actions.completeSet(tx, S(t.fx, 0, 0), AT);
      await t.actions.uncompleteSet(tx, S(t.fx, 0, 0));
    });
    expect(t.row(0)).toMatchObject({
      weightG: 50_000,
      reps: 10,
      completedAt: null,
    });
  });
});

it.each(["weightDuration", "distanceDuration"] as const)(
  "completeSet logs an empty %s set with no last time",
  async (kind) => {
    const t = await setup({}, [{ weightG: null, reps: null }], kind);
    await t.store.transaction((tx) =>
      t.actions.completeSet(tx, S(t.fx, 0, 0), AT),
    );
    expect(t.lastOp(0)?.fields).toEqual({ completedAt: AT, prKinds: [] });
  },
);

describe("completeSet on a timed exercise", () => {
  const complete = (t: Awaited<ReturnType<typeof setup>>) =>
    t.store.transaction((tx) => t.actions.completeSet(tx, S(t.fx, 0, 0), AT));

  it.each([null, 0])(
    "logs last time's time, and nothing else, when the set's is %s",
    async (durationS) => {
      const t = await setup(
        { 1: { weightG: 5_000, reps: 3, durationS: 65 } },
        [{ weightG: null, reps: null, durationS }],
        "duration",
      );
      await complete(t);
      expect(t.lastOp(0)?.fields).toEqual({
        completedAt: AT,
        prKinds: [],
        durationS: 65,
      });
      expect(t.prSeen.at(-1)).toMatchObject({ durationS: 65, reps: null });
      expect(t.row(0)).toMatchObject({ durationS: 65, completedAt: AT });
    },
  );

  it("knows a timed exercise from the library", async () => {
    const t = await setup({ 1: { durationS: 65 } }, []);
    const plank = LIBRARY_EXERCISES.find((e) => e.kind === "duration");
    if (!plank) throw new Error("no timed exercise in the library");
    const entryId = "0193c8a1-0000-7000-8000-0000000000a1";
    const setId = "0193c8a1-0000-7000-8000-0000000000a2";
    await t.store.transaction(async (tx) => {
      const { workoutId } = t.fx;
      await t.writer.createEntry(tx, entryId, {
        workoutId,
        exerciseId: plank.id,
        position: 5,
      });
      await t.writer.createSet(tx, setId, { workoutId, entryId, position: 0 });
      await t.actions.completeSet(tx, setId, AT);
    });
    expect(t.store.listSets().find((s) => s.id === setId)).toMatchObject({
      durationS: 65,
      completedAt: AT,
    });
  });

  it("fills the time of a set that already has weight and reps", async () => {
    const t = await setup(
      { 1: { durationS: 65 } },
      [{ weightG: 0, reps: 0 }],
      "duration",
    );
    await complete(t);
    expect(t.row(0)).toMatchObject({ weightG: 0, reps: 0, durationS: 65 });
  });

  it("keeps an entered time and skips the lookup", async () => {
    const t = await setup(
      { 1: { durationS: 65 } },
      [{ weightG: null, reps: null, durationS: 40 }],
      "duration",
    );
    await complete(t);
    expect(t.calls).toEqual([]);
    expect(t.lastOp(0)?.fields).toEqual({ completedAt: AT, prKinds: [] });
    expect(t.row(0)).toMatchObject({ durationS: 40 });
  });

  it.each([
    ["no time and no last time", null, {}],
    ["0 and no last time", 0, {}],
    ["no time and a last time of 0", null, { 1: { durationS: 0 } }],
    ["reps but no time", null, { 1: { reps: 8 } }],
  ])("refuses a set with %s, and writes nothing", async (_, own, previous) => {
    const t = await setup(
      previous,
      [{ weightG: null, reps: 8, durationS: own }],
      "duration",
    );
    const opsBefore = t.store.getOutbox().length;
    await expect(complete(t)).rejects.toBeInstanceOf(TimeMissingError);
    expect(t.row(0)).toMatchObject({ durationS: own, completedAt: null });
    expect(t.store.getOutbox()).toHaveLength(opsBefore);
  });
});

describe("planCompletions", () => {
  it("makes one lookup call for the batch and only asks about empty sets", async () => {
    const t = await setup(
      { 1: { weightG: 1, reps: 1 }, 2: { weightG: 2, reps: 2 } },
      [
        { weightG: null, reps: null },
        { weightG: 5, reps: 5 },
        { weightG: null, reps: 3 },
      ],
    );
    const sets = [0, 1, 2].map((n) => t.row(n) as StoredWorkoutSet);
    const exerciseId = t.fx.exerciseIds[0] as Uuid;
    const plan = await t.store.transaction((tx) =>
      t.actions.planCompletions(
        tx,
        t.fx.workoutId,
        sets.map((set, i) => ({
          set,
          side: null,
          exerciseId,
          setNumber: i + 1,
        })),
      ),
    );
    expect(t.calls).toHaveLength(1);
    expect(t.calls[0]?.queries.map((q) => q.setNumber)).toEqual([1, 3]);
    expect([...plan.values()]).toEqual([
      {
        weightG: 1,
        reps: 1,
        durationS: null,
        weightFromPrevious: true,
        repsFromPrevious: true,
        durationFromPrevious: false,
      },
      {
        weightG: 5,
        reps: 5,
        durationS: null,
        weightFromPrevious: false,
        repsFromPrevious: false,
        durationFromPrevious: false,
      },
      // No previous for set 3: stays as entered.
      {
        weightG: null,
        reps: 3,
        durationS: null,
        weightFromPrevious: false,
        repsFromPrevious: false,
        durationFromPrevious: false,
      },
    ]);
  });

  it("makes no call when every set has weight and reps", async () => {
    const t = await setup({}, [{ weightG: 5, reps: 5 }]);
    await t.store.transaction((tx) =>
      t.actions.planCompletions(tx, t.fx.workoutId, [
        {
          set: t.row(0) as StoredWorkoutSet,
          side: null,
          exerciseId: t.fx.exerciseIds[0] as Uuid,
          setNumber: 1,
        },
      ]),
    );
    expect(t.calls).toEqual([]);
  });
});

describe("fillFromPrevious", () => {
  it("a null in the previous set fills nothing for that field", () => {
    expect(
      fillFromPrevious(
        { weightG: null, reps: null, durationS: null },
        { weightG: null, reps: 8, durationS: 60 },
        false,
      ),
    ).toEqual({
      weightG: null,
      reps: 8,
      durationS: null,
      weightFromPrevious: false,
      repsFromPrevious: true,
      durationFromPrevious: false,
    });
  });

  it("no previous leaves the set as is", () => {
    expect(
      fillFromPrevious(
        { weightG: 3, reps: null, durationS: null },
        undefined,
        false,
      ),
    ).toEqual({
      weightG: 3,
      reps: null,
      durationS: null,
      weightFromPrevious: false,
      repsFromPrevious: false,
      durationFromPrevious: false,
    });
  });
});

describe("a split set", () => {
  const LATER = "2026-12-15T09:31:00.000Z";
  const splitUp = async (
    previous: Record<number, Partial<PreviousPerformance>> = {},
    lift: { weightG: number | null; reps: number | null } = {
      weightG: null,
      reps: null,
    },
  ) => {
    const t = await setup(previous, [lift]);
    const id = S(t.fx, 0, 0);
    await t.store.transaction((tx) =>
      t.writer.patchSet(tx, id, { side: "left" }),
    );
    const complete = (at: string, side?: "left" | "right") =>
      t.store.transaction((tx) => t.actions.completeSet(tx, id, at, side));
    const undo = (side: "left" | "right") =>
      t.store.transaction((tx) => t.actions.uncompleteSet(tx, id, side));
    return { ...t, id, complete, undo };
  };

  it("fills each side from the same side last time", async () => {
    const t = await splitUp({
      1: {
        weightG: 20_000,
        reps: 8,
        completedAt: AT,
        side: "left",
        otherWeightG: 17_500,
        otherReps: 6,
        otherCompletedAt: AT,
      },
    });
    await t.complete(AT, "right");
    expect(t.row(0)).toMatchObject({
      side: "right",
      weightG: 17_500,
      reps: 6,
      completedAt: AT,
      otherCompletedAt: null,
    });
    await t.complete(LATER, "left");
    expect(t.row(0)).toMatchObject({
      side: "right",
      completedAt: AT,
      otherWeightG: 20_000,
      otherReps: 8,
      otherCompletedAt: LATER,
    });
  });

  it("unticks one side, and the other keeps its time and moves first", async () => {
    const t = await splitUp({}, { weightG: 100_000, reps: 5 });
    await t.store.transaction((tx) =>
      t.writer.patchSet(tx, t.id, { otherWeightG: 90_000, otherReps: 5 }),
    );
    await t.complete(AT, "left");
    await t.complete(LATER, "right");
    await t.undo("left");
    expect(t.row(0)).toMatchObject({
      side: "right",
      weightG: 90_000,
      completedAt: LATER,
      otherWeightG: 100_000,
      otherCompletedAt: null,
      prKinds: [],
    });
    await t.undo("right");
    expect(t.row(0)).toMatchObject({
      side: "left",
      weightG: 100_000,
      completedAt: null,
      otherWeightG: 90_000,
      otherCompletedAt: null,
    });
  });

  it("needs a side it has, and writes nothing without one", async () => {
    const t = await splitUp({}, { weightG: 60_000, reps: 5 });
    await expect(t.complete(AT)).rejects.toThrow(SideMissingError);
    await t.store.transaction((tx) =>
      t.writer.patchSet(tx, t.id, { ...EVEN_SET, side: "rightOnly" }),
    );
    await expect(t.complete(AT, "left")).rejects.toThrow(SideNotFoundError);
    expect(t.row(0)?.completedAt).toBeNull();
    await t.complete(AT, "right");
    expect(t.row(0)).toMatchObject({ side: "rightOnly", completedAt: AT });
  });
});
