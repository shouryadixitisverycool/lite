import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, describe, expect, it } from "vitest";
import {
  type CheckpointResult,
  createLocalWriter,
  createNodeSqliteDriver,
  flushWal,
  SqliteSyncStore,
  type TimerApi,
  type Uuid,
} from "../index.ts";

const SAM: Uuid = "0193c8a1-0000-7000-8000-000000000001";
const BENCH: Uuid = "0193c8a1-0000-7000-8000-000000000099";

const dir = mkdtempSync(join(tmpdir(), "lite-core-checkpoint-"));
const openDbs: DatabaseSync[] = [];
let fileCounter = 0;

function nextPath(label: string): string {
  return join(dir, `${label}-${++fileCounter}.db`);
}

function openDb(path: string): DatabaseSync {
  const db = new DatabaseSync(path);
  openDbs.push(db);
  return db;
}

function walBytes(dbPath: string): number {
  const walPath = `${dbPath}-wal`;
  return existsSync(walPath) ? statSync(walPath).size : 0;
}

class FakeClock {
  nowMs = 0;
  lastScheduledDelayMs: number | null = null;
  scheduledCount = 0;
  private nextId = 1;
  private tasks = new Map<number, { dueAt: number; cb: () => void }>();

  readonly now = (): number => this.nowMs;

  readonly timers: TimerApi = {
    setTimeout: (cb, delayMs) => {
      const id = this.nextId++;
      this.lastScheduledDelayMs = delayMs;
      this.scheduledCount++;
      this.tasks.set(id, { dueAt: this.nowMs + delayMs, cb });
      return id;
    },
    clearTimeout: (handle) => {
      if (typeof handle === "number") this.tasks.delete(handle);
    },
  };

  get pendingCount(): number {
    return this.tasks.size;
  }

  /** Fires the earliest timer synchronously without flushing microtasks. */
  fireNextSync(): boolean {
    let nextId: number | null = null;
    let nextDue = Number.POSITIVE_INFINITY;
    for (const [id, task] of this.tasks) {
      if (task.dueAt < nextDue) {
        nextDue = task.dueAt;
        nextId = id;
      }
    }
    if (nextId === null) return false;
    const task = this.tasks.get(nextId);
    this.tasks.delete(nextId);
    this.nowMs = Math.max(this.nowMs, nextDue);
    task?.cb();
    return true;
  }

  async advanceBy(ms: number): Promise<void> {
    const target = this.nowMs + ms;
    while (true) {
      let nextId: number | null = null;
      let nextDue = Number.POSITIVE_INFINITY;
      for (const [id, task] of this.tasks) {
        if (task.dueAt <= target && task.dueAt < nextDue) {
          nextDue = task.dueAt;
          nextId = id;
        }
      }
      if (nextId === null) break;
      const task = this.tasks.get(nextId);
      this.tasks.delete(nextId);
      this.nowMs = nextDue;
      task?.cb();
      // Let queued checkpoint promises settle before checking the next timer.
      for (let i = 0; i < 16; i++) await Promise.resolve();
    }
    this.nowMs = target;
  }
}

async function seedWorkout(store: SqliteSyncStore, id: Uuid): Promise<void> {
  const writer = createLocalWriter({ ownerId: SAM });
  await store.transaction(async (tx) => {
    await writer.createWorkout(tx, id, {
      title: "Push",
      startedAt: "2026-12-15T09:00:00.000Z",
    });
  });
}

