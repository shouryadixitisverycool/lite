import { describe, expect, it } from "vitest";
import { epley1RM } from "../one-rep-max.ts";
import type { PrKind, SetType, Timestamp, Uuid } from "../protocol/types.ts";
import { MemorySyncStore } from "../sync/memory-store.ts";
import {
  createLocalWriter,
  type LocalWriter,
  type StoredWorkoutSet,
} from "../sync/store.ts";
import {
  detectPrKinds,
  PR_KIND_ORDER,
  patchSetAndRecomputeExercisePrs,
  recomputeAllPrs,
  recomputeExercisePrsFromWorkout,
  recomputeWorkoutExercisePrs,
  samePrKinds,
} from "./pr-detection.ts";
import { createSetActions } from "./set-actions.ts";

const SAM: Uuid = "0193c8a1-0000-7000-8000-000000000001";
const RIA: Uuid = "0193c8a1-0000-7000-8000-000000000002";
const BENCH: Uuid = "0193c8a1-0000-7000-8000-0000000000b1";
const SQUAT: Uuid = "0193c8a1-0000-7000-8000-0000000000b2";
const PLANK: Uuid = "0193c8a1-0000-7000-8000-0000000000b3";
const RUN: Uuid = "0193c8a1-0000-7000-8000-0000000000b4";
const PULLUP: Uuid = "0193c8a1-0000-7000-8000-0000000000b5";

interface SeedSetSpec {
  id?: Uuid;
  type?: SetType;
  weightG?: number | null;
  reps?: number | null;
  durationS?: number | null;
  distanceM?: number | null;
  completedAt?: Timestamp | null;
  prKinds?: PrKind[];
  position?: number;
}

interface SeedEntrySpec {
  id?: Uuid;
  exerciseId: Uuid;
  position?: number;
  sets: SeedSetSpec[];
}

function makeHarness() {
  const store = new MemorySyncStore();
  let seq = 0;
  const nextId = (): Uuid =>
    `0193c8a1-0000-7000-8000-${String(++seq).padStart(12, "0")}`;
  const writer = createLocalWriter({
    ownerId: SAM,
    generateId: nextId,
    now: () => 0,
  });
  const friendWriter = createLocalWriter({
    ownerId: RIA,
    generateId: nextId,
    now: () => 0,
  });

  async function addWorkout(options: {
    id?: Uuid;
    owner?: "sam" | "ria";
    startedAt: Timestamp;
    entries: SeedEntrySpec[];
  }) {
    const w: LocalWriter = options.owner === "ria" ? friendWriter : writer;
    const workoutId = options.id ?? nextId();
    const entryIds: Uuid[] = [];
    const setIds: Uuid[][] = [];

    await store.transaction(async (tx) => {
      await w.createWorkout(tx, workoutId, {
        title: "Workout",
        startedAt: options.startedAt,
      });
      for (const [eIdx, entry] of options.entries.entries()) {
        const entryId = entry.id ?? nextId();
        entryIds.push(entryId);
        await w.createEntry(tx, entryId, {
          workoutId,
          exerciseId: entry.exerciseId,
          position: entry.position ?? eIdx,
        });
        const ids: Uuid[] = [];
        for (const [sIdx, set] of entry.sets.entries()) {
          const setId = set.id ?? nextId();
          ids.push(setId);
          await w.createSet(tx, setId, {
            workoutId,
            entryId,
            position: set.position ?? sIdx,
            type: set.type ?? "normal",
            weightG: set.weightG ?? null,
            reps: set.reps ?? null,
            durationS: set.durationS ?? null,
            distanceM: set.distanceM ?? null,
            completedAt:
              set.completedAt === undefined
                ? options.startedAt
                : set.completedAt,
            prKinds: set.prKinds ?? [],
          });
        }
        setIds.push(ids);
      }
    });

    const setAt = (entryIndex: number, setIndex: number): Uuid => {
      const id = setIds[entryIndex]?.[setIndex];
      if (!id) throw new Error(`Missing set at (${entryIndex}, ${setIndex})`);
      return id;
    };

    return { workoutId, entryIds, setIds, setAt };
  }

  async function detect(
    setId: Uuid,
    override?: Partial<StoredWorkoutSet>,
  ): Promise<PrKind[]> {
    return store.transaction(async (tx) => {
      const row = await tx.getSet(setId);
      if (!row) throw new Error(`Set ${setId} missing`);
      return detectPrKinds(tx, { ...row, ...override });
    });
  }

  return { store, writer, friendWriter, nextId, addWorkout, detect };
}

