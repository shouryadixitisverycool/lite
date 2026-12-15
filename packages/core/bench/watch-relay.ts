// Watch tap timings on the in-memory store. Budget (ARCHITECTURE.md): set saved < 20 ms.
//
//   pnpm --filter @lite/core bench:watch
//
// "saved" is the time from the module handing the command to JS until the set, its outbox op
// and the watch_inbox row are committed. "state" runs until the new state item is written,
// which is what the watch waits for.
import { MemorySyncStore } from "../src/sync/memory-store.ts";
import {
  createHarness,
  type RelayHarness,
  seedWorkout,
} from "../src/watch/test-helpers.ts";

const { performance, console } = globalThis as unknown as {
  performance: { now(): number };
  console: { log(...args: unknown[]): void };
};

/** About three years of training: 3 workouts a week, 6 exercises of 4 sets. */
async function seedHistory(h: RelayHarness, workouts: number): Promise<void> {
  for (let w = 0; w < workouts; w++) {
    const day = new Date(
      Date.parse("2024-01-01T09:00:00.000Z") + w * 2.4 * 86_400_000,
    ).toISOString();
    const fx = await seedWorkout(h.store, h.writer, {
      group: 0x100 + w,
      startedAt: day,
      entries: Array.from({ length: 6 }, (_, i) => ({
        name: `Ex ${i}`,
        sets: 4,
      })),
    });
    await h.store.transaction(async (tx) => {
      for (const s of fx.setIds.flat()) {
        await h.actions.completeSet(tx, s, day);
      }
      await h.writer.patchWorkout(tx, fx.workoutId, { finishedAt: day });
      await tx.deleteOutboxByRowIds([
        ...fx.setIds.flat(),
        ...fx.entryIds,
        fx.workoutId,
      ]);
    });
  }
}

function pct(sorted: number[], p: number): number {
  const i = Math.min(
    sorted.length - 1,
    Math.ceil((p / 100) * sorted.length) - 1,
  );
  return sorted[Math.max(0, i)] as number;
}

async function run(historyWorkouts: number, taps: number) {
  const h = createHarness(new MemorySyncStore(), { coalesceMs: 0 });
  await seedHistory(h, historyWorkouts);
  const fx = await seedWorkout(h.store, h.writer, {
    entries: Array.from({ length: 8 }, (_, i) => ({
      name: `Lift ${i}`,
      sets: 5,
      weightG: 100_000,
    })),
  });
  await h.relay.start();

  let committedAt = 0;
  let publishedAt = 0;
  h.events.length = 0;
  const realPut = h.transport.putState.bind(h.transport);
  h.transport.putState = async (json) => {
    await realPut(json);
    publishedAt = performance.now();
  };
  const realOnEvent = h.events.push.bind(h.events);
  h.events.push = (...e) => {
    if (e[0]?.type === "command_handled") committedAt = performance.now();
    return realOnEvent(...e);
  };

  const sets = fx.setIds.flat();
  const saved: number[] = [];
  const state: number[] = [];
  for (let i = 0; i < taps + 20; i++) {
    const s = sets[i % sets.length] as string;
    const cmd =
      Math.floor(i / sets.length) % 2 === 0
        ? h.watch.done(fx.workoutId, s, "2026-12-15T09:30:00.000Z")
        : h.watch.undone(fx.workoutId, s);
    const item = h.transport.put(cmd);
    const t0 = performance.now();
    h.transport.deliver(item);
    await h.relay.idle();
    if (i >= 20) {
      saved.push(committedAt - t0);
      state.push(publishedAt - t0);
    }
  }
  if (h.errors.length > 0) throw h.errors[0]?.error;

  // MemorySyncStore deep-copies its whole state per transaction. Time an empty one so the
  // relay's own cost can be read off. SQLite has no such copy.
  const empty: number[] = [];
  for (let i = 0; i < 50; i++) {
    const t0 = performance.now();
    await h.store.transaction(async () => {});
    empty.push(performance.now() - t0);
  }
  empty.sort((a, b) => a - b);
  saved.sort((a, b) => a - b);
  state.sort((a, b) => a - b);
  const sets_ = h.store.listSets().length;
  const fmt = (xs: number[]) =>
    `p50 ${pct(xs, 50).toFixed(2)} ms, p95 ${pct(xs, 95).toFixed(2)} ms, max ${pct(xs, 100).toFixed(2)} ms`;
  console.log(
    `${historyWorkouts} finished workouts (${sets_} sets in store), ${taps} taps`,
  );
  console.log(`  empty tx:      ${fmt(empty)}  (memory store copy cost)`);
  console.log(`  set saved:     ${fmt(saved)}`);
  console.log(`  state written: ${fmt(state)}`);
}

await run(0, 400);
await run(470, 100);
