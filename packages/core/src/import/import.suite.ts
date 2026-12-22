import { describe, expect, it } from "vitest";
import { PROTOCOL_VERSION } from "../protocol/constants.ts";
import { hevyCustomExerciseId } from "../protocol/ids.ts";
import type { PrKind, Uuid } from "../protocol/types.ts";
import {
  type EngineSuiteHarness,
  type EngineSuiteStore,
  SimulatedSyncServer,
} from "../sync/engine.suite.ts";
import { SyncEngine, type SyncEngineEvent } from "../sync/engine.ts";
import {
  createLocalWriter,
  type OutboxEntry,
  type StoredExerciseEntry,
  type StoredWorkoutSet,
  type SyncStore,
  type SyncStoreTx,
} from "../sync/store.ts";
import {
  HevyImportNotReadyError,
  type HevyImportOptions,
  importHevyRows,
  prepareHevyImport,
  readHevyDeletedSkippedCount,
} from "./ingest.ts";
import { hevyRow, syntheticHevyFile } from "./testing.ts";
import type { HevyCsvRow, ImportedSetForPr, PrKindsUpdate } from "./types.ts";

const SAM: Uuid = "0193c8a1-0000-7000-8000-000000000001";
const BENCH: Uuid = "0193c8a1-0000-7000-8000-000000000099";
const DAY_MS = 86_400_000;

async function makeReadyStore(
  harness: EngineSuiteHarness,
): Promise<EngineSuiteStore> {
  const store = await harness.create();
  await store.transaction(async (tx) => {
    await tx.setMetadata({
      firstSyncDone: true,
      lastProtocolVersion: PROTOCOL_VERSION,
      cursor: "c",
      owners: [
        { userId: SAM, self: true, displayName: "Sam", friendsSince: null },
      ],
    });
  });
  return store;
}

/** Library has bench; everything else is custom. */
const mapExercise = (title: string): Uuid | null =>
  title === "Bench Press (Barbell)" ? BENCH : null;

/**
 * A stand-in for the real PR rules: a set is a weight PR when its weight
 * beats every earlier completed set of the same exercise in `tx`. Reads the
 * store, so it also proves earlier sets are visible when it runs.
 */
function weightPrJudge(calls: ImportedSetForPr[] = []) {
  // Per transaction, the entries and sets of workouts other than the one
  // being written. The importer writes a workout's sets before moving on and
  // nothing else writes during these tests, so those rows don't change
  // within the transaction. Keyed by tx, so a rolled-back transaction's
  // reads are never reused. Without this the judge is O(sets x workouts)
  // queries and the crash tests take seconds each.
  const cache = new WeakMap<
    SyncStoreTx,
    Map<Uuid, { entries: StoredExerciseEntry[]; sets: StoredWorkoutSet[] }>
  >();
  return async (tx: SyncStoreTx, set: ImportedSetForPr): Promise<PrKind[]> => {
    calls.push(set);
    if (set.weightG === null) return [];
    let byWorkout = cache.get(tx);
    if (!byWorkout) {
      byWorkout = new Map();
      cache.set(tx, byWorkout);
    }
    const startedMs = Date.parse(set.workoutStartedAt);
    if (byWorkout.has(set.workoutId)) {
      throw new Error(
        `weightPrJudge saw workout ${set.workoutId} again after caching it in the same tx`,
      );
    }
    let best: number | null = null;
    for (const w of await tx.listWorkouts(SAM)) {
      if (Date.parse(w.startedAt) > startedMs) continue;
      let rows = byWorkout.get(w.id);
      if (!rows) {
        rows = {
          entries: await tx.listEntriesByWorkout(w.id),
          sets: await tx.listSetsByWorkout(w.id),
        };
        if (w.id !== set.workoutId) byWorkout.set(w.id, rows);
      }
      const entries = new Set(
        rows.entries
          .filter((e) => e.exerciseId === set.exerciseId)
          .map((e) => e.id),
      );
      if (entries.size === 0) continue;
      for (const s of rows.sets) {
        if (s.id === set.setId || s.completedAt === null) continue;
        if (!entries.has(s.entryId) || s.weightG === null) continue;
        best = best === null ? s.weightG : Math.max(best, s.weightG);
      }
    }
    return best === null || set.weightG > best ? ["weight"] : [];
  };
}

function baseOptions(
  store: SyncStore,
  overrides: Partial<HevyImportOptions> = {},
): HevyImportOptions {
  return {
    store,
    userId: SAM,
    timeZone: "UTC",
    mapExercise,
    computePrKinds: () => [],
    recomputePrKinds: () => [],
    ...overrides,
  };
}

