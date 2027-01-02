import { DatabaseSync } from "node:sqlite";
import {
  createLocalWriter,
  type FetchLike,
  type LiveSocket,
  PROTOCOL_VERSION,
  SqliteSyncStore,
  type Uuid,
} from "@lite/core";
import { describe, expect, it, vi } from "vitest";
import { wipeLocalData } from "../data/account-switch";
import { expoSqliteDriver } from "../data/expo-sqlite-driver";
import { fakeExpoDatabase } from "../data/fake-expo-database";
import { LIVE_GRACE_MS } from "./live-data";
import type { Network } from "./network";
import { cycleChangedRows, startSync, updateBanner } from "./sync-loop";

const ME: Uuid = "0193c8a1-0000-7000-8000-000000000001";
const flush = () => new Promise((r) => setTimeout(r, 0));

let idCounter = 0;
const newId = (): Uuid =>
  `0193c8a1-0000-7000-8000-${String(++idCounter).padStart(12, "0")}`;

// By default every request fails as if offline, so cycles end in backoff without a server.
const offline: FetchLike = async () => {
  throw new Error("offline");
};

const json = (body: unknown) => ({
  status: 200,
  headers: { get: () => null },
  text: async () => JSON.stringify(body),
});

const meta = {
  version: "t",
  commit: "t",
  protocolVersion: PROTOCOL_VERSION,
  minProtocolVersion: 1,
};

const emptyPull = () => ({
  serverTime: new Date().toISOString(),
  owners: [{ userId: ME, self: true, displayName: "Me", friendsSince: null }],
  profile: null,
  workouts: [],
  customExercises: [],
  routines: [],
  routineFolders: [],
  bodyWeights: [],
  people: [],
  deleted: [],
  cursor: "c",
  hasMore: false,
  reset: false,
});

async function setup(
  server: FetchLike = offline,
  more: Partial<Parameters<typeof startSync>[0]> = {},
) {
  const db = expoSqliteDriver(fakeExpoDatabase(new DatabaseSync(":memory:")));
  const store = await SqliteSyncStore.open(db);
  const requests: string[] = [];
  const fetch: FetchLike = (url, init) => {
    requests.push(new URL(url).pathname);
    return server(url, init);
  };
  const sockets: (LiveSocket & { closed: boolean; url: string })[] = [];
  const sync = startSync({
    session: {
      serverUrl: "http://lite.test",
      user: { id: ME, username: "me", createdAt: "2026-12-16T00:00:00Z" },
      deviceId: "0193c8a1-0000-7000-8000-0000000000d1",
      token: "tok",
    },
    store,
    fetch,
    generateId: newId,
    onCommentNotPosted: () => {},
    ...more,
    createSocket: ({ url }) => {
      const s = {
        url,
        closed: false,
        onopen: null,
        onmessage: null,
        onclose: null,
        onerror: null,
        close() {
          s.closed = true;
        },
      };
      sockets.push(s);
      return s;
    },
  });
  await flush();
  return { sync, store, db, requests, sockets };
}

it("runs a cycle and opens /v1/live on start", async () => {
  const { sync, requests, sockets } = await setup();
  expect(requests.length).toBeGreaterThan(0);
  expect(sockets.map((s) => s.url)).toEqual(["ws://lite.test/v1/live"]);
  sync.stop();
});

it("closes the socket in the background and reopens it, with a cycle, in the foreground", async () => {
  const { sync, requests, sockets } = await setup();
  sync.setForeground(false);
  expect(sockets[0]?.closed).toBe(true);

  const before = requests.length;
  sync.setForeground(true);
  await flush();
  expect(sockets).toHaveLength(2);
  expect(requests.length).toBeGreaterThan(before);
  sync.stop();
});

it("stop closes the socket and sends nothing after", async () => {
  const { sync, requests, sockets } = await setup();
  sync.stop();
  expect(sockets[0]?.closed).toBe(true);
  const before = requests.length;
  sync.trigger("local_write");
  sync.setForeground(true);
  await flush();
  expect(requests.length).toBe(before);
  expect(sockets).toHaveLength(1);
});

