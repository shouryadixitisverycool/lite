import { describe, expect, it } from "vitest";
import {
  createLocalWriter,
  type HttpResult,
  MIN_SERVER_PROTOCOL_VERSION,
  type PullResponse,
  type PullRoutine,
  type PushResponse,
  SyncEngine,
  type SyncEngineEvent,
  type SyncEngineOptions,
  type SyncOp,
  type SyncTransport,
  type Uuid,
  VERSION_RAISE_RETRY_MS,
  WEEKDAYS_PROTOCOL_VERSION,
  type Weekday,
  WS_CLOSE_PROTOCOL_TOO_NEW,
  WS_CLOSE_PROTOCOL_TOO_OLD,
} from "../index.ts";
import type { EngineSuiteHarness, EngineSuiteStore } from "./engine.suite.ts";

const SAM: Uuid = "0193c8a1-0000-7000-8000-000000000001";
const N = WEEKDAYS_PROTOCOL_VERSION;

let ids = 0;
const newId = (): Uuid =>
  `0193c8a1-0000-7000-8000-${String(++ids).padStart(12, "0")}`;

const writer = createLocalWriter({ ownerId: SAM, generateId: newId });

type StoredOnServer = PullRoutine & { weekdays: Weekday[] };

/** A server at any protocol version, strict about versions and fields. */
class VersionedServer {
  version: number;
  min = 1;
  /** What /v1/meta claims, when a mixed deploy makes it differ. */
  metaVersion: number | null = null;
  metaDown = false;
  onMeta: () => void = () => {};
  epoch = 1;
  routines = new Map<Uuid, StoredOnServer>();
  deleted: { entity: "routine"; id: Uuid; ownerId: Uuid }[] = [];
  applied: SyncOp[] = [];
  pushVersions: number[] = [];
  pullVersions: number[] = [];
  pullCursors: (string | null)[] = [];
  metaCalls = 0;

  constructor(version: number) {
    this.version = version;
  }

  private refuse(
    sent: number,
  ): Exclude<HttpResult<never>, { ok: true }> | null {
    if (sent <= this.version && sent >= this.min) return null;
    return {
      ok: false,
      kind: "http",
      status: sent > this.version ? 400 : 426,
      errorBody: {
        error: sent > this.version ? "protocol_too_new" : "protocol_too_old",
        protocolVersion: this.version,
        minProtocolVersion: this.min,
      },
      retryAfterMs: null,
    };
  }

  private wire({ weekdays, ...row }: StoredOnServer): PullRoutine {
    return this.version >= N ? { ...row, weekdays } : row;
  }

  private push(ops: readonly SyncOp[]): PushResponse {
    return {
      rev: 1,
      results: ops.map((op) => {
        const fields = (op.kind === "upsert" ? op.fields : {}) as Record<
          string,
          unknown
        >;
        if (op.entity === "routine" && op.kind === "upsert") {
          const current = this.routines.get(op.id);
          if ("weekdays" in fields && this.version < N) {
            return {
              opId: op.opId,
              status: "rejected" as const,
              code: "invalid" as const,
              message: "unknown field weekdays",
              current: current ? this.wire(current) : null,
            };
          }
          if (
            !current &&
            !["name", "position", "exercises"].every((key) => key in fields)
          ) {
            return {
              opId: op.opId,
              status: "rejected" as const,
              code: "not_found" as const,
              message: "routine not found",
              current: null,
            };
          }
          this.routines.set(op.id, {
            id: op.id,
            ownerId: SAM,
            updatedAt: "2026-12-15T09:00:00.000Z",
            name: "",
            folderId: null,
            position: 0,
            notes: null,
            exercises: [],
            weekdays: [],
            ...current,
            ...fields,
          });
        } else if (op.entity === "routine") {
          this.routines.delete(op.id);
        }
        this.applied.push(op);
        return { opId: op.opId, status: "applied" as const };
      }),
    };
  }

  private pull(cursor: string | null): PullResponse {
    const reset = cursor !== null && cursor !== `epoch-${this.epoch}`;
    return {
      serverTime: "2026-12-15T09:40:00.000Z",
      owners: [
        { userId: SAM, self: true, displayName: "Sam", friendsSince: null },
      ],
      profile: null,
      workouts: [],
      customExercises: [],
      routines: [...this.routines.values()].map((r) => this.wire(r)),
      routineFolders: [],
      bodyWeights: [],
      people: [],
      deleted: reset || cursor === null ? [] : this.deleted,
      cursor: `epoch-${this.epoch}`,
      hasMore: false,
      reset,
    };
  }

