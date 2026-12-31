import { describe, expect, it } from "vitest";
import {
  createLocalWriter,
  INBOX_ALL,
  INBOX_PROTOCOL_VERSION,
  inboxMarkId,
  markInboxSeen,
  type PullInboxMark,
  type PullResponse,
  SyncEngine,
  type SyncOp,
  type SyncTransport,
  type Uuid,
} from "../index.ts";
import type { EngineSuiteHarness, EngineSuiteStore } from "./engine.suite.ts";

const SAM: Uuid = "0193c8a1-0000-7000-8000-000000000001";
const RIA: Uuid = "0193c8a1-0000-7000-8000-000000000002";
const LEGS = "cheer:0193c8a1-0000-7000-8000-0000000000aa";
const N = INBOX_PROTOCOL_VERSION;
const NOON = Date.parse("2026-12-15T12:00:00.000Z");
const HOUR = 3_600_000;
const iso = (ms: number) => new Date(ms).toISOString();
const later = (a: string | null, b: string | null = null) =>
  a === null || (b !== null && b > a) ? b : a;

let ids = 0;
const newId = (): Uuid =>
  `0193c8a1-0000-7000-9000-${String(++ids).padStart(12, "0")}`;
const writer = createLocalWriter({ ownerId: SAM, generateId: newId });

/** Sam's server, with a clock of its own. Before version N it doesn't know marks. */
class FakeServer {
  marks = new Map<Uuid, PullInboxMark>();
  offline = false;
  resetNext = false;
  pushes = 0;
  nowMs = NOON;
  version: number;

  constructor(version: number) {
    this.version = version;
  }

  mark(key: string) {
    const row = this.marks.get(inboxMarkId(SAM, key));
    return row && [row.seenAt, row.clearedAt];
  }

  write(key: string, seenAt: string | null, clearedAt: string | null) {
    const id = inboxMarkId(SAM, key);
    const now = iso(this.nowMs);
    const cut = (at: string | null) => (at !== null && at > now ? now : at);
    const row = this.marks.get(id);
    this.marks.set(id, {
      id,
      ownerId: SAM,
      updatedAt: now,
      key,
      seenAt: later(cut(seenAt), row?.seenAt),
      clearedAt: later(cut(clearedAt), row?.clearedAt),
    });
  }

  private apply(op: SyncOp) {
    if (op.entity === "inboxMark" && op.kind === "upsert") {
      const { key, seenAt, clearedAt } = op.fields;
      if (this.version < N || op.id !== inboxMarkId(SAM, key)) {
        return {
          opId: op.opId,
          status: "rejected" as const,
          code: "invalid" as const,
          message: "unknown entity",
          current: null,
        };
      }
      this.write(key, seenAt ?? null, clearedAt ?? null);
    }
    return { opId: op.opId, status: "applied" as const };
  }