describe("detectPrKinds", () => {
  it("first-ever completed non-warmup set establishes a baseline without earning PRs", async () => {
    const h = makeHarness();
    const w = await h.addWorkout({
      startedAt: "2026-12-01T09:00:00.000Z",
      entries: [
        {
          exerciseId: BENCH,
          sets: [
            {
              weightG: 100_000,
              reps: 5,
              durationS: 30,
              distanceM: 100,
            },
          ],
        },
      ],
    });
    expect(await h.detect(w.setAt(0, 0))).toEqual([]);
  });

  it("detects each of the 6 PrKinds individually and in canonical order", async () => {
    const h = makeHarness();
    // Baseline workout establishing records for each metric.
    await h.addWorkout({
      startedAt: "2026-12-01T09:00:00.000Z",
      entries: [
        {
          exerciseId: BENCH,
          sets: [
            // weight: 100 kg, reps: 1, volume: 100_000, oneRm: 100 kg
            { weightG: 100_000, reps: 1, completedAt: "2026-12-01T09:05:00Z" },
            // weight: 60 kg, reps: 10, volume: 600_000, oneRm: 80 kg
            { weightG: 60_000, reps: 10, completedAt: "2026-12-01T09:10:00Z" },
          ],
        },
        {
          exerciseId: PLANK,
          sets: [{ durationS: 60 }],
        },
        {
          exerciseId: RUN,
          sets: [{ distanceM: 3_000, durationS: 900 }],
        },
        {
          exerciseId: PULLUP,
          sets: [{ reps: 10 }],
        },
      ],
    });

    // Each set in workout 2 tests one specific metric or a full sweep.
    const w2 = await h.addWorkout({
      startedAt: "2026-12-05T09:00:00.000Z",
      entries: [
        {
          exerciseId: BENCH,
          sets: [
            // oneRm only: 90 kg x 5 -> 1RM = 105 kg (> 100), weight 90 (< 100), vol 450k (< 600k), reps 5 (< 10)
            { weightG: 90_000, reps: 5, completedAt: "2026-12-05T09:05:00Z" },
            // weight only: 102.5 kg x 1 -> weight 102.5 (> 100), 1RM 102.5 (< 105 from set 0), vol 102.5k (< 600k)
            { weightG: 102_500, reps: 1, completedAt: "2026-12-05T09:10:00Z" },
            // volume only: 70 kg x 9 -> vol 630k (> 600k), weight 70 (< 102.5), reps 9 (< 10), 1RM 91 (< 105)
            { weightG: 70_000, reps: 9, completedAt: "2026-12-05T09:15:00Z" },
            // reps only: 40 kg x 12 -> reps 12 (> 10), vol 480k (< 630k), 1RM 56 (< 105)
            { weightG: 40_000, reps: 12, completedAt: "2026-12-05T09:20:00Z" },
          ],
        },
        {
          exerciseId: PLANK,
          sets: [{ durationS: 90 }],
        },
        {
          exerciseId: RUN,
          sets: [{ distanceM: 5_000, durationS: 800 }],
        },
        {
          exerciseId: PULLUP,
          sets: [{ reps: 12 }],
        },
      ],
    });

    expect(await h.detect(w2.setAt(0, 0))).toEqual(["oneRm"]);
    expect(await h.detect(w2.setAt(0, 1))).toEqual(["weight"]);
    expect(await h.detect(w2.setAt(0, 2))).toEqual(["volume"]);
    expect(await h.detect(w2.setAt(0, 3))).toEqual(["reps"]);
    expect(await h.detect(w2.setAt(1, 0))).toEqual(["duration"]);
    expect(await h.detect(w2.setAt(2, 0))).toEqual(["distance"]);
    expect(await h.detect(w2.setAt(3, 0))).toEqual(["reps"]);

    // All 6 metrics beaten at once return canonical PR_KIND_ORDER.
    const w3 = await h.addWorkout({
      startedAt: "2026-12-10T09:00:00.000Z",
      entries: [
        {
          exerciseId: RUN,
          sets: [
            // Establish weight/reps baseline on RUN first.
            {
              weightG: 10_000,
              reps: 1,
              durationS: 900,
              distanceM: 5_000,
              completedAt: "2026-12-10T09:01:00Z",
            },
            // Beat every single metric at once.
            {
              weightG: 20_000,
              reps: 5,
              durationS: 1_200,
              distanceM: 6_000,
              completedAt: "2026-12-10T09:10:00Z",
            },
          ],
        },
      ],
    });
    expect(await h.detect(w3.setAt(0, 0))).toEqual([]);
    expect(await h.detect(w3.setAt(0, 1))).toEqual([...PR_KIND_ORDER]);
  });

  it("excludes ties, including Epley 1RM ties affected by IEEE-754 float noise", async () => {
    // Sanity check that raw floating-point epley1RM indeed has float noise here.
    expect(epley1RM(50, 3)).toBeGreaterThan(epley1RM(55, 1));

    const h = makeHarness();
    await h.addWorkout({
      startedAt: "2026-12-01T09:00:00.000Z",
      entries: [
        {
          exerciseId: BENCH,
          sets: [
            {
              weightG: 55_000,
              reps: 1,
              durationS: 45,
              distanceM: 50,
              completedAt: "2026-12-01T09:05:00Z",
            },
            {
              weightG: 40_000,
              reps: 10,
              completedAt: "2026-12-01T09:10:00Z",
            },
          ],
        },
      ],
    });

    const w2 = await h.addWorkout({
      startedAt: "2026-12-02T09:00:00.000Z",
      entries: [
        {
          exerciseId: BENCH,
          sets: [
            // Exact ties on weight, oneRm, duration, distance
            {
              weightG: 55_000,
              reps: 1,
              durationS: 45,
              distanceM: 50,
              completedAt: "2026-12-02T09:05:00Z",
            },
            // Exact ties on reps and volume
            {
              weightG: 40_000,
              reps: 10,
              completedAt: "2026-12-02T09:10:00Z",
            },
            // Exact mathematical Epley 1RM tie: 50 * (1 + 3/30) == 55
            {
              weightG: 50_000,
              reps: 3,
              completedAt: "2026-12-02T09:15:00Z",
            },
          ],
        },
      ],
    });

    expect(await h.detect(w2.setAt(0, 0))).toEqual([]);
    expect(await h.detect(w2.setAt(0, 1))).toEqual([]);
    expect(await h.detect(w2.setAt(0, 2))).toEqual([]);
  });

  it("excludes warmup sets from earning PRs and from prior history", async () => {
    const h = makeHarness();
    // Only a heavy warmup in workout 1.
    const w1 = await h.addWorkout({
      startedAt: "2026-12-01T09:00:00.000Z",
      entries: [
        {
          exerciseId: BENCH,
          sets: [{ type: "warmup", weightG: 200_000, reps: 20 }],
        },
      ],
    });
    expect(await h.detect(w1.setAt(0, 0))).toEqual([]);

    // Workout 2: normal 60x5 is still the FIRST non-warmup set -> baseline [].
    // Workout 2 set 1: normal 70x5 beats 60x5 (ignoring the 200 kg warmup!).
    // Workout 2 set 2: warmup 300x30 never earns a PR.
    const w2 = await h.addWorkout({
      startedAt: "2026-12-02T09:00:00.000Z",
      entries: [
        {
          exerciseId: BENCH,
          sets: [
            {
              type: "normal",
              weightG: 60_000,
              reps: 5,
              completedAt: "2026-12-02T09:05:00Z",
            },
            {
              type: "normal",
              weightG: 70_000,
              reps: 5,
              completedAt: "2026-12-02T09:10:00Z",
            },
            {
              type: "warmup",
              weightG: 300_000,
              reps: 30,
              completedAt: "2026-12-02T09:15:00Z",
            },
          ],
        },
      ],
    });

    expect(await h.detect(w2.setAt(0, 0))).toEqual([]);
    expect(await h.detect(w2.setAt(0, 1))).toEqual([
      "weight",
      "oneRm",
      "volume",
    ]);
    expect(await h.detect(w2.setAt(0, 2))).toEqual([]);
  });

  it("counts drop and failure sets as eligible PRs and prior history", async () => {
    const h = makeHarness();
    await h.addWorkout({
      startedAt: "2026-12-01T09:00:00.000Z",
      entries: [
        {
          exerciseId: BENCH,
          sets: [{ type: "drop", weightG: 60_000, reps: 8 }],
        },
      ],
    });
    const w2 = await h.addWorkout({
      startedAt: "2026-12-02T09:00:00.000Z",
      entries: [
        {
          exerciseId: BENCH,
          sets: [{ type: "failure", weightG: 65_000, reps: 10 }],
        },
      ],
    });
    expect(await h.detect(w2.setAt(0, 0))).toEqual([
      "weight",
      "oneRm",
      "volume",
      "reps",
    ]);
  });

  it("excludes incomplete sets and non-positive values", async () => {
    const h = makeHarness();
    await h.addWorkout({
      startedAt: "2026-12-01T09:00:00.000Z",
      entries: [
        {
          exerciseId: BENCH,
          sets: [
            // Incomplete heavy set must not count as prior history.
            { weightG: 200_000, reps: 10, completedAt: null },
            // Completed set with zero/negative values must not establish weight/reps baselines.
            {
              weightG: -20_000,
              reps: 0,
              durationS: 0,
              distanceM: 0,
              completedAt: "2026-12-01T09:05:00Z",
            },
          ],
        },
      ],
    });

    const w2 = await h.addWorkout({
      startedAt: "2026-12-02T09:00:00.000Z",
      entries: [
        {
          exerciseId: BENCH,
          sets: [
            { weightG: 80_000, reps: 5, completedAt: null },
            { weightG: 80_000, reps: 5, completedAt: "2026-12-02T09:05:00Z" },
          ],
        },
      ],
    });
    // Incomplete set never earns PRs.
    expect(await h.detect(w2.setAt(0, 0))).toEqual([]);
    // First positive completed set still establishes baseline (neither incomplete nor <=0 set counted).
    expect(await h.detect(w2.setAt(0, 1))).toEqual([]);
  });

  it("handles same-workout progression by completedAt and tiebreaks by (entry.position, set.position, set.id)", async () => {
    const h = makeHarness();
    const sameTime = "2026-12-01T09:00:00.000Z";
    const w = await h.addWorkout({
      startedAt: sameTime,
      entries: [
        {
          exerciseId: BENCH,
          position: 0,
          sets: [
            { weightG: 60_000, reps: 5, completedAt: sameTime },
            { weightG: 70_000, reps: 5, completedAt: sameTime },
          ],
        },
        {
          exerciseId: BENCH,
          position: 1,
          sets: [{ weightG: 80_000, reps: 5, completedAt: sameTime }],
        },
      ],
    });

    expect(await h.detect(w.setAt(0, 0))).toEqual([]);
    expect(await h.detect(w.setAt(0, 1))).toEqual([
      "weight",
      "oneRm",
      "volume",
    ]);
    expect(await h.detect(w.setAt(1, 0))).toEqual([
      "weight",
      "oneRm",
      "volume",
    ]);

    // Out-of-order completedAt inside one workout: position 1 completed earlier than position 0.
    const wOutOfOrder = await h.addWorkout({
      startedAt: "2026-12-02T09:00:00.000Z",
      entries: [
        {
          exerciseId: SQUAT,
          sets: [
            {
              position: 0,
              weightG: 110_000,
              reps: 5,
              completedAt: "2026-12-02T09:10:00.000Z",
            },
            {
              position: 1,
              weightG: 100_000,
              reps: 5,
              completedAt: "2026-12-02T09:05:00.000Z",
            },
          ],
        },
      ],
    });
    // Position 1 was completed first (baseline), position 0 completed later beats it!
    expect(await h.detect(wOutOfOrder.setAt(0, 1))).toEqual([]);
    expect(await h.detect(wOutOfOrder.setAt(0, 0))).toEqual([
      "weight",
      "oneRm",
      "volume",
    ]);
  });

  it("isolates different workouts with the same startedAt and ignores later workouts", async () => {
    const h = makeHarness();
    // Workout 1 establishes baseline 60 kg x 5.
    await h.addWorkout({
      startedAt: "2026-12-01T09:00:00.000Z",
      entries: [{ exerciseId: BENCH, sets: [{ weightG: 60_000, reps: 5 }] }],
    });
    // Two workouts at the exact same instant (written with different ISO precision).
    const wA = await h.addWorkout({
      startedAt: "2026-12-02T09:00:00.000Z",
      entries: [{ exerciseId: BENCH, sets: [{ weightG: 80_000, reps: 5 }] }],
    });
    const wB = await h.addWorkout({
      startedAt: "2026-12-02T09:00:00Z",
      entries: [{ exerciseId: BENCH, sets: [{ weightG: 70_000, reps: 5 }] }],
    });
    // Later workout sees BOTH wA (80 kg) and wB (70 kg), so 75 kg is NOT a PR.
    const wLater = await h.addWorkout({
      startedAt: "2026-12-03T09:00:00.000Z",
      entries: [{ exerciseId: BENCH, sets: [{ weightG: 75_000, reps: 5 }] }],
    });

    // wB does not see wA (same startedAt) nor wLater (later startedAt).
    expect(await h.detect(wA.setAt(0, 0))).toEqual([
      "weight",
      "oneRm",
      "volume",
    ]);
    expect(await h.detect(wB.setAt(0, 0))).toEqual([
      "weight",
      "oneRm",
      "volume",
    ]);
    expect(await h.detect(wLater.setAt(0, 0))).toEqual([]);
  });

  it("ignores other owners' workouts and other exercises", async () => {
    const h = makeHarness();
    // Friend Ria lifts 200 kg bench earlier; Sam lifts 200 kg squat earlier.
    await h.addWorkout({
      owner: "ria",
      startedAt: "2026-12-01T09:00:00.000Z",
      entries: [{ exerciseId: BENCH, sets: [{ weightG: 200_000, reps: 10 }] }],
    });
    await h.addWorkout({
      owner: "sam",
      startedAt: "2026-12-01T09:00:00.000Z",
      entries: [
        { exerciseId: SQUAT, sets: [{ weightG: 200_000, reps: 10 }] },
        { exerciseId: BENCH, sets: [{ weightG: 60_000, reps: 5 }] },
      ],
    });
    const w2 = await h.addWorkout({
      owner: "sam",
      startedAt: "2026-12-02T09:00:00.000Z",
      entries: [{ exerciseId: BENCH, sets: [{ weightG: 70_000, reps: 5 }] }],
    });

    expect(await h.detect(w2.setAt(0, 0))).toEqual([
      "weight",
      "oneRm",
      "volume",
    ]);
  });

  it("integrates with core createSetActions for completeSet and uncompleteSet", async () => {
    const h = makeHarness();
    await h.addWorkout({
      startedAt: "2026-12-01T09:00:00.000Z",
      entries: [{ exerciseId: BENCH, sets: [{ weightG: 60_000, reps: 5 }] }],
    });
    const w2 = await h.addWorkout({
      startedAt: "2026-12-02T09:00:00.000Z",
      entries: [
        {
          exerciseId: BENCH,
          sets: [{ weightG: 80_000, reps: 5, completedAt: null }],
        },
      ],
    });
    const setId = w2.setAt(0, 0);
    const actions = createSetActions({
      writer: h.writer,
      detectPrKinds,
      lookupPreviousPerformance: async () => new Map(),
    });

    await h.store.transaction((tx) =>
      actions.completeSet(tx, setId, "2026-12-02T09:10:00.000Z"),
    );
    expect(h.store.listSets(w2.workoutId)[0]?.prKinds).toEqual([
      "weight",
      "oneRm",
      "volume",
    ]);

    await h.store.transaction((tx) => actions.uncompleteSet(tx, setId));
    expect(h.store.listSets(w2.workoutId)[0]).toMatchObject({
      completedAt: null,
      prKinds: [],
    });
  });
});

