import { DatabaseSync } from "node:sqlite";
import { expect, it, vi } from "vitest";
import {
  createLocalWriter,
  createNodeSqliteDriver,
  EVEN_SET,
  type LocalWriter,
  type PullWorkout,
  repairFinishTimes,
  SqliteSyncStore,
  type StoredWorkoutSet,
  SyncEngine,
  type SyncEngineEvent,
  type SyncTransport,
  type Uuid,
} from "../index.ts";
import { inspectSqliteStore } from "../sqlite/testing.ts";
import { BENCH, RIA, SAM } from "../sqlite/training-testing.ts";
import { SimulatedSyncServer } from "../sync/engine.suite.ts";

const START = "2026-12-10T09:00:00.000Z";
const LAST_SET = "2026-12-10T09:45:00.000Z";
/** Two days after the last set. */
const TAPPED = "2026-12-12T09:45:00.000Z";

let seq = 0;
const nextId = (): Uuid =>
  `0193c8a1-7000-7000-8000-${String(++seq).padStart(12, "0")}`;

/** A workout left running for two days, unless `changes` says otherwise. */
function workout(
  changes: Partial<PullWorkout> = {},
  setTimes: (string | null)[] = ["2026-12-10T09:30:00.000Z", LAST_SET],
): PullWorkout {
  return {
    id: nextId(),
    ownerId: SAM,
    updatedAt: TAPPED,
    title: "Upper",
    notes: "Bench by the window",
    startedAt: START,
    finishedAt: TAPPED,
    routineId: null,
    source: "app",
    private: true,
    reactions: [],
    comments: [],
    entries: [
      {
        id: nextId(),
        exerciseId: BENCH,
        position: 0,
        supersetGroup: null,
        restSeconds: 90,
        notes: "Slow",
        sides: null,
        sets: setTimes.map((completedAt, position) => ({
          id: nextId(),
          position,
          type: "normal",
          weightG: 80_000,
          reps: 5,
          durationS: null,
          distanceM: null,
          rpe: 8,
          completedAt,
          prKinds: ["weight"],
          ...EVEN_SET,
        })),
      },
    ],
    ...changes,
  };
}

function serverWith(...workouts: PullWorkout[]): SimulatedSyncServer {
  const server = new SimulatedSyncServer();
  for (const w of workouts) addTo(server, w);
  return server;
}

const addTo = (server: SimulatedSyncServer, w: PullWorkout) =>
  server.workouts.set(w.id, {
    rev: server.nextRev(w.ownerId),
    deleted: false,
    workout: structuredClone(w),
  });

const finishOn = (server: SimulatedSyncServer, { id }: PullWorkout) =>
  server.workouts.get(id)?.workout.finishedAt;

/** A newly signed-in phone. Without `repairs` it syncs like one from before the repair. */
async function phone(
  server: SimulatedSyncServer,
  options: {
    repairs?: boolean;
    wrapWriter?: (writer: LocalWriter) => LocalWriter;
    transport?: SyncTransport;
  } = {},
) {
  const db = new DatabaseSync(":memory:");
  const store = await SqliteSyncStore.open(createNodeSqliteDriver(db));
  const plain = createLocalWriter({ ownerId: SAM, generateId: nextId });
  const writer = options.wrapWriter?.(plain) ?? plain;
  const events: SyncEngineEvent["type"][] = [];
  const repair = () =>
    store.transaction((tx) => repairFinishTimes(tx, writer, SAM));
  const engine = new SyncEngine({
    store,
    transport: options.transport ?? server.transportFor(SAM),
    selfUserId: SAM,
    generateId: nextId,
    recomputePrs: async () => {},
    ...(options.repairs !== false && {
      repairRows: (tx) => repairFinishTimes(tx, writer, SAM),
    }),
    onEvent: (e) => events.push(e.type),
  });
  const rows = inspectSqliteStore(store, db);
  return {
    store,
    writer,
    rows,
    events,
    engine,
    repair,
    sync: async () => (await engine.runCycle()).status,
    finish: ({ id }: PullWorkout) => rows.getWorkout(id)?.finishedAt,
  };
}

