import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createNodeSqliteDriver, SqliteSyncStore } from "../index.ts";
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

const dir = mkdtempSync(join(tmpdir(), "lite-core-watch-bench-"));
const open: { db: DatabaseSync; store: SqliteSyncStore }[] = [];
afterAll(() => {
  for (const { db, store } of open) {
    store.stopCheckpoints();
    if (db.isOpen) db.close();
  }
  rmSync(dir, { recursive: true, force: true });
});

async function openStore(): Promise<RelayTestStore> {
  const db = new DatabaseSync(join(dir, "relay-bench.db"));
  const store = await SqliteSyncStore.open(createNodeSqliteDriver(db));
  open.push({ db, store });
  return inspectSqliteStore(store, db);
}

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
    h.transport.putState = realPut;
    h.events.push = realPush;
  });

  it(`a tap on an empty set fills it from history in < ${BUDGET_SET_SAVED_MS} ms (p95)`, async () => {
    // A newer workout whose sets are all empty, so every tap and every state build goes through
    // the previous-performance lookup. Its 6 exercises match the history's, so the reference
    // lookup (test-helpers.ts) finds them all in the newest past workout.
    const empty = await seedWorkout(h.store, h.writer, {
      group: 2,
      startedAt: "2026-12-15T10:00:00.000Z",
      entries: Array.from({ length: 6 }, (_, i) => ({
        name: `Ex ${i}`,
        sets: 4,
        weightG: null,
        reps: null,
      })),
    });
    await h.relay.publishNow();
    await h.relay.idle();
    expect(h.transport.lastState.workoutId).toBe(empty.workoutId);
    expect(h.transport.lastState.upcoming[0]?.weightFromPrevious).toBe(true);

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
    const sets = empty.setIds.flat();
    const saved: number[] = [];
    const state: number[] = [];
    const callsBefore = h.lookupPreviousPerformance.calls;
    for (let i = 0; i < SAMPLES + 20; i++) {
      const s = sets[i % sets.length] as string;
      // Empty the set again outside the measurement, so every tap fills.
      await h.store.transaction((tx) =>
        h.writer.patchSet(tx, s, {
          completedAt: null,
          prKinds: [],
          weightG: null,
          reps: null,
        }),
      );
      h.relay.notifyChanged();
      await h.scheduler.advanceBy(60_000);
      await h.relay.idle();
      const item = h.transport.put(
        h.watch.done(empty.workoutId, s, "2026-12-15T10:30:00.000Z"),
      );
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
    expect(h.store.listSets(empty.workoutId).at(0)?.weightG).not.toBeNull();
    // Per tap: one lookup in completeSet, one for the state after it, one for the state after
    // the reset. Never one per upcoming set.
    expect(h.lookupPreviousPerformance.calls - callsBefore).toBeLessThanOrEqual(
      3 * (SAMPLES + 20),
    );
    // The reference lookup alone, for 10 queries: the part the math module replaces.
    const lookupMs: number[] = [];
    const exerciseIds = empty.exerciseIds;
    for (let i = 0; i < SAMPLES; i++) {
      const t0 = performance.now();
      await h.store.transaction((tx) =>
        h.lookupPreviousPerformance(
          tx,
          empty.workoutId,
          Array.from({ length: 10 }, (_, q) => ({
            setId: sets[q] as string,
            exerciseId: exerciseIds[Math.floor(q / 4)] as string,
            setNumber: (q % 4) + 1,
          })),
        ),
      );
      lookupMs.push(performance.now() - t0);
    }
    lookupMs.sort((a, b) => a - b);
    timings.referenceLookupP50Ms = Number(p(lookupMs, 0.5).toFixed(2));
    saved.sort((a, b) => a - b);
    state.sort((a, b) => a - b);
    timings.emptySavedP50Ms = Number(p(saved, 0.5).toFixed(2));
    timings.emptySavedP95Ms = Number(p(saved, 0.95).toFixed(2));
    timings.emptyStateP50Ms = Number(p(state, 0.5).toFixed(2));
    timings.emptyStateP95Ms = Number(p(state, 0.95).toFixed(2));
    expect(p(saved, 0.95)).toBeLessThan(BUDGET_SET_SAVED_MS);
    h.transport.putState = realPut;
    h.events.push = realPush;
  });
});