/** The outbox without op IDs and timestamps, for comparing two runs. */
function outboxShape(outbox: OutboxEntry[]) {
  return outbox.map((o) => ({
    entity: o.entity,
    rowId: o.rowId,
    kind: o.kind,
    fields: o.fields,
  }));
}

function rowsShape(store: EngineSuiteStore) {
  return {
    workouts: store
      .listWorkouts()
      .map(({ updatedAt: _u, ...w }) => w)
      .sort((a, b) => a.id.localeCompare(b.id)),
    entries: store.listEntries().sort((a, b) => a.id.localeCompare(b.id)),
    sets: store.listSets().sort((a, b) => a.id.localeCompare(b.id)),
    customExercises: store
      .listCustomExercises()
      .sort((a, b) => a.id.localeCompare(b.id)),
  };
}

/** Wraps a store so that transaction number `failAt` (1-based) throws after its callback ran. */
function crashingStore(store: SyncStore, failAt: number): SyncStore {
  let n = 0;
  return {
    transaction: (fn) => {
      n += 1;
      if (n !== failAt) return store.transaction(fn);
      return store.transaction(async (tx) => {
        await fn(tx);
        throw new Error("simulated crash before COMMIT");
      });
    },
  };
}

function file(n: number): HevyCsvRow[] {
  return syntheticHevyFile({
    workouts: n,
    exercisesPerWorkout: 3,
    setsPerExercise: 2,
  });
}