  private pull(cursor: string | null): PullResponse {
    // A pull is a request of its own, a little after the push.
    this.nowMs += 5;
    const reset = this.resetNext;
    this.resetNext = false;
    const knows = this.version >= N;
    return {
      serverTime: iso(this.nowMs),
      owners: [
        { userId: SAM, self: true, displayName: "Sam", friendsSince: null },
        {
          userId: RIA,
          self: false,
          displayName: "Ria",
          friendsSince: iso(NOON),
          ...(knows ? { invited: true } : {}),
        },
      ],
      profile: null,
      workouts: [],
      customExercises: [],
      routines: [],
      routineFolders: [],
      bodyWeights: [],
      ...(knows ? { inboxMarks: [...this.marks.values()] } : {}),
      people: [],
      deleted: [],
      cursor: cursor ?? "c",
      hasMore: false,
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
    push: async ({ ops }) => {
      if (this.offline) return this.down;
      this.pushes++;
      return {
        ok: true,
        status: 200,
        data: { rev: 1, results: ops.map((op) => this.apply(op)) },
      };
    },
    pull: async ({ cursor }) =>
      this.offline
        ? this.down
        : { ok: true, status: 200, data: this.pull(cursor) },
  };
}

export function defineInboxMarksSuite(harness: EngineSuiteHarness): void {
  async function setup(server: FakeServer, isNew = false) {
    const store = await harness.create();
    if (!isNew) {
      await store.transaction((tx) =>
        tx.setMetadata({
          firstSyncDone: true,
          lastProtocolVersion: server.version,
          cursor: "c",
          activitySeenMs: NOON - 100 * HOUR,
        }),
      );
    }
    let ms = NOON;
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
    const sync = async (cycles = 4) => {
      for (let i = 0; i < cycles; i++) {
        ms += HOUR;
        server.nowMs += 60_000;
        await engine.runCycle();
      }
    };
    return { store, engine, sync };
  }

  const set = (
    store: EngineSuiteStore,
    key: string,
    upTo: { seenMs?: number; clearedMs?: number },
  ) => store.transaction((tx) => writer.setInboxMark(tx, key, upTo));
  const read = (store: EngineSuiteStore, key: string) =>
    store.transaction(async (tx) => {
      const row = await tx.getInboxMark(inboxMarkId(SAM, key));
      return row && [row.seenMs, row.clearedMs];
    });

  describe("how far you've read", () => {
    it("reaches the other phone, field by field", async () => {
      const server = new FakeServer(N);
      const a = await setup(server);
      const b = await setup(server);
      await a.store.transaction((tx) => markInboxSeen(tx, writer, NOON - HOUR));
      await set(b.store, LEGS, { clearedMs: NOON - 2 * HOUR });
      await a.sync();
      await b.sync();
      await set(b.store, LEGS, { seenMs: NOON - 3 * HOUR });
      await b.sync();
      await a.sync();
      for (const { store } of [a, b]) {
        expect(await read(store, INBOX_ALL)).toEqual([NOON - HOUR, null]);
        expect(await read(store, LEGS)).toEqual([
          NOON - 3 * HOUR,
          NOON - 2 * HOUR,
        ]);
        expect(store.getOutbox()).toEqual([]);
        expect(store.getSyncErrors()).toEqual([]);
      }
    });

    it("never moves back, on the phone or from it", async () => {
      const server = new FakeServer(N);
      const a = await setup(server);
      const b = await setup(server);
      server.offline = true;
      await set(a.store, INBOX_ALL, { seenMs: NOON - 5 * HOUR });
      await set(b.store, INBOX_ALL, { seenMs: NOON - HOUR });
      expect(
        await set(b.store, INBOX_ALL, { seenMs: NOON - 2 * HOUR }),
      ).toBeNull();
      expect(b.store.getOutbox()).toHaveLength(1);
      server.offline = false;
      await b.sync();
      await a.sync();
      expect(server.mark(INBOX_ALL)).toEqual([iso(NOON - HOUR), null]);
      expect(await read(a.store, INBOX_ALL)).toEqual([NOON - HOUR, null]);
    });

    it("sends what was read on an older server while an op waited", async () => {
      const server = new FakeServer(N);
      const { store, engine, sync } = await setup(server);
      await set(store, INBOX_ALL, { seenMs: NOON - 5 * HOUR });
      await sync();
      server.offline = true;
      await set(store, INBOX_ALL, { seenMs: NOON - 4 * HOUR });
      expect(store.getOutbox()).toHaveLength(1);
      server.offline = false;
      server.version = N - 1;
      await sync();
      await set(store, INBOX_ALL, { seenMs: NOON - 3 * HOUR });
      expect(store.getOutbox()).toHaveLength(1);
      server.version = N;
      engine.noteServerVersion(N);
      await sync(6);
      expect(server.mark(INBOX_ALL)).toEqual([iso(NOON - 3 * HOUR), null]);
      expect(await read(store, INBOX_ALL)).toEqual([NOON - 3 * HOUR, null]);
      expect(store.getOutbox()).toEqual([]);
    });

    it("takes only times, in whole milliseconds", async () => {
      const server = new FakeServer(N);
      const { store, sync } = await setup(server);
      for (const seenMs of [Number.NaN, Number.POSITIVE_INFINITY])
        await expect(set(store, LEGS, { seenMs })).rejects.toThrow(
          "Invalid time",
        );
      await set(store, LEGS, { seenMs: NOON - HOUR + 0.5 });
      expect(await set(store, LEGS, { seenMs: NOON - HOUR + 0.7 })).toBeNull();
      await sync();
      expect(await read(store, LEGS)).toEqual([NOON - HOUR, null]);
      expect(server.pushes).toBe(1);
    });

    it("settles when the time is ahead of the server's clock", async () => {
      const server = new FakeServer(N);
      const { store, sync } = await setup(server);
      await set(store, LEGS, { clearedMs: NOON + 500 * HOUR });
      await sync();
      const pushes = server.pushes;
      await sync(6);
      expect(server.pushes).toBe(pushes);
      expect(store.getOutbox()).toEqual([]);
      expect(server.mark(LEGS)?.[1]).not.toBeNull();
      // The phone takes the cut too, or it would hide what comes next.
      const cleared = (await read(store, LEGS))?.[1];
      expect(cleared).toBeLessThanOrEqual(server.nowMs);
      expect(cleared).toBeGreaterThan(NOON);
    });

    it("starts a new phone where another one left off", async () => {
      const server = new FakeServer(N);
      server.write(INBOX_ALL, iso(NOON - 9 * HOUR), null);
      const known = await setup(server, true);
      await known.sync();
      expect(known.store.getMetadata().activitySeenMs).toBe(NOON - 9 * HOUR);

      // Without one, what's there when it first catches up isn't new.
      server.marks.clear();
      const first = await setup(server, true);
      await first.sync(1);
      expect(first.store.getMetadata().activitySeenMs).toBe(server.nowMs);
    });

    it("needs a key the server takes", async () => {
      const { store } = await setup(new FakeServer(N));
      for (const key of ["", "a b", "é", "a".repeat(101)]) {
        await expect(set(store, key, { seenMs: NOON })).rejects.toThrow(
          "Invalid inbox key",
        );
      }
      expect(store.getOutbox()).toEqual([]);
    });

    it("keeps who accepted your invite", async () => {
      const server = new FakeServer(N - 1);
      const { store, engine, sync } = await setup(server);
      await sync();
      const invited = () =>
        store.getMetadata().owners.find((o) => !o.self)?.invited;
      expect(invited()).toBeUndefined();
      server.version = N;
      engine.noteServerVersion(N);
      await sync();
      expect(invited()).toBe(true);
    });
  });

  describe("a server that doesn't know inbox marks", () => {
    it("queues nothing, and gets the latest after the update", async () => {
      const server = new FakeServer(N - 1);
      const { store, engine, sync } = await setup(server);
      for (const h of [5, 4, 3]) {
        await set(store, INBOX_ALL, { seenMs: NOON - h * HOUR });
        await sync();
      }
      await set(store, LEGS, { clearedMs: NOON - 2 * HOUR });
      expect(store.getOutbox()).toEqual([]);
      expect(await read(store, INBOX_ALL)).toEqual([NOON - 3 * HOUR, null]);

      server.version = N;
      // Another phone got there first, with an older time.
      server.write(INBOX_ALL, iso(NOON - 8 * HOUR), null);
      engine.noteServerVersion(N);
      await sync();
      expect(server.mark(INBOX_ALL)).toEqual([iso(NOON - 3 * HOUR), null]);
      expect(server.mark(LEGS)).toEqual([null, iso(NOON - 2 * HOUR)]);
      expect(store.getOutbox()).toEqual([]);
      const pushes = server.pushes;
      await sync();
      expect(server.pushes).toBe(pushes);
    });

    it("keeps them through a rollback, and gives a restored server them back", async () => {
      const server = new FakeServer(N);
      const { store, engine, sync } = await setup(server);
      await set(store, INBOX_ALL, { seenMs: NOON - 5 * HOUR });
      await sync();
      server.version = N - 1;
      server.resetNext = true;
      await sync();
      await set(store, INBOX_ALL, { seenMs: NOON - 4 * HOUR });
      expect(store.getOutbox()).toEqual([]);
      server.marks.clear();
      server.version = N;
      server.resetNext = true;
      engine.noteServerVersion(N);
      await sync();
      expect(server.mark(INBOX_ALL)).toEqual([iso(NOON - 4 * HOUR), null]);

      // Also one restored while it was old, which then says no reset.
      server.version = N - 1;
      engine.noteServerVersion(N - 1);
      await sync();
      server.marks.clear();
      server.version = N;
      engine.noteServerVersion(N);
      await sync();
      expect(server.mark(INBOX_ALL)).toEqual([iso(NOON - 4 * HOUR), null]);

      // And one that knew marks all along and lost them.
      server.marks.clear();
      server.resetNext = true;
      await sync();
      expect(server.mark(INBOX_ALL)).toEqual([iso(NOON - 4 * HOUR), null]);
      expect(await read(store, INBOX_ALL)).toEqual([NOON - 4 * HOUR, null]);
      expect(store.getOutbox()).toEqual([]);
    });
  });
}
