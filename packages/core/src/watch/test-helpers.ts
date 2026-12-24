// Shared fakes for the watch relay tests and benchmark. Not exported from the package.
import { createUuidv7Generator } from "../protocol/ids.ts";
import type {
  ExerciseKind,
  PrKind,
  Uuid,
  WatchCommandPayload,
  WatchStatePayload,
} from "../protocol/types.ts";
import type { SyncScheduler } from "../sync/engine.ts";
import { MemorySyncStore } from "../sync/memory-store.ts";
import {
  createLocalWriter,
  type LocalWriter,
  type OutboxEntry,
  type StoredWorkout,
  type StoredWorkoutSet,
  type SyncStore,
  type WatchInboxEntry,
} from "../sync/store.ts";
import { compareByPosition } from "../workout/order.ts";
import type {
  LookupPreviousPerformance,
  PreviousPerformance,
} from "../workout/previous-performance.ts";
import { createSetActions, type SetActions } from "../workout/set-actions.ts";
import type { WatchCommandItem } from "./commands.ts";
import {
  WatchRelay,
  type WatchRelayEvent,
  type WatchRelayOptions,
  type WatchTransport,
  type WatchTransportListener,
} from "./relay.ts";

/** A store plus the synchronous read helpers MemorySyncStore and the SQLite inspector share. */
export interface RelayTestStore extends SyncStore {
  getOutbox(): OutboxEntry[];
  getWorkout(id: Uuid): StoredWorkout | null;
  listSets(workoutId?: Uuid): StoredWorkoutSet[];
  getWatchInbox(): WatchInboxEntry[];
}

export const SAM: Uuid = "0193c8a1-0000-7000-8000-000000000001";
export const RIA: Uuid = "0193c8a1-0000-7000-8000-000000000002";

export class FakeScheduler implements SyncScheduler {
  nowMs = Date.parse("2026-12-15T09:00:00.000Z");
  private nextId = 1;
  timers = new Map<number, { dueAt: number; cb: () => void }>();

  setTimeout(callback: () => void, delayMs: number): number {
    const id = this.nextId++;
    this.timers.set(id, {
      dueAt: this.nowMs + Math.max(0, delayMs),
      cb: callback,
    });
    return id;
  }

  clearTimeout(handle: unknown): void {
    if (typeof handle === "number") this.timers.delete(handle);
  }

  async advanceBy(ms: number): Promise<void> {
    const target = this.nowMs + ms;
    for (;;) {
      let next: [number, { dueAt: number; cb: () => void }] | null = null;
      for (const entry of this.timers.entries()) {
        if (
          entry[1].dueAt <= target &&
          (!next || entry[1].dueAt < next[1].dueAt)
        ) {
          next = entry;
        }
      }
      if (!next) {
        this.nowMs = target;
        return;
      }
      this.timers.delete(next[0]);
      this.nowMs = next[1].dueAt;
      next[1].cb();
      await flushMicrotasks();
    }
  }
}

export async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 50; i++) await Promise.resolve();
}

export type TransportLogEntry =
  { op: "put"; state: WatchStatePayload } | { op: "delete"; path: string };

/**
 * Stands in for the phone's Data Layer. `items` is what `getDataItems("/lite/v1/cmd/")` would
 * return. Commands reach `items` via `watchWrite`; whether the listener hears about them is up to
 * the test, as with a real Bluetooth link.
 */
export class FakeWatchTransport implements WatchTransport {
  items = new Map<string, string>();
  log: TransportLogEntry[] = [];
  connected = true;
  failPuts = 0;
  failDeletes = 0;
  listener: WatchTransportListener | null = null;

  get states(): WatchStatePayload[] {
    return this.log.flatMap((e) => (e.op === "put" ? [e.state] : []));
  }

  get lastState(): WatchStatePayload {
    const s = this.states.at(-1);
    if (!s) throw new Error("no state published yet");
    return s;
  }

  async putState(json: string): Promise<void> {
    if (this.failPuts > 0) {
      this.failPuts--;
      throw new Error("putDataItem failed");
    }
    this.log.push({ op: "put", state: JSON.parse(json) as WatchStatePayload });
  }

  async listCommands(): Promise<WatchCommandItem[]> {
    return [...this.items].map(([path, data]) => ({ path, data }));
  }

  async deleteCommand(path: string): Promise<void> {
    if (this.failDeletes > 0) {
      this.failDeletes--;
      throw new Error("deleteDataItems failed");
    }
    this.items.delete(path);
    this.log.push({ op: "delete", path });
  }

  async isWatchConnected(): Promise<boolean> {
    return this.connected;
  }

  subscribe(listener: WatchTransportListener): () => void {
    this.listener = listener;
    return () => {
      if (this.listener === listener) this.listener = null;
    };
  }