it("a 4401 close from /v1/live blocks sync until sign-in", async () => {
  const { sync, sockets } = await setup();
  sockets[0]?.onclose?.({ code: 4401 });
  expect(sync.engine.getState().block).toEqual({ kind: "unauthorized" });
  sync.stop();
});

it("closes the socket while the server is too old, and both come back once it's updated", async () => {
  let protocolVersion = 0;
  const { sync, sockets } = await setup(async (url) =>
    json(
      new URL(url).pathname === "/v1/meta"
        ? { ...meta, protocolVersion, minProtocolVersion: 0 }
        : emptyPull(),
    ),
  );
  expect(sync.engine.getState().block?.kind).toBe("protocol_too_new");
  const open = () => sockets.filter((s) => !s.closed).length;
  expect(open()).toBe(0);
  sync.setForeground(false);
  sync.setForeground(true);
  await flush();
  expect(open()).toBe(0);

  protocolVersion = PROTOCOL_VERSION;
  sync.setForeground(true);
  await vi.waitFor(() => expect(open()).toBe(1));
  expect(sync.engine.getState().block).toBeNull();
  sync.stop();
});

it("a live ping runs the retry that an offline cycle left waiting", async () => {
  const { sync, requests, sockets } = await setup();
  // No hello: it spends the same once-per-streak bypass a ping would use.
  sockets[0]?.onopen?.();
  expect(sync.engine.getState().status).toBe("backoff");

  const before = requests.length;
  sockets[0]?.onmessage?.({ data: JSON.stringify({ t: "ping" }) });
  await flush();
  expect(requests.length).toBeGreaterThan(before);
  sync.stop();
});

it("a cycle that succeeds after an offline one reopens a live socket waiting to reconnect", async () => {
  let online = false;
  const { sync, sockets } = await setup(async (url) => {
    if (!online) throw new Error("offline");
    return json(new URL(url).pathname === "/v1/meta" ? meta : emptyPull());
  });
  // The first connect fails, so the socket waits out a reconnect backoff.
  sockets[0]?.onclose?.({ code: 1006 });
  expect(sockets).toHaveLength(1);

  online = true;
  await sync.engine.requestCycle("online");
  expect(sockets).toHaveLength(2);
  sync.stop();
});

describe("a move to another network", () => {
  const moving = () => {
    let tell: (has: boolean | null) => void = () => {};
    const network: Network = {
      watch: (onChange) => {
        tell = onChange;
        onChange(true);
        return () => {};
      },
      lookUp: async () => null,
    };
    return { network, move: () => tell(true) };
  };

  it("retries a sync that waits", async () => {
    const { network, move } = moving();
    const { sync, requests } = await setup(offline, { network });
    expect(sync.engine.getState().status).toBe("backoff");
    const before = requests.length;
    move();
    await flush();
    expect(requests.length).toBeGreaterThan(before);
    sync.stop();
  });

  it("retries right after a request that hung on the old one", async () => {
    const { network, move } = moving();
    let giveUp = () => {};
    const { sync, requests } = await setup(
      () =>
        new Promise((_, reject) => {
          giveUp = () => reject(new Error("timed out"));
        }),
      { network },
    );
    expect(sync.engine.getState().status).toBe("syncing");
    expect(requests).toHaveLength(1);
    move();
    giveUp();
    await flush();
    await flush();
    expect(requests).toHaveLength(2);
    sync.stop();
  });
});