export function defineImportSuite(harness: EngineSuiteHarness): void {
  describe("Hevy import ingestion", () => {
    it("is disabled until firstSyncDone", async () => {
      const store = await harness.create();
      await expect(
        prepareHevyImport(file(1), baseOptions(store)),
      ).rejects.toBeInstanceOf(HevyImportNotReadyError);
      expect(store.getOutbox()).toEqual([]);
    });

    it("writes rows and ops in the spec's order: custom exercises, then each workout, entry and its sets", async () => {
      const store = await makeReadyStore(harness);
      const rows = [
        hevyRow({ exercise_title: "Bench Press (Barbell)", set_index: "0" }),
        hevyRow({ exercise_title: "Bench Press (Barbell)", set_index: "1" }),
        hevyRow({ exercise_title: "Cable Fly", set_index: "0", rpe: "9" }),
        hevyRow({
          title: "Legs",
          start_time: "2024-01-10 07:00:00",
          end_time: "2024-01-10 08:00:00",
          exercise_title: "Hack Squat",
          weight_kg: "",
          reps: "12",
        }),
      ];
      const prepared = await prepareHevyImport(rows, baseOptions(store));
      expect(prepared.counts).toMatchObject({
        workoutsInFile: 2,
        toImport: 2,
        alreadyImported: 0,
        afterFirstLiteWorkout: 0,
      });
      const result = await prepared.run();
      expect(result).toMatchObject({
        workoutsImported: 2,
        entriesImported: 3,
        setsImported: 4,
        customExercisesCreated: 2,
        opsAppended: 2 + 2 + 3 + 4,
      });

      const legs = prepared.file.workouts[1];
      const push = prepared.file.workouts[0];
      const ops = store.getOutbox();
      // Legs starts earlier, so it's written first, even though it's second in the file.
      expect(ops.map((o) => [o.entity, o.rowId])).toEqual([
        ["customExercise", hevyCustomExerciseId(SAM, "Hack Squat")],
        ["customExercise", hevyCustomExerciseId(SAM, "Cable Fly")],
        ["workout", legs?.id],
        ["exerciseEntry", legs?.entries[0]?.id],
        ["set", legs?.entries[0]?.sets[0]?.id],
        ["workout", push?.id],
        ["exerciseEntry", push?.entries[0]?.id],
        ["set", push?.entries[0]?.sets[0]?.id],
        ["set", push?.entries[0]?.sets[1]?.id],
        ["exerciseEntry", push?.entries[1]?.id],
        ["set", push?.entries[1]?.sets[0]?.id],
      ]);
      expect(ops[0]?.fields).toEqual({ name: "Hack Squat", kind: "repsOnly" });
      expect(ops[2]?.fields).toEqual({
        title: "Legs",
        notes: null,
        startedAt: "2024-01-10T07:00:00.000Z",
        finishedAt: "2024-01-10T08:00:00.000Z",
        source: "hevy",
      });
      expect(ops[6]?.fields).toEqual({
        workoutId: push?.id,
        exerciseId: BENCH,
        position: 0,
        supersetGroup: null,
        notes: null,
      });
      expect(ops[10]?.fields).toEqual({
        workoutId: push?.id,
        entryId: push?.entries[1]?.id,
        position: 0,
        type: "normal",
        weightG: 100_000,
        reps: 5,
        durationS: null,
        distanceM: null,
        rpe: 9,
        completedAt: "2024-01-15T07:30:00.000Z",
        prKinds: [],
      });
      const w = store.getWorkout(push?.id as Uuid);
      expect(w).toMatchObject({
        source: "hevy",
        ownerId: SAM,
        title: "Push Day",
      });
      expect(
        store.listSets(push?.id as Uuid).every((s) => s.completedAt !== null),
      ).toBe(true);
    });

    it("writes whole workouts up to 100 rows per transaction, each chunk's custom exercises first", async () => {
      const store = await makeReadyStore(harness);
      const rows = syntheticHevyFile({
        workouts: 60,
        exercisesPerWorkout: 2,
        setsPerExercise: 1,
      });
      const commits: number[] = [];
      const result = await importHevyRows(rows, baseOptions(store), {
        onChunkCommitted: () => commits.push(store.getOutbox().length),
      });
      expect(result.workoutsImported).toBe(60);
      // Created in one chunk and used in later ones is not "reused".
      expect(result.customExercisesReused).toBe(0);
      expect(result.customExercisesCreated).toBeGreaterThan(0);
      // 5 rows per workout, so 20 per chunk. Snapshot read, three chunks, the PR pass.
      expect(result.transactions).toBe(5);
      expect(commits).toHaveLength(3);

      const ops = store.getOutbox();
      const firstWorkoutSeq = ops.find((o) => o.entity === "workout")?.seq ?? 0;
      const chunkBoundaries = [0, ...commits];
      for (let c = 0; c < commits.length; c++) {
        const chunkOps = ops.slice(chunkBoundaries[c], chunkBoundaries[c + 1]);
        const lastCustom = chunkOps.findLastIndex(
          (o) => o.entity === "customExercise",
        );
        const firstOther = chunkOps.findIndex(
          (o) => o.entity !== "customExercise",
        );
        if (lastCustom >= 0) expect(lastCustom).toBeLessThan(firstOther);
        expect(chunkOps.filter((o) => o.entity === "workout").length).toBe(20);
        expect(
          chunkOps.filter((o) => o.entity !== "customExercise").length,
        ).toBe(100);
      }
      expect(firstWorkoutSeq).toBeGreaterThan(0);
      const starts = ops
        .filter((o) => o.entity === "workout")
        .map((o) => Date.parse(String(o.fields?.startedAt)));
      expect(starts).toEqual([...starts].sort((a, b) => a - b));
    });

    it("never splits a workout, even one bigger than the row budget", async () => {
      const store = await makeReadyStore(harness);
      const rows = [
        ...syntheticHevyFile({
          workouts: 1,
          exercisesPerWorkout: 4,
          setsPerExercise: 5,
        }),
        ...syntheticHevyFile({
          workouts: 3,
          firstDay: new Date(Date.UTC(2023, 5, 1)),
          exercisesPerWorkout: 1,
          setsPerExercise: 1,
        }),
      ];
      const workoutsPerCommit: number[] = [];
      let last = 0;
      const result = await importHevyRows(
        rows,
        baseOptions(store, { maxRowsPerTransaction: 7 }),
        {
          onChunkCommitted: () => {
            const n = store.listWorkouts().length;
            workoutsPerCommit.push(n - last);
            last = n;
          },
        },
      );
      expect(result.workoutsImported).toBe(4);
      // 25 rows alone, then 3-row workouts two at a time.
      expect(workoutsPerCommit).toEqual([1, 2, 1]);
    });

    it("re-importing the same file writes nothing", async () => {
      const store = await makeReadyStore(harness);
      const rows = file(30);
      await importHevyRows(rows, baseOptions(store));
      const before = store.getOutbox();
      const shape = rowsShape(store);

      const again = await prepareHevyImport(rows, baseOptions(store));
      expect(again.counts).toMatchObject({
        workoutsInFile: 30,
        alreadyImported: 30,
        toImport: 0,
      });
      const result = await again.run();
      expect(result).toMatchObject({
        workoutsImported: 0,
        opsAppended: 0,
        skippedAlreadyImported: 30,
      });
      expect(store.getOutbox()).toEqual(before);
      expect(rowsShape(store)).toEqual(shape);
    });

    it("a second file with overlapping workouts imports only the new ones and reuses custom exercises", async () => {
      const store = await makeReadyStore(harness);
      const all = file(10);
      const perWorkout = all.length / 10;
      await importHevyRows(all.slice(0, 6 * perWorkout), baseOptions(store));
      const result = await importHevyRows(all, baseOptions(store));
      expect(result).toMatchObject({
        workoutsImported: 4,
        skippedAlreadyImported: 6,
      });
      // The last four workouts use two exercises the first six didn't.
      expect(result.customExercisesCreated).toBe(2);
      expect(result.customExercisesReused).toBeGreaterThan(0);

      const fresh = await makeReadyStore(harness);
      await importHevyRows(all, baseOptions(fresh));
      expect(rowsShape(store)).toEqual(rowsShape(fresh));
    });

    // 10 rows per workout, so 10 workouts per chunk. Transactions: 1 prepare,
    // 2 snapshot, 3-9 chunks, 10 PR pass.
    for (const failAt of [3, 4, 8, 9, 10]) {
      it(`resumes after the app dies in transaction ${failAt} with no duplicate or missing rows`, async () => {
        const rows = syntheticHevyFile({
          workouts: 70,
          exercisesPerWorkout: 3,
          setsPerExercise: 2,
        });
        const reference = await makeReadyStore(harness);
        const refJudge = weightPrJudge();
        await importHevyRows(
          rows,
          baseOptions(reference, { computePrKinds: refJudge }),
        );

        const store = await makeReadyStore(harness);
        await expect(
          importHevyRows(
            rows,
            baseOptions(crashingStore(store, failAt), {
              computePrKinds: weightPrJudge(),
            }),
          ),
        ).rejects.toThrow("simulated crash");
        // The killed transaction left nothing behind.
        const partialOutbox = store.getOutbox();
        const partialWorkouts = store.listWorkouts().length;
        expect(partialWorkouts).toBe(Math.min(70, (failAt - 3) * 10));
        expect(
          partialOutbox.filter((o) => o.entity === "workout"),
        ).toHaveLength(partialWorkouts);

        const restarted = await harness.restart(store);
        const contexts: Array<string | null> = [];
        const result = await importHevyRows(
          rows,
          baseOptions(restarted, {
            computePrKinds: weightPrJudge(),
            recomputePrKinds: (_tx, ctx) => {
              contexts.push(ctx.earliestImportedStartedAt);
              return [];
            },
          }),
        );
        // Covers the workouts the crashed run wrote, not just this run's.
        expect(contexts).toEqual(["2023-01-02T07:00:00.000Z"]);
        expect(result.skippedAlreadyImported).toBe(partialWorkouts);
        expect(result.workoutsImported).toBe(70 - partialWorkouts);

        expect(rowsShape(restarted)).toEqual(rowsShape(reference));
        expect(outboxShape(restarted.getOutbox())).toEqual(
          outboxShape(reference.getOutbox()),
        );
        const rowIds = restarted.getOutbox().map((o) => o.rowId);
        expect(new Set(rowIds).size).toBe(rowIds.length);
      }, 30_000);
    }

    it("finishes the PR pass on the next run when the app dies right before it", async () => {
      const store = await makeReadyStore(harness);
      const writer = createLocalWriter({ ownerId: SAM });
      const appWorkout: Uuid = "0193c8a1-0000-7000-8000-0000000a0001";
      const appEntry: Uuid = "0193c8a1-0000-7000-8000-0000000a0002";
      const appSet: Uuid = "0193c8a1-0000-7000-8000-0000000a0003";
      await store.transaction(async (tx) => {
        await writer.createWorkout(tx, appWorkout, {
          title: "Lite",
          startedAt: "2026-01-01T10:00:00.000Z",
        });
        await writer.createEntry(tx, appEntry, {
          workoutId: appWorkout,
          exerciseId: BENCH,
          position: 0,
        });
        await writer.createSet(tx, appSet, {
          workoutId: appWorkout,
          entryId: appEntry,
          position: 0,
          weightG: 50_000,
          reps: 5,
          completedAt: "2026-01-01T10:05:00.000Z",
          prKinds: ["weight"],
        });
      });
      const seen: Array<string | null> = [];
      const recompute = (
        _tx: SyncStoreTx,
        ctx: { earliestImportedStartedAt: string | null },
      ): PrKindsUpdate[] => {
        seen.push(ctx.earliestImportedStartedAt);
        return [
          { setId: appSet, prKinds: [] },
          { setId: "0193c8a1-0000-7000-8000-00000000dead", prKinds: [] },
        ];
      };
      const rows = file(3);
      // Prepare, snapshot, one chunk, then the PR pass dies.
      await expect(
        importHevyRows(
          rows,
          baseOptions(crashingStore(store, 4), { recomputePrKinds: recompute }),
        ),
      ).rejects.toThrow("simulated crash");
      expect(store.listWorkouts()).toHaveLength(4);

      const result = await importHevyRows(
        rows,
        baseOptions(store, { recomputePrKinds: recompute }),
      );
      expect(result).toMatchObject({ workoutsImported: 0, prPatches: 1 });
      // The retry wrote nothing, but the file's workouts are on the device.
      expect(seen).toEqual([
        "2023-01-02T07:00:00.000Z",
        "2023-01-02T07:00:00.000Z",
      ]);
      const last = store.getOutbox().at(-1);
      expect(last).toMatchObject({
        entity: "set",
        rowId: appSet,
        fields: { prKinds: [] },
      });

      // Unchanged flags are not patched again.
      const third = await importHevyRows(
        rows,
        baseOptions(store, { recomputePrKinds: recompute }),
      );
      expect(third.prPatches).toBe(0);
    });

    it("gives the PR pass the stored start of the earliest file workout on the device", async () => {
      const store = await makeReadyStore(harness);
      const rows = file(3);
      const prepared = await prepareHevyImport(rows, baseOptions(store));
      await prepared.run();
      // The user moved the first imported workout a day earlier.
      const first = store.getWorkout(prepared.file.workouts[0]?.id as Uuid);
      if (!first) throw new Error("missing workout");
      await store.transaction((tx) =>
        tx.upsertWorkout({ ...first, startedAt: "2023-01-01T07:00:00.000Z" }),
      );
      const seen: Array<string | null> = [];
      await importHevyRows(
        rows,
        baseOptions(store, {
          timeZone: "Pacific/Auckland",
          recomputePrKinds: (_tx, ctx) => {
            seen.push(ctx.earliestImportedStartedAt);
            return [];
          },
        }),
      );
      expect(seen).toEqual(["2023-01-01T07:00:00.000Z"]);
    });

    it("computes prKinds in startedAt order with earlier sets already in the store", async () => {
      const store = await makeReadyStore(harness);
      const rows = [
        hevyRow({
          title: "Later",
          start_time: "2024-02-01 07:00:00",
          weight_kg: "110",
        }),
        hevyRow({
          title: "Earlier",
          start_time: "2024-01-01 07:00:00",
          weight_kg: "100",
        }),
        hevyRow({
          title: "Earlier",
          start_time: "2024-01-01 07:00:00",
          weight_kg: "90",
          set_index: "1",
        }),
        hevyRow({
          title: "Earlier",
          start_time: "2024-01-01 07:00:00",
          weight_kg: "105",
          set_index: "2",
        }),
      ];
      const calls: ImportedSetForPr[] = [];
      await importHevyRows(
        rows,
        baseOptions(store, {
          computePrKinds: weightPrJudge(calls),
          maxRowsPerTransaction: 1,
        }),
      );
      expect(calls.map((c) => c.weightG)).toEqual([
        100_000, 90_000, 105_000, 110_000,
      ]);
      expect(calls[0]).toMatchObject({
        exerciseId: BENCH,
        customExerciseKind: null,
        workoutStartedAt: "2024-01-01T07:00:00.000Z",
      });
      const prs = store
        .listSets()
        .sort((a, b) => (a.weightG ?? 0) - (b.weightG ?? 0))
        .map((s) => [s.weightG, s.prKinds]);
      expect(prs).toEqual([
        [90_000, []],
        [100_000, ["weight"]],
        [105_000, ["weight"]],
        [110_000, ["weight"]],
      ]);
    });

    it("skips workouts at or after the first lite workout unless the switch is on", async () => {
      const writer = createLocalWriter({ ownerId: SAM });
      const rows = syntheticHevyFile({
        workouts: 10,
        firstDay: new Date(Date.UTC(2026, 0, 1)),
        exercisesPerWorkout: 1,
        setsPerExercise: 1,
      });
      // Day 6 at 07:05 is exactly the start of workout index 5 (07:05).
      const firstLite = Date.UTC(2026, 0, 6, 7, 5);
      const seed = async (store: EngineSuiteStore) => {
        await store.transaction(async (tx) => {
          await writer.createWorkout(
            tx,
            "0193c8a1-0000-7000-8000-0000000b0001",
            {
              title: "Lite later",
              startedAt: new Date(firstLite + 3 * DAY_MS).toISOString(),
            },
          );
          await writer.createWorkout(
            tx,
            "0193c8a1-0000-7000-8000-0000000b0002",
            {
              title: "Lite first",
              startedAt: new Date(firstLite).toISOString(),
            },
          );
          // Other people's workouts and earlier hevy rows don't count.
          await tx.upsertWorkout({
            id: "0193c8a1-0000-7000-8000-0000000b0003",
            ownerId: "0193c8a1-0000-7000-8000-000000000002",
            updatedAt: null,
            title: "Friend",
            notes: null,
            startedAt: "2020-01-01T00:00:00.000Z",
            finishedAt: null,
            routineId: null,
            source: "app",
            private: false,
            syncError: false,
          });
          await writer.createWorkout(
            tx,
            "0193c8a1-0000-7000-8000-0000000b0004",
            {
              title: "Old import",
              startedAt: "2020-01-01T00:00:00.000Z",
              source: "hevy",
            },
          );
        });
      };

      const store = await makeReadyStore(harness);
      await seed(store);
      const prepared = await prepareHevyImport(rows, baseOptions(store));
      expect(prepared.counts).toMatchObject({
        workoutsInFile: 10,
        afterFirstLiteWorkout: 5,
        toImport: 5,
        toImportIncludingAfterFirstLiteWorkout: 10,
        firstLiteWorkoutStartedAt: new Date(firstLite).toISOString(),
      });
      const defaultRun = await prepared.run();
      expect(defaultRun).toMatchObject({
        includedAfterFirstLiteWorkout: false,
        workoutsImported: 5,
        skippedAfterFirstLiteWorkout: 5,
      });

      // Turning the switch on later imports the rest.
      const includeRun = await importHevyRows(rows, baseOptions(store), {
        includeAfterFirstLiteWorkout: true,
      });
      expect(includeRun).toMatchObject({
        includedAfterFirstLiteWorkout: true,
        workoutsImported: 5,
        skippedAlreadyImported: 5,
        skippedAfterFirstLiteWorkout: 0,
      });
    });

    it("never re-sends a workout the server reported deleted", async () => {
      const store = await makeReadyStore(harness);
      const rows = file(3);
      const prepared = await prepareHevyImport(rows, baseOptions(store));
      const deletedId = prepared.file.workouts[1]?.id as Uuid;
      await store.transaction((tx) =>
        tx.setMetadata({ hevyDeletedSkippedIds: [deletedId] }),
      );
      const again = await prepareHevyImport(rows, baseOptions(store));
      expect(again.counts).toMatchObject({ deletedBefore: 1, toImport: 2 });
      const result = await again.run();
      expect(result).toMatchObject({
        workoutsImported: 2,
        skippedDeletedBefore: 1,
      });
      expect(store.getWorkout(deletedId)).toBeNull();
      expect(store.getOutbox().some((o) => o.rowId === deletedId)).toBe(false);
    });

    it("reuses a custom exercise that already exists locally with no op", async () => {
      const store = await makeReadyStore(harness);
      const customId = hevyCustomExerciseId(SAM, "Cable Fly");
      await store.transaction((tx) =>
        tx.upsertCustomExercise({
          id: customId,
          ownerId: SAM,
          updatedAt: "2026-01-01T00:00:00.000Z",
          name: "Cable Fly (renamed)",
          kind: "duration",
          equipment: null,
          primaryMuscles: [],
          secondaryMuscles: [],
          archived: true,
          sides: 1,
          syncError: false,
        }),
      );
      const calls: ImportedSetForPr[] = [];
      const result = await importHevyRows(
        [hevyRow({ exercise_title: "Cable Fly" })],
        baseOptions(store, { computePrKinds: weightPrJudge(calls) }),
      );
      // The file says weightReps, but the stored kind is immutable and wins.
      expect(calls.map((c) => c.customExerciseKind)).toEqual(["duration"]);
      expect(result).toMatchObject({
        customExercisesCreated: 0,
        customExercisesReused: 1,
        opsAppended: 3,
      });
      expect(store.getOutbox().some((o) => o.entity === "customExercise")).toBe(
        false,
      );
      expect(store.listEntries()[0]?.exerciseId).toBe(customId);
    });

    it("skips a workout that arrives by pull while the import runs", async () => {
      const store = await makeReadyStore(harness);
      const rows = file(30);
      const prepared = await prepareHevyImport(rows, baseOptions(store));
      const late = prepared.file.workouts[28];
      let injected = false;
      const result = await prepared.run({
        onChunkCommitted: () => {
          if (injected) return;
          injected = true;
          void store.transaction((tx) =>
            tx.upsertWorkout({
              id: late?.id as Uuid,
              ownerId: SAM,
              updatedAt: "2026-01-01T00:00:00.000Z",
              title: "From another device",
              notes: null,
              startedAt: new Date(late?.startedAtMs as number).toISOString(),
              finishedAt: null,
              routineId: null,
              source: "hevy",
              private: false,
              syncError: false,
            }),
          );
        },
      });
      expect(result).toMatchObject({
        workoutsImported: 29,
        skippedAlreadyImported: 1,
      });
      expect(store.getWorkout(late?.id as Uuid)?.title).toBe(
        "From another device",
      );
      expect(store.getOutbox().some((o) => o.rowId === late?.id)).toBe(false);
    });

    it("a live set logged mid-import commits between chunks and queues behind them", async () => {
      const store = await makeReadyStore(harness);
      const writer = createLocalWriter({ ownerId: SAM });
      const liveWorkout: Uuid = "0193c8a1-0000-7000-8000-0000000c0001";
      const liveEntry: Uuid = "0193c8a1-0000-7000-8000-0000000c0002";
      const liveSet: Uuid = "0193c8a1-0000-7000-8000-0000000c0003";
      await store.transaction(async (tx) => {
        await writer.createWorkout(tx, liveWorkout, {
          title: "Now",
          startedAt: "2026-12-15T09:00:00.000Z",
        });
        await writer.createEntry(tx, liveEntry, {
          workoutId: liveWorkout,
          exerciseId: BENCH,
          position: 0,
        });
      });
      let liveCommitted: Promise<unknown> | null = null;
      let chunksAtLiveCommit = -1;
      let chunks = 0;
      const result = await importHevyRows(file(60), baseOptions(store), {
        onChunkCommitted: () => {
          chunks += 1;
          if (chunks !== 1) return;
          liveCommitted = store
            .transaction((tx) =>
              writer.createSet(tx, liveSet, {
                workoutId: liveWorkout,
                entryId: liveEntry,
                position: 0,
                weightG: 100_000,
                reps: 5,
                completedAt: "2026-12-15T09:05:00.000Z",
              }),
            )
            .then(() => {
              chunksAtLiveCommit = chunks;
            });
        },
      });
      await liveCommitted;
      expect(result.workoutsImported).toBe(60);
      expect(chunksAtLiveCommit).toBe(1);
      const ops = store.getOutbox();
      const liveIdx = ops.findIndex((o) => o.rowId === liveSet);
      const workoutIdxs = ops
        .map((o, i) =>
          o.entity === "workout" && o.fields?.source === "hevy" ? i : -1,
        )
        .filter((i) => i >= 0);
      expect(workoutIdxs.filter((i) => i < liveIdx)).toHaveLength(10);
      expect(workoutIdxs.filter((i) => i > liveIdx)).toHaveLength(50);
    });

    it("stops at the next chunk when a full resync turns firstSyncDone off", async () => {
      const store = await makeReadyStore(harness);
      let first = true;
      await expect(
        importHevyRows(file(60), baseOptions(store), {
          onChunkCommitted: () => {
            if (!first) return;
            first = false;
            void store.transaction((tx) =>
              tx.setMetadata({ firstSyncDone: false }),
            );
          },
        }),
      ).rejects.toBeInstanceOf(HevyImportNotReadyError);
      expect(store.listWorkouts()).toHaveLength(10);
    });

    it("skips unreadable workouts and counts them", async () => {
      const store = await makeReadyStore(harness);
      const prepared = await prepareHevyImport(
        [hevyRow({ start_time: "not a date" }), hevyRow({ title: "OK" })],
        baseOptions(store),
      );
      expect(prepared.counts).toMatchObject({ unreadable: 1, toImport: 1 });
      const result = await prepared.run();
      expect(result).toMatchObject({
        workoutsImported: 1,
        skippedUnreadable: 1,
      });
    });
  });

  describe("Hevy import through SyncEngine", () => {
    const idleScheduler = {
      setTimeout: () => 0,
      clearTimeout: () => {},
    };
    const engineFor = (
      store: SyncStore,
      server: SimulatedSyncServer,
      events: SyncEngineEvent[] = [],
    ) =>
      new SyncEngine({
        store,
        transport: server.transportFor(SAM),
        selfUserId: SAM,
        scheduler: idleScheduler,
        recomputePrs: async () => {},
        onEvent: (e) => events.push(e),
      });

    it("pushes an imported batch, then a second device's re-import of a deleted workout is dropped silently and counted once", async () => {
      const server = new SimulatedSyncServer();
      const rows = syntheticHevyFile({
        workouts: 20,
        exercisesPerWorkout: 3,
        setsPerExercise: 3,
      });

      // Phone A imports and syncs.
      const phoneA = await makeReadyStore(harness);
      const imported = await importHevyRows(rows, baseOptions(phoneA));
      expect(imported.workoutsImported).toBe(20);
      expect(imported.opsAppended).toBeGreaterThan(200);
      const engineA = engineFor(phoneA, server);
      const cycle = await engineA.runCycle();
      expect(cycle).toMatchObject({ status: "ok" });
      expect(phoneA.getOutbox()).toEqual([]);
      const serverHevy = [...server.workouts.values()].filter(
        (r) => r.workout.source === "hevy",
      );
      expect(serverHevy).toHaveLength(20);
      expect(
        serverHevy.every(
          (r) =>
            r.workout.entries.length === 3 &&
            r.workout.entries.every((e) => e.sets.length === 3),
        ),
      ).toBe(true);
      expect(server.customExercises.size).toBeGreaterThan(0);

      // Re-importing on A sends nothing.
      const again = await importHevyRows(rows, baseOptions(phoneA));
      expect(again.opsAppended).toBe(0);
      expect(phoneA.getOutbox()).toEqual([]);

      // The user deletes one imported workout on A.
      const deletedId = serverHevy[7]?.workout.id as Uuid;
      const record = server.workouts.get(deletedId);
      if (!record) throw new Error("missing server workout");
      record.deleted = true;
      record.rev = server.nextRev(SAM);

      // Phone B signs in, finishes first sync, and imports the same file.
      const phoneB = await harness.create();
      const eventsB: SyncEngineEvent[] = [];
      const engineB = engineFor(phoneB, server, eventsB);
      expect(await engineB.runCycle()).toMatchObject({ status: "ok" });
      expect(phoneB.getMetadata().firstSyncDone).toBe(true);
      expect(phoneB.listWorkouts(SAM)).toHaveLength(19);

      const preparedB = await prepareHevyImport(rows, baseOptions(phoneB));
      expect(preparedB.counts).toMatchObject({
        alreadyImported: 19,
        toImport: 1,
      });
      await preparedB.run();
      expect(phoneB.getWorkout(deletedId)).not.toBeNull();

      expect(await engineB.runCycle()).toMatchObject({ status: "ok" });
      expect(phoneB.getWorkout(deletedId)).toBeNull();
      expect(phoneB.listEntries(deletedId)).toEqual([]);
      expect(phoneB.getOutbox()).toEqual([]);
      expect(phoneB.getSyncErrors()).toEqual([]);
      expect(phoneB.getMetadata().hevyDeletedSkippedIds).toEqual([deletedId]);
      expect(await readHevyDeletedSkippedCount(phoneB)).toBe(1);
      expect(eventsB.some((e) => e.type === "workoutDeletedElsewhere")).toBe(
        false,
      );

      // Another re-import on B never sends it again.
      const third = await prepareHevyImport(rows, baseOptions(phoneB));
      expect(third.counts).toMatchObject({ deletedBefore: 1, toImport: 0 });
      expect((await third.run()).opsAppended).toBe(0);
    });

    it("counts a deleted hevy workout even when this device already removed its local row", async () => {
      const server = new SimulatedSyncServer();
      const rows = file(2);
      const phone = await makeReadyStore(harness);
      const prepared = await prepareHevyImport(rows, baseOptions(phone));
      const target = prepared.file.workouts[0]?.id as Uuid;
      // Another device already imported and deleted it.
      server.workouts.set(target, {
        rev: server.nextRev(SAM),
        deleted: true,
        workout: {
          id: target,
          ownerId: SAM,
          updatedAt: server.serverTime,
          title: "Push",
          notes: null,
          startedAt: "2023-01-02T07:00:00.000Z",
          finishedAt: "2023-01-02T08:00:00.000Z",
          routineId: null,
          source: "hevy",
          private: false,
          reactions: [],
          comments: [],
          entries: [],
        },
      });
      await prepared.run();
      // The user deletes it here too before the import synced.
      const writer = createLocalWriter({ ownerId: SAM });
      await phone.transaction((tx) => writer.deleteRow(tx, "workout", target));
      expect(phone.getWorkout(target)).toBeNull();

      expect(await engineFor(phone, server).runCycle()).toMatchObject({
        status: "ok",
      });
      expect(phone.getMetadata().hevyDeletedSkippedIds).toEqual([target]);
      expect(phone.getSyncErrors()).toEqual([]);
      expect(phone.getOutbox()).toEqual([]);
    });
  });
}