  /** The watch writes a command item. It reaches the phone's Data Layer but no event fires. */
  put(
    command: WatchCommandPayload | Record<string, unknown>,
    path?: string,
  ): WatchCommandItem {
    const item = {
      path: path ?? `/lite/v1/cmd/${String(command.msgId)}`,
      data: JSON.stringify(command),
    };
    this.items.set(item.path, item.data);
    return item;
  }

  /** The listener service forwards items to JS. */
  deliver(...items: WatchCommandItem[]): void {
    this.listener?.onCommands(items);
  }

  setConnected(connected: boolean): void {
    this.connected = connected;
    this.listener?.onConnectionChange(connected);
  }
}

/** The watch side: monotonic UUIDv7 msgIds and command builders. */
export class FakeWatch {
  private readonly nextId: () => Uuid;
  constructor(clock: () => number) {
    this.nextId = createUuidv7Generator({ now: clock });
  }
  done(
    workoutId: Uuid,
    setId: Uuid,
    completedAt: string,
    side?: "left" | "right",
  ): WatchCommandPayload {
    return {
      v: 1,
      msgId: this.nextId(),
      t: "setDone",
      workoutId,
      setId,
      ...(side ? { side } : {}),
      completedAt,
    };
  }
  undone(
    workoutId: Uuid,
    setId: Uuid,
    side?: "left" | "right",
  ): WatchCommandPayload {
    return {
      v: 1,
      msgId: this.nextId(),
      t: "setUndone",
      workoutId,
      setId,
      ...(side ? { side } : {}),
    };
  }
}

/** Deterministic IDs: `id(7, 3)` gives `0193c8a1-0007-7000-8000-000000000003`. */
export function id(group: number, n: number): Uuid {
  return `0193c8a1-${group.toString(16).padStart(4, "0")}-7000-8000-${n
    .toString(16)
    .padStart(12, "0")}`;
}

export interface WorkoutFixture {
  workoutId: Uuid;
  entryIds: Uuid[];
  /** setIds[entry][set] */
  setIds: Uuid[][];
  exerciseIds: Uuid[];
}

/** Heavy sets (>= 100 kg) count as weight PRs. Stands in for the math module. */
export const fakeDetectPrKinds = async (
  _tx: unknown,
  set: { weightG: number | null },
): Promise<PrKind[]> => ((set.weightG ?? 0) >= 100_000 ? ["weight"] : []);

/**
 * Follows the `LookupPreviousPerformance` contract with plain store reads. Stands in for the
 * math module. `calls` counts invocations so tests can check batching.
 */
export function createStoreLookupPreviousPerformance(): LookupPreviousPerformance & {
  calls: number;
  lastBatchSize: number;
} {
  const lookup = async (
    ...[tx, workoutId, queries]: Parameters<LookupPreviousPerformance>
  ): Promise<Map<Uuid, PreviousPerformance>> => {
    lookup.calls++;
    lookup.lastBatchSize = queries.length;
    const result = new Map<Uuid, PreviousPerformance>();
    const current = await tx.getWorkout(workoutId);
    if (!current) return result;
    // Start time as a time, then id. An unparsable startedAt sorts first. Parsed once each.
    const key = (w: StoredWorkout) => {
      const t = Date.parse(w.startedAt);
      return { w, ms: Number.isFinite(t) ? t : Number.NEGATIVE_INFINITY };
    };
    type Keyed = ReturnType<typeof key>;
    const order = (a: Keyed, b: Keyed) =>
      a.ms - b.ms || (a.w.id < b.w.id ? -1 : a.w.id > b.w.id ? 1 : 0);
    const now = key(current);
    const history = (await tx.listWorkouts(current.ownerId))
      .filter((w) => w.finishedAt !== null)
      .map(key)
      .filter((k) => order(k, now) < 0)
      .sort((a, b) => order(b, a))
      .map((k) => k.w);
    const wanted = new Set(queries.map((q) => q.exerciseId));
    // exerciseId -> that exercise's sets in its most recent workout, in position order.
    const found = new Map<Uuid, StoredWorkoutSet[]>();
    for (const w of history) {
      if (found.size === wanted.size) break;
      const entries = (await tx.listEntriesByWorkout(w.id))
        .filter((e) => wanted.has(e.exerciseId) && !found.has(e.exerciseId))
        .sort(compareByPosition);
      for (const e of entries) {
        if (found.has(e.exerciseId)) continue;
        found.set(
          e.exerciseId,
          (await tx.listSetsByEntry(e.id)).sort(compareByPosition),
        );
      }
    }
    for (const q of queries) {
      const prev = found.get(q.exerciseId)?.[q.setNumber - 1];
      if (prev) result.set(q.setId, prev);
    }
    return result;
  };
  lookup.calls = 0;
  lookup.lastBatchSize = 0;
  return lookup;
}

