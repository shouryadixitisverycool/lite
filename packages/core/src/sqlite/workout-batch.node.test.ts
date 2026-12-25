import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { importHevyRows } from "../import/ingest.ts";
import { createHevyLibraryMapper } from "../import/library-mapper.ts";
import { createSqliteHevyPrHooks } from "../import/pr-recompute.ts";
import { syntheticHevyFile } from "../import/testing.ts";
import {
  createLocalWriter,
  createNodeSqliteDriver,
  libraryExerciseId,
  type PullResponse,
  type PullWorkout,
  recomputeAllPrs,
  type SqlDatabase,
  SqliteSyncStore,
  type SyncStore,
  type SyncStoreTx,
  type Uuid,
} from "../index.ts";
import { applyPullPageInTx } from "../sync/apply.ts";
import { detectPrKinds, samePrKinds } from "../workout/pr-detection.ts";

const SELF: Uuid = "0193c8a1-0000-7000-8000-000000000001";
const FRIEND: Uuid = "0193c8a1-0000-7000-8000-000000000002";
const LIFTS = ["Barbell_Squat", "Barbell_Curl", "Dumbbell_Bicep_Curl"].map(
  libraryExerciseId,
);
const START_MS = Date.parse("2026-01-05T10:00:00.000Z");
const at = (minutes: number) =>
  new Date(START_MS + minutes * 60_000).toISOString();

const uuid = (kind: string, n: number): Uuid =>
  `0193c8a1-0000-7000-${kind}-${n.toString(16).padStart(12, "0")}`;

/** A small seeded generator, so a failing round can be run again. */
function seeded(seed: number) {
  let state = seed;
  const next = () => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return state / 2_147_483_648;
  };
  return {
    below: (n: number) => Math.floor(next() * n),
    chance: (p: number) => next() < p,
  };
}
type Random = ReturnType<typeof seeded>;

/** Ids come from a small pool, so pages update, drop and bring back the same rows. */
function randomWorkout(r: Random, n: number, strays = 0.004): PullWorkout {
  const ownerId = n % 3 === 0 ? FRIEND : SELF;
  const start = Math.floor(n / 2) * 1_440; // pairs share a start
  const entries = [0, 1, 2]
    .filter(() => r.chance(0.8))
    .map((e) => ({
      id: uuid("a000", n * 10 + e),
      exerciseId: LIFTS[r.below(LIFTS.length)] as Uuid,
      position: e,
      supersetGroup: null,
      restSeconds: r.chance(0.5) ? 90 : null,
      notes: r.chance(0.2) ? 'Slow "negatives" \u00e9\u{1f4aa}' : null,
      sides: null,
      sets: [0, 1, 2, 3]
        .filter(() => r.chance(0.7))
        .map((s) => {
          // Once in a while a set claims an entry it isn't in, which must throw.
          const entry = r.chance(strays) ? e + 1 : e;
          const split = r.chance(0.3);
          return {
            id: uuid("b000", (n * 10 + entry) * 10 + s),
            position: s,
            type: "normal",
            weightG: 20_000 + r.below(60) * 1_250,
            reps: r.chance(0.05) ? null : 1 + r.below(12),
            durationS: null,
            distanceM: null,
            rpe: r.chance(0.3) ? 8.5 : null,
            // An open first side with a done second side needs its sides swapped.
            completedAt: r.chance(split ? 0.5 : 0.9) ? at(start + s) : null,
            prKinds: r.chance(0.2) ? ["weight"] : [],
            side: split ? "left" : null,
            otherWeightG: split ? 20_000 : null,
            otherReps: split ? 6 : null,
            otherCompletedAt: split ? at(start + s + 1) : null,
          };
        }),
    }));
  return {
    id: uuid("9000", n),
    ownerId,
    updatedAt: at(start + 60),
    title: `Session ${r.below(5)}`,
    notes: null,
    startedAt: at(start),
    finishedAt: r.chance(0.95) ? at(start + 60) : null,
    routineId: null,
    source: "app",
    private: false,
    entries,
    reactions: r.chance(0.3)
      ? [
          {
            id: uuid("c000", n),
            ownerId: FRIEND,
            setId: null,
            emoji: "fire",
            updatedAt: at(start + 70),
          },
        ]
      : [],
    comments: r.chance(0.2)
      ? [
          {
            id: uuid("d000", n),
            ownerId: FRIEND,
            text: "Nice",
            createdAt: at(start + 80),
          },
        ]
      : [],
  };
}

