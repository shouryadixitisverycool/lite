import { describe, expect, it } from "vitest";
import type { ExerciseKind, PrKind, Uuid } from "../protocol/types.ts";
import { MemorySyncStore } from "../sync/memory-store.ts";
import { createLocalWriter, type StoredWorkoutSet } from "../sync/store.ts";
import { S, SAM, seedWorkout } from "../watch/test-helpers.ts";
import {
  fillFromPrevious,
  type LookupPreviousPerformance,
  type PreviousPerformance,
  type PreviousPerformanceQuery,
} from "./previous-performance.ts";
import { createSetActions, RepsMissingError } from "./set-actions.ts";

const AT = "2026-12-15T09:30:00.000Z";

/** A lookup that answers from a fixed table keyed by setNumber and records every call. */
function stubLookup(bySetNumber: Record<number, PreviousPerformance>) {
  const calls: Array<{ workoutId: Uuid; queries: PreviousPerformanceQuery[] }> =
    [];
  const lookup: LookupPreviousPerformance = async (_tx, workoutId, queries) => {
    calls.push({ workoutId, queries: [...queries] });
    const out = new Map<Uuid, PreviousPerformance>();
    for (const q of queries) {
      const p = bySetNumber[q.setNumber];
      if (p) out.set(q.setId, p);
    }
    return out;
  };
  return { lookup, calls };
}

async function setup(
  previous: Record<number, PreviousPerformance>,
  sets: Array<{ weightG: number | null; reps: number | null }>,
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

  it("completes a duration exercise's set with no reps", async () => {
    const t = await setup({}, [{ weightG: null, reps: null }], "duration");
    await t.store.transaction((tx) =>
      t.actions.completeSet(tx, S(t.fx, 0, 0), AT),
    );
    expect(t.row(0)).toMatchObject({ reps: null, completedAt: AT });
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
        sets.map((set, i) => ({ set, exerciseId, setNumber: i + 1 })),
      ),
    );
    expect(t.calls).toHaveLength(1);
    expect(t.calls[0]?.queries.map((q) => q.setNumber)).toEqual([1, 3]);
    expect([...plan.values()]).toEqual([
      { weightG: 1, reps: 1, weightFromPrevious: true, repsFromPrevious: true },
      {
        weightG: 5,
        reps: 5,
        weightFromPrevious: false,
        repsFromPrevious: false,
      },
      // No previous for set 3: stays as entered.
      {
        weightG: null,
        reps: 3,
        weightFromPrevious: false,
        repsFromPrevious: false,
      },
    ]);
  });

  it("makes no call when every set has weight and reps", async () => {
    const t = await setup({}, [{ weightG: 5, reps: 5 }]);
    await t.store.transaction((tx) =>
      t.actions.planCompletions(tx, t.fx.workoutId, [
        {
          set: t.row(0) as StoredWorkoutSet,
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
        { weightG: null, reps: null },
        { weightG: null, reps: 8 },
      ),
    ).toEqual({
      weightG: null,
      reps: 8,
      weightFromPrevious: false,
      repsFromPrevious: true,
    });
  });

  it("no previous leaves the set as is", () => {
    expect(fillFromPrevious({ weightG: 3, reps: null }, undefined)).toEqual({
      weightG: 3,
      reps: null,
      weightFromPrevious: false,
      repsFromPrevious: false,
    });
  });
});
