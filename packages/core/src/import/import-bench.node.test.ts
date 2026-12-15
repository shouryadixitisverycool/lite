import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, describe, expect, it } from "vitest";
import type { PrKind, Uuid } from "../protocol/types.ts";
import { createNodeSqliteDriver } from "../sqlite/node-driver.ts";
import { SqliteSyncStore } from "../sqlite/sqlite-store.ts";
import { MemorySyncStore } from "../sync/memory-store.ts";
import {
  createLocalWriter,
  type SyncStore,
  type SyncStoreTx,
} from "../sync/store.ts";
import { importHevyRows } from "./ingest.ts";
import { syntheticHevyFile } from "./testing.ts";
import type { ImportedSetForPr } from "./types.ts";

/**
 * Two years of Hevy history (docs/sync/import.md, "Size"): 400 workouts,
 * 2,000 entries, 10,000 sets. Measures the whole import, the longest single
 * store transaction, and how long a live set logged during the import waits
 * to commit. Live sets are tapped every 25 ms on a fixed schedule; a tap's
 * latency runs from when it was due to its commit, so time spent waiting
 * behind a chunk counts.
 *
 * The gate is the set-save budget from ARCHITECTURE.md (20 ms) on the median
 * live set. A live set waits for at most one chunk, so this bounds the chunk
 * size. p95 and max are printed but not gated: SQLite's WAL auto-checkpoint
 * (every 1,000 pages) runs inside whichever COMMIT crosses it, import chunk
 * or live set, and costs 25-45 ms here as the file grows. With
 * `wal_autocheckpoint=0` the longest chunk is under 20 ms. The PR hook is an
 * O(1) in-memory stand-in, so its cost isn't in these numbers.
 *
 * MemorySyncStore deep-copies its whole state in every transaction, so its
 * numbers grow with the store and say more about the test store than about
 * the import.
 */
const BUDGET_LIVE_SET_MS = 20;
const TAP_EVERY_MS = 25;
const SELF: Uuid = "0193c8a1-0000-7000-8000-000000000001";
const LIVE_WORKOUT: Uuid = "0193c8a1-0000-7000-8000-0000000d0001";
const LIVE_ENTRY: Uuid = "0193c8a1-0000-7000-8000-0000000d0002";
const BENCH: Uuid = "0193c8a1-0000-7000-8000-000000000099";

const rows = syntheticHevyFile({
  workouts: 400,
  firstDay: new Date(Date.UTC(2024, 0, 1)),
  daysBetween: 1.75,
  exercisesPerWorkout: 5,
  setsPerExercise: 5,
});

const dir = mkdtempSync(join(tmpdir(), "lite-core-import-bench-"));
const dbs: DatabaseSync[] = [];
afterAll(() => {
  for (const db of dbs) if (db.isOpen) db.close();
  rmSync(dir, { recursive: true, force: true });
});

function percentile(samples: number[], p: number): number {
  const sorted = [...samples].sort((a, b) => a - b);
  return sorted[Math.ceil(sorted.length * p) - 1] ?? Number.NaN;
}

/** Times how long each transaction holds the store, from callback start to commit. */
function timedStore(store: SyncStore, holds: number[]): SyncStore {
  return {
    transaction: async (fn) => {
      let started = 0;
      const result = await store.transaction(async (tx) => {
        started = performance.now();
        return fn(tx);
      });
      holds.push(performance.now() - started);
      return result;
    },
  };
}

function bestWeightJudge() {
  const best = new Map<Uuid, number>();
  return (_tx: SyncStoreTx, set: ImportedSetForPr): PrKind[] => {
    if (set.weightG === null) return [];
    const prev = best.get(set.exerciseId);
    if (prev !== undefined && set.weightG <= prev) return [];
    best.set(set.exerciseId, set.weightG);
    return prev === undefined ? [] : ["weight"];
  };
}

interface BenchResult {
  store: string;
  totalMs: number;
  transactions: number;
  longestTxMs: number;
  liveWrites: number;
  liveP50Ms: number;
  liveP95Ms: number;
  liveMaxMs: number;
  ops: number;
}