describe("recomputeAllPrs", () => {
  it("recomputes chronologically, clears stale badges on warmups/incomplete sets, and is idempotent", async () => {
    const h = makeHarness();

    // Friend's workout should never be touched.
    const riaW = await h.addWorkout({
      owner: "ria",
      startedAt: "2026-12-01T09:00:00.000Z",
      entries: [
        {
          exerciseId: BENCH,
          sets: [{ weightG: 100_000, reps: 5, prKinds: ["weight"] }],
        },
      ],
    });

    // Sam's workouts inserted out of chronological order, with wrong initial prKinds.
    const wLate = await h.addWorkout({
      startedAt: "2026-12-10T09:00:00.000Z",
      entries: [
        {
          exerciseId: BENCH,
          sets: [
            // Logged provisionally before older history arrived: wrongly tagged as weight PR!
            {
              weightG: 75_000,
              reps: 5,
              completedAt: "2026-12-10T09:05:00Z",
              prKinds: ["weight"],
            },
            // Warmup with stale PR badge should be cleared.
            {
              type: "warmup",
              weightG: 200_000,
              reps: 10,
              completedAt: "2026-12-10T09:01:00Z",
              prKinds: ["weight"],
            },
            // Incomplete set with stale PR badge should be cleared.
            {
              weightG: 200_000,
              reps: 10,
              completedAt: null,
              prKinds: ["oneRm"],
            },
          ],
        },
      ],
    });
    const wBase = await h.addWorkout({
      startedAt: "2026-12-01T09:00:00.000Z",
      entries: [
        {
          exerciseId: BENCH,
          sets: [{ weightG: 60_000, reps: 5, prKinds: ["weight"] }],
        },
      ],
    });
    // Two same-startedAt workouts between wBase and wLate.
    const wMidA = await h.addWorkout({
      startedAt: "2026-12-05T09:00:00.000Z",
      entries: [
        {
          exerciseId: BENCH,
          sets: [
            // Already has the right PR kinds in different order -> no patch needed!
            {
              weightG: 80_000,
              reps: 5,
              prKinds: ["volume", "oneRm", "weight"],
            },
          ],
        },
      ],
    });
    const wMidB = await h.addWorkout({
      startedAt: "2026-12-05T09:00:00Z",
      entries: [
        {
          exerciseId: BENCH,
          sets: [
            // Missing PR badges; does not see wMidA (same startedAt).
            { weightG: 70_000, reps: 5, prKinds: [] },
          ],
        },
      ],
    });

    const outboxBefore = h.store.getOutbox().length;
    const patched = await h.store.transaction((tx) =>
      recomputeAllPrs(tx, h.writer, SAM),
    );
    // Patched: wBase[0] ([]), wMidB[0] (["weight", "oneRm", "volume"]), wLate[0..2] (all []).
    // NOT patched: wMidA[0] (already had same set of PR kinds) and Ria's set.
    expect(patched).toBe(5);
    expect(h.store.getOutbox().length).toBe(outboxBefore + 5);

    // Every Sam set matches detectPrKinds exactly.
    for (const workoutId of [
      wBase.workoutId,
      wMidA.workoutId,
      wMidB.workoutId,
      wLate.workoutId,
    ]) {
      for (const set of h.store.listSets(workoutId)) {
        const expected = await h.detect(set.id);
        expect([...set.prKinds].sort()).toEqual([...expected].sort());
      }
    }
    expect(h.store.listSets(wBase.workoutId)[0]?.prKinds).toEqual([]);
    expect(h.store.listSets(wMidB.workoutId)[0]?.prKinds).toEqual([
      "weight",
      "oneRm",
      "volume",
    ]);
    expect(h.store.listSets(wLate.workoutId).map((s) => s.prKinds)).toEqual([
      [],
      [],
      [],
    ]);
    // Friend's set was untouched.
    expect(h.store.listSets(riaW.workoutId)[0]?.prKinds).toEqual(["weight"]);

    // Running recomputeAllPrs a second time patches 0 sets and appends 0 ops.
    const outboxAfterFirst = h.store.getOutbox().length;
    const secondRun = await h.store.transaction((tx) =>
      recomputeAllPrs(tx, h.writer, SAM),
    );
    expect(secondRun).toBe(0);
    expect(h.store.getOutbox().length).toBe(outboxAfterFirst);
  });

  it("updates PRs correctly after unticking an earlier record-holding set", async () => {
    const h = makeHarness();
    const w = await h.addWorkout({
      startedAt: "2026-12-01T09:00:00.000Z",
      entries: [
        {
          exerciseId: BENCH,
          sets: [
            {
              weightG: 60_000,
              reps: 5,
              completedAt: "2026-12-01T09:01:00Z",
              prKinds: [],
            },
            {
              weightG: 90_000,
              reps: 5,
              completedAt: "2026-12-01T09:05:00Z",
              prKinds: ["weight", "oneRm", "volume"],
            },
            {
              weightG: 80_000,
              reps: 5,
              completedAt: "2026-12-01T09:10:00Z",
              prKinds: [],
            },
          ],
        },
      ],
    });
    const set2Id = w.setAt(0, 1);
    const set3Id = w.setAt(0, 2);

    // Untick set 2 (90 kg), then recompute: set 3 (80 kg) now beats set 1 (60 kg)!
    await h.store.transaction(async (tx) => {
      await h.writer.patchSet(tx, set2Id, { completedAt: null, prKinds: [] });
      const patched = await recomputeAllPrs(tx, h.writer, SAM);
      expect(patched).toBe(1);
    });
    expect(
      h.store.listSets(w.workoutId).find((s) => s.id === set3Id)?.prKinds,
    ).toEqual(["weight", "oneRm", "volume"]);
  });
});

