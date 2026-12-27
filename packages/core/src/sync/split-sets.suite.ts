import { describe, expect, it } from "vitest";
import {
  applyPullPageInTx,
  createLocalWriter,
  EVEN_SET,
  type PullResponse,
  type PullRoutine,
  type PullWorkoutSet,
  type RoutineRightSide,
  type SetPatch,
  SPLIT_SETS_PROTOCOL_VERSION,
  type StoredWorkoutSet,
  SyncEngine,
  type SyncOp,
  type SyncTransport,
  type Uuid,
} from "../index.ts";
import type { EngineSuiteHarness, EngineSuiteStore } from "./engine.suite.ts";

const SAM: Uuid = "0193c8a1-0000-7000-8000-000000000001";
const CURL: Uuid = "0193c8a1-0000-7000-8000-0000000000c1";
const N = SPLIT_SETS_PROTOCOL_VERSION;
const AT = "2026-12-15T09:00:00.000Z";
const LEFT = "2026-12-15T09:05:00.000Z";
const RIGHT = "2026-12-15T09:06:00.000Z";
const SPLIT_FIELDS = Object.keys(EVEN_SET);

let ids = 0;
const newId = (): Uuid =>
  `0193c8a1-0000-7000-8000-${String(++ids).padStart(12, "0")}`;

const writer = createLocalWriter({ ownerId: SAM, generateId: newId });

type Row = Record<string, unknown> & { id: Uuid };

/** Sam's server at any version. It rejects fields it doesn't know, like the real one. */
class FakeServer {
  version: number;
  workout: Row | null = null;
  entry: Row | null = null;
  sets = new Map<Uuid, Row>();
  routines = new Map<Uuid, Row>();
  deleted: PullResponse["deleted"] = [];
  applied: SyncOp[] = [];

  constructor(version: number) {
    this.version = version;
  }

  private apply(op: SyncOp) {
    const fields = (op.kind === "upsert" ? op.fields : {}) as Record<
      string,
      unknown
    >;
    const late = Object.keys(fields).find((key) =>
      [...SPLIT_FIELDS, "rightSides"].includes(key),
    );
    if (late && this.version < N) {
      return {
        opId: op.opId,
        status: "rejected" as const,
        code: "invalid" as const,
        message: `unknown field ${late}`,
        current: null,
      };
    }
    const row = { id: op.id, ...fields };
    if (op.entity === "workout") this.workout = { ...this.workout, ...row };
    if (op.entity === "exerciseEntry") this.entry = { ...this.entry, ...row };
    const rows = op.entity === "routine" ? this.routines : this.sets;
    if (op.kind === "delete") rows.delete(op.id);
    else if (op.entity === "set" || op.entity === "routine") {
      rows.set(op.id, { ...rows.get(op.id), ...row });
    }
    this.applied.push(op);
    return { opId: op.opId, status: "applied" as const };
  }

  private pull(cursor: string | null): PullResponse {
    const sets = [...this.sets.values()].map((set) => ({
      type: "normal",
      weightG: null,
      reps: null,
      durationS: null,
      distanceM: null,
      rpe: null,
      completedAt: null,
      prKinds: [],
      ...(this.version >= N ? EVEN_SET : {}),
      ...set,
    })) as unknown as PullWorkoutSet[];
    return {
      serverTime: AT,
      owners: [
        { userId: SAM, self: true, displayName: "Sam", friendsSince: null },
      ],
      profile: null,
      workouts:
        this.workout && this.entry
          ? [
              {
                id: this.workout.id,
                ownerId: SAM,
                updatedAt: AT,
                title: "Arms",
                notes: null,
                startedAt: AT,
                finishedAt: null,
                routineId: null,
                source: "app",
                private: false,
                reactions: [],
                comments: [],
                entries: [
                  {
                    id: this.entry.id,
                    exerciseId: CURL,
                    position: 0,
                    supersetGroup: null,
                    restSeconds: null,
                    notes: null,
                    sides: null,
                    sets,
                  },
                ],
              },
            ]
          : [],
      customExercises: [],
      routines: [...this.routines.values()].map((r) => ({
        ownerId: SAM,
        updatedAt: AT,
        folderId: null,
        notes: null,
        weekdays: [],
        ...(this.version >= N ? { rightSides: [] } : {}),
        ...r,
      })) as unknown as PullRoutine[],
      routineFolders: [],
      bodyWeights: [],
      people: [],
      deleted: cursor === null ? [] : this.deleted,
      cursor: "c",
      hasMore: false,
      reset: false,
    };
  }