afterAll(() => {
  for (const db of openDbs) if (db.isOpen) db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("SqliteSyncStore WAL checkpointing", () => {
  it("disables wal_autocheckpoint and sets journal_size_limit by default, and preserves SQLite defaults with checkpoint: false", async () => {
    const db1 = openDb(nextPath("pragmas-default"));
    const store1 = await SqliteSyncStore.open(createNodeSqliteDriver(db1), {
      checkpoint: { journalSizeLimitBytes: 2 * 1024 * 1024 },
    });
    expect(db1.prepare("PRAGMA wal_autocheckpoint").get()).toEqual({
      wal_autocheckpoint: 0,
    });
    expect(db1.prepare("PRAGMA journal_size_limit").get()).toEqual({
      journal_size_limit: 2 * 1024 * 1024,
    });
    store1.stopCheckpoints();

    const db2 = openDb(nextPath("pragmas-auto"));
    await SqliteSyncStore.open(createNodeSqliteDriver(db2), {
      checkpoint: false,
    });
    expect(db2.prepare("PRAGMA wal_autocheckpoint").get()).toEqual({
      wal_autocheckpoint: 1000,
    });
  });

  it("rejects invalid checkpoint options before touching database pragmas", async () => {
    const db = openDb(nextPath("bad-opts"));
    const driver = createNodeSqliteDriver(db);
    await expect(
      SqliteSyncStore.open(driver, { checkpoint: { idleMs: -1 } }),
    ).rejects.toThrow(RangeError);
    expect(db.prepare("PRAGMA wal_autocheckpoint").get()).toEqual({
      wal_autocheckpoint: 1000,
    });
    await expect(
      SqliteSyncStore.open(driver, { checkpoint: { capPages: 0 } }),
    ).rejects.toThrow(RangeError);
    await expect(
      SqliteSyncStore.open(driver, { checkpoint: { walSyncPages: -1 } }),
    ).rejects.toThrow(RangeError);
    await expect(
      SqliteSyncStore.open(driver, {
        checkpoint: { journalSizeLimitBytes: Number.NaN },
      }),
    ).rejects.toThrow(RangeError);
  });

  it("runs a PASSIVE checkpoint after idleMs without writes, and read traffic does not starve it", async () => {
    const path = nextPath("idle");
    const db = openDb(path);
    const clock = new FakeClock();
    const events: (CheckpointResult | { error: unknown })[] = [];
    const store = await SqliteSyncStore.open(createNodeSqliteDriver(db), {
      checkpoint: {
        idleMs: 1_000,
        timers: clock.timers,
        now: clock.now,
        onCheckpoint: (e) => events.push(e),
      },
    });
    events.length = 0;

    // Writes arriving every 600 ms defer the idle checkpoint.
    await seedWorkout(store, "0193c8a1-0000-7000-8000-000000001001");
    await clock.advanceBy(600);
    expect(events).toHaveLength(0);
    await seedWorkout(store, "0193c8a1-0000-7000-8000-000000001002");

    // Periodic reads and zero-change transactions must NOT starve idle checkpoints.
    await clock.advanceBy(300);
    await store.read((q) => q.get("SELECT count(*) AS n FROM workouts"));
    await clock.advanceBy(300);
    await store.transaction((tx) => tx.listOutbox());
    await clock.advanceBy(400);

    expect(events).toHaveLength(1);
    const first = events[0] as CheckpointResult;
    expect(first.mode).toBe("PASSIVE");
    expect(first.reason).toBe("idle");
    expect(first.busy).toBe(false);
    expect(first.walFrames).toBeGreaterThan(0);
    expect(first.checkpointedFrames).toBe(first.walFrames);

    // No further idle checkpoints fire without new writes.
    await clock.advanceBy(10_000);
    expect(events).toHaveLength(1);
    expect(clock.pendingCount).toBe(0);
    store.stopCheckpoints();
  });

  it("re-arms at full idleMs instead of a 1 ms loop during a transaction longer than idleMs", async () => {
    const path = nextPath("long-tx");
    const db = openDb(path);
    const clock = new FakeClock();
    const store = await SqliteSyncStore.open(createNodeSqliteDriver(db), {
      checkpoint: {
        idleMs: 1_000,
        timers: clock.timers,
        now: clock.now,
      },
    });
    await seedWorkout(store, "0193c8a1-0000-7000-8000-000000001201");

    // Hold a transaction open for 5 s while advancing the clock.
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const inFlight = store.transaction(async () => {
      await gate;
    });

    clock.scheduledCount = 0;
    await clock.advanceBy(5_000);
    // Should re-arm once per idleMs (5 times), never in a 1 ms spin loop.
    expect(clock.scheduledCount).toBeLessThanOrEqual(6);
    expect(clock.lastScheduledDelayMs).toBe(1_000);

    release();
    await inFlight;
    store.stopCheckpoints();
  });

  it("triggers PASSIVE cap checkpoints when never idle, reuses the WAL in place, and truncates on idle", async () => {
    const path = nextPath("cap");
    const db = openDb(path);
    const clock = new FakeClock();
    const results: CheckpointResult[] = [];
    const store = await SqliteSyncStore.open(createNodeSqliteDriver(db), {
      checkpoint: {
        idleMs: 10_000,
        capPages: 250,
        journalSizeLimitBytes: 128 * 1024,
        timers: clock.timers,
        now: clock.now,
        onCheckpoint: (e) => {
          if ("mode" in e) results.push(e);
        },
      },
    });
    const writer = createLocalWriter({ ownerId: SAM });
    const wId: Uuid = "0193c8a1-0000-7000-8000-000000002001";
    const eId: Uuid = "0193c8a1-0000-7000-8000-000000002002";
    await store.transaction(async (tx) => {
      await writer.createWorkout(tx, wId, {
        title: "Continuous",
        startedAt: "2026-12-15T09:00:00.000Z",
      });
      await writer.createEntry(tx, eId, {
        workoutId: wId,
        exerciseId: BENCH,
        position: 0,
      });
    });

    // Write 100 transactions without ever advancing idleMs (tight loop).
    // The starvation guard must still run cap PASSIVE checkpoints even when
    // macrotask timers never fire.
    let peakWalBytes = 0;
    for (let i = 0; i < 100; i++) {
      await store.transaction((tx) =>
        writer.createSet(
          tx,
          `0193c8a1-0000-7000-8000-${(0x2100 + i).toString(16).padStart(12, "0")}`,
          {
            workoutId: wId,
            entryId: eId,
            position: i,
            weightG: 100_000,
            reps: 5,
            completedAt: "2026-12-15T09:05:00.000Z",
          },
        ),
      );
      peakWalBytes = Math.max(peakWalBytes, walBytes(path));
      clock.nowMs += 10;
    }

    // Flush any pending background yield timer and wait for the queue to settle.
    await clock.advanceBy(10);
    await store.read(async () => undefined);
    const capRuns = results.filter((r) => r.reason === "cap");
    expect(capRuns.length).toBeGreaterThanOrEqual(3);
    for (const run of capRuns) {
      expect(run.mode).toBe("PASSIVE");
      expect(run.busy).toBe(false);
    }
    // Cap lifted journal_size_limit so commits reuse the WAL in place without
    // inline ftruncate stalls; WAL still stays bounded (~1x capPages).
    expect(db.prepare("PRAGMA journal_size_limit").get()).toEqual({
      journal_size_limit: -1,
    });
    expect(peakWalBytes).toBeLessThan(2 * 1024 * 1024);

    // Once writes stop for idleMs, idle restores journal_size_limit and runs
    // non-blocking TRUNCATE to shrink the WAL file to 0 bytes.
    await clock.advanceBy(10_000);
    const idleTruncate = results.find(
      (r) => r.reason === "idle" && r.mode === "TRUNCATE" && !r.busy,
    );
    expect(idleTruncate).toBeDefined();
    expect(db.prepare("PRAGMA journal_size_limit").get()).toEqual({
      journal_size_limit: 128 * 1024,
    });
    expect(walBytes(path)).toBe(0);
    store.stopCheckpoints();
  });

  it("returns busy immediately on cap and onBackground without waiting 5 s on busy_timeout, then restores busy_timeout", async () => {
    const path = nextPath("busy");
    const db = openDb(path);
    const reader = openDb(path);
    const clock = new FakeClock();
    const results: CheckpointResult[] = [];
    const store = await SqliteSyncStore.open(createNodeSqliteDriver(db), {
      checkpoint: {
        idleMs: 100,
        capPages: 25,
        timers: clock.timers,
        now: clock.now,
        onCheckpoint: (e) => {
          if ("mode" in e) results.push(e);
        },
      },
    });
    // Keep the default 5,000 ms busy_timeout so waiting on it would be obvious.
    expect(db.prepare("PRAGMA busy_timeout").get()).toEqual({ timeout: 5000 });
    await seedWorkout(store, "0193c8a1-0000-7000-8000-000000003001");
    await store.checkpointNow("TRUNCATE");
    results.length = 0;

    // Hold a read snapshot on a second connection so checkpoints can't finish.
    reader.exec("BEGIN");
    reader.prepare("SELECT count(*) FROM workouts").get();

    const t0 = performance.now();
    // Commit enough writes to cross capPages = 25 (each workout is ~10 est pages).
    await seedWorkout(store, "0193c8a1-0000-7000-8000-000000003002");
    await seedWorkout(store, "0193c8a1-0000-7000-8000-000000003003");
    await seedWorkout(store, "0193c8a1-0000-7000-8000-000000003004");
    // Fire the background yield timer for the cap checkpoint.
    await clock.advanceBy(10);
    await store.read(async () => undefined);
    const bg = await store.onBackground();
    const elapsed = performance.now() - t0;

    expect(bg.busy).toBe(true);
    // Must not have stalled on the 5,000 ms busy_timeout.
    expect(elapsed).toBeLessThan(1_000);
    // busy_timeout must be restored after the checkpoint.
    expect(db.prepare("PRAGMA busy_timeout").get()).toEqual({ timeout: 5000 });

    const busyCaps = results.filter((r) => r.reason === "cap" && r.busy);
    expect(busyCaps.length).toBe(1);

    // One more commit must NOT immediately trigger another cap checkpoint.
    await seedWorkout(store, "0193c8a1-0000-7000-8000-000000003005");
    await clock.advanceBy(10);
    await store.read(async () => undefined);
    expect(results.filter((r) => r.reason === "cap").length).toBe(1);

    // Idle retry also sees busy (armed at 200 ms backoff after cap + background
    // were both busy) and backs off further.
    await clock.advanceBy(200);
    expect(results.some((r) => r.reason === "idle" && r.busy)).toBe(true);

    // Release the reader; the next backed-off idle retry completes cleanly.
    reader.exec("COMMIT");
    await clock.advanceBy(1_000);
    const done = results.find((r) => r.reason === "idle" && !r.busy);
    expect(done).toBeDefined();
    expect(done?.checkpointedFrames).toBe(done?.walFrames);

    store.stopCheckpoints();
  });

  it("preserves every committed write across a simulated crash and drains leftover WAL immediately on open", async () => {
    const path = nextPath("crash-src");
    const db = openDb(path);
    const clock1 = new FakeClock();
    const store1 = await SqliteSyncStore.open(createNodeSqliteDriver(db), {
      checkpoint: {
        idleMs: 60_000,
        capPages: 100_000,
        timers: clock1.timers,
        now: clock1.now,
      },
    });
    const writer = createLocalWriter({ ownerId: SAM });
    const wId: Uuid = "0193c8a1-0000-7000-8000-000000004001";
    const eId: Uuid = "0193c8a1-0000-7000-8000-000000004002";

    await store1.transaction(async (tx) => {
      await writer.createWorkout(tx, wId, {
        title: "BeforeCrash",
        startedAt: "2026-12-15T09:00:00.000Z",
      });
      await writer.createEntry(tx, eId, {
        workoutId: wId,
        exerciseId: BENCH,
        position: 0,
      });
      for (let i = 0; i < 40; i++) {
        await writer.createSet(
          tx,
          `0193c8a1-0000-7000-8000-${(0x4100 + i).toString(16).padStart(12, "0")}`,
          {
            workoutId: wId,
            entryId: eId,
            position: i,
            weightG: 80_000 + i * 500,
            reps: 8,
            completedAt: "2026-12-15T09:05:00.000Z",
          },
        );
      }
    });

    // Rows live in the WAL, not yet checkpointed into the main DB file.
    expect(walBytes(path)).toBeGreaterThan(0);

    // Copy .db and -wal while db is still open (simulating SIGKILL before close).
    const recoveredPath = nextPath("crash-recovered");
    copyFileSync(path, recoveredPath);
    copyFileSync(`${path}-wal`, `${recoveredPath}-wal`);

    const clock2 = new FakeClock();
    const recoveredEvents: CheckpointResult[] = [];
    const db2 = openDb(recoveredPath);
    const store2 = await SqliteSyncStore.open(createNodeSqliteDriver(db2), {
      checkpoint: {
        idleMs: 1_000,
        timers: clock2.timers,
        now: clock2.now,
        onCheckpoint: (e) => {
          if ("mode" in e) recoveredEvents.push(e);
        },
      },
    });

    // open() immediately drained the recovered WAL with a startup PASSIVE pass.
    expect(recoveredEvents).toHaveLength(1);
    expect(recoveredEvents[0]?.reason).toBe("startup");
    expect(recoveredEvents[0]?.busy).toBe(false);
    expect(recoveredEvents[0]?.walFrames).toBeGreaterThan(0);

    const sets = await store2.transaction((tx) => tx.listSetsByWorkout(wId));
    const outbox = await store2.transaction((tx) => tx.listOutbox());
    expect(sets).toHaveLength(40);
    expect(outbox).toHaveLength(42);

    // onBackground truncates the WAL file to 0 bytes.
    const bg = await store2.onBackground();
    expect(bg.mode).toBe("TRUNCATE");
    expect(bg.reason).toBe("background");
    expect(bg.busy).toBe(false);
    expect(walBytes(recoveredPath)).toBe(0);

    store1.stopCheckpoints();
    store2.stopCheckpoints();
  });

  it("stops idle timers on stopCheckpoints() while keeping the safety cap active and avoiding closed-DB spin", async () => {
    const path = nextPath("stop");
    const db = openDb(path);
    const clock = new FakeClock();
    const results: CheckpointResult[] = [];
    const store = await SqliteSyncStore.open(createNodeSqliteDriver(db), {
      checkpoint: {
        idleMs: 100,
        capPages: 25,
        timers: clock.timers,
        now: clock.now,
        onCheckpoint: (e) => {
          if ("mode" in e) results.push(e);
        },
      },
    });
    results.length = 0;

    await seedWorkout(store, "0193c8a1-0000-7000-8000-000000005001");
    store.stopCheckpoints();
    expect(clock.pendingCount).toBe(0);

    // Further writes arm no idle timer, and the safety cap runs non-blocking
    // TRUNCATE without leaving journal_size_limit lifted.
    await seedWorkout(store, "0193c8a1-0000-7000-8000-000000005003");
    await seedWorkout(store, "0193c8a1-0000-7000-8000-000000005004");
    await store.read(async () => undefined);
    expect(clock.pendingCount).toBe(0);
    expect(
      results.some(
        (r) => r.reason === "cap" && r.mode === "TRUNCATE" && !r.busy,
      ),
    ).toBe(true);
    expect(
      (
        db.prepare("PRAGMA journal_size_limit").get() as {
          journal_size_limit: number;
        }
      ).journal_size_limit,
    ).toBeGreaterThanOrEqual(0);

    // Explicit checkpointNow still works after stopCheckpoints().
    const manual = await store.checkpointNow("TRUNCATE");
    expect(manual.busy).toBe(false);
    expect(walBytes(path)).toBe(0);

    // Separate store closed without stopCheckpoints: fails once, does not loop.
    const dbClosed = openDb(nextPath("closed"));
    const clockClosed = new FakeClock();
    const closedErrors: unknown[] = [];
    const storeClosed = await SqliteSyncStore.open(
      createNodeSqliteDriver(dbClosed),
      {
        checkpoint: {
          idleMs: 100,
          timers: clockClosed.timers,
          now: clockClosed.now,
          onCheckpoint: (e) => {
            if ("error" in e) closedErrors.push(e.error);
          },
        },
      },
    );
    await seedWorkout(storeClosed, "0193c8a1-0000-7000-8000-000000005002");
    dbClosed.close();

    await clockClosed.advanceBy(10_000);
    expect(closedErrors).toHaveLength(1);
    expect(clockClosed.pendingCount).toBe(0);
  });

  it("yields an idle checkpoint when a transaction arrives before it runs", async () => {
    const path = nextPath("yield");
    const db = openDb(path);
    const clock = new FakeClock();
    const results: CheckpointResult[] = [];
    const store = await SqliteSyncStore.open(createNodeSqliteDriver(db), {
      checkpoint: {
        idleMs: 1_000,
        timers: clock.timers,
        now: clock.now,
        onCheckpoint: (e) => {
          if ("mode" in e) results.push(e);
        },
      },
    });
    results.length = 0;

    await seedWorkout(store, "0193c8a1-0000-7000-8000-000000001501");

    // Fire the idle timer synchronously so the idle checkpoint enters the
    // queue, then queue a real transaction before the microtask runs.
    expect(clock.fireNextSync()).toBe(true);
    await seedWorkout(store, "0193c8a1-0000-7000-8000-000000001502");

    // The idle checkpoint yielded without calling PRAGMA wal_checkpoint.
    expect(results).toHaveLength(0);
    expect(clock.pendingCount).toBe(1);

    // After another idle window with no queued work, it completes.
    await clock.advanceBy(1_000);
    expect(results).toHaveLength(1);
    expect(results[0]?.busy).toBe(false);
    expect(results[0]?.walFrames).toBeGreaterThan(0);
    store.stopCheckpoints();
  });

  it("skips a queued cap checkpoint after onBackground() already drained the WAL", async () => {
    const path = nextPath("bg-cap-race");
    const db = openDb(path);
    const clock = new FakeClock();
    const events: (CheckpointResult | { error: unknown })[] = [];
    const store = await SqliteSyncStore.open(createNodeSqliteDriver(db), {
      checkpoint: {
        idleMs: 1_000,
        capPages: 10,
        timers: clock.timers,
        now: clock.now,
        onCheckpoint: (e) => events.push(e),
      },
    });
    events.length = 0;

    // Hold a write transaction open that will cross capPages on commit, while
    // shutdown calls stopCheckpoints() and onBackground() behind it.
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const writer = createLocalWriter({ ownerId: SAM });
    const inFlight = store.transaction(async (tx) => {
      await gate;
      await writer.createWorkout(tx, "0193c8a1-0000-7000-8000-000000007001", {
        title: "InFlight",
        startedAt: "2026-12-15T09:00:00.000Z",
      });
    });
    store.stopCheckpoints();
    const bgPromise = store.onBackground();
    release();
    await inFlight;
    await bgPromise;
    db.close();

    // Let any queued cap job settle on the closed DB: it must short-circuit
    // without touching the closed connection or emitting an error.
    for (let i = 0; i < 6; i++) await Promise.resolve();
    expect(events.filter((e) => "error" in e)).toEqual([]);
    expect(events.filter((e) => "mode" in e && e.reason === "cap")).toEqual([]);
  });

  it("lets a waiting user transaction preempt a queued cap checkpoint, without starving under a write flood", async () => {
    const path = nextPath("preempt");
    const db = openDb(path);
    const clock = new FakeClock();
    const order: string[] = [];
    const store = await SqliteSyncStore.open(createNodeSqliteDriver(db), {
      checkpoint: {
        idleMs: 10_000,
        capPages: 10,
        walSyncPages: 0,
        timers: clock.timers,
        now: clock.now,
        onCheckpoint: (e) => {
          if ("mode" in e && e.reason === "cap") order.push("cap");
        },
      },
    });

    // Hold a write transaction open that crosses capPages on commit, then queue
    // a second "live tap" transaction right behind it while the cap fires.
    let releaseFirst: () => void = () => {};
    const firstGate = new Promise<void>((r) => {
      releaseFirst = r;
    });
    const writer = createLocalWriter({ ownerId: SAM });
    const first = store.transaction(async (tx) => {
      await firstGate;
      await writer.createWorkout(tx, "0193c8a1-0000-7000-8000-000000008001", {
        title: "Chunk",
        startedAt: "2026-12-15T09:00:00.000Z",
      });
      order.push("chunk");
    });

    // Stop idle timers so the cap enqueues directly on bgQueue on commit.
    store.stopCheckpoints();
    releaseFirst();
    await first;

    // Now flood 6 concurrent normal transactions while a cap is waiting:
    // the first two may preempt the cap, then the starvation bound MUST run
    // the cap before the remaining writes finish.
    let releaseBlocker: () => void = () => {};
    const blockerGate = new Promise<void>((r) => {
      releaseBlocker = r;
    });
    const blocker = store.transaction(async (tx) => {
      await blockerGate;
      await writer.createWorkout(tx, "0193c8a1-0000-7000-8000-000000008002", {
        title: "Blocker",
        startedAt: "2026-12-15T09:00:00.000Z",
      });
      order.push("blocker");
    });
    const flood = Array.from({ length: 6 }, (_, i) =>
      store.transaction(async (tx) => {
        await writer.createWorkout(
          tx,
          `0193c8a1-0000-7000-8000-${(0x8100 + i).toString(16).padStart(12, "0")}`,
          {
            title: `Tap ${i}`,
            startedAt: "2026-12-15T09:00:00.000Z",
          },
        );
        order.push(`tap-${i}`);
      }),
    );
    releaseBlocker();
    await blocker;
    await Promise.all(flood);
    await store.read(async () => undefined);

    const firstCapIdx = order.indexOf("cap");
    expect(firstCapIdx).toBeGreaterThanOrEqual(1);
    // Under a 6-write flood, at least one cap ran before the flood finished
    // (cannot starve) and the first waiting tap ran ahead of the queued cap.
    const capAfterBlocker = order.indexOf("cap", order.indexOf("blocker") + 1);
    expect(capAfterBlocker).toBeGreaterThan(order.indexOf("tap-0"));
    expect(capAfterBlocker).toBeLessThan(order.indexOf("tap-5"));
  });

  it("flushes the WAL under synchronous=NORMAL, restores pragmas, and never blocks on a locked writer", async () => {
    const path = nextPath("flush-wal");
    const db = openDb(path);
    const writer2 = openDb(path);
    const driver = createNodeSqliteDriver(db);
    const store = await SqliteSyncStore.open(driver, {
      checkpoint: { idleMs: 60_000, walSyncPages: 0 },
    });
    await seedWorkout(store, "0193c8a1-0000-7000-8000-000000009001");
    const versionBefore = db.prepare("PRAGMA user_version").get();

    // Under NORMAL (1), flushWal runs and restores both pragmas cleanly.
    expect(await flushWal(driver)).toBe(true);
    expect(db.prepare("PRAGMA synchronous").get()).toEqual({ synchronous: 1 });
    expect(db.prepare("PRAGMA busy_timeout").get()).toEqual({ timeout: 5000 });
    expect(db.prepare("PRAGMA user_version").get()).toEqual(versionBefore);

    // Under FULL (2) or OFF (0), flushWal is a no-op and preserves the setting.
    db.exec("PRAGMA synchronous = FULL");
    expect(await flushWal(driver)).toBe(false);
    expect(db.prepare("PRAGMA synchronous").get()).toEqual({ synchronous: 2 });
    db.exec("PRAGMA synchronous = NORMAL");

    // When another connection holds a write lock, flushWal returns false
    // immediately instead of stalling 5 s on busy_timeout.
    writer2.exec("BEGIN IMMEDIATE");
    const t0 = performance.now();
    expect(await flushWal(driver)).toBe(false);
    expect(performance.now() - t0).toBeLessThan(1_000);
    expect(db.prepare("PRAGMA synchronous").get()).toEqual({ synchronous: 1 });
    expect(db.prepare("PRAGMA busy_timeout").get()).toEqual({ timeout: 5000 });
    writer2.exec("ROLLBACK");

    // If PRAGMA user_version returns null/missing, flushWal aborts without
    // writing user_version = 0 and restores pragmas cleanly.
    const execCalls: string[] = [];
    const nullUvDriver = {
      ...driver,
      async exec(sql: string) {
        execCalls.push(sql);
        return driver.exec(sql);
      },
      async get<T extends Record<string, unknown>>(
        sql: string,
        params?: readonly (string | number | Uint8Array | null)[],
      ) {
        if (sql === "PRAGMA user_version") return null;
        return driver.get<T>(sql, params);
      },
    };
    expect(await flushWal(nullUvDriver)).toBe(false);
    expect(execCalls.some((s) => s.includes("user_version ="))).toBe(false);
    expect(db.prepare("PRAGMA user_version").get()).toEqual(versionBefore);
    expect(db.prepare("PRAGMA synchronous").get()).toEqual({ synchronous: 1 });
    expect(db.prepare("PRAGMA busy_timeout").get()).toEqual({ timeout: 5000 });

    store.stopCheckpoints();
  });

  it("schedules incremental WAL flushes at walSyncPages on timer yield and in tight microtask loops", async () => {
    const path = nextPath("scheduled-sync");
    const db = openDb(path);
    const clock = new FakeClock();
    const raw = createNodeSqliteDriver(db);
    let fullSyncCalls = 0;
    const driver = {
      ...raw,
      async exec(sql: string) {
        if (sql === "PRAGMA synchronous = FULL") fullSyncCalls++;
        return raw.exec(sql);
      },
    };
    const store = await SqliteSyncStore.open(driver, {
      checkpoint: {
        idleMs: 10_000,
        capPages: 500,
        walSyncPages: 25,
        timers: clock.timers,
        now: clock.now,
      },
    });

    // 1. Timer-driven flush: 3 workouts (~30 est pages) cross walSyncPages=25.
    await seedWorkout(store, "0193c8a1-0000-7000-8000-000000009101");
    await seedWorkout(store, "0193c8a1-0000-7000-8000-000000009102");
    await seedWorkout(store, "0193c8a1-0000-7000-8000-000000009103");
    expect(fullSyncCalls).toBe(0);
    await clock.advanceBy(10);
    await store.read(async () => undefined);
    expect(fullSyncCalls).toBe(1);
    expect(db.prepare("PRAGMA synchronous").get()).toEqual({ synchronous: 1 });
    expect(db.prepare("PRAGMA busy_timeout").get()).toEqual({ timeout: 5000 });

    // Counter reset: next 3 workouts trigger a second flush after timer yield.
    await seedWorkout(store, "0193c8a1-0000-7000-8000-000000009104");
    await seedWorkout(store, "0193c8a1-0000-7000-8000-000000009105");
    await seedWorkout(store, "0193c8a1-0000-7000-8000-000000009106");
    await clock.advanceBy(10);
    await store.read(async () => undefined);
    expect(fullSyncCalls).toBe(2);

    // 2. Tight microtask loop without ever advancing FakeClock: crossing a
    // second `walSyncPages` window still forces flushes so a tight writer
    // cannot starve incremental syncs.
    for (let i = 0; i < 12; i++) {
      await seedWorkout(
        store,
        `0193c8a1-0000-7000-8000-${(0x9200 + i).toString(16).padStart(12, "0")}`,
      );
    }
    await store.read(async () => undefined);
    expect(fullSyncCalls).toBeGreaterThanOrEqual(3);
    expect(db.prepare("PRAGMA synchronous").get()).toEqual({ synchronous: 1 });
    expect(db.prepare("PRAGMA busy_timeout").get()).toEqual({ timeout: 5000 });

    store.stopCheckpoints();
  });

  it("keeps journal_size_limit lifted across a busy TRUNCATE so the next live tap does not inline-truncate", async () => {
    const path = nextPath("busy-after-cap");
    const db = openDb(path);
    const reader = openDb(path);
    const clock = new FakeClock();
    const results: CheckpointResult[] = [];
    const store = await SqliteSyncStore.open(createNodeSqliteDriver(db), {
      checkpoint: {
        idleMs: 1_000,
        capPages: 25,
        walSyncPages: 0,
        journalSizeLimitBytes: 16 * 1024,
        timers: clock.timers,
        now: clock.now,
        onCheckpoint: (e) => {
          if ("mode" in e) results.push(e);
        },
      },
    });
    results.length = 0;

    // Cross capPages = 25 so cap PASSIVE completes and lifts journal_size_limit.
    await seedWorkout(store, "0193c8a1-0000-7000-8000-000000009301");
    await seedWorkout(store, "0193c8a1-0000-7000-8000-000000009302");
    await seedWorkout(store, "0193c8a1-0000-7000-8000-000000009303");
    await clock.advanceBy(10);
    await store.read(async () => undefined);
    expect(results.some((r) => r.reason === "cap" && !r.busy)).toBe(true);
    expect(db.prepare("PRAGMA journal_size_limit").get()).toEqual({
      journal_size_limit: -1,
    });
    const walAfterCap = walBytes(path);
    expect(walAfterCap).toBeGreaterThan(16 * 1024);

    // One write reuses the WAL from frame 1 without shrinking (limit is -1),
    // then an external reader pins a WAL read mark so TRUNCATE copies all
    // frames yet still returns busy: true.
    await seedWorkout(store, "0193c8a1-0000-7000-8000-000000009304");
    reader.exec("BEGIN");
    reader.prepare("SELECT count(*) FROM workouts").get();
    const bgBusy = await store.onBackground();
    expect(bgBusy.busy).toBe(true);
    // Limit must remain -1 so the next commit doesn't inline-truncate.
    expect(db.prepare("PRAGMA journal_size_limit").get()).toEqual({
      journal_size_limit: -1,
    });

    // Release reader and run a live user commit: WAL must NOT shrink inline.
    reader.exec("COMMIT");
    await seedWorkout(store, "0193c8a1-0000-7000-8000-000000009305");
    expect(walBytes(path)).toBeGreaterThanOrEqual(walAfterCap);

    // Next non-busy TRUNCATE empties the WAL and restores journal_size_limit.
    const bgDone = await store.onBackground();
    expect(bgDone.busy).toBe(false);
    expect(walBytes(path)).toBe(0);
    expect(db.prepare("PRAGMA journal_size_limit").get()).toEqual({
      journal_size_limit: 16 * 1024,
    });
    store.stopCheckpoints();
  });

  it("does not run stale queued cap/sync jobs after a busy onBackground() during shutdown", async () => {
    const path = nextPath("busy-shutdown");
    const db = openDb(path);
    const reader = openDb(path);
    const clock = new FakeClock();
    const events: (CheckpointResult | { error: unknown })[] = [];
    const store = await SqliteSyncStore.open(createNodeSqliteDriver(db), {
      checkpoint: {
        idleMs: 1_000,
        capPages: 10,
        walSyncPages: 10,
        timers: clock.timers,
        now: clock.now,
        onCheckpoint: (e) => events.push(e),
      },
    });
    await seedWorkout(store, "0193c8a1-0000-7000-8000-000000009401");
    await store.checkpointNow("TRUNCATE");
    events.length = 0;

    // External reader forces onBackground() to return busy: true.
    reader.exec("BEGIN");
    reader.prepare("SELECT count(*) FROM workouts").get();

    let release: () => void = () => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const writer = createLocalWriter({ ownerId: SAM });
    const inFlight = store.transaction(async (tx) => {
      await gate;
      await writer.createWorkout(tx, "0193c8a1-0000-7000-8000-000000009402", {
        title: "InFlightBusyShutdown",
        startedAt: "2026-12-15T09:00:00.000Z",
      });
    });
    store.stopCheckpoints();
    const bgPromise = store.onBackground();
    release();
    await inFlight;
    const bg = await bgPromise;
    expect(bg.busy).toBe(true);
    db.close();

    // Any queued cap/sync job from before onBackground() must short-circuit
    // without touching the closed connection.
    for (let i = 0; i < 16; i++) await Promise.resolve();
    reader.exec("COMMIT");
    expect(events.filter((e) => "error" in e)).toEqual([]);
  });

  it("retries a failed synchronous restore on the next transaction instead of sticking in FULL", async () => {
    const path = nextPath("retry-restore");
    const db = openDb(path);
    const clock = new FakeClock();
    const raw = createNodeSqliteDriver(db);
    let failNextNormalRestore = true;
    const errors: unknown[] = [];
    const driver = {
      ...raw,
      async exec(sql: string) {
        if (sql === "PRAGMA synchronous = NORMAL" && failNextNormalRestore) {
          failNextNormalRestore = false;
          throw new Error("simulated restore failure");
        }
        return raw.exec(sql);
      },
    };
    const store = await SqliteSyncStore.open(driver, {
      checkpoint: {
        idleMs: 10_000,
        capPages: 500,
        walSyncPages: 10,
        timers: clock.timers,
        now: clock.now,
        onCheckpoint: (e) => {
          if ("error" in e) errors.push(e.error);
        },
      },
    });

    await seedWorkout(store, "0193c8a1-0000-7000-8000-000000009601");
    await clock.advanceBy(10);
    expect(errors).toHaveLength(1);
    expect(db.prepare("PRAGMA synchronous").get()).toEqual({ synchronous: 2 });

    // Next transaction retries the failed restore before BEGIN IMMEDIATE.
    await seedWorkout(store, "0193c8a1-0000-7000-8000-000000009602");
    expect(db.prepare("PRAGMA synchronous").get()).toEqual({ synchronous: 1 });

    // Also verify read() retries a failed busy_timeout restore.
    let failNextTimeoutRestore = true;
    const raw2 = createNodeSqliteDriver(db);
    const timeoutErrors: unknown[] = [];
    const driver2 = {
      ...raw2,
      async exec(sql: string) {
        if (sql === "PRAGMA busy_timeout = 5000" && failNextTimeoutRestore) {
          failNextTimeoutRestore = false;
          throw new Error("simulated timeout restore failure");
        }
        return raw2.exec(sql);
      },
    };
    const store2 = await SqliteSyncStore.open(driver2, {
      checkpoint: {
        idleMs: 10_000,
        capPages: 500,
        walSyncPages: 10,
        timers: clock.timers,
        now: clock.now,
        onCheckpoint: (e) => {
          if ("error" in e) timeoutErrors.push(e.error);
        },
      },
    });
    await store2.onBackground();
    expect(timeoutErrors).toHaveLength(1);
    expect(db.prepare("PRAGMA busy_timeout").get()).toEqual({ timeout: 0 });
    await store2.read((q) => q.get("SELECT 1"));
    expect(db.prepare("PRAGMA busy_timeout").get()).toEqual({ timeout: 5000 });
    store.stopCheckpoints();
    store2.stopCheckpoints();
  });

  it("shrinks the WAL on idle even when no more writes follow a cap PASSIVE checkpoint", async () => {
    const path = nextPath("cap-then-idle");
    const db = openDb(path);
    const clock = new FakeClock();
    const results: CheckpointResult[] = [];
    const store = await SqliteSyncStore.open(createNodeSqliteDriver(db), {
      checkpoint: {
        idleMs: 1_000,
        capPages: 25,
        journalSizeLimitBytes: 64 * 1024,
        timers: clock.timers,
        now: clock.now,
        onCheckpoint: (e) => {
          if ("mode" in e) results.push(e);
        },
      },
    });
    results.length = 0;

    // Cross capPages = 25, then stop writing completely.
    await seedWorkout(store, "0193c8a1-0000-7000-8000-000000009501");
    await seedWorkout(store, "0193c8a1-0000-7000-8000-000000009502");
    await seedWorkout(store, "0193c8a1-0000-7000-8000-000000009503");
    await clock.advanceBy(10);
    await store.read(async () => undefined);

    expect(
      results.some(
        (r) => r.reason === "cap" && r.mode === "PASSIVE" && !r.busy,
      ),
    ).toBe(true);
    expect(walBytes(path)).toBeGreaterThan(0);

    // No more writes: after idleMs, idle must still run TRUNCATE to reclaim
    // the WAL file and restore journal_size_limit.
    await clock.advanceBy(1_000);
    expect(
      results.some(
        (r) => r.reason === "idle" && r.mode === "TRUNCATE" && !r.busy,
      ),
    ).toBe(true);
    expect(walBytes(path)).toBe(0);
    expect(db.prepare("PRAGMA journal_size_limit").get()).toEqual({
      journal_size_limit: 64 * 1024,
    });
    store.stopCheckpoints();
  });

  it("handles :memory: databases without looping", async () => {
    const db = openDb(":memory:");
    const clock = new FakeClock();
    const results: CheckpointResult[] = [];
    const store = await SqliteSyncStore.open(createNodeSqliteDriver(db), {
      checkpoint: {
        idleMs: 100,
        timers: clock.timers,
        now: clock.now,
        onCheckpoint: (e) => {
          if ("mode" in e) results.push(e);
        },
      },
    });
    await seedWorkout(store, "0193c8a1-0000-7000-8000-000000006001");
    await clock.advanceBy(5_000);
    expect(results).toHaveLength(1);
    expect(results[0]?.busy).toBe(false);
    expect(results[0]?.walFrames).toBe(-1);
    expect(clock.pendingCount).toBe(0);
    store.stopCheckpoints();
  });
});