it("checks on the server when the socket drops, but leaves a failed sync to its own retry", async () => {
  vi.spyOn(Math, "random").mockReturnValue(0.99);
  let online = true;
  const { sync, sockets } = await setup(async (url) => {
    if (!online) throw new Error("offline");
    return json(new URL(url).pathname === "/v1/meta" ? meta : emptyPull());
  });
  const probed = async () => {
    const trigger = vi.spyOn(sync.engine, "trigger");
    sockets.at(-1)?.onopen?.();
    sockets.at(-1)?.onmessage?.({
      data: JSON.stringify({ t: "hello", v: PROTOCOL_VERSION, self: ME }),
    });
    await flush();
    sockets.at(-1)?.onclose?.({ code: 1006 });
    await new Promise((r) => setTimeout(r, 1_600));
    const calls = trigger.mock.calls.filter(([why]) => why === "online").length;
    trigger.mockRestore();
    return calls;
  };
  expect(await probed()).toBe(1);
  online = false;
  await sync.engine.requestCycle("manual_refresh");
  await vi.waitFor(() => expect(sockets.length).toBeGreaterThan(1), 5_000);
  expect(sync.engine.getState().status).toBe("backoff");
  expect(await probed()).toBe(0);
  sync.stop();
  vi.restoreAllMocks();
});

it("records a rejected op with the app's id generator, so it leaves the outbox", async () => {
  // React Native has no crypto.getRandomValues, so core's default generator can't make the sync_errors id there.
  const pushed: { opId: string }[] = [];
  const { sync, store } = await setup(async (url, init) => {
    const path = new URL(url).pathname;
    if (path === "/v1/meta") return json(meta);
    if (path === "/v1/sync/push") {
      const { ops } = JSON.parse(init?.body ?? "{}") as {
        ops: { opId: string }[];
      };
      pushed.push(...ops);
      return json({
        rev: 1,
        results: ops.map((o) => ({
          opId: o.opId,
          status: "rejected",
          code: "invalid",
          message: "bad",
          current: null,
        })),
      });
    }
    return json(emptyPull());
  });
  const writer = createLocalWriter({ ownerId: ME, generateId: newId });
  await store.transaction((tx) =>
    writer.createWorkout(tx, newId(), {
      title: "W",
      startedAt: new Date().toISOString(),
    }),
  );
  await sync.engine.requestCycle("local_write");

  expect(pushed).toHaveLength(1);
  const [errors, outbox] = await store.transaction(async (tx) => [
    await tx.listSyncErrors(),
    await tx.listOutbox(),
  ]);
  expect(errors.map((e) => e.id)).toEqual([
    expect.stringMatching(/^0193c8a1-0000-7000-8000-/),
  ]);
  expect(outbox).toEqual([]);
  sync.stop();
});

it("names the side to update when the protocol blocks sync", () => {
  expect(
    updateBanner({ kind: "protocol_too_old", minProtocolVersion: 3 }),
  ).toBe("Update lite to keep syncing.");
  expect(updateBanner({ kind: "protocol_too_new" })).toBe(
    "Your lite server is older than this app. Ask whoever runs it to update.",
  );
  expect(updateBanner({ kind: "unauthorized" })).toBeNull();
});

it("treats pr_recomputed as a local row change even on a 0-row recovery pull", () => {
  expect(cycleChangedRows({ type: "pr_recomputed" })).toBe(true);
  expect(cycleChangedRows({ type: "rows_repaired" })).toBe(true);
  expect(
    cycleChangedRows({
      type: "cycle_succeeded",
      pushedOps: 1,
      rejectedOps: 0,
      pulledPages: 1,
      pulledRows: 0,
    }),
  ).toBe(false);
  expect(
    cycleChangedRows({
      type: "cycle_succeeded",
      pushedOps: 0,
      rejectedOps: 0,
      pulledPages: 1,
      pulledRows: 2,
    }),
  ).toBe(true);
});

