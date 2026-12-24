import { describe, expect, it } from "vitest";
import {
  createLocalWriter,
  newWorkoutPrivacy,
  PRIVATE_DEFAULT_PROTOCOL_VERSION,
  type PullProfile,
  type PullResponse,
  SyncEngine,
  type SyncOp,
  type SyncTransport,
  setWorkoutPrivate,
  type Uuid,
} from "../index.ts";
import type { EngineSuiteHarness, EngineSuiteStore } from "./engine.suite.ts";

const SAM: Uuid = "0193c8a1-0000-7000-8000-000000000001";
const N = PRIVATE_DEFAULT_PROTOCOL_VERSION;
const AT = "2026-12-15T09:00:00.000Z";

let ids = 0;
const newId = (): Uuid =>
  `0193c8a1-0000-7000-8000-${String(++ids).padStart(12, "0")}`;

const writer = createLocalWriter({ ownerId: SAM, generateId: newId });

/** Sam's server. It notes every workout a friend could have pulled after any single op. */
class FakeServer {
  privateByDefault = false;
  offline = false;
  /** Pulls work, pushes don't. */
  pushFails = false;
  /** How often it told a phone what the default is. */
  toldDefault = 0;
  /** The next pull answers with a reset, as after a restore from a backup. */
  resetNext = false;
  seenByFriends = new Set<Uuid>();
  private hidden = new Map<Uuid, boolean>();
  private done = new Set<Uuid>();

  version: number;

  constructor(version: number) {
    this.version = version;
  }

  isPrivate(id: Uuid) {
    return this.hidden.get(id);
  }

  private apply(op: SyncOp) {
    if (this.done.has(op.opId))
      return { opId: op.opId, status: "duplicate" as const };
    const fields = (op.kind === "upsert" ? op.fields : {}) as Record<
      string,
      unknown
    >;
    if ("privateByDefault" in fields) {
      if (this.version < N) {
        return {
          opId: op.opId,
          status: "rejected" as const,
          code: "invalid" as const,
          message: "unknown field privateByDefault",
          current: null,
        };
      }
      this.privateByDefault = fields.privateByDefault as boolean;
    }
    if (op.entity === "workout") {
      // A create that doesn't say follows the default, as on the real one.
      const before = this.hidden.get(op.id) ?? this.privateByDefault;
      const now = (fields.private as boolean | undefined) ?? before;
      this.hidden.set(op.id, now);
      if (!now) this.seenByFriends.add(op.id);
    }
    this.done.add(op.opId);
    return { opId: op.opId, status: "applied" as const };
  }

  private pull(cursor: string | null): PullResponse {
    if (this.version >= N) this.toldDefault++;
    const profile: PullProfile = {
      id: SAM,
      displayName: "Sam",
      weightUnit: "kg",
      updatedAt: AT,
      ...(this.version >= N ? { privateByDefault: this.privateByDefault } : {}),
    };
    const reset = this.resetNext;
    this.resetNext = false;
    return {
      serverTime: AT,
      owners: [
        { userId: SAM, self: true, displayName: "Sam", friendsSince: null },
      ],
      profile,
      workouts: [],
      customExercises: [],
      routines: [],
      routineFolders: [],
      bodyWeights: [],
      people: [],
      deleted: [],
      cursor: cursor ?? "c",
      hasMore: false,
      reset,
    };
  }

  private down = {
    ok: false,
    kind: "network",
    message: "offline",
  } as const;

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
    push: async ({ ops }) => {
      if (this.offline || this.pushFails) return this.down;
      const results = ops.map((op) => this.apply(op));
      return { ok: true, status: 200, data: { rev: 1, results } };
    },
    pull: async ({ cursor }) =>
      this.offline
        ? this.down
        : { ok: true, status: 200, data: this.pull(cursor) },
  };
}