  transport: SyncTransport = {
    getMeta: async () => ({
      ok: true,
      status: 200,
      data: {
        version: "0.0.0",
        commit: "test",
        protocolVersion: this.version,
        minProtocolVersion: 1,
      },
    }),
    push: async ({ ops }) => ({
      ok: true,
      status: 200,
      data: { rev: 1, results: ops.map((op) => this.apply(op)) },
    }),
    pull: async ({ cursor }) => ({
      ok: true,
      status: 200,
      data: this.pull(cursor),
    }),
  };
}

export function defineSplitSetsSuite(harness: EngineSuiteHarness): void {
  async function phone(server: FakeServer) {
    const store = await harness.create();
    await store.transaction((tx) =>
      tx.setMetadata({
        firstSyncDone: true,
        lastProtocolVersion: server.version,
        cursor: "c",
      }),
    );
    return app(server, store, N);
  }

  /** An app that speaks `protocolVersion`, on a phone's store. */
  function app(
    server: FakeServer,
    store: EngineSuiteStore,
    protocolVersion: number,
  ) {
    let ms = Date.parse(AT);
    const engine = new SyncEngine({
      store,
      transport: server.transport,
      protocolVersion,
      selfUserId: SAM,
      generateId: newId,
      now: () => ms,
      scheduler: { setTimeout: () => 1, clearTimeout: () => {} },
      recomputePrs: async () => {},
    });
    const runCycle = () => {
      ms += 24 * 60 * 60 * 1000; // past any wait for a retry
      return engine.runCycle();
    };
    return {
      store,
      runCycle,
      sync: async () => {
        expect(await runCycle()).toEqual(
          expect.objectContaining({ status: "ok" }),
        );
        expect(store.getSyncErrors()).toEqual([]);
      },
    };
  }

  /** A phone and its server, with one planned curl set that both have. */
  async function setup(version: number) {
    const server = new FakeServer(version);
    const { store, runCycle, sync } = await phone(server);
    const [workoutId, entryId, id] = [newId(), newId(), newId()];
    await store.transaction(async (tx) => {
      await writer.createWorkout(tx, workoutId, {
        title: "Arms",
        startedAt: AT,
      });
      await writer.createEntry(tx, entryId, {
        workoutId,
        exerciseId: CURL,
        position: 0,
      });
      await writer.createSet(tx, id, {
        workoutId,
        entryId,
        position: 0,
        weightG: 20_000,
        reps: 8,
      });
    });
    await sync();
    server.applied = [];
    const patch = (fields: SetPatch) =>
      store.transaction((tx) => writer.patchSet(tx, id, fields));
    /** Logs the left, then the right with a record. */
    const logBoth = async () => {
      await patch({
        weightG: 20_000,
        reps: 8,
        completedAt: LEFT,
        side: "left",
        otherWeightG: 18_000,
        otherReps: 7,
        otherCompletedAt: null,
        prKinds: [],
      });
      await patch({ otherCompletedAt: RIGHT, prKinds: ["volume"] });
    };
    return {
      server,
      store,
      runCycle,
      sync,
      workoutId,
      entryId,
      id,
      patch,
      logBoth,
    };
  }

  const setOf = (store: EngineSuiteStore, id: Uuid) =>
    store.transaction((tx) => tx.getSet(id));
  const waiting = (store: EngineSuiteStore) =>
    store.getOutbox().map((op) => op.fields);
  const both: Partial<StoredWorkoutSet> = {
    weightG: 20_000,
    reps: 8,
    completedAt: LEFT,
    side: "left",
    otherWeightG: 18_000,
    otherReps: 7,
    otherCompletedAt: RIGHT,
    prKinds: ["volume"],
  };

  describe("split sets", () => {
    it("syncs both sides to another device", async () => {
      const { server, sync, store, id, logBoth } = await setup(N);
      expect(await setOf(store, id)).toMatchObject(EVEN_SET);
      await logBoth();
      await sync();
      expect(store.getOutbox()).toEqual([]);
      expect(await setOf(store, id)).toMatchObject(both);

      const other = await phone(server);
      await other.sync();
      expect(await setOf(other.store, id)).toMatchObject(both);
    });

    it("sends the record with the side that earned it", async () => {
      const { server, sync, logBoth } = await setup(N);
      await logBoth();
      await sync();
      expect(
        server.applied.map((op) => op.kind === "upsert" && op.fields),
      ).toEqual([
        { weightG: 20_000, reps: 8, completedAt: LEFT, prKinds: [] },
        {
          side: "left",
          otherWeightG: 18_000,
          otherReps: 7,
          otherCompletedAt: null,
        },
        { otherCompletedAt: RIGHT, prKinds: ["volume"] },
      ]);
    });

    it("sends the record with the second side when the effort changes too", async () => {
      const { server, sync, patch, logBoth } = await setup(N);
      await logBoth();
      await sync();
      server.applied = [];
      await patch({ otherReps: 9, rpe: 9, prKinds: ["reps"] });
      await sync();
      expect(server.applied.map((op) => "fields" in op && op.fields)).toEqual([
        { rpe: 9 },
        { otherReps: 9, prKinds: ["reps"] },
      ]);
    });

    it("creates a set with both sides, and no second op for an even one", async () => {
      const { store, workoutId, entryId } = await setup(N);
      const create = async (fields: SetPatch) => {
        const id = newId();
        await store.transaction((tx) =>
          writer.createSet(tx, id, {
            workoutId,
            entryId,
            position: 1,
            ...fields,
          }),
        );
        const ops = store.getOutbox().filter((op) => op.rowId === id);
        return { id, ops: ops.map((op) => [op.minProtocol, op.fields]) };
      };
      const split = await create({
        weightG: 1000,
        side: "rightOnly",
        prKinds: ["weight"],
      });
      expect(await setOf(store, split.id)).toMatchObject({
        weightG: 1000,
        side: "rightOnly",
      });
      expect(split.ops).toEqual([
        [
          undefined,
          {
            workoutId,
            entryId,
            position: 1,
            weightG: 1000,
            prKinds: ["weight"],
          },
        ],
        [N, { side: "rightOnly" }],
      ]);
      expect((await create({ ...EVEN_SET })).ops).toHaveLength(1);
    });

    it("refuses values the server would", async () => {
      const { store, id, patch } = await setup(N);
      for (const bad of [
        { side: "both" },
        { otherReps: -1 },
        { otherReps: 1.5 },
        { otherWeightG: 1_000_001 },
      ]) {
        await expect(patch(bad as SetPatch)).rejects.toThrow();
      }
      expect(await setOf(store, id)).toMatchObject(EVEN_SET);
      expect(store.getOutbox()).toEqual([]);
    });
  });

  describe("split sets on a server one version older", () => {
    it("syncs the first side, and the rest once the server is updated", async () => {
      const { server, store, sync, id, logBoth } = await setup(N - 1);
      await logBoth();
      await sync();
      await sync();
      expect(server.sets.get(id)).toMatchObject({
        weightG: 20_000,
        completedAt: LEFT,
        prKinds: [],
      });
      expect(server.sets.get(id)).not.toHaveProperty("side");
      expect(store.getOutbox()).toHaveLength(2);
      expect(await setOf(store, id)).toMatchObject(both);

      server.version = N;
      await sync(); // hears of the new version
      await sync(); // sends what waited for it
      expect(store.getOutbox()).toEqual([]);
      expect(server.sets.get(id)).toMatchObject(both);
      expect(await setOf(store, id)).toMatchObject(both);
    });

    it("gets the split fields of rows an older app pulled, once the app is updated", async () => {
      const { server, sync, id, logBoth } = await setup(N);
      await logBoth();
      await sync();

      // An older app on another phone drops the fields it doesn't know. The
      // server sends rows again only without a cursor, as nothing changes.
      const store = await harness.create();
      const { pull } = server.transport;
      const strip = (res: Awaited<ReturnType<typeof pull>>) => {
        if (!res.ok) return res;
        const data = structuredClone(res.data);
        for (const set of data.workouts.flatMap((w) =>
          w.entries.flatMap((e) => e.sets),
        )) {
          for (const key of SPLIT_FIELDS) Reflect.deleteProperty(set, key);
        }
        return { ...res, data };
      };
      server.transport.pull = async (req, options) =>
        strip(await pull(req, options));
      await app(server, store, N - 1).sync();
      expect(await setOf(store, id)).toMatchObject({
        weightG: 20_000,
        completedAt: LEFT,
        ...EVEN_SET,
      });
      expect(store.getMetadata().lastProtocolVersion).toBe(N - 1);

      server.transport.pull = async (req, options) => {
        const res = await pull(req, options);
        return res.ok && req.cursor !== null
          ? { ...res, data: { ...res.data, workouts: [] } }
          : res;
      };
      await app(server, store, N).sync();
      expect(await setOf(store, id)).toMatchObject(both);
    });

    it("keeps both sides that already synced when a server is rolled back", async () => {
      const { server, store, sync, id, logBoth } = await setup(N);
      await logBoth();
      await sync();
      server.version = N - 1;
      const row = server.sets.get(id);
      if (!row) throw new Error("expected the set on the server");
      for (const key of SPLIT_FIELDS) delete row[key];
      await sync();
      expect(await setOf(store, id)).toMatchObject(both);
    });

    it("doesn't bring an old badge back with a waiting op", async () => {
      const { server, store, sync, id, patch, logBoth } = await setup(N - 1);
      await logBoth();
      await patch({ prKinds: ["volume", "oneRm"] });
      await sync();
      expect(waiting(store).at(-1)).toEqual({
        otherCompletedAt: RIGHT,
        prKinds: ["volume", "oneRm"],
      });
      await patch({ prKinds: [] });
      server.version = N;
      await sync(); // hears of the new version
      await sync(); // sends what waited for it
      expect(server.sets.get(id)).toMatchObject({ ...both, prKinds: [] });
    });

    it("doesn't change a badge the set got after it was joined", async () => {
      const { server, store, sync, id, patch, logBoth } = await setup(N - 1);
      await logBoth();
      await patch({ otherCompletedAt: null, prKinds: [] });
      await patch({ completedAt: null });
      await patch({ ...EVEN_SET });
      expect(waiting(store).filter((f) => f && "prKinds" in f)).toEqual([
        { weightG: 20_000, reps: 8, completedAt: LEFT, prKinds: [] },
        { prKinds: [] },
      ]);
      await patch({ completedAt: RIGHT, prKinds: ["weight"] });
      await sync();
      server.version = N;
      await sync(); // hears of the new version
      await sync(); // sends what waited for it
      const joined = { ...EVEN_SET, completedAt: RIGHT, prKinds: ["weight"] };
      expect(server.sets.get(id)).toMatchObject(joined);
      expect(await setOf(store, id)).toMatchObject(joined);
    });

    it("never makes an even set's badge wait", async () => {
      const { store, sync, patch } = await setup(N - 1);
      await patch({
        ...EVEN_SET,
        completedAt: LEFT,
        prKinds: ["weight"],
      });
      await patch({ ...EVEN_SET, prKinds: [] });
      await sync();
      for (const fields of waiting(store)) {
        expect(fields).not.toHaveProperty("prKinds");
      }
    });

    it("keeps a set whose create hasn't gone out, though the server lacks it", async () => {
      const { server, store, sync, workoutId, entryId } = await setup(N - 1);
      const id = newId();
      const { pull } = server.transport;
      server.transport.pull = async (request, options) => {
        // Logged while the pull is on its way back.
        server.transport.pull = pull;
        const page = await pull(request, options);
        await store.transaction((tx) =>
          writer.createSet(tx, id, {
            workoutId,
            entryId,
            position: 1,
            completedAt: LEFT,
            side: "left",
            otherReps: 9,
          }),
        );
        return page;
      };
      await sync();
      expect(await setOf(store, id)).toMatchObject({ otherReps: 9 });
      await sync();
      expect(server.sets.has(id)).toBe(true);
      expect(waiting(store)).toHaveLength(1);
    });

    it("drops the waiting ops of a deleted set, exercise or workout", async () => {
      for (const entity of ["set", "exerciseEntry", "workout"] as const) {
        const { store, sync, workoutId, entryId, id, logBoth } = await setup(
          N - 1,
        );
        await logBoth();
        await sync();
        expect(store.getOutbox()).toHaveLength(2);
        const rowId = { set: id, exerciseEntry: entryId, workout: workoutId };
        await store.transaction((tx) =>
          writer.deleteRow(tx, entity, rowId[entity]),
        );
        expect(store.getOutbox().map((op) => op.kind)).toEqual(["delete"]);
      }
    });

    it("lets another device delete a set that only has waiting ops", async () => {
      const { server, store, sync, id, logBoth } = await setup(N - 1);
      await logBoth();
      await sync();
      server.sets.delete(id);
      await sync();
      expect(await setOf(store, id)).toBeNull();
      expect(store.getOutbox()).toEqual([]);
    });

    it.each([
      ["keeps", "without its workout", true],
      ["drops", "with its workout but not the set", false],
    ])(
      "%s a set with waiting ops when a reset comes %s",
      async (_, __, kept) => {
        const { server, store, sync, id, logBoth } = await setup(N - 1);
        await logBoth();
        await sync();
        if (kept) server.workout = null;
        server.sets.delete(id);
        const { pull } = server.transport;
        server.transport.pull = async (request, options) => {
          const page = await pull(request, options);
          return page.ok
            ? { ...page, data: { ...page.data, reset: true } }
            : page;
        };
        await sync();
        if (kept) expect(await setOf(store, id)).toMatchObject(both);
        else expect(await setOf(store, id)).toBeNull();
        expect(store.getOutbox().some((op) => op.rowId === id)).toBe(kept);
      },
    );

    it("lets a rejected op's snapshot delete such a set too", async () => {
      const { server, store, runCycle, sync, workoutId, entryId, id, logBoth } =
        await setup(N - 1);
      const gone = newId();
      await store.transaction((tx) =>
        writer.createSet(tx, gone, {
          workoutId,
          entryId,
          position: 1,
          completedAt: LEFT,
          side: "left",
          otherReps: 9,
        }),
      );
      await sync();
      // Another device deletes one set, and the server refuses an edit of the other.
      server.sets.delete(gone);
      const { push, pull } = server.transport;
      server.transport.push = async (request, options) => {
        const page = await pull({ cursor: "c" } as never, options);
        const current = page.ok ? page.data.workouts[0] : null;
        return {
          ok: true,
          status: 200,
          data: {
            rev: 1,
            results: request.ops.map((op) => ({
              opId: op.opId,
              status: "rejected" as const,
              code: "invalid" as const,
              message: "no",
              current,
            })),
          },
        } as Awaited<ReturnType<typeof push>>;
      };
      // Offline for the pull, so only the snapshot can remove the set.
      server.transport.pull = async () => ({
        ok: false,
        kind: "network",
        message: "offline",
      });
      await logBoth();
      expect(await runCycle()).toMatchObject({
        status: "backoff",
        reason: "offline",
      });
      expect(await setOf(store, id)).not.toBeNull();
      expect(await setOf(store, gone)).toBeNull();
      expect(store.getOutbox().some((op) => op.rowId === gone)).toBe(false);
    });

    it("lets another device delete a workout whose sets only have waiting ops", async () => {
      const { server, store, sync, workoutId, logBoth } = await setup(N - 1);
      await logBoth();
      await sync();
      server.workout = null;
      server.deleted = [{ entity: "workout", id: workoutId, ownerId: SAM }];
      await sync();
      expect(
        await store.transaction((tx) => tx.getWorkout(workoutId)),
      ).toBeNull();
      expect(store.getOutbox()).toEqual([]);
    });
  });

  describe("a set whose first side an older app unticked", () => {
    /** The left is open and the right is done, but the row still has the left first. */
    async function unticked() {
      const t = await setup(N);
      await t.logBoth();
      await t.sync();
      const row = t.server.sets.get(t.id);
      if (!row) throw new Error("expected the set on the server");
      row.completedAt = null;
      t.server.applied = [];
      return t;
    }
    const settled = {
      weightG: 18_000,
      reps: 7,
      completedAt: RIGHT,
      side: "right",
      otherWeightG: 20_000,
      otherReps: 8,
      otherCompletedAt: null,
    };

    it("puts the done side first and sends that, once", async () => {
      const { server, store, sync, id } = await unticked();
      await sync();
      expect(await setOf(store, id)).toMatchObject(settled);
      await sync();
      expect(server.sets.get(id)).toMatchObject(settled);
      expect(store.getOutbox()).toEqual([]);

      const sent = server.applied.length;
      const other = await phone(server);
      await other.sync();
      await sync();
      expect(await setOf(other.store, id)).toMatchObject(settled);
      expect(server.applied).toHaveLength(sent);
    });

    /** The server refuses the ops `refuses` picks and sends its copy along. The pull is offline. */
    function refuse(server: FakeServer, refuses: (op: SyncOp) => boolean) {
      const { push, pull } = server.transport;
      const refused: SyncOp[] = [];
      server.transport.push = async (request, options) => {
        const ops = request.ops.filter((op) => !refuses(op));
        const answer = await push({ ...request, ops }, options);
        const page = await pull({ cursor: "c", limit: 100 }, N);
        if (!answer.ok || !page.ok) throw new Error("expected answers");
        const current = page.data.workouts[0] ?? null;
        for (const op of request.ops.filter(refuses)) {
          refused.push(op);
          if (refused.length > 10) throw new Error("refused forever");
          answer.data.results.push({
            opId: op.opId,
            status: "rejected",
            code: "invalid",
            message: "no",
            current,
          } as (typeof answer.data.results)[number]);
        }
        return answer;
      };
      server.transport.pull = async () => ({
        ok: false,
        kind: "network",
        message: "offline",
      });
      return refused;
    }

    it("is repaired from the copy that comes with a refused push", async () => {
      const { server, store, runCycle, workoutId, id } = await unticked();
      refuse(server, (op) => op.entity === "workout");
      await store.transaction((tx) =>
        writer.patchWorkout(tx, workoutId, { title: "Legs" }),
      );
      expect(await runCycle()).toMatchObject({
        status: "backoff",
        reason: "offline",
      });
      expect(await setOf(store, id)).toMatchObject(settled);
      expect(await runCycle()).toMatchObject({
        status: "backoff",
        reason: "offline",
      });
      expect(server.sets.get(id)).toMatchObject(settled);
      expect(store.getOutbox()).toEqual([]);
    });

    it("isn't repaired over and over when the server refuses that too", async () => {
      const { server, store, runCycle, workoutId, id } = await unticked();
      const refused = refuse(server, () => true);
      await store.transaction((tx) =>
        writer.patchWorkout(tx, workoutId, { title: "Legs" }),
      );
      for (let i = 0; i < 3; i++) {
        expect(await runCycle()).toMatchObject({
          status: "backoff",
          reason: "offline",
        });
      }
      expect(refused.map((op) => op.id)).toEqual([
        workoutId,
        ...refused.slice(1).map(() => id),
      ]);
      // The swap can take two ops, one for the fields older servers know.
      expect(refused.length).toBeGreaterThan(1);
      expect(refused.length).toBeLessThanOrEqual(3);
      // The phone keeps the server's order, so a later edit lands on the right side.
      expect(await setOf(store, id)).toMatchObject({
        ...both,
        completedAt: null,
      });
      expect(store.getOutbox()).toEqual([]);
    });

    it("swaps a friend's on this phone only", async () => {
      const { server, id } = await unticked();
      const friend: Uuid = "0193c8a1-0000-7000-8000-000000000002";
      const pulled = await server.transport.pull(
        { cursor: null, limit: 100 },
        N,
      );
      if (!pulled.ok) throw new Error("expected a page");
      const page: PullResponse = {
        ...pulled.data,
        owners: [
          ...pulled.data.owners,
          { userId: friend, self: false, displayName: "Ria", friendsSince: AT },
        ],
        workouts: pulled.data.workouts.map((w) => ({ ...w, ownerId: friend })),
      };
      const store = await harness.create();
      await store.transaction((tx) =>
        applyPullPageInTx(tx, page, {
          wasNoCursor: true,
          serverClockOffsetMs: 0,
          nowMs: Date.parse(AT),
          generateId: newId,
        }),
      );
      expect(await setOf(store, id)).toMatchObject(settled);
      expect(store.getOutbox()).toEqual([]);
    });
  });

  describe("a routine's right sides", () => {
    const item: RoutineRightSide = {
      exerciseId: CURL,
      setNumber: 1,
      weightG: 20_000,
      reps: 8,
      rightWeightG: 18_000,
      rightReps: null,
    };
    const rightSidesOf = (store: EngineSuiteStore, id: Uuid) =>
      store.listRoutines().find((r) => r.id === id)?.rightSides;

    it("waits for the server, then syncs to another device", async () => {
      const { server, store, sync } = await setup(N - 1);
      const id = newId();
      await store.transaction((tx) =>
        writer.createRoutine(tx, id, {
          name: "Arms",
          position: 0,
          exercises: [],
          rightSides: [item],
        }),
      );
      await sync();
      expect(waiting(store)).toEqual([{ rightSides: [item] }]);
      expect(rightSidesOf(store, id)).toEqual([item]);

      server.version = N;
      await sync(); // hears of the new version
      await sync(); // sends what waited for it
      expect(store.getOutbox()).toEqual([]);
      const other = await phone(server);
      await other.sync();
      expect(rightSidesOf(other.store, id)).toEqual([item]);

      await store.transaction((tx) =>
        writer.patchRoutine(tx, id, { rightSides: [] }),
      );
      await sync();
      await other.sync();
      expect(rightSidesOf(other.store, id)).toEqual([]);
    });

    it("refuses a bad item, and keeps the local ones when a pulled list is bad", async () => {
      const { server, store, sync } = await setup(N);
      const id = newId();
      const base = { name: "Arms", position: 0, exercises: [] };
      for (const bad of [{ setNumber: 0 }, { reps: -1 }, { exerciseId: 1 }]) {
        const rightSides = [{ ...item, ...bad } as RoutineRightSide];
        await expect(
          store.transaction((tx) =>
            writer.createRoutine(tx, id, { ...base, rightSides }),
          ),
        ).rejects.toThrow("rightSides");
      }
      await store.transaction((tx) =>
        writer.createRoutine(tx, id, { ...base, rightSides: [item] }),
      );
      await sync();
      const row = server.routines.get(id);
      if (!row) throw new Error("expected the routine on the server");
      row.rightSides = [{ setNumber: 1 }];
      await sync();
      expect(rightSidesOf(store, id)).toEqual([item]);
    });
  });
}