it("recomputes prKinds over the user's sets when first sync finishes", async () => {
  const BENCH: Uuid = "0193c8a1-0000-7000-8000-0000000000b1";
  const localWorkoutId = newId();
  const localEntryId = newId();
  const localSetId = newId();
  const oldWorkoutId = newId();
  const oldEntryId = newId();
  const oldSetId = newId();

  // Seed a set logged locally before first sync finished, with a provisional
  // weight PR that becomes false once older heavier history arrives from pull.
  const store = await SqliteSyncStore.open(
    expoSqliteDriver(fakeExpoDatabase(new DatabaseSync(":memory:"))),
  );
  const writer = createLocalWriter({ ownerId: ME, generateId: newId });
  await store.transaction(async (tx) => {
    await writer.createWorkout(tx, localWorkoutId, {
      title: "Today",
      startedAt: "2026-12-16T09:00:00.000Z",
    });
    await writer.createEntry(tx, localEntryId, {
      workoutId: localWorkoutId,
      exerciseId: BENCH,
      position: 0,
    });
    await writer.createSet(tx, localSetId, {
      workoutId: localWorkoutId,
      entryId: localEntryId,
      position: 0,
      weightG: 80_000,
      reps: 5,
      completedAt: "2026-12-16T09:05:00.000Z",
      prKinds: ["weight"],
    });
  });

  const pushedOps: Array<{
    entity: string;
    id: string;
    fields?: Record<string, unknown>;
  }> = [];
  let pulled = false;
  const sync = startSync({
    session: {
      serverUrl: "http://lite.test",
      user: { id: ME, username: "me", createdAt: "2026-12-16T00:00:00Z" },
      deviceId: "0193c8a1-0000-7000-8000-0000000000d1",
      token: "tok",
    },
    store,
    generateId: newId,
    onCommentNotPosted: () => {},
    fetch: async (url, init) => {
      const path = new URL(url).pathname;
      if (path === "/v1/meta") return json(meta);
      if (path === "/v1/sync/push") {
        const { ops } = JSON.parse(init?.body ?? "{}") as {
          ops: Array<{
            opId: string;
            entity: string;
            id: string;
            fields?: Record<string, unknown>;
          }>;
        };
        pushedOps.push(...ops);
        return json({
          rev: 2,
          results: ops.map((o) => ({ opId: o.opId, status: "applied" })),
        });
      }
      if (!pulled) {
        pulled = true;
        return json({
          ...emptyPull(),
          workouts: [
            {
              id: oldWorkoutId,
              ownerId: ME,
              updatedAt: "2026-12-10T10:00:00.000Z",
              title: "Earlier",
              notes: null,
              startedAt: "2026-12-10T09:00:00.000Z",
              finishedAt: "2026-12-10T10:00:00.000Z",
              routineId: null,
              source: "app",
              private: false,
              reactions: [],
              comments: [],
              entries: [
                {
                  id: oldEntryId,
                  exerciseId: BENCH,
                  position: 0,
                  supersetGroup: null,
                  restSeconds: null,
                  notes: null,
                  sets: [
                    {
                      id: oldSetId,
                      position: 0,
                      type: "normal",
                      weightG: 100_000,
                      reps: 5,
                      durationS: null,
                      distanceM: null,
                      rpe: null,
                      completedAt: "2026-12-10T09:05:00.000Z",
                      prKinds: [],
                    },
                  ],
                },
              ],
            },
          ],
          cursor: "c1",
          hasMore: false,
        });
      }
      return json({ ...emptyPull(), cursor: "c1" });
    },
    createSocket: () => ({
      onopen: null,
      onmessage: null,
      onclose: null,
      onerror: null,
      close() {},
    }),
  });

  // `startSync` runs the first-sync launch cycle (pulls the older 100 kg
  // workout and runs `recomputeAllPrs`, clearing the provisional PR badge and
  // queuing a `{ prKinds: [] }` patch op); `requestCycle` then pushes both the
  // provisional local writes and the recomputed PR patch.
  await sync.engine.requestCycle("manual_refresh");
  const [localSet, outbox] = await store.transaction(async (tx) => [
    await tx.getSet(localSetId),
    await tx.listOutbox(),
  ]);
  expect(localSet?.prKinds).toEqual([]);
  expect(outbox).toEqual([]);
  expect(pushedOps).toContainEqual(
    expect.objectContaining({
      entity: "set",
      id: localSetId,
      fields: { prKinds: [] },
    }),
  );
  sync.stop();
});