  transport: SyncTransport = {
    getMeta: async () => {
      this.metaCalls += 1;
      const protocolVersion = this.metaVersion ?? this.version;
      this.onMeta();
      if (this.metaDown) {
        return { ok: false, kind: "network", message: "offline" };
      }
      return {
        ok: true,
        status: 200,
        data: {
          version: "0.0.0",
          commit: "test",
          protocolVersion,
          minProtocolVersion: this.min,
        },
      };
    },
    push: async ({ ops }, v) => {
      this.pushVersions.push(v);
      return this.refuse(v) ?? { ok: true, status: 200, data: this.push(ops) };
    },
    pull: async ({ cursor }, v) => {
      this.pullVersions.push(v);
      const refused = this.refuse(v);
      if (refused) return refused;
      this.pullCursors.push(cursor);
      return { ok: true, status: 200, data: this.pull(cursor) };
    },
  };
}

const flush = async () => {
  for (let i = 0; i < 3000; i++) await Promise.resolve();
};

export function defineWeekdaysSuite(harness: EngineSuiteHarness): void {
  async function setup(
    serverVersion: number,
    options: Partial<SyncEngineOptions> = {},
    lastProtocolVersion: number | null = Math.min(serverVersion, N),
  ) {
    const store = await harness.create();
    const server = new VersionedServer(serverVersion);
    const clock = { ms: Date.parse("2026-12-15T09:00:00.000Z") };
    const events: SyncEngineEvent[] = [];
    await store.transaction((tx) =>
      tx.setMetadata({
        firstSyncDone: true,
        lastProtocolVersion,
        cursor: "epoch-1",
      }),
    );
    const engine = new SyncEngine({
      store,
      transport: server.transport,
      protocolVersion: N,
      selfUserId: SAM,
      generateId: newId,
      now: () => clock.ms,
      // Retries never run by themselves here. Tests start each cycle.
      scheduler: { setTimeout: () => 1, clearTimeout: () => {} },
      recomputePrs: async () => {},
      onEvent: (e) => events.push(e),
      ...options,
    });
    return { store, server, engine, clock, events };
  }

  const addRoutine = (
    store: EngineSuiteStore,
    weekdays: Weekday[],
    name = "Push",
  ) => {
    const routineId = newId();
    return store
      .transaction((tx) =>
        writer.createRoutine(tx, routineId, {
          name,
          position: 0,
          exercises: [],
          weekdays,
        }),
      )
      .then(() => routineId);
  };
  const setDays = (
    store: EngineSuiteStore,
    routineId: Uuid,
    weekdays: Weekday[],
  ) =>
    store.transaction((tx) => writer.patchRoutine(tx, routineId, { weekdays }));
  const addWorkout = (store: EngineSuiteStore) => {
    const id = newId();
    return store
      .transaction((tx) =>
        writer.createWorkout(tx, id, {
          title: "W",
          startedAt: "2026-12-15T09:00:00.000Z",
        }),
      )
      .then(() => id);
  };
  const daysOf = (store: EngineSuiteStore, id: Uuid) =>
    store.listRoutines().find((r) => r.id === id)?.weekdays;
  const ok = expect.objectContaining({ status: "ok" });

  describe("routine weekdays with a current server", () => {
    it("pushes sorted days and reads them back on another device", async () => {
      const { store, server, engine } = await setup(N);
      const id = await addRoutine(store, [5, 1, 3]);
      expect(await engine.runCycle()).toEqual(ok);
      expect(server.routines.get(id)?.weekdays).toEqual([1, 3, 5]);
      expect(store.getOutbox()).toEqual([]);

      const other = await setup(N, {}, null);
      other.server.routines = server.routines;
      await other.engine.runCycle();
      expect(daysOf(other.store, id)).toEqual([1, 3, 5]);
    });

    it("queues no weekday op for a routine without days", async () => {
      const { store } = await setup(N);
      const id = await addRoutine(store, []);
      expect(store.getOutbox()).toHaveLength(1);
      expect(store.getOutbox()[0]?.fields).not.toHaveProperty("weekdays");
      expect(daysOf(store, id)).toEqual([]);
    });

    it("refuses duplicates, out-of-range days, and days mixed with other fields", async () => {
      const { store } = await setup(N);
      const id = await addRoutine(store, []);
      for (const bad of [[1, 1], [0], [8], [1.5], ["1"]]) {
        await expect(setDays(store, id, bad as Weekday[])).rejects.toThrow();
      }
      await expect(
        store.transaction((tx) =>
          writer.patchRoutine(tx, id, { name: "X", weekdays: [1] }),
        ),
      ).rejects.toThrow("on its own");
      expect(daysOf(store, id)).toEqual([]);
    });

    it("keeps local days when a pulled value is malformed", async () => {
      const { store, server, engine } = await setup(N);
      const id = await addRoutine(store, [2]);
      await engine.runCycle();
      const row = server.routines.get(id);
      if (!row) throw new Error("expected the routine on the server");
      row.weekdays = [9, 9] as unknown as Weekday[];
      expect(await engine.runCycle()).toEqual(ok);
      expect(daysOf(store, id)).toEqual([2]);
    });
  });

  describe("a server one version older", () => {
    it("syncs everything but the days, and doesn't loop on them", async () => {
      const { store, server, engine } = await setup(N - 1);
      const id = await addRoutine(store, [1]);
      await addWorkout(store);
      await setDays(store, id, [1, 2]);

      engine.start();
      await flush();
      expect(engine.getState().status).toBe("idle");
      expect(engine.getState().negotiatedVersion).toBe(N - 1);
      expect(server.applied.map((op) => op.entity)).toEqual([
        "routine",
        "workout",
      ]);
      expect(server.pullVersions).toEqual([N - 1]);
      expect(new Set(server.pushVersions)).toEqual(new Set([N - 1]));
      expect(store.getOutbox().map((op) => op.fields)).toEqual([
        { weekdays: [1] },
        { weekdays: [1, 2] },
      ]);
      expect(store.getSyncErrors()).toEqual([]);
      expect(daysOf(store, id)).toEqual([1, 2]);
      engine.stop();
    });

    it("sends the held days once hello names the updated server", async () => {
      const { store, server, engine } = await setup(N - 1);
      const id = await addRoutine(store, [1]);
      await engine.runCycle();
      await engine.runCycle();
      expect(server.metaCalls).toBe(1);

      server.version = N;
      engine.noteServerVersion(N);
      await engine.runCycle();
      // Going up pulls everything first, then pushes.
      expect(server.pullCursors.at(-1)).toBeNull();
      expect(daysOf(store, id)).toEqual([1]);
      await engine.runCycle();
      expect(server.routines.get(id)?.weekdays).toEqual([1]);
      expect(store.getOutbox()).toEqual([]);
      expect(store.getMetadata().lastProtocolVersion).toBe(N);
    });

    it("re-checks meta on foreground while it speaks the older version", async () => {
      const { store, server, engine } = await setup(N - 1);
      const id = await addRoutine(store, [7]);
      engine.start();
      await flush();
      server.version = N;
      engine.trigger("foreground");
      await flush();
      expect(server.routines.get(id)?.weekdays).toEqual([7]);
      engine.stop();
    });

    it("sends new work past more held ops than one batch takes", async () => {
      const { store, server, engine } = await setup(N - 1, { maxPushOps: 2 });
      const id = await addRoutine(store, [1]);
      for (const d of [2, 3, 4, 5] as Weekday[]) await setDays(store, id, [d]);
      const workoutId = await addWorkout(store);
      expect(await engine.runCycle()).toEqual(ok);
      expect(server.applied.map((op) => op.id)).toEqual([id, workoutId]);
      expect(store.getOutbox()).toHaveLength(5);
    });

    it("keeps held days through a reset, with and without the routine on the server", async () => {
      const { store, server, engine } = await setup(N - 1);
      const kept = await addRoutine(store, [1]);
      const lost = await addRoutine(store, [2]);
      await engine.runCycle();
      server.epoch = 2;
      server.routines.delete(lost);
      expect(await engine.runCycle()).toEqual(ok);
      expect(daysOf(store, kept)).toEqual([1]);
      expect(daysOf(store, lost)).toEqual([2]);
      expect(store.getOutbox()).toHaveLength(2);

      // The restored server gets the whole routine once it takes the days.
      server.version = N;
      engine.noteServerVersion(N);
      await engine.runCycle();
      await engine.runCycle();
      expect(server.routines.get(kept)?.weekdays).toEqual([1]);
      expect(server.routines.get(lost)).toMatchObject({
        name: "Push",
        weekdays: [2],
      });
      expect(store.getOutbox()).toEqual([]);
      expect(store.getSyncErrors()).toEqual([]);
    });

    it("sends a routine the server lost again when it's edited, and keeps the days waiting", async () => {
      const { store, server, engine } = await setup(N - 1);
      const id = await addRoutine(store, [2]);
      await engine.runCycle();
      server.epoch = 2;
      server.routines.delete(id);
      await engine.runCycle();
      await store.transaction((tx) =>
        writer.patchRoutine(tx, id, { name: "Pull" }),
      );
      await store.transaction((tx) =>
        writer.patchRoutine(tx, id, { position: 4 }),
      );
      await engine.runCycle();
      expect(server.routines.get(id)).toMatchObject({
        name: "Pull",
        position: 4,
      });
      expect(store.getSyncErrors()).toEqual([]);
      expect(daysOf(store, id)).toEqual([2]);
      expect(store.getOutbox().every((op) => op.minProtocol === N)).toBe(true);

      server.version = N;
      engine.noteServerVersion(N);
      await engine.runCycle();
      await engine.runCycle();
      expect(server.routines.get(id)?.weekdays).toEqual([2]);
      expect(store.getOutbox()).toEqual([]);
    });

    it("drops held ops with the routine on a local delete", async () => {
      const { store, server, engine } = await setup(N - 1);
      const id = await addRoutine(store, [1]);
      await engine.runCycle();
      await store.transaction((tx) => writer.deleteRow(tx, "routine", id));
      expect(store.getOutbox().map((op) => op.kind)).toEqual(["delete"]);
      await engine.runCycle();
      expect(server.routines.size).toBe(0);
      expect(store.getOutbox()).toEqual([]);
    });

    it("lets another device's delete win over held ops", async () => {
      const { store, server, engine } = await setup(N - 1);
      const id = await addRoutine(store, [1]);
      await engine.runCycle();
      server.routines.delete(id);
      server.deleted.push({ entity: "routine", id, ownerId: SAM });
      expect(await engine.runCycle()).toEqual(ok);
      expect(store.listRoutines()).toEqual([]);
      expect(store.getOutbox()).toEqual([]);
    });
  });

  it("keeps an op's version when it's queued ahead of the rest", async () => {
    const { store } = await setup(N);
    await addWorkout(store);
    await store.transaction((tx) =>
      tx.prependOutbox({
        opId: newId(),
        entity: "routine",
        rowId: newId(),
        kind: "upsert",
        fields: { weekdays: [1] },
        createdAt: 0,
        minProtocol: N,
      }),
    );
    expect(store.getOutbox().map((op) => op.minProtocol)).toEqual([
      N,
      undefined,
    ]);
  });

  describe("version changes", () => {
    it("blocks on a server below the floor, and unblocks on foreground once it's updated", async () => {
      const { store, server, engine, events } = await setup(
        MIN_SERVER_PROTOCOL_VERSION - 1,
        {},
        N,
      );
      await addWorkout(store);
      engine.start();
      await flush();
      expect(engine.getState().block?.kind).toBe("protocol_too_new");
      expect(server.pushVersions).toEqual([]);

      engine.trigger("foreground");
      await flush();
      expect(engine.getState().block?.kind).toBe("protocol_too_new");

      server.version = N;
      engine.trigger("foreground");
      await flush();
      expect(engine.getState().block).toBeNull();
      expect(events.map((e) => e.type)).toContain("unblocked");
      expect(store.getOutbox()).toEqual([]);
      engine.stop();
    });

    it("loses no day when the server rolls back between meta and a mixed push", async () => {
      const { store, server, engine } = await setup(N);
      const id = await addRoutine(store, [1, 5]);
      const workoutId = await addWorkout(store);
      let once = false;
      server.onMeta = () => {
        if (!once) server.version = N - 1;
        once = true;
      };
      expect(await engine.runCycle()).toEqual(
        expect.objectContaining({ status: "ok", pushedOps: 2 }),
      );
      expect(server.pushVersions).toEqual([N, N - 1]);
      expect(server.applied.map((op) => op.id)).toEqual([id, workoutId]);
      expect(store.getOutbox().map((op) => op.fields)).toEqual([
        { weekdays: [1, 5] },
      ]);
      expect(store.getSyncErrors()).toEqual([]);
      expect(daysOf(store, id)).toEqual([1, 5]);
    });

    it("stays on the lower version when the re-check after a refusal fails", async () => {
      const { store, server, engine } = await setup(N);
      await engine.runCycle();
      await addRoutine(store, [1]);
      server.version = N - 1;
      server.metaDown = true;
      expect(await engine.runCycle()).toEqual(
        expect.objectContaining({ status: "backoff" }),
      );
      expect(server.pushVersions).toEqual([N]);
      server.metaDown = false;
      expect(await engine.runCycle()).toEqual(ok);
      expect(server.pushVersions).toEqual([N, N - 1]);
      expect(store.getSyncErrors()).toEqual([]);
    });

    it("sends the days on the hello after a mixed deploy ends", async () => {
      const { store, server, engine } = await setup(N);
      const id = await addRoutine(store, [1]);
      server.version = N - 1;
      server.metaVersion = N;
      expect(await engine.runCycle()).toEqual(ok);
      expect(engine.getState().negotiatedVersion).toBe(N - 1);
      expect(server.routines.get(id)?.weekdays).toEqual([]);

      server.version = N;
      engine.noteServerVersion(N);
      await engine.runCycle();
      await engine.runCycle();
      expect(engine.getState().negotiatedVersion).toBe(N);
      expect(server.routines.get(id)?.weekdays).toEqual([1]);
      expect(store.getOutbox()).toEqual([]);

      // Nothing left to raise, so another hello asks nothing.
      const { metaCalls } = server;
      engine.noteServerVersion(N);
      await engine.runCycle();
      expect(server.metaCalls).toBe(metaCalls);
    });

    /** Holds days on N - 1, goes up on one server, and another refuses N. */
    async function refusedRaise() {
      const s = await setup(N - 1);
      const id = await addRoutine(s.store, [1]);
      await s.engine.runCycle();
      s.server.metaVersion = N;
      s.engine.noteServerVersion(N);
      expect(await s.engine.runCycle()).toEqual(ok);
      expect(s.engine.getState().negotiatedVersion).toBe(N - 1);
      return { ...s, id };
    }

    it("sends held days minutes after a mixed deploy refused them", async () => {
      const { store, server, engine, clock, id } = await refusedRaise();
      server.version = N;
      engine.noteServerVersion(N);
      await engine.runCycle();
      expect(engine.getState().negotiatedVersion).toBe(N - 1);

      // No second hello. Any later cycle picks it up.
      clock.ms += VERSION_RAISE_RETRY_MS + 1;
      await engine.runCycle();
      await engine.runCycle();
      expect(engine.getState().negotiatedVersion).toBe(N);
      expect(server.routines.get(id)?.weekdays).toEqual([1]);
      expect(store.getOutbox()).toEqual([]);
    });

    it("sends held days after a refusal without any hello", async () => {
      const { store, server, engine, clock, id } = await refusedRaise();
      server.version = N;
      clock.ms += VERSION_RAISE_RETRY_MS + 1;
      await engine.runCycle();
      await engine.runCycle();
      expect(server.routines.get(id)?.weekdays).toEqual([1]);
      expect(store.getOutbox()).toEqual([]);
    });

    it("spaces out full pulls when meta alternates between two servers", async () => {
      const { server, engine, clock } = await refusedRaise();
      const fullPulls = () =>
        server.pullCursors.filter((c) => c === null).length +
        server.pullVersions.filter((v) => v === N).length;
      const before = fullPulls();
      for (let i = 0; i < 4; i++) {
        for (const v of [N - 1, N]) {
          server.metaVersion = v;
          engine.noteServerVersion(v);
          await engine.runCycle();
        }
      }
      expect(fullPulls()).toBe(before);
      expect(engine.getState().negotiatedVersion).toBe(N - 1);

      clock.ms += VERSION_RAISE_RETRY_MS + 1;
      await engine.runCycle();
      expect(fullPulls()).toBeGreaterThan(before);
    });

    it("goes up at once when the server stops taking the lower version", async () => {
      const { store, server, engine } = await refusedRaise();
      server.version = N;
      server.min = N;
      expect(await engine.runCycle()).toEqual(ok);
      await engine.runCycle();
      expect(engine.getState().negotiatedVersion).toBe(N);
      expect(store.getOutbox()).toEqual([]);
    });

    it("limits full pulls when meta and push disagree", async () => {
      const { server, engine, clock } = await setup(N);
      server.version = N - 1;
      server.metaVersion = N;
      expect(await engine.runCycle()).toEqual(ok);
      expect(engine.getState().negotiatedVersion).toBe(N - 1);

      for (let i = 0; i < 6; i++) {
        engine.trigger("foreground");
        await flush();
      }
      expect(server.pullCursors.filter((c) => c === null)).toHaveLength(1);
      expect(server.pullVersions.filter((v) => v === N)).toHaveLength(2);

      // Nor does each hello from a server that's still on the older version.
      for (let i = 0; i < 5; i++) {
        engine.noteServerVersion(N - 1);
        engine.trigger("foreground");
        await flush();
      }
      expect(server.pullCursors.filter((c) => c === null)).toHaveLength(1);

      clock.ms += VERSION_RAISE_RETRY_MS + 1;
      engine.trigger("foreground");
      await flush();
      expect(server.pullVersions.filter((v) => v === N)).toHaveLength(3);
    });

    it("recovers from a 426 on the lowered version, and blocks if the app itself is too old", async () => {
      const { server, engine } = await setup(N - 1);
      await engine.runCycle();
      server.version = N;
      server.min = N;
      expect(await engine.runCycle()).toEqual(ok);
      expect(engine.getState().negotiatedVersion).toBe(N);

      server.version = N + 1;
      server.min = N + 1;
      expect(await engine.runCycle()).toEqual(
        expect.objectContaining({ status: "blocked" }),
      );
      expect(engine.getState().block?.kind).toBe("protocol_too_old");
    });

    it("re-checks meta when /v1/live refuses the version while idle", async () => {
      const { server, engine } = await setup(N);
      engine.start();
      await flush();
      server.version = N - 1;
      await engine.handleLiveVersionRefused(WS_CLOSE_PROTOCOL_TOO_NEW, N);
      expect(engine.getState().negotiatedVersion).toBe(N - 1);
      expect(await engine.getLiveProtocolVersion()).toBe(N - 1);
      expect(
        engine.handleLiveVersionRefused(WS_CLOSE_PROTOCOL_TOO_OLD, N),
      ).toBeNull();
      engine.stop();
    });

    it("keeps meta stale when a different hello arrives during the request", async () => {
      const { server, engine } = await setup(N - 1);
      let once = false;
      server.onMeta = () => {
        if (!once) {
          server.version = N;
          engine.noteServerVersion(N);
        }
        once = true;
      };
      await engine.runCycle();
      expect(engine.getState().negotiatedVersion).toBe(N - 1);
      await engine.runCycle();
      expect(server.metaCalls).toBe(2);
      expect(engine.getState().negotiatedVersion).toBe(N);
      // The same version again changes nothing.
      engine.noteServerVersion(N);
      await engine.runCycle();
      expect(server.metaCalls).toBe(2);
    });

    it("picks a live version before the first meta check", async () => {
      const cases: [number | null, number][] = [
        [null, MIN_SERVER_PROTOCOL_VERSION],
        [MIN_SERVER_PROTOCOL_VERSION - 1, MIN_SERVER_PROTOCOL_VERSION],
        [N - 1, N - 1],
        [N + 1, N],
      ];
      for (const [last, expected] of cases) {
        const { engine } = await setup(N, {}, last);
        expect(await engine.getLiveProtocolVersion()).toBe(expected);
      }
    });

    it("comes back after a cold start with the server down", async () => {
      const { store, server, engine } = await setup(N - 1);
      server.metaDown = true;
      await addWorkout(store);
      expect(await engine.runCycle()).toEqual(
        expect.objectContaining({ status: "backoff" }),
      );
      server.metaDown = false;
      expect(await engine.runCycle()).toEqual(ok);
      expect(store.getOutbox()).toEqual([]);
    });
  });
}