function page(cursor: string, workouts: PullWorkout[]): PullResponse {
  return {
    serverTime: at(0),
    owners: [
      { userId: SELF, self: true, displayName: "Sam", friendsSince: null },
      { userId: FRIEND, self: false, displayName: "Ria", friendsSince: at(0) },
    ],
    profile: null,
    workouts,
    customExercises: [],
    routines: [],
    routineFolders: [],
    bodyWeights: [],
    people: [],
    deleted: [],
    cursor,
    hasMore: true,
    reset: false,
  };
}

async function openStore(batched: boolean) {
  const raw = new DatabaseSync(":memory:");
  const inner = createNodeSqliteDriver(raw);
  let statements = 0;
  const counted =
    <A extends unknown[], R>(fn: (...args: A) => R) =>
    (...args: A): R => {
      statements += 1;
      return fn(...args);
    };
  const db = {
    exec: counted(inner.exec),
    run: counted(inner.run),
    get: counted(inner.get),
    all: counted(inner.all),
  } as SqlDatabase;
  const store = await SqliteSyncStore.open(db, { checkpoint: false });
  let ids = 0;
  const generateId = () => uuid("e000", ++ids);
  await store.transaction((tx) => tx.setMetadata({ firstSyncDone: true }));
  const plain = (tx: SyncStoreTx) => {
    if (!batched) tx.withWorkoutRows = (_ids, run) => run(tx);
    return tx;
  };
  return {
    db,
    store: {
      transaction: (fn) => store.transaction((tx) => fn(plain(tx))),
    } as SyncStore,
    generateId,
    writer: createLocalWriter({
      ownerId: SELF,
      generateId,
      now: () => START_MS,
    }),
    statements: () => statements,
    /** The error's message, or null, so both stores can be compared. */
    attempt: (fn: (tx: SyncStoreTx) => Promise<unknown>) =>
      store
        .transaction((tx) => fn(plain(tx)))
        .then(
          () => null,
          (e: unknown) => String(e),
        ),
    dump: () =>
      Object.fromEntries(
        [
          "workouts",
          "exercise_entries",
          "sets",
          "reactions",
          "comments",
          "outbox",
          "sync_meta",
          "known_owners",
        ].map((table) => [
          table,
          raw
            .prepare(
              `SELECT * FROM ${table} ORDER BY ${table === "known_owners" ? "owner_id" : "rowid"}`,
            )
            .all(),
        ]),
      ),
  };
}
type Opened = Awaited<ReturnType<typeof openStore>>;

const applyPage = (s: Opened, p: PullResponse) =>
  s.attempt((tx) =>
    applyPullPageInTx(tx, p, {
      wasNoCursor: false,
      serverClockOffsetMs: 0,
      nowMs: START_MS,
      generateId: s.generateId,
    }),
  );

