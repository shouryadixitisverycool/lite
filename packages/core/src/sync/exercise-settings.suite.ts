import { describe, expect, it } from "vitest";
import {
  createLocalWriter,
  type DoneAs,
  EXERCISE_SETTINGS_PROTOCOL_VERSION,
  exerciseSettingId,
  type PullExerciseSetting,
  type PullResponse,
  SyncEngine,
  type SyncOp,
  type SyncTransport,
  type Uuid,
} from "../index.ts";
import type { EngineSuiteHarness, EngineSuiteStore } from "./engine.suite.ts";

const SAM: Uuid = "0193c8a1-0000-7000-8000-000000000001";
const PRESS: Uuid = "0193c8a1-0000-7000-8000-0000000000aa";
const SQUAT: Uuid = "0193c8a1-0000-7000-8000-0000000000bb";
const N = EXERCISE_SETTINGS_PROTOCOL_VERSION;
const AT = "2026-12-15T09:00:00.000Z";

let ids = 0;
const newId = (): Uuid =>
  `0193c8a1-0000-7000-9000-${String(++ids).padStart(12, "0")}`;

const writer = createLocalWriter({ ownerId: SAM, generateId: newId });

/** Sam's server. Before version N it rejects settings and leaves the list out. */
class FakeServer {
  settings = new Map<Uuid, PullExerciseSetting>();
  offline = false;
  /** Pulls work, pushes don't. */
  pushFails = false;
  resetNext = false;
  /** Pages without settings, and more to come, before the real one. */
  emptyPages = 0;
  /** Pulls that fail once this many more have worked. */
  pullsLeft = Number.POSITIVE_INFINITY;
  pulls = 0;
  version: number;

  constructor(version: number) {
    this.version = version;
  }

  write(exerciseId: Uuid, doneAs: DoneAs) {
    const id = exerciseSettingId(SAM, exerciseId);
    this.settings.set(id, {
      id,
      ownerId: SAM,
      updatedAt: AT,
      exerciseId,
      doneAs,
    });
  }

  doneAs(exerciseId: Uuid) {
    return this.settings.get(exerciseSettingId(SAM, exerciseId))?.doneAs;
  }

  private apply(op: SyncOp) {
    if (op.entity === "exerciseSetting" && op.kind === "upsert") {
      const { exerciseId, doneAs } = op.fields;
      if (this.version < N || op.id !== exerciseSettingId(SAM, exerciseId)) {
        return {
          opId: op.opId,
          status: "rejected" as const,
          code: "invalid" as const,
          message: "unknown entity",
          current: null,
        };
      }
      this.write(exerciseId, doneAs);
    }
    return { opId: op.opId, status: "applied" as const };
  }

  private pull(cursor: string | null): PullResponse {
    this.pulls++;
    const reset = this.resetNext;
    this.resetNext = false;
    const early = this.emptyPages > 0;
    if (early) this.emptyPages--;
    return {
      serverTime: AT,
      owners: [
        { userId: SAM, self: true, displayName: "Sam", friendsSince: null },
      ],
      profile: null,
      workouts: [],
      customExercises: [],
      routines: [],
      routineFolders: [],
      bodyWeights: [],
      ...(this.version >= N
        ? { exerciseSettings: early ? [] : [...this.settings.values()] }
        : {}),
      people: [],
      deleted: [],
      cursor: cursor ?? "c",
      hasMore: early,
      reset,
    };
  }

  private down = { ok: false, kind: "network", message: "offline" } as const;

  transport: SyncTransport = {
    getMeta: async () =>
      this.offline
        ? this.down
        : {
            ok: true,
            status: 200,
            data: {
              version: "0.0.0",
              commit: "test",
              protocolVersion: this.version,
              minProtocolVersion: 1,
            },
          },
    push: async ({ ops }) =>
      this.offline || this.pushFails
        ? this.down
        : {
            ok: true,
            status: 200,
            data: { rev: 1, results: ops.map((op) => this.apply(op)) },
          },
    pull: async ({ cursor }) =>
      this.offline || this.pullsLeft-- <= 0
        ? this.down
        : { ok: true, status: 200, data: this.pull(cursor) },
  };
}