describe("recomputeWorkoutExercisePrs", () => {
  it("recomputes only the target exercise in the target workout and is idempotent", async () => {
    const h = makeHarness();
    await h.addWorkout({
      startedAt: "2026-12-01T09:00:00.000Z",
      entries: [
        { exerciseId: BENCH, sets: [{ weightG: 60_000, reps: 5 }] },
        { exerciseId: SQUAT, sets: [{ weightG: 100_000, reps: 5 }] },
      ],
    });
    const w = await h.addWorkout({
      startedAt: "2026-12-05T09:00:00.000Z",
      entries: [
        {
          exerciseId: BENCH,
          position: 0,
          sets: [
            {
              weightG: 80_000,
              reps: 5,
              completedAt: "2026-12-05T09:05:00Z",
              prKinds: [],
            },
            {
              weightG: 75_000,
              reps: 5,
              completedAt: "2026-12-05T09:10:00Z",
              prKinds: ["weight"],
            },
          ],
        },
        {
          // Unrelated exercise with stale PR badge should NOT be touched.
          exerciseId: SQUAT,
          position: 1,
          sets: [
            {
              weightG: 90_000,
              reps: 5,
              completedAt: "2026-12-05T09:15:00Z",
              prKinds: ["weight"],
            },
          ],
        },
        {
          // Second entry for BENCH in the same workout.
          exerciseId: BENCH,
          position: 2,
          sets: [
            {
              weightG: 85_000,
              reps: 5,
              completedAt: "2026-12-05T09:20:00Z",
              prKinds: [],
            },
          ],
        },
      ],
    });

    const patched = await h.store.transaction((tx) =>
      recomputeWorkoutExercisePrs(tx, h.writer, {
        ownerId: SAM,
        workoutId: w.workoutId,
        exerciseId: BENCH,
      }),
    );
    expect(patched).toBe(3);

    const sets = h.store.listSets(w.workoutId);
    expect(sets.find((s) => s.id === w.setAt(0, 0))?.prKinds).toEqual([
      "weight",
      "oneRm",
      "volume",
    ]);
    expect(sets.find((s) => s.id === w.setAt(0, 1))?.prKinds).toEqual([]);
    expect(sets.find((s) => s.id === w.setAt(1, 0))?.prKinds).toEqual([
      "weight",
    ]);
    expect(sets.find((s) => s.id === w.setAt(2, 0))?.prKinds).toEqual([
      "weight",
      "oneRm",
      "volume",
    ]);

    // Second run is a no-op.
    const second = await h.store.transaction((tx) =>
      recomputeWorkoutExercisePrs(tx, h.writer, {
        ownerId: SAM,
        workoutId: w.workoutId,
        exerciseId: BENCH,
      }),
    );
    expect(second).toBe(0);
  });
});

