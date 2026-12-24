import { describe, expect, it } from "vitest";
import {
  createLocalWriter,
  EXERCISE_NOTES_PROTOCOL_VERSION,
  exerciseNoteId,
  type PullExerciseNote,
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
const N = EXERCISE_NOTES_PROTOCOL_VERSION;
const AT = "2026-12-15T09:00:00.000Z";

let ids = 0;
const newId = (): Uuid =>
  `0193c8a1-0000-7000-9000-${String(++ids).padStart(12, "0")}`;

const writer = createLocalWriter({ ownerId: SAM, generateId: newId });

/** Sam's server. Before version N it rejects notes and leaves the list out. */
class FakeServer {
  notes = new Map<Uuid, PullExerciseNote>();
  offline = false;
  /** Pulls work, pushes don't. */
  pushFails = false;
  resetNext = false;
  /** Pages without notes, and more to come, before the real one. */
  emptyPages = 0;
  /** Pulls that fail once this many more have worked. */
  pullsLeft = Number.POSITIVE_INFINITY;
  pulls = 0;
  version: number;

  constructor(version: number) {
    this.version = version;
  }

  write(exerciseId: Uuid, text: string | null) {
    const id = exerciseNoteId(SAM, exerciseId);
    this.notes.set(id, { id, ownerId: SAM, updatedAt: AT, exerciseId, text });
  }

  text(exerciseId: Uuid) {
    return this.notes.get(exerciseNoteId(SAM, exerciseId))?.text;
  }

  private apply(op: SyncOp) {
    if (op.entity === "exerciseNote" && op.kind === "upsert") {
      const { exerciseId, text } = op.fields;
      if (this.version < N || op.id !== exerciseNoteId(SAM, exerciseId)) {
        return {
          opId: op.opId,
          status: "rejected" as const,
          code: "invalid" as const,
          message: "unknown entity",
          current: null,
        };
      }
      this.write(exerciseId, text);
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
        ? { exerciseNotes: early ? [] : [...this.notes.values()] }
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

export function defineExerciseNotesSuite(harness: EngineSuiteHarness): void {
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

  const write = (
    store: EngineSuiteStore,
    exerciseId: Uuid,
    text: string | null,
  ) => store.transaction((tx) => writer.setExerciseNote(tx, exerciseId, text));
  const read = (store: EngineSuiteStore, exerciseId: Uuid) =>
    store.transaction(
      async (tx) =>
        (await tx.getExerciseNote(exerciseNoteId(SAM, exerciseId)))?.text,
    );

  describe("lasting exercise notes", () => {
    it("reach the other phone, and so does clearing one", async () => {
      const a = await setup(N);
      const b = await setup(N, a.server);
      await write(a.store, PRESS, "Seat 4");
      await write(a.store, SQUAT, "Low bar");
      await a.sync();
      await b.sync();
      expect(await read(b.store, PRESS)).toBe("Seat 4");
      expect(await read(b.store, SQUAT)).toBe("Low bar");

      await write(b.store, PRESS, null);
      await b.sync();
      await a.sync();
      expect(await read(a.store, PRESS)).toBeNull();
      expect(await read(a.store, SQUAT)).toBe("Low bar");
      expect(a.store.getOutbox()).toEqual([]);
    });

    it("from two phones offline end up as one, the last one sent", async () => {
      const a = await setup(N);
      const b = await setup(N, a.server);
      a.server.offline = true;
      await write(a.store, PRESS, "From A");
      await write(b.store, PRESS, "From B");
      a.server.offline = false;
      await a.sync();
      await b.sync();
      await a.sync();
      expect(a.server.notes.size).toBe(1);
      expect(await read(a.store, PRESS)).toBe("From B");
      expect(await read(b.store, PRESS)).toBe("From B");
    });

    it("keep a waiting edit over what a pull says", async () => {
      // Written while the server was too old to take it. Once updated, the
      // server sends another phone's note in a full pull before the push.
      const { store, server, engine, sync } = await setup(N - 1);
      await write(store, PRESS, "New");
      await sync();
      server.pulls = 0;
      server.write(PRESS, "Old");
      server.version = N;
      server.pushFails = true;
      engine.noteServerVersion(N);
      await sync();
      expect(server.pulls).toBeGreaterThan(0);
      expect(await read(store, PRESS)).toBe("New");
      server.pushFails = false;
      await sync();
      expect(server.text(PRESS)).toBe("New");
    });

    it("come back whole after the server lost them", async () => {
      const { store, server, sync } = await setup(N);
      await write(store, PRESS, "Seat 4");
      await sync();
      server.notes.clear();
      await write(store, PRESS, "Seat 5");
      await sync();
      expect(store.getSyncErrors()).toEqual([]);
      expect(server.text(PRESS)).toBe("Seat 5");
    });

    it("go when a reset from a server that knows notes leaves them out", async () => {
      const { store, server, sync } = await setup(N);
      await write(store, PRESS, "Seat 4");
      await sync();
      server.notes.clear();
      server.resetNext = true;
      await sync();
      expect(await read(store, PRESS)).toBeUndefined();
    });

    it("can't be longer than the server takes", async () => {
      const { store } = await setup(N);
      await expect(write(store, PRESS, "n".repeat(2001))).rejects.toThrow(
        "at most 2000",
      );
      expect(store.getOutbox()).toEqual([]);
    });
  });

  describe("a server that doesn't know exercise notes", () => {
    it("holds them, syncs the rest, and sends them after the update", async () => {
      const { store, server, engine, sync } = await setup(N - 1);
      await write(store, PRESS, "Seat 4");
      await store.transaction((tx) =>
        writer.patchProfile(tx, { weightUnit: "lb" }),
      );
      await sync();
      expect(store.getOutbox().map((op) => op.entity)).toEqual([
        "exerciseNote",
      ]);
      expect(store.getSyncErrors()).toEqual([]);
      expect(await read(store, PRESS)).toBe("Seat 4");

      server.version = N;
      engine.noteServerVersion(N);
      await sync();
      expect(store.getOutbox()).toEqual([]);
      expect(server.text(PRESS)).toBe("Seat 4");
    });

    it("doesn't wipe notes when the server is rolled back", async () => {
      const { store, server, engine, sync } = await setup(N);
      await write(store, PRESS, "Seat 4");
      await write(store, SQUAT, "Low bar");
      await sync();
      server.version = N - 1;
      await sync();
      expect(store.getOutbox()).toEqual([]);
      expect(await read(store, PRESS)).toBe("Seat 4");
      // Also when it was restored from a backup, which replaces the phone's rows.
      server.notes.clear();
      server.resetNext = true;
      await write(store, SQUAT, "High bar");
      await sync();
      expect(server.resetNext).toBe(false);
      expect(await read(store, PRESS)).toBe("Seat 4");
      server.resetNext = true;
      await sync();

      // The update brings a full pull, and the backup had no notes.
      server.version = N;
      server.resetNext = true;
      engine.noteServerVersion(N);
      await sync();
      expect(store.getOutbox()).toEqual([]);
      expect(server.text(PRESS)).toBe("Seat 4");
      expect(server.text(SQUAT)).toBe("High bar");
      expect(await read(store, PRESS)).toBe("Seat 4");
    });

    it.each([
      ["edited", "Seat 6"],
      ["cleared", null],
    ])(
      "gives notes back without undoing one %s since the restore",
      async (_, latest) => {
        const a = await setup(N);
        const b = await setup(N, a.server);
        await write(a.store, PRESS, "Seat 4");
        await write(a.store, SQUAT, "Low bar");
        await a.sync();
        await b.sync();
        a.server.version = N - 1;
        a.server.notes.clear();
        for (const phone of [a, b]) {
          a.server.resetNext = true;
          await phone.sync();
        }
        a.server.version = N;
        a.engine.noteServerVersion(N);
        await a.sync();
        expect(a.server.text(PRESS)).toBe("Seat 4");
        await write(a.store, PRESS, latest);
        await a.sync();

        // B opens much later, still with the old text.
        a.server.resetNext = true;
        b.engine.noteServerVersion(N);
        await b.sync();
        await a.sync();
        for (const text of [
          a.server.text(PRESS),
          await read(a.store, PRESS),
          await read(b.store, PRESS),
        ])
          expect(text).toBe(latest);
        expect(await read(b.store, SQUAT)).toBe("Low bar");
        expect(b.store.getOutbox()).toEqual([]);
      },
    );

    it("takes the server's note when the backup still had one", async () => {
      const { store, server, engine, sync } = await setup(N);
      await write(store, PRESS, "Seat 4");
      await sync();
      server.write(PRESS, "Seat 5");
      server.version = N - 1;
      server.resetNext = true;
      await sync();
      expect(await read(store, PRESS)).toBe("Seat 4");
      server.version = N;
      engine.noteServerVersion(N);
      await sync();
      expect(await read(store, PRESS)).toBe("Seat 5");
      expect(server.text(PRESS)).toBe("Seat 5");
    });

    it("queues nothing from a pull that stopped halfway", async () => {
      const { store, server, engine, sync } = await setup(N);
      await write(store, PRESS, "Seat 4");
      await sync();
      server.version = N - 1;
      server.resetNext = true;
      await sync();
      server.notes.clear();
      server.version = N;
      server.resetNext = true;
      server.emptyPages = 1;
      server.pullsLeft = 1;
      engine.noteServerVersion(N);
      await sync();
      expect(server.emptyPages).toBe(0);
      expect(store.getOutbox()).toEqual([]);
      expect(await read(store, PRESS)).toBe("Seat 4");
      // Another phone writes it before this one gets the rest.
      server.write(PRESS, "Seat 6");
      server.pullsLeft = Number.POSITIVE_INFINITY;
      await sync();
      expect(await read(store, PRESS)).toBe("Seat 6");
      expect(server.text(PRESS)).toBe("Seat 6");
    });

    it("waits for the last page before it calls a note lost", async () => {
      const { store, server, engine, sync } = await setup(N);
      await write(store, PRESS, "Seat 4");
      await write(store, SQUAT, "Low bar");
      await sync();
      server.version = N - 1;
      server.resetNext = true;
      await sync();
      server.write(PRESS, "Seat 5");
      server.notes.delete(exerciseNoteId(SAM, SQUAT));
      server.version = N;
      server.resetNext = true;
      server.emptyPages = 1;
      engine.noteServerVersion(N);
      await sync();
      expect(server.emptyPages).toBe(0);
      expect(server.text(PRESS)).toBe("Seat 5");
      expect(server.text(SQUAT)).toBe("Low bar");
      expect(await read(store, PRESS)).toBe("Seat 5");
    });
  });
}