it("changes only the finish time, and sends only that", async () => {
  const left = workout();
  const server = serverWith(left);
  const p = await phone(server, { repairs: false });
  await p.sync();
  const read = () => ({
    workout: p.rows.getWorkout(left.id),
    entries: p.rows.listEntries(left.id),
    sets: p.rows.listSets(left.id),
  });
  const before = read();
  expect(await p.repair()).toBe(true);
  expect(read()).toEqual({
    ...before,
    workout: { ...before.workout, finishedAt: LAST_SET },
  });
  expect(p.rows.getOutbox()).toMatchObject([
    { entity: "workout", rowId: left.id, kind: "upsert" },
  ]);
  expect(p.rows.getOutbox()[0]?.fields).toEqual({ finishedAt: LAST_SET });
});

it("leaves every workout it shouldn't touch", async () => {
  const good = "2026-12-10T09:30:00.000Z";
  const kept = [
    workout({ source: "hevy" }),
    workout({ ownerId: RIA }),
    workout({ finishedAt: null }),
    // Three hours after the last set, to the millisecond.
    workout({ finishedAt: "2026-12-10T12:45:00.000Z" }),
    // Nothing logged.
    workout({ entries: [] }),
    workout({}, [null]),
    // Times that can't be right.
    workout({}, [good, "yesterday"]),
    workout({}, [good, "2026-12-10T08:59:59.999Z"]),
    workout({}, [good, "2026-12-12T09:45:00.001Z"]),
    workout({}, [START]),
  ];
  const left = workout();
  const p = await phone(serverWith(), { repairs: false });
  // Straight into the store, since a server would refuse some of these.
  await p.store.transaction(async (tx) => {
    await tx.setMetadata({ firstSyncDone: true });
    for (const { entries, reactions: _r, comments: _c, ...w } of [
      ...kept,
      left,
    ]) {
      const owner = { ownerId: w.ownerId, workoutId: w.id, syncError: false };
      await tx.upsertWorkout({ ...w, syncError: false });
      for (const { sets, ...entry } of entries) {
        await tx.upsertEntry({ ...entry, ...owner, sides: null });
        for (const set of sets)
          await tx.upsertSet({
            ...EVEN_SET,
            ...set,
            ...owner,
            entryId: entry.id,
          } as StoredWorkoutSet);
      }
    }
  });
  expect(await p.repair()).toBe(true);
  expect(kept.map(p.finish)).toEqual(kept.map((w) => w.finishedAt));
  expect(p.finish(left)).toBe(LAST_SET);
  expect(p.rows.getOutbox().map((op) => op.rowId)).toEqual([left.id]);
});

it("gives two phones that both repair the same result", async () => {
  const left = workout();
  const server = serverWith(left);
  const phones = [
    await phone(server, { repairs: false }),
    await phone(server, { repairs: false }),
  ];
  for (const p of phones) await p.sync();
  for (const p of phones) expect(await p.repair()).toBe(true);
  // The second one syncs later.
  for (const p of [...phones, ...phones]) expect(await p.sync()).toBe("ok");
  expect(finishOn(server, left)).toBe(LAST_SET);
  for (const p of phones) {
    expect(p.finish(left)).toBe(LAST_SET);
    expect(p.rows.getOutbox()).toEqual([]);
    expect(p.rows.getSyncErrors()).toEqual([]);
  }
  // A phone that signs in later has nothing left to change.
  const later = await phone(server);
  await later.sync();
  expect(later.finish(left)).toBe(LAST_SET);
  expect(later.events).not.toContain("rows_repaired");
});

it("keeps what another phone changed or deleted meanwhile", async () => {
  const edited = workout();
  const deleted = workout();
  const server = serverWith(edited, deleted);
  const offline = await phone(server, { repairs: false });
  const other = await phone(server, { repairs: false });
  await offline.sync();
  await other.sync();
  const edit = { title: "Push day", notes: "Felt good", private: false };
  await other.store.transaction(async (tx) => {
    await other.writer.patchWorkout(tx, edited.id, edit);
    await other.writer.deleteRow(tx, "workout", deleted.id);
  });
  await other.sync();
  await offline.repair();
  expect(await offline.sync()).toBe("ok");
  await other.sync();
  for (const p of [offline, other]) {
    expect(p.rows.getWorkout(edited.id)).toMatchObject({
      ...edit,
      finishedAt: LAST_SET,
    });
    expect(p.rows.getWorkout(deleted.id)).toBeNull();
    expect(p.rows.getOutbox()).toEqual([]);
  }
  expect(server.workouts.get(deleted.id)?.deleted).toBe(true);
});