export function defineExerciseSettingsSuite(harness: EngineSuiteHarness): void {
  async function setup(serverVersion: number, server = new FakeServer(N)) {
    const store = await harness.create();
    server.version = serverVersion;
    await store.transaction((tx) =>
      tx.setMetadata({
        firstSyncDone: true,
        lastProtocolVersion: serverVersion,
        cursor: "c",
      }),
    );
    let ms = Date.parse(AT);
    const engine = new SyncEngine({
      store,
      transport: server.transport,
      protocolVersion: N,
      selfUserId: SAM,
      generateId: newId,
      now: () => ms,
      scheduler: { setTimeout: () => 1, clearTimeout: () => {} },
      recomputePrs: async () => {},
    });
    // Each cycle runs well past any backoff.
    const sync = async (cycles = 6) => {
      for (let i = 0; i < cycles; i++) {
        ms += 3_600_000;
        await engine.runCycle();
      }
    };
    return { store, server, engine, sync };
  }

  const write = (store: EngineSuiteStore, exerciseId: Uuid, doneAs: DoneAs) =>
    store.transaction((tx) =>
      writer.setExerciseSetting(tx, exerciseId, doneAs),
    );
  const read = (store: EngineSuiteStore, exerciseId: Uuid) =>
    store.transaction(
      async (tx) =>
        (await tx.getExerciseSetting(exerciseSettingId(SAM, exerciseId)))
          ?.doneAs,
    );

  describe("how an exercise is done", () => {
    it("reaches the other phone, and so does a change", async () => {
      const a = await setup(N);
      const b = await setup(N, a.server);
      await write(a.store, PRESS, "leftRight");
      await write(a.store, SQUAT, "once");
      await a.sync();
      await b.sync();
      expect(await read(b.store, PRESS)).toBe("leftRight");
      expect(await read(b.store, SQUAT)).toBe("once");

      await write(b.store, PRESS, "right");
      await b.sync();
      await a.sync();
      expect(await read(a.store, PRESS)).toBe("right");
      expect(await read(a.store, SQUAT)).toBe("once");
      expect(a.store.getOutbox()).toEqual([]);
    });

    it("ends up as the last one sent from two phones offline", async () => {
      const a = await setup(N);
      const b = await setup(N, a.server);
      a.server.offline = true;
      await write(a.store, PRESS, "left");
      await write(b.store, PRESS, "right");
      a.server.offline = false;
      await a.sync();
      await b.sync();
      await a.sync();
      expect(a.server.settings.size).toBe(1);
      expect(await read(a.store, PRESS)).toBe("right");
      expect(await read(b.store, PRESS)).toBe("right");
    });

    it("keeps a waiting edit over what a pull says", async () => {
      // Written while the server was too old to take it. Once updated, the
      // server sends another phone's setting in a full pull before the push.
      const { store, server, engine, sync } = await setup(N - 1);
      await write(store, PRESS, "leftRight");
      await sync();
      server.pulls = 0;
      server.write(PRESS, "each");
      server.version = N;
      server.pushFails = true;
      engine.noteServerVersion(N);
      await sync();
      expect(server.pulls).toBeGreaterThan(0);
      expect(await read(store, PRESS)).toBe("leftRight");
      server.pushFails = false;
      await sync();
      expect(server.doneAs(PRESS)).toBe("leftRight");
    });

    it("comes back whole after the server lost it", async () => {
      const { store, server, sync } = await setup(N);
      await write(store, PRESS, "leftRight");
      await sync();
      server.settings.clear();
      await write(store, PRESS, "left");
      await sync();
      expect(store.getSyncErrors()).toEqual([]);
      expect(server.doneAs(PRESS)).toBe("left");
    });

    it("goes when a reset from a server that knows settings leaves it out", async () => {
      const { store, server, sync } = await setup(N);
      await write(store, PRESS, "leftRight");
      await sync();
      server.settings.clear();
      server.resetNext = true;
      await sync();
      expect(await read(store, PRESS)).toBeUndefined();
    });

    it("must be one we know", async () => {
      const { store } = await setup(N);
      await expect(write(store, PRESS, "both" as DoneAs)).rejects.toThrow(
        "Invalid doneAs",
      );
      expect(store.getOutbox()).toEqual([]);
    });
  });

  describe("a server that doesn't know the setting", () => {
    it("holds them, syncs the rest, and sends them after the update", async () => {
      const { store, server, engine, sync } = await setup(N - 1);
      await write(store, PRESS, "leftRight");
      await store.transaction((tx) =>
        writer.patchProfile(tx, { weightUnit: "lb" }),
      );
      await sync();
      expect(store.getOutbox().map((op) => op.entity)).toEqual([
        "exerciseSetting",
      ]);
      expect(store.getSyncErrors()).toEqual([]);
      expect(await read(store, PRESS)).toBe("leftRight");

      server.version = N;
      engine.noteServerVersion(N);
      await sync();
      expect(store.getOutbox()).toEqual([]);
      expect(server.doneAs(PRESS)).toBe("leftRight");
    });

    it("doesn't wipe settings when the server is rolled back", async () => {
      const { store, server, engine, sync } = await setup(N);
      await write(store, PRESS, "leftRight");
      await write(store, SQUAT, "once");
      await sync();
      server.version = N - 1;
      await sync();
      expect(store.getOutbox()).toEqual([]);
      expect(await read(store, PRESS)).toBe("leftRight");
      // Also when it was restored from a backup, which replaces the phone's rows.
      server.settings.clear();
      server.resetNext = true;
      await write(store, SQUAT, "each");
      await sync();
      expect(server.resetNext).toBe(false);
      expect(await read(store, PRESS)).toBe("leftRight");
      server.resetNext = true;
      await sync();

      // The update brings a full pull, and the backup had no settings.
      server.version = N;
      server.resetNext = true;
      engine.noteServerVersion(N);
      await sync();
      expect(store.getOutbox()).toEqual([]);
      expect(server.doneAs(PRESS)).toBe("leftRight");
      expect(server.doneAs(SQUAT)).toBe("each");
      expect(await read(store, PRESS)).toBe("leftRight");
    });

    it("gives settings back without undoing a change since the restore", async () => {
      const latest = "right";
      const a = await setup(N);
      const b = await setup(N, a.server);
      await write(a.store, PRESS, "leftRight");
      await write(a.store, SQUAT, "once");
      await a.sync();
      await b.sync();
      a.server.version = N - 1;
      a.server.settings.clear();
      for (const phone of [a, b]) {
        a.server.resetNext = true;
        await phone.sync();
      }
      a.server.version = N;
      a.engine.noteServerVersion(N);
      await a.sync();
      expect(a.server.doneAs(PRESS)).toBe("leftRight");
      await write(a.store, PRESS, latest);
      await a.sync();

      // B opens much later, still with the old one.
      a.server.resetNext = true;
      b.engine.noteServerVersion(N);
      await b.sync();
      await a.sync();
      for (const doneAs of [
        a.server.doneAs(PRESS),
        await read(a.store, PRESS),
        await read(b.store, PRESS),
      ])
        expect(doneAs).toBe(latest);
      expect(await read(b.store, SQUAT)).toBe("once");
      expect(b.store.getOutbox()).toEqual([]);
    });

    it("takes the server's setting when the backup still had one", async () => {
      const { store, server, engine, sync } = await setup(N);
      await write(store, PRESS, "leftRight");
      await sync();
      server.write(PRESS, "left");
      server.version = N - 1;
      server.resetNext = true;
      await sync();
      expect(await read(store, PRESS)).toBe("leftRight");
      server.version = N;
      engine.noteServerVersion(N);
      await sync();
      expect(await read(store, PRESS)).toBe("left");
      expect(server.doneAs(PRESS)).toBe("left");
    });

    it("queues nothing from a pull that stopped halfway", async () => {
      const { store, server, engine, sync } = await setup(N);
      await write(store, PRESS, "leftRight");
      await sync();
      server.version = N - 1;
      server.resetNext = true;
      await sync();
      server.settings.clear();
      server.version = N;
      server.resetNext = true;
      server.emptyPages = 1;
      server.pullsLeft = 1;
      engine.noteServerVersion(N);
      await sync();
      expect(server.emptyPages).toBe(0);
      expect(store.getOutbox()).toEqual([]);
      expect(await read(store, PRESS)).toBe("leftRight");
      // Another phone writes it before this one gets the rest.
      server.write(PRESS, "right");
      server.pullsLeft = Number.POSITIVE_INFINITY;
      await sync();
      expect(await read(store, PRESS)).toBe("right");
      expect(server.doneAs(PRESS)).toBe("right");
    });

    it("waits for the last page before it calls a setting lost", async () => {
      const { store, server, engine, sync } = await setup(N);
      await write(store, PRESS, "leftRight");
      await write(store, SQUAT, "once");
      await sync();
      server.version = N - 1;
      server.resetNext = true;
      await sync();
      server.write(PRESS, "left");
      server.settings.delete(exerciseSettingId(SAM, SQUAT));
      server.version = N;
      server.resetNext = true;
      server.emptyPages = 1;
      engine.noteServerVersion(N);
      await sync();
      expect(server.emptyPages).toBe(0);
      expect(server.doneAs(PRESS)).toBe("left");
      expect(server.doneAs(SQUAT)).toBe("once");
      expect(await read(store, PRESS)).toBe("left");
    });
  });
}
