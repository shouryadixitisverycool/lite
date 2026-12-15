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
      for (let i = 0; i < 6; i++) await Promise.resolve();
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

  it("triggers a TRUNCATE cap checkpoint when never idle and keeps WAL bounded", async () => {
    const path = nextPath("cap");
    const db = openDb(path);
    const clock = new FakeClock();
    const results: CheckpointResult[] = [];
    const store = await SqliteSyncStore.open(createNodeSqliteDriver(db), {
      checkpoint: {
        idleMs: 10_000,
        capPages: 250,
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

    // Write 100 transactions without ever waiting for idleMs.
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
      clock.nowMs += 10;
    }

    // Wait for any queued cap checkpoint to finish.
    await store.read(async () => undefined);
    const capRuns = results.filter((r) => r.reason === "cap");
    expect(capRuns.length).toBeGreaterThanOrEqual(3);
    for (const run of capRuns) {
      expect(run.mode).toBe("TRUNCATE");
      expect(run.busy).toBe(false);
    }
    // WAL was truncated repeatedly, so it stayed small.
    expect(walBytes(path)).toBeLessThan(256 * 1024);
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

    // One more commit must NOT immediately trigger another cap TRUNCATE.
    await seedWorkout(store, "0193c8a1-0000-7000-8000-000000003005");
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

    // Further writes arm no idle timer, but the safety cap still triggers.
    await seedWorkout(store, "0193c8a1-0000-7000-8000-000000005003");
    await seedWorkout(store, "0193c8a1-0000-7000-8000-000000005004");
    await store.read(async () => undefined);
    expect(clock.pendingCount).toBe(0);
    expect(results.some((r) => r.reason === "cap" && !r.busy)).toBe(true);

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