export async function seedWorkout(
  store: RelayTestStore,
  writer: LocalWriter,
  opts: {
    group?: number;
    title?: string;
    startedAt?: string;
    entries: Array<{
      name: string;
      sets: number;
      restSeconds?: number | null;
      /** Null leaves the field empty. Defaults to 60 kg. */
      weightG?: number | null;
      /** Null leaves the field empty. Defaults to 8. */
      reps?: number | null;
      /** The custom exercise's kind. Defaults to weightReps. */
      kind?: ExerciseKind | undefined;
    }>;
  },
): Promise<WorkoutFixture> {
  const g = opts.group ?? 1;
  const workoutId = id(g, 0);
  const entryIds: Uuid[] = [];
  const setIds: Uuid[][] = [];
  const exerciseIds: Uuid[] = [];
  await store.transaction(async (tx) => {
    await writer.createWorkout(tx, workoutId, {
      title: opts.title ?? "Push",
      startedAt: opts.startedAt ?? "2026-12-15T09:00:00.000Z",
    });
    let n = 1;
    for (const [ei, entry] of opts.entries.entries()) {
      const exerciseId = id(0xe0, ei + 1);
      const existing = await tx.getCustomExercise(exerciseId);
      if (!existing) {
        await writer.createCustomExercise(tx, exerciseId, {
          name: entry.name,
          kind: entry.kind ?? "weightReps",
        });
      }
      const entryId = id(g, 0x1000 + ei);
      await writer.createEntry(tx, entryId, {
        workoutId,
        exerciseId,
        position: ei,
        restSeconds: entry.restSeconds === undefined ? 120 : entry.restSeconds,
      });
      const ids: Uuid[] = [];
      for (let si = 0; si < entry.sets; si++) {
        const setId = id(g, n++);
        await writer.createSet(tx, setId, {
          workoutId,
          entryId,
          position: si,
          weightG: entry.weightG === undefined ? 60_000 : entry.weightG,
          reps: entry.reps === undefined ? 8 : entry.reps,
        });
        ids.push(setId);
      }
      entryIds.push(entryId);
      setIds.push(ids);
      exerciseIds.push(exerciseId);
    }
  });
  return { workoutId, entryIds, setIds, exerciseIds };
}

export interface RelayHarness {
  store: RelayTestStore;
  writer: LocalWriter;
  actions: SetActions;
  lookupPreviousPerformance: ReturnType<
    typeof createStoreLookupPreviousPerformance
  >;
  transport: FakeWatchTransport;
  scheduler: FakeScheduler;
  watch: FakeWatch;
  events: WatchRelayEvent[];
  errors: Array<{ error: unknown; where: string }>;
  relay: WatchRelay;
  /** A fresh relay on the same store and Data Layer, as after an app restart. */
  restart(): WatchRelay;
}

export function createHarness(
  store: RelayTestStore = new MemorySyncStore(),
  overrides: Partial<WatchRelayOptions> = {},
): RelayHarness {
  const scheduler = new FakeScheduler();
  const clock = () => scheduler.nowMs;
  const writer = createLocalWriter({ ownerId: SAM, now: clock });
  const lookupPreviousPerformance = createStoreLookupPreviousPerformance();
  const actions = createSetActions({
    writer,
    detectPrKinds: fakeDetectPrKinds,
    lookupPreviousPerformance,
  });
  const transport = new FakeWatchTransport();
  const events: WatchRelayEvent[] = [];
  const errors: Array<{ error: unknown; where: string }> = [];
  const make = () =>
    new WatchRelay({
      store,
      transport,
      selfUserId: SAM,
      actions,
      scheduler,
      now: clock,
      onEvent: (e) => events.push(e),
      onError: (error, where) => errors.push({ error, where }),
      ...overrides,
    });
  const harness: RelayHarness = {
    store,
    writer,
    actions,
    lookupPreviousPerformance,
    transport,
    scheduler,
    watch: new FakeWatch(clock),
    events,
    errors,
    relay: make(),
    restart() {
      harness.relay.stop();
      harness.relay = make();
      return harness.relay;
    },
  };
  return harness;
}

export function must<T>(value: T | null | undefined, what = "value"): T {
  if (value === null || value === undefined) throw new Error(`missing ${what}`);
  return value;
}

/** Element `i` of `xs` (negative counts from the end), or a test failure. */
export function nth<T>(xs: readonly T[], i: number): T {
  return must(xs.at(i), `element ${i}`);
}

/** Set `n` of entry `e` in a fixture. */
export function S(fx: WorkoutFixture, e: number, n: number): Uuid {
  return nth(nth(fx.setIds, e), n);
}

/** Runs queued relay work and any follow-up passes or retries until no timer is left. */
export async function settle(h: RelayHarness): Promise<void> {
  for (let i = 0; i < 100; i++) {
    await h.relay.idle();
    if (h.scheduler.timers.size === 0) return;
    await h.scheduler.advanceBy(30_000);
  }
  throw new Error("relay never settled");
}