it("waits for the last page of a new sign-in", async () => {
  const [first, second] = [workout(), workout()];
  const server = serverWith(first, second);
  const real = server.transportFor(SAM);
  let online = false;
  const pages: PullWorkout[] = [first, second];
  const transport: SyncTransport = {
    ...real,
    pull: async (request, version) => {
      if (request.cursor !== null && !online)
        return { ok: false, kind: "network", message: "offline" };
      const result = await real.pull(request, version);
      if (!result.ok) return result;
      const page = request.cursor === null ? 0 : 1;
      return {
        ...result,
        data: {
          ...result.data,
          workouts: pages.slice(page, page + 1),
          hasMore: page === 0,
        },
      };
    },
  };
  const p = await phone(server, { transport });
  expect(await p.sync()).toBe("backoff");
  expect(p.finish(first)).toBe(TAPPED);
  expect(p.rows.getMetadata().finishTimesRepaired).toBe(false);
  online = true;
  expect(await p.sync()).toBe("ok");
  expect([first, second].map(p.finish)).toEqual([LAST_SET, LAST_SET]);
});

it("does nothing until the phone has every workout", async () => {
  const left = workout();
  const p = await phone(serverWith(left), { repairs: false });
  await p.sync();
  for (const unready of [{ firstSyncDone: false }, { pullUnfinished: true }]) {
    await p.store.transaction((tx) => tx.setMetadata(unready));
    expect(await p.repair()).toBe(false);
    expect(p.finish(left)).toBe(TAPPED);
    await p.store.transaction((tx) =>
      tx.setMetadata({ firstSyncDone: true, pullUnfinished: false }),
    );
  }
  // It didn't mark itself done, so it still runs.
  expect(await p.repair()).toBe(true);
  expect(p.finish(left)).toBe(LAST_SET);
});

it("starts over after an interruption, and a failing repair doesn't stop sync", async () => {
  const [first, second] = [workout(), workout()];
  const server = serverWith(first, second);
  let fail = true;
  const p = await phone(server, {
    wrapWriter: (writer) => ({
      ...writer,
      patchWorkout: async (tx, id, fields) => {
        if (fail && id === second.id) throw new Error("killed");
        return writer.patchWorkout(tx, id, fields);
      },
    }),
  });
  expect(await p.sync()).toBe("ok");
  const later = workout({ finishedAt: LAST_SET });
  addTo(server, later);
  expect(await p.sync()).toBe("ok");
  expect(p.finish(later)).toBe(LAST_SET);
  expect([first, second].map(p.finish)).toEqual([TAPPED, TAPPED]);
  expect(p.rows.getOutbox()).toEqual([]);
  expect(p.events).not.toContain("rows_repaired");
  fail = false;
  await p.sync();
  expect([first, second].map(p.finish)).toEqual([LAST_SET, LAST_SET]);
  expect(p.events).toContain("rows_repaired");
});

it("sends the repair without waiting for another change", async () => {
  const left = workout();
  const server = serverWith(left);
  const p = await phone(server);
  p.engine.start();
  await vi.waitFor(() => expect(finishOn(server, left)).toBe(LAST_SET));
  expect(p.events.filter((e) => e === "rows_repaired")).toHaveLength(1);
  p.engine.stop();
});

it("runs once, so deleting a finished workout's last set never moves its end", async () => {
  const long = workout({ finishedAt: "2026-12-10T14:10:00.000Z" }, [
    LAST_SET,
    "2026-12-10T14:00:00.000Z",
  ]);
  const p = await phone(serverWith(long));
  await p.sync();
  const [, last] = p.rows.listSets(long.id);
  await p.store.transaction((tx) =>
    p.writer.deleteRow(tx, "set", last?.id as Uuid),
  );
  await p.sync();
  expect(p.rows.listSets(long.id)).toHaveLength(1);
  expect(p.finish(long)).toBe("2026-12-10T14:10:00.000Z");
});