// The random runs take a few seconds, and more on a busy machine.
describe("workout rows in a batch", { timeout: 30_000 }, () => {
  it.each([1, 2, 3, 4, 5, 6, 7, 8])(
    "leaves the same database as one statement per row (seed %i)",
    async (seed) => {
      const r = seeded(seed);
      const stores = [await openStore(true), await openStore(false)] as const;
      let applied = 0;
      let refused = 0;
      const both = async (fn: (s: Opened) => Promise<string | null>) => {
        const [batched, plain] = [await fn(stores[0]), await fn(stores[1])];
        expect(batched).toEqual(plain);
        if (batched === null) applied += 1;
        else refused += 1;
        expect(stores[0].dump()).toEqual(stores[1].dump());
      };

      for (let round = 0; round < 25; round += 1) {
        const workouts = Array.from({ length: 1 + r.below(8) }, () =>
          randomWorkout(r, r.below(12)),
        );
        await both((s) => applyPage(s, page(`c${round}`, workouts)));

        // Local changes the next page has to respect.
        const n = r.below(12);
        const setId = uuid("b000", n * 100 + r.below(3) * 10 + r.below(4));
        const change = r.below(4);
        await both((s) =>
          s.attempt(async (tx) => {
            if (change === 0) await s.writer.patchSet(tx, setId, { reps: 3 });
            if (change === 1) await s.writer.deleteRow(tx, "set", setId);
            if (change === 2) await tx.markRowSyncError("set", setId, true);
            if (change === 3) await recomputeAllPrs(tx, s.writer, SELF);
          }),
        );
        if (r.chance(0.3)) {
          await both((s) =>
            s.attempt(async (tx) => {
              const sent = await tx.listOutbox();
              await tx.deleteOutboxByOpIds(sent.map((op) => op.opId));
            }),
          );
        }
      }
      // Local changes to a set that isn't there are refused, the rest must land.
      expect(applied).toBeGreaterThan(refused);
      expect(stores[0].dump().sets?.length).toBeGreaterThan(20);
    },
  );

  it("stays the same past the row and workout limits of one statement", async () => {
    const r = seeded(11);
    const stores = [await openStore(true), await openStore(false)] as const;
    // Your 100th and 101st workouts, across the edge of the recompute's first
    // read. Both squat.
    const PAIR = [154, 155];
    const SQUAT = LIFTS[0] as Uuid;
    // Weights keep rising, but the second of a pair is lighter, so it only
    // gets its records if it isn't compared with the first.
    const all = () =>
      Array.from({ length: 210 }, (_, i) => {
        const n = i + 5;
        const workout = randomWorkout(r, n, 0);
        for (const set of workout.entries.flatMap((e) => e.sets)) {
          set.weightG = (n ^ 1) * 1_000;
          if (PAIR.includes(n)) set.completedAt = workout.startedAt;
        }
        if (PAIR.includes(n)) {
          for (const entry of workout.entries) entry.exerciseId = SQUAT;
        }
        return workout;
      });
    const dropped = [8, 10, 152].map((n) => uuid("9000", n));
    const pages = [
      page("c1", all()),
      page("c2", all()),
      {
        ...page("c3", all().slice(100)),
        deleted: dropped.map((id) => ({
          entity: "workout" as const,
          id,
          ownerId: SELF,
        })),
      },
      { ...page("c4", all()), reset: true },
    ];
    for (const next of pages) {
      for (const s of stores) {
        expect(await applyPage(s, next)).toBeNull();
        expect(
          await s.attempt((tx) => recomputeAllPrs(tx, s.writer, SELF)),
        ).toBeNull();
      }
      const wrong = await stores[0].store.transaction(async (tx) => {
        const sets = await Promise.all(
          PAIR.map((n) => tx.listSetsByWorkout(uuid("9000", n))),
        );
        for (const list of sets) {
          expect(list.some((x) => x.prKinds.includes("weight"))).toBe(true);
        }
        const checked = [];
        for (const set of sets.flat()) {
          const prKinds = await detectPrKinds(tx, set);
          if (!samePrKinds(set.prKinds, prKinds)) checked.push(set.id);
        }
        return checked;
      });
      expect(wrong).toEqual([]);
      const [batched, plain] = stores.map((s) => s.dump());
      expect(batched).toEqual(plain);
      expect(batched?.sets?.length).toBeGreaterThan(1_000);
    }
  });

  it("shows held writes to every read, and keeps them when the batch ends early", async () => {
    const r = seeded(9);
    const s = await openStore(true);
    const [first, second] = [randomWorkout(r, 1), randomWorkout(r, 2)];
    expect(await applyPage(s, page("c1", [first, second]))).toBeNull();
    const failed = await s.attempt((outer) =>
      outer.withWorkoutRows(
        { workoutIds: [first.id], entryIds: [], setIds: [] },
        async (tx) => {
          const [set] = await tx.listSetsByWorkout(first.id);
          if (!set) throw new Error("the seed needs a set");
          await tx.upsertSet({ ...set, reps: 77 });
          expect((await tx.getSet(set.id))?.reps).toBe(77);
          const inEntry = await tx.listSetsByEntry(set.entryId);
          expect(inEntry.find((x) => x.id === set.id)?.reps).toBe(77);

          // The batch hasn't loaded this workout, so SQLite answers.
          const [other] = await tx.listSetsByWorkout(second.id);
          if (!other) throw new Error("the seed needs a set");
          await tx.upsertSet({ ...other, reps: 76 });
          for (const list of [
            await tx.listSetsByEntry(other.entryId),
            await tx.listSetsByWorkout(second.id),
          ]) {
            expect(list.find((x) => x.id === other.id)?.reps).toBe(76);
          }

          await tx.upsertSet({ ...set, reps: 78 });
          await tx.markRowSyncError("set", set.id, true);
          expect(await tx.getSet(set.id)).toMatchObject({
            reps: 78,
            syncError: true,
          });

          await tx.deleteSet(set.id);
          expect(await tx.getSet(set.id)).toBeNull();
        },
      ),
    );
    expect(failed).toBeNull();
  });

  it("imports a file into the same database, with far fewer statements", async () => {
    const run = async (batched: boolean) => {
      const s = await openStore(batched);
      const file = syntheticHevyFile({
        workouts: 30,
        exercisesPerWorkout: 4,
        setsPerExercise: 4,
      });
      const before = s.statements();
      const result = await importHevyRows(file, {
        store: s.store,
        userId: SELF,
        timeZone: "UTC",
        mapExercise: createHevyLibraryMapper(),
        generateId: s.generateId,
        now: () => START_MS,
        ...createSqliteHevyPrHooks(s.db, SELF),
      });
      return { result, dump: s.dump(), statements: s.statements() - before };
    };
    const [batched, plain] = [await run(true), await run(false)];
    expect(batched.result.setsImported).toBe(480);
    expect(batched.result).toEqual(plain.result);
    expect(batched.dump).toEqual(plain.dump);
    expect(batched.dump.sets?.some((x) => x.pr_kinds_json !== "[]")).toBe(true);
    expect(batched.statements * 5).toBeLessThan(plain.statements);
  });

  it("gives held ops the seq SQLite would, around every other outbox call", async () => {
    const op = (n: number) => ({
      opId: uuid("e000", n),
      entity: "set" as const,
      rowId: uuid("b000", n),
      kind: "upsert" as const,
      fields: { reps: n },
      createdAt: START_MS,
    });
    const run = async (batched: boolean) => {
      const s = await openStore(batched);
      const seen: unknown[] = [];
      const none = { workoutIds: [], entryIds: [], setIds: [] };
      const failed = await s.attempt(async (outer) => {
        seen.push(await outer.appendOutbox(op(1)));
        await outer.deleteOutboxByOpIds([op(1).opId]); // its seq is never reused
        await outer.withWorkoutRows(none, async (tx) => {
          seen.push(await tx.appendOutbox(op(2)), await tx.appendOutbox(op(3)));
          seen.push(await tx.prependOutbox(op(4)));
          seen.push(await tx.appendOutbox(op(5)), await tx.listOutbox());
          await tx.updateOutboxFields(op(5).opId, { reps: 50 });
          seen.push(await tx.appendOutbox(op(6)));
          await tx.deleteOutboxByRowIds([op(6).rowId]);
          seen.push(await tx.appendOutbox(op(7)));
        });
      });
      const twice = await s.attempt((outer) =>
        outer.withWorkoutRows(none, async (tx) => {
          await tx.appendOutbox(op(8));
          await tx.appendOutbox(op(8));
        }),
      );
      const again = await s.attempt((outer) =>
        outer.withWorkoutRows(none, (tx) => tx.appendOutbox(op(7))),
      );
      expect([failed, twice === null, again === null]).toEqual([
        null,
        false,
        false,
      ]);
      // The failed transactions must not use up a seq.
      await s.attempt((outer) =>
        outer.withWorkoutRows(none, async (tx) => {
          seen.push(await tx.appendOutbox(op(9)));
        }),
      );
      expect(seen).toHaveLength(9);
      return { seen, dump: s.dump() };
    };
    expect(await run(true)).toEqual(await run(false));
  });

  it("runs about the same number of statements for a large page as for a small one", async () => {
    const cost = async (count: number) => {
      const s = await openStore(true);
      const r = seeded(count);
      const workouts = Array.from({ length: count }, (_, i) =>
        randomWorkout(r, i),
      );
      for (const w of workouts) {
        w.ownerId = FRIEND; // your own swapped sides each queue an op
        w.reactions = [];
        w.comments = [];
        w.entries = w.entries.map((e) => ({
          ...e,
          sets: e.sets.filter((x) =>
            x.id.endsWith(
              (Number.parseInt(e.id.slice(-6), 16) * 10 + x.position)
                .toString(16)
                .padStart(6, "0"),
            ),
          ),
        }));
      }
      const before = s.statements();
      expect(await applyPage(s, page("c1", workouts))).toBeNull();
      return s.statements() - before;
    };
    const [small, large] = [await cost(2), await cost(60)];
    expect(large).toBeLessThanOrEqual(small + 5);
  });
});
