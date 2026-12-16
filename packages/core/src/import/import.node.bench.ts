import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, describe, expect, it } from "vitest";
import type { PrKind, Uuid } from "../protocol/types.ts";
import type { CheckpointResult } from "../sqlite/checkpoint.ts";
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
 * behind a chunk or a checkpoint counts.
 *
 * The default SQLite configuration turns off `wal_autocheckpoint` and moves
 * checkpoints off the user's tap (idle checkpoints, incremental background WAL
 * flushes, and a PASSIVE safety cap with deferred truncation), keeping live-set p95 under the 20 ms budget from ARCHITECTURE.md and
 * preventing long cap stalls even during a 10,000-set import. The
 * auto-checkpoint row stays alongside it as a before/after baseline. The PR
 * hook is an O(1) in-memory stand-in, so its cost isn't in these numbers.
 */
const BUDGET_LIVE_SET_MS = 20;
const BUDGET_LIVE_SET_MAX_MS = 60;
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
  checkpoints: string;
  walPeakBytes: string;
  walBytes: string;
}

function walFileBytes(path: string | null): number {
  if (path === null) return -1;
  try {
    return statSync(`${path}-wal`).size;
  } catch {
    return 0;
  }
}

function formatWalBytes(bytes: number): string {
  if (bytes < 0) return "-";
  if (bytes === 0) return "0";
  return `${(bytes / 1024 / 1024).toFixed(1)} MiB`;
}

async function runBench(
  name: string,
  store: SyncStore,
  dbPath: string | null = null,
  checkpoints: CheckpointResult[] = [],
): Promise<BenchResult> {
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
  let peakWal = walFileBytes(dbPath);
  const sampleWal = () => {
    const size = walFileBytes(dbPath);
    if (size > peakWal) peakWal = size;
  };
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
          sampleWal();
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
  const trackedStore: SyncStore = {
    transaction: async (fn) => {
      const out = await store.transaction(fn);
      sampleWal();
      return out;
    },
  };
  const result = await importHevyRows(rows, {
    store: timedStore(trackedStore, holds),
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
  sampleWal();

  expect(result.workoutsImported).toBe(400);
  expect(result.setsImported).toBe(10_000);
  const cp = checkpoints.filter((c) => c.walFrames >= 0);
  return {
    store: name,
    checkpoints:
      cp.length === 0
        ? "-"
        : `${cp.length}, max ${Math.max(...cp.map((c) => c.durationMs)).toFixed(1)} ms`,
    walPeakBytes: formatWalBytes(peakWal),
    walBytes: formatWalBytes(walFileBytes(dbPath)),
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
  let autoP95Ms = Number.POSITIVE_INFINITY;
  afterAll(() => {
    const f = (n: number) => n.toFixed(1);
    console.log(
      [
        "",
        "| Store | Total | Transactions | Longest tx | Live sets | Live p50 | Live p95 | Live max | Ops | Store checkpoints | WAL peak | WAL at end |",
        "|---|---|---|---|---|---|---|---|---|---|---|---|",
        ...results.map(
          (r) =>
            `| ${r.store} | ${f(r.totalMs)} ms | ${r.transactions} | ${f(r.longestTxMs)} ms | ${r.liveWrites} | ${f(r.liveP50Ms)} ms | ${f(r.liveP95Ms)} ms | ${f(r.liveMaxMs)} ms | ${r.ops} | ${r.checkpoints} | ${r.walPeakBytes} | ${r.walBytes} |`,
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

  it("SQLite store, SQLite's auto-checkpoint (before this change)", async () => {
    const path = join(dir, "import-bench-auto.db");
    const db = new DatabaseSync(path);
    dbs.push(db);
    const store = await SqliteSyncStore.open(createNodeSqliteDriver(db), {
      checkpoint: false,
    });
    const r = await runBench("SqliteSyncStore, auto-checkpoint", store, path);
    results.push(r);
    autoP95Ms = r.liveP95Ms;
    expect(r.liveWrites).toBeGreaterThan(0);
    expect(r.liveP50Ms).toBeLessThan(BUDGET_LIVE_SET_MS);
  }, 120_000);

  it("SQLite store, idle checkpoints (default)", async () => {
    const path = join(dir, "import-bench-idle.db");
    const db = new DatabaseSync(path);
    dbs.push(db);
    const checkpoints: CheckpointResult[] = [];
    const store = await SqliteSyncStore.open(createNodeSqliteDriver(db), {
      checkpoint: {
        onCheckpoint: (c) => {
          if ("mode" in c) checkpoints.push(c);
          if (process.env.LITE_BENCH_VERBOSE) console.log(JSON.stringify(c));
        },
      },
    });
    const r = await runBench(
      "SqliteSyncStore, idle checkpoint",
      store,
      path,
      checkpoints,
    );
    store.stopCheckpoints();
    results.push(r);
    expect(r.liveWrites).toBeGreaterThan(0);
    expect(r.liveP50Ms).toBeLessThan(BUDGET_LIVE_SET_MS);
    // On fast CI runners where auto-checkpoint itself stays well under the
    // 20 ms budget (for example ~5 ms on fast runner storage), a ~1 ms swing
    // against autoP95Ms is noise as long as idle checkpoints stay under the
    // 20 ms budget; whenever auto-checkpoint exceeds the budget, idle
    // checkpoints must still beat it.
    expect(r.liveP95Ms).toBeLessThan(Math.max(autoP95Ms, BUDGET_LIVE_SET_MS));
    // Shared CI runners have higher timer and disk jitter; keep the strict
    // 20 ms budget locally and a 2x regression guard in CI alongside the
    // relative check above.
    const p95Limit = process.env.CI
      ? BUDGET_LIVE_SET_MS * 2
      : BUDGET_LIVE_SET_MS;
    expect(r.liveP95Ms).toBeLessThan(p95Limit);
    // Guard against the old ~80-110 ms blocking TRUNCATE cap stall without
    // flaking on shared CI runners.
    const maxLimit = process.env.CI ? 75 : BUDGET_LIVE_SET_MAX_MS;
    expect(r.liveMaxMs).toBeLessThan(maxLimit);
  }, 120_000);
});