it("friends' rows count as live from the first sync with the socket open until the socket has been closed a while", async () => {
  const { sync, sockets } = await setup(async (url) =>
    json(new URL(url).pathname === "/v1/meta" ? meta : emptyPull()),
  );
  await sync.engine.requestCycle("online");
  expect(sync.liveData.era()).toBeNull();
  sockets[0]?.onopen?.();
  // A screen that reads after the cycle has to see the new state already.
  const seen: (number | null)[] = [];
  sync.engine.subscribe((e) => {
    if (e.type === "cycle_succeeded") seen.push(sync.liveData.era());
  });
  await sync.engine.requestCycle("online");
  expect(seen).toEqual([1]);

  sync.setForeground(false);
  expect(sync.liveData.era()).toBe(1);
  const later = Date.now() + LIVE_GRACE_MS;
  const clock = vi.spyOn(Date, "now").mockReturnValue(later);
  expect(sync.liveData.era()).toBeNull();
  clock.mockRestore();
  sync.stop();
});

describe("what the app says about the connection", () => {
  const answering: FetchLike = async (url) =>
    json(new URL(url).pathname === "/v1/meta" ? meta : emptyPull());

  const fakeNetwork = () => {
    let tell: (has: boolean | null) => void = () => {};
    const hosts: string[] = [];
    const network: Network = {
      watch(onChange) {
        tell = onChange;
        onChange(true);
        return () => {
          tell = () => {};
        };
      },
      async lookUp(host) {
        hosts.push(host);
        return false;
      },
    };
    return { network, hosts, tell: (has: boolean) => tell(has) };
  };

  it("looks up the server's host after a failed sync", async () => {
    const { network, hosts } = fakeNetwork();
    const { sync } = await setup(offline, { network });
    expect(hosts).toEqual(["lite.test"]);
    sync.stop();
  });

  it("syncs as soon as the network is back, and also while there is none", async () => {
    const { network, tell } = fakeNetwork();
    const { sync, requests } = await setup(answering, { network });
    tell(false);
    const before = requests.length;
    sync.trigger("local_write");
    await flush();
    expect(requests.length).toBeGreaterThan(before);

    const without = requests.length;
    tell(true);
    await flush();
    expect(requests.length).toBeGreaterThan(without);

    sync.stop();
    const stopped = requests.length;
    tell(false);
    tell(true);
    await flush();
    expect(requests.length).toBe(stopped);
  });

  it("counts again when asked to", async () => {
    let refused = 2;
    const { sync } = await setup(answering, {
      readCounts: async () => ({ waiting: 0, refused, held: 0 }),
    });
    expect(sync.connection.get()).toMatchObject({ id: "rejected", refused: 2 });
    refused = 0;
    sync.recount();
    await new Promise((r) => setTimeout(r, 1_100));
    expect(sync.connection.get()).toBeNull();
    sync.stop();
  });

  it("counts again after each sync", async () => {
    let refused = 0;
    const { sync } = await setup(answering, {
      readCounts: async () => ({ waiting: 0, refused, held: 0 }),
    });
    expect(sync.connection.get()).toBeNull();
    refused = 2;
    await sync.engine.requestCycle("manual_refresh");
    await flush();
    expect(sync.connection.get()).toMatchObject({ id: "rejected", refused: 2 });
    sync.stop();
  });
});

it("repairs old finish times after the first full sync, and again for another account", async () => {
  const { sync, store, db } = await setup(async (url) =>
    json(url.endsWith("/v1/meta") ? meta : emptyPull()),
  );
  const repaired = async () =>
    (await store.transaction((tx) => tx.getMetadata())).finishTimesRepaired;
  await vi.waitFor(async () => expect(await repaired()).toBe(true));
  sync.stop();
  await wipeLocalData(store, db);
  expect(await repaired()).toBe(false);
});