describe("samePrKinds", () => {
  it("is symmetric, ignores order, and rejects duplicates in either argument", () => {
    expect(samePrKinds([], [])).toBe(true);
    expect(samePrKinds(["weight", "reps"], ["reps", "weight"])).toBe(true);
    expect(samePrKinds(["weight", "weight"], ["weight", "reps"])).toBe(false);
    expect(samePrKinds(["weight", "reps"], ["weight", "weight"])).toBe(false);
    expect(samePrKinds(["weight"], ["weight", "weight"])).toBe(false);
    expect(samePrKinds(["weight", "weight"], ["weight"])).toBe(false);
  });
});

describe("recomputeExercisePrsFromWorkout & patchSetAndRecomputeExercisePrs", () => {
  it("propagates edits in an earlier workout to strictly later workouts while preserving same-startedAt isolation", async () => {
    const h = makeHarness();
    // Baseline at T1: 50 kg x 5
    await h.addWorkout({
      startedAt: "2026-12-01T09:00:00.000Z",
      entries: [{ exerciseId: BENCH, sets: [{ weightG: 50_000, reps: 5 }] }],
    });
    // Two same-startedAt workouts at T2: W2a (60 kg), W2b (70 kg)
    const w2a = await h.addWorkout({
      startedAt: "2026-12-05T09:00:00.000Z",
      entries: [
        {
          exerciseId: BENCH,
          sets: [
            {
              weightG: 60_000,
              reps: 5,
              prKinds: ["weight", "oneRm", "volume"],
            },
          ],
        },
      ],
    });
    const w2b = await h.addWorkout({
      startedAt: "2026-12-05T09:00:00Z",
      entries: [
        {
          exerciseId: BENCH,
          sets: [
            {
              weightG: 70_000,
              reps: 5,
              prKinds: ["weight", "oneRm", "volume"],
            },
          ],
        },
      ],
    });
    // Later workout at T3: 75 kg x 5 (currently beats both 60 and 70)
    const w3 = await h.addWorkout({
      startedAt: "2026-12-10T09:00:00.000Z",
      entries: [
        {
          exerciseId: BENCH,
          sets: [
            {
              weightG: 75_000,
              reps: 5,
              prKinds: ["weight", "oneRm", "volume"],
            },
          ],
        },
      ],
    });

    // Raise W2a from 60 kg -> 80 kg via patchSetAndRecomputeExercisePrs:
    // - W2a keeps PRs
    // - W2b (same startedAt) is isolated and keeps PRs
    // - W3 (strictly later, 75 kg) loses its PRs!
    await h.store.transaction(async (tx) => {
      const set = await tx.getSet(w2a.setAt(0, 0));
      if (!set) throw new Error("missing set");
      await patchSetAndRecomputeExercisePrs(tx, h.writer, set, {
        patch: { weightG: 80_000 },
      });
    });
    expect(h.store.listSets(w2a.workoutId)[0]?.prKinds).toEqual([
      "weight",
      "oneRm",
      "volume",
    ]);
    expect(h.store.listSets(w2b.workoutId)[0]?.prKinds).toEqual([
      "weight",
      "oneRm",
      "volume",
    ]);
    expect(h.store.listSets(w3.workoutId)[0]?.prKinds).toEqual([]);

    // Untick W2a's only set: W2b (70 kg) still exists at T2, so W3 (75 kg) regains PRs!
    await h.store.transaction(async (tx) => {
      const set = await tx.getSet(w2a.setAt(0, 0));
      if (!set) throw new Error("missing set");
      await patchSetAndRecomputeExercisePrs(tx, h.writer, set, {
        patch: { completedAt: null },
        alwaysIncludePrKinds: true,
      });
    });
    expect(h.store.listSets(w2a.workoutId)[0]?.prKinds).toEqual([]);
    expect(h.store.listSets(w2b.workoutId)[0]?.prKinds).toEqual([
      "weight",
      "oneRm",
      "volume",
    ]);
    expect(h.store.listSets(w3.workoutId)[0]?.prKinds).toEqual([
      "weight",
      "oneRm",
      "volume",
    ]);

    // Verify recomputeExercisePrsFromWorkout is idempotent now.
    const extra = await h.store.transaction((tx) =>
      recomputeExercisePrsFromWorkout(tx, h.writer, {
        ownerId: SAM,
        workoutId: w2a.workoutId,
        exerciseId: BENCH,
      }),
    );
    expect(extra).toBe(0);
  });
});
