import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createNodeSqliteDriver, SqliteSyncStore } from "../index.ts";
import { defineRelaySuite } from "../watch/relay.suite.ts";
import {
  createHarness,
  type RelayHarness,
  type RelayTestStore,
  seedWorkout,
  type WorkoutFixture,
} from "../watch/test-helpers.ts";
import { inspectSqliteStore } from "./testing.ts";

/** ARCHITECTURE.md: set saved to SQLite < 20 ms. */
const BUDGET_SET_SAVED_MS = 20;

const dir = mkdtempSync(join(tmpdir(), "lite-core-watch-"));
const open: DatabaseSync[] = [];
afterAll(() => {
  for (const db of open) if (db.isOpen) db.close();
  rmSync(dir, { recursive: true, force: true });
});
let fileCounter = 0;

async function openStore(): Promise<RelayTestStore> {
  const db = new DatabaseSync(join(dir, `relay-${++fileCounter}.db`));
  open.push(db);
  const store = await SqliteSyncStore.open(createNodeSqliteDriver(db));
  return inspectSqliteStore(store, db);
}

describe("WatchRelay on SqliteSyncStore", () => {
  defineRelaySuite(openStore);
});

function p(sorted: number[], q: number): number {
  return sorted[Math.max(0, Math.ceil(sorted.length * q) - 1)] ?? Number.NaN;
}

describe("watch tap timings on SQLite with three years of history", () => {
  const SAMPLES = 200;
  let h: RelayHarness;
  let fx: WorkoutFixture;
  const timings: Record<string, number> = {};

  beforeAll(async () => {
    h = createHarness(await openStore(), { coalesceMs: 0 });
    // 3 workouts a week for 3 years, 6 exercises of 4 sets: about 11,000 sets.
    for (let w = 0; w < 470; w++) {
      const day = new Date(
        Date.parse("2024-01-01T09:00:00.000Z") + w * 2.4 * 86_400_000,
      ).toISOString();
      const past = await seedWorkout(h.store, h.writer, {
        group: 0x100 + w,
        startedAt: day,
        entries: Array.from({ length: 6 }, (_, i) => ({
          name: `Ex ${i}`,
          sets: 4,
        })),
      });
      await h.store.transaction(async (tx) => {
        for (const s of past.setIds.flat()) {
          await h.actions.completeSet(tx, s, day);
        }
        await h.writer.patchWorkout(tx, past.workoutId, { finishedAt: day });
        await tx.deleteOutboxByRowIds([
          ...past.setIds.flat(),
          ...past.entryIds,
          past.workoutId,
        ]);
      });
    }
    fx = await seedWorkout(h.store, h.writer, {
      entries: Array.from({ length: 8 }, (_, i) => ({
        name: `Lift ${i}`,
        sets: 5,
        weightG: 100_000,
      })),
    });
    await h.relay.start();
  }, 120_000);

  afterAll(() => {
    console.log(
      `SQLite watch tap over ${SAMPLES} taps, ${h.store.listSets().length} sets: ${JSON.stringify(timings)}`,
    );
  });

  it(`a watch tap is saved with its outbox op in < ${BUDGET_SET_SAVED_MS} ms (p95) and the state follows`, async () => {
    let committedAt = 0;
    let publishedAt = 0;
    const realPut = h.transport.putState.bind(h.transport);
    h.transport.putState = async (json) => {
      await realPut(json);
      publishedAt = performance.now();
    };
    const realPush = h.events.push.bind(h.events);
    h.events.push = (...e) => {
      if (e[0]?.type === "command_handled") committedAt = performance.now();
      return realPush(...e);
    };
    const sets = fx.setIds.flat();
    const saved: number[] = [];
    const state: number[] = [];
    for (let i = 0; i < SAMPLES + 20; i++) {
      const s = sets[i % sets.length] as string;
      const cmd =
        Math.floor(i / sets.length) % 2 === 0
          ? h.watch.done(fx.workoutId, s, "2026-12-15T09:30:00.000Z")
          : h.watch.undone(fx.workoutId, s);
      // Taps are about a minute apart in real use. Moving the fake clock keeps the
      // relay's pacing (100 results per second) out of the measurement.
      await h.scheduler.advanceBy(60_000);
      const item = h.transport.put(cmd);
      committedAt = 0;
      publishedAt = 0;
      const t0 = performance.now();
      h.transport.deliver(item);
      await h.relay.idle();
      expect(committedAt).toBeGreaterThan(t0);
      expect(publishedAt).toBeGreaterThanOrEqual(committedAt);
      if (i >= 20) {
        saved.push(committedAt - t0);
        state.push(publishedAt - t0);
      }
    }
    expect(h.errors).toEqual([]);
    saved.sort((a, b) => a - b);
    state.sort((a, b) => a - b);
    timings.savedP50Ms = Number(p(saved, 0.5).toFixed(2));
    timings.savedP95Ms = Number(p(saved, 0.95).toFixed(2));
    timings.stateP50Ms = Number(p(state, 0.5).toFixed(2));
    timings.stateP95Ms = Number(p(state, 0.95).toFixed(2));
    expect(p(saved, 0.95)).toBeLessThan(BUDGET_SET_SAVED_MS);
  });
});