async function runBench(name: string, store: SyncStore): Promise<BenchResult> {
  const writer = createLocalWriter({ ownerId: SELF });
  await store.transaction(async (tx) => {
    await tx.setMetadata({
      firstSyncDone: true,
      cursor: "bench",
      lastProtocolVersion: 1,
    });
    await writer.createWorkout(tx, LIVE_WORKOUT, {
      title: "Today",
      startedAt: "2026-12-15T09:00:00.000Z",
    });
    await writer.createEntry(tx, LIVE_ENTRY, {
      workoutId: LIVE_WORKOUT,
      exerciseId: BENCH,
      position: 0,
    });
  });

  const holds: number[] = [];
  const live: number[] = [];
  const pending: Promise<void>[] = [];
  let done = false;
  let liveN = 0;
  // Taps happen every TAP_EVERY_MS on a fixed schedule. A tap that lands
  // while a chunk holds the thread is handled when the timer can fire, and
  // its latency counts from when it was due, not from when it ran.
  let nextTapAt = 0;
  const tap = (dueAt: number) => {
    const n = liveN++;
    pending.push(
      store
        .transaction((tx) =>
          writer.createSet(
            tx,
            `0193c8a1-0000-7000-8000-${(0xe00000 + n).toString(16).padStart(12, "0")}`,
            {
              workoutId: LIVE_WORKOUT,
              entryId: LIVE_ENTRY,
              position: n,
              weightG: 100_000,
              reps: 5,
              completedAt: "2026-12-15T09:05:00.000Z",
            },
          ),
        )
        .then(() => {
          live.push(performance.now() - dueAt);
        }),
    );
  };
  const tick = () => {
    if (done) return;
    const now = performance.now();
    // Taps that came due while the thread was busy are one tap, due at the
    // earliest of them: the user can't tap again before the screen responds.
    if (nextTapAt <= now) {
      tap(nextTapAt);
      while (nextTapAt <= now) nextTapAt += TAP_EVERY_MS;
    }
    setTimeout(tick, Math.max(0, nextTapAt - now));
  };

  const started = performance.now();
  nextTapAt = started;
  setTimeout(tick, 0);
  const result = await importHevyRows(rows, {
    store: timedStore(store, holds),
    userId: SELF,
    timeZone: "Europe/London",
    mapExercise: (title) => (title.includes("(") ? BENCH : null),
    computePrKinds: bestWeightJudge(),
    recomputePrKinds: () => [],
    ...(process.env.LITE_BENCH_ROWS
      ? { maxRowsPerTransaction: Number(process.env.LITE_BENCH_ROWS) }
      : {}),
  });
  const totalMs = performance.now() - started;
  if (process.env.LITE_BENCH_VERBOSE) {
    console.log(name, holds.map((h) => h.toFixed(1)).join(" "));
  }
  done = true;
  await Promise.all(pending);

  expect(result.workoutsImported).toBe(400);
  expect(result.setsImported).toBe(10_000);
  return {
    store: name,
    totalMs,
    transactions: result.transactions,
    longestTxMs: Math.max(...holds),
    liveWrites: live.length,
    liveP50Ms: percentile(live, 0.5),
    liveP95Ms: percentile(live, 0.95),
    liveMaxMs: Math.max(...live),
    ops: result.opsAppended,
  };
}

describe("Hevy import benchmark: 2 years, 10,000 sets", () => {
  const results: BenchResult[] = [];
  afterAll(() => {
    const f = (n: number) => n.toFixed(1);
    console.log(
      [
        "",
        "| Store | Total | Transactions | Longest tx | Live sets | Live p50 | Live p95 | Live max | Ops |",
        "|---|---|---|---|---|---|---|---|---|",
        ...results.map(
          (r) =>
            `| ${r.store} | ${f(r.totalMs)} ms | ${r.transactions} | ${f(r.longestTxMs)} ms | ${r.liveWrites} | ${f(r.liveP50Ms)} ms | ${f(r.liveP95Ms)} ms | ${f(r.liveMaxMs)} ms | ${r.ops} |`,
        ),
        "",
      ].join("\n"),
    );
  });

  it("in-memory store", async () => {
    const r = await runBench("MemorySyncStore", new MemorySyncStore());
    results.push(r);
    expect(r.liveWrites).toBeGreaterThan(0);
  }, 120_000);

  it("SQLite store (node:sqlite, file on disk)", async () => {
    const db = new DatabaseSync(join(dir, "import-bench.db"));
    dbs.push(db);
    const store = await SqliteSyncStore.open(createNodeSqliteDriver(db));
    const r = await runBench("SqliteSyncStore", store);
    results.push(r);
    expect(r.liveWrites).toBeGreaterThan(0);
    expect(r.liveP50Ms).toBeLessThan(BUDGET_LIVE_SET_MS);
  }, 120_000);
});