export function definePrivateDefaultSuite(harness: EngineSuiteHarness): void {
  /** A phone that has synced on `lastProtocolVersion`, or a new one with null. */
  async function setup(
    serverVersion: number,
    lastProtocolVersion: number | null = serverVersion,
  ) {
    const store = await harness.create();
    const server = new FakeServer(serverVersion);
    if (lastProtocolVersion !== null) {
      await store.transaction((tx) =>
        tx.setMetadata({
          firstSyncDone: true,
          lastProtocolVersion,
          cursor: "c",
        }),
      );
    }
    let ms = Date.parse(AT);
    const engine = new SyncEngine({
      store,
      transport: server.transport,
      protocolVersion: N,
      selfUserId: SAM,
      generateId: newId,
      // Each cycle runs well past any backoff.
      now: () => ms,
      scheduler: { setTimeout: () => 1, clearTimeout: () => {} },
      recomputePrs: async () => {},
      maxPushOps: 2,
    });
    const sync = async (cycles = 6) => {
      for (let i = 0; i < cycles; i++) {
        ms += 3_600_000;
        await engine.runCycle();
      }
    };
    return { store, server, engine, sync };
  }

  const setDefault = (store: EngineSuiteStore, privateByDefault: boolean) =>
    store.transaction((tx) => writer.patchProfile(tx, { privateByDefault }));
  const defaultOf = (store: EngineSuiteStore) =>
    store.transaction(async (tx) => {
      const profile = await tx.getProfile(SAM);
      return profile?.privateByDefault ?? false;
    });

  /** Starts a workout as the app does, and logs one set in it. */
  const start = async (
    store: EngineSuiteStore,
    fields: { private?: boolean } = {},
  ) => {
    const id = newId();
    const entryId = newId();
    await store.transaction(async (tx) => {
      await writer.createWorkout(tx, id, {
        title: "Workout",
        startedAt: AT,
        ...(await newWorkoutPrivacy(tx, SAM)),
        ...fields,
      });
      await writer.createEntry(tx, entryId, {
        workoutId: id,
        exerciseId: "bench-press",
        position: 0,
      });
      await writer.createSet(tx, newId(), {
        workoutId: id,
        entryId,
        position: 0,
        reps: 5,
        weightG: 60_000,
        completedAt: AT,
      });
    });
    return id;
  };

  describe("the default for who can see new workouts", () => {
    it("is Friends until someone says otherwise, and the create leaves it to the server", async () => {
      const { store } = await setup(N);
      expect(await defaultOf(store)).toBe(false);
      const id = await start(store);
      expect(store.getWorkout(id)?.private).toBe(false);
      expect(store.getOutbox()[0]?.fields).not.toHaveProperty("private");
    });

    it("hides every new workout from its first op, and leaves the others", async () => {
      const { store, server, sync } = await setup(N);
      const before = await start(store);
      await setDefault(store, true);
      const after = await start(store);
      const once = await start(store, { private: false });
      await setDefault(store, false);
      const last = await start(store);
      await sync();
      expect(store.getOutbox()).toEqual([]);
      expect(server.seenByFriends).toEqual(new Set([before, once, last]));
      expect(server.isPrivate(after)).toBe(true);
      expect(store.getWorkout(before)?.private).toBe(false);
      expect(store.getWorkout(after)?.private).toBe(true);
      expect(server.privateByDefault).toBe(false);
    });

    it("reaches the other phone", async () => {
      const { store, server, sync } = await setup(N);
      await setDefault(store, true);
      await sync();
      expect(server.privateByDefault).toBe(true);
      const other = await setup(N, null);
      other.server.privateByDefault = true;
      await other.sync();
      expect(await defaultOf(other.store)).toBe(true);
      other.server.privateByDefault = false;
      await other.sync();
      expect(await defaultOf(other.store)).toBe(false);
    });

    it("is hidden from the first moment on a phone that hasn't heard yet", async () => {
      for (const last of [null, N - 1, N]) {
        const { store, server, sync } = await setup(N, last);
        server.offline = true;
        server.privateByDefault = true;
        const id = await start(store);
        await sync(2);
        server.offline = false;
        await sync();
        expect(store.getOutbox()).toEqual([]);
        expect(server.isPrivate(id)).toBe(true);
        expect(server.seenByFriends.size).toBe(0);
      }
    });

    it("shares a workout you chose to share on a phone that hasn't heard yet", async () => {
      const { store, server, sync } = await setup(N);
      server.privateByDefault = true;
      const id = await start(store);
      await store.transaction((tx) => setWorkoutPrivate(tx, writer, id, false));
      await sync();
      expect(store.getOutbox()).toEqual([]);
      expect(server.isPrivate(id)).toBe(false);
    });

    it("keeps a waiting change over what a pull says", async () => {
      // Set while the server was too old to take it. Once updated, the server
      // says Friends in a full pull that comes before the push.
      const { store, server, engine, sync } = await setup(N - 1);
      await setDefault(store, true);
      await sync();
      server.version = N;
      server.pushFails = true;
      engine.noteServerVersion(N);
      await sync();
      expect(server.toldDefault).toBeGreaterThan(0);
      expect(server.privateByDefault).toBe(false);
      expect(await defaultOf(store)).toBe(true);

      const id = await start(store);
      server.pushFails = false;
      await sync();
      expect(server.privateByDefault).toBe(true);
      expect(server.isPrivate(id)).toBe(true);
      expect(server.seenByFriends.size).toBe(0);
    });

    it("refuses a patch that mixes it with older fields", async () => {
      const { store } = await setup(N);
      await expect(
        store.transaction((tx) =>
          writer.patchProfile(tx, { displayName: "S", privateByDefault: true }),
        ),
      ).rejects.toThrow("on its own");
      expect(store.getOutbox()).toEqual([]);
    });
  });

  describe("a server that doesn't know the default", () => {
    it("holds the setting, still hides new workouts, and sends it after the update", async () => {
      const { store, server, engine, sync } = await setup(N - 1);
      await setDefault(store, true);
      await store.transaction((tx) =>
        writer.patchProfile(tx, { weightUnit: "lb" }),
      );
      const id = await start(store);
      await sync();
      expect(store.getOutbox().map((op) => op.fields)).toEqual([
        { privateByDefault: true },
      ]);
      expect(store.getSyncErrors()).toEqual([]);
      expect(await defaultOf(store)).toBe(true);
      expect(server.seenByFriends.size).toBe(0);
      expect(server.isPrivate(id)).toBe(true);

      server.version = N;
      engine.noteServerVersion(N);
      await sync();
      expect(server.privateByDefault).toBe(true);
      expect(await defaultOf(store)).toBe(true);
      expect(store.getOutbox()).toEqual([]);
    });

    it("keeps a known default when the server is rolled back", async () => {
      const { store, server, sync } = await setup(N);
      await setDefault(store, true);
      await sync();
      server.version = N - 1;
      await sync();
      expect(await defaultOf(store)).toBe(true);
      // Also when it was restored from a backup, which replaces the phone's rows.
      server.resetNext = true;
      await sync();
      expect(server.resetNext).toBe(false);
      expect(await defaultOf(store)).toBe(true);
      const id = await start(store);
      await sync();
      expect(server.isPrivate(id)).toBe(true);
      expect(server.seenByFriends.size).toBe(0);
    });
  });
}
