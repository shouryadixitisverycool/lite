import { describe, expect, it } from "vitest";
import {
  buildPushBatch,
  createLocalWriter,
  EVEN_SET,
  type HttpErrorResult,
  type HttpResult,
  type MetaResponse,
  type OutboxEntry,
  PROTOCOL_VERSION,
  type PullOwner,
  type PullRequestParams,
  type PullResponse,
  type PullWorkout,
  type PushOpResult,
  type PushRequest,
  type PushResponse,
  reactionId,
  type StoredCustomExercise,
  type StoredExerciseEntry,
  type StoredReaction,
  type StoredRoutine,
  type StoredRoutineFolder,
  type StoredWorkout,
  type StoredWorkoutSet,
  SyncEngine,
  type SyncEngineEvent,
  type SyncEngineOptions,
  type SyncErrorEntry,
  type SyncFailure,
  type SyncMetadata,
  type SyncScheduler,
  type SyncStore,
  type SyncTransport,
  selectFriendActivity,
  TARGET_PUSH_BYTES,
  type Uuid,
  WS_CLOSE_PROTOCOL_TOO_OLD,
  WS_CLOSE_UNAUTHORIZED,
} from "../index.ts";
import { applyPullPageInTx } from "./apply.ts";

const SAM: Uuid = "0193c8a1-0000-7000-8000-000000000001";
const RIA: Uuid = "0193c8a1-0000-7000-8000-000000000002";
const BENCH: Uuid = "0193c8a1-0000-7000-8000-000000000099";

class TestScheduler implements SyncScheduler {
  nowMs = Date.parse("2026-12-15T09:00:00.000Z");
  private nextId = 1;
  timers = new Map<
    number,
    { dueAt: number; delayMs: number; cb: () => void }
  >();

  setTimeout(callback: () => void, delayMs: number): number {
    const id = this.nextId++;
    this.timers.set(id, {
      dueAt: this.nowMs + Math.max(0, delayMs),
      delayMs,
      cb: callback,
    });
    return id;
  }

  clearTimeout(handle: unknown): void {
    if (typeof handle === "number") {
      this.timers.delete(handle);
    }
  }

  async advanceBy(ms: number): Promise<void> {
    const target = this.nowMs + ms;
    for (;;) {
      let nextEntry:
        | [number, { dueAt: number; delayMs: number; cb: () => void }]
        | null = null;
      for (const entry of this.timers.entries()) {
        if (entry[1].dueAt <= target) {
          if (!nextEntry || entry[1].dueAt < nextEntry[1].dueAt) {
            nextEntry = entry;
          }
        }
      }
      if (!nextEntry) {
        this.nowMs = target;
        return;
      }
      const [id, timer] = nextEntry;
      this.timers.delete(id);
      this.nowMs = timer.dueAt;
      timer.cb();
      await flushMicrotasks();
    }
  }
}

// Enough ticks for a full engine cycle on the SQLite store, which awaits once
// per statement and so needs far more ticks than MemorySyncStore.
async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 1000; i++) {
    await Promise.resolve();
  }
}

function makeEmptyPull(overrides: Partial<PullResponse> = {}): PullResponse {
  return {
    serverTime: "2026-12-15T09:40:00.000Z",
    owners: [
      { userId: SAM, self: true, displayName: "Sam", friendsSince: null },
    ],
    profile: null,
    workouts: [],
    customExercises: [],
    routines: [],
    routineFolders: [],
    bodyWeights: [],
    people: [],
    deleted: [],
    cursor: "cursor-1",
    hasMore: false,
    reset: false,
    ...overrides,
  };
}

function makeDefaultMeta(overrides: Partial<MetaResponse> = {}): MetaResponse {
  return {
    version: "0.1.0",
    commit: "deadbeef",
    protocolVersion: PROTOCOL_VERSION,
    minProtocolVersion: 1,
    ...overrides,
  };
}

/**
 * A store plus the synchronous read helpers the scenarios assert on.
 * `MemorySyncStore` has them natively; the SQLite suite reads the database
 * file directly.
 */
export interface EngineSuiteStore extends SyncStore {
  getMetadata(): SyncMetadata;
  getOutbox(): OutboxEntry[];
  getSyncErrors(): SyncErrorEntry[];
  getWorkout(id: Uuid): StoredWorkout | null;
  listWorkouts(ownerId?: Uuid): StoredWorkout[];
  /** Sorted by position, then id. */
  listEntries(workoutId?: Uuid): StoredExerciseEntry[];
  /** Sorted by position, then id. */
  listSets(workoutId?: Uuid): StoredWorkoutSet[];
  listCustomExercises(ownerId?: Uuid): StoredCustomExercise[];
  listRoutineFolders(ownerId?: Uuid): StoredRoutineFolder[];
  listRoutines(ownerId?: Uuid): StoredRoutine[];
  listReactions(ownerId?: Uuid): StoredReaction[];
}

export interface EngineSuiteHarness {
  /** Returns an empty store. */
  create(): Promise<EngineSuiteStore>;
  /**
   * Returns a second store that starts from everything `store` has committed,
   * as if the app restarted. `store` must stay usable afterwards.
   */
  restart(store: EngineSuiteStore): Promise<EngineSuiteStore>;
}

async function makeSyncedStore(
  harness: EngineSuiteHarness,
): Promise<EngineSuiteStore> {
  const store = await harness.create();
  await store.transaction(async (tx) => {
    await tx.setMetadata({
      firstSyncDone: true,
      lastProtocolVersion: PROTOCOL_VERSION,
      cursor: "initial-cursor",
    });
  });
  return store;
}

function createTestEngine(
  options: Omit<SyncEngineOptions, "recomputePrs"> & {
    recomputePrs?: SyncEngineOptions["recomputePrs"];
  },
): SyncEngine {
  return new SyncEngine({
    recomputePrs: async () => {},
    ...options,
  });
}

/**
 * Minimal spec-faithful simulated server for end-to-end worked examples.
 */
interface ServerWorkoutRecord {
  rev: number;
  deleted: boolean;
  workout: PullWorkout;
}

export class SimulatedSyncServer {
  epoch = "epoch-1";
  serverTime = "2026-12-15T09:40:00.000Z";
  revs = new Map<Uuid, number>([
    [SAM, 0],
    [RIA, 0],
  ]);
  names = new Map<Uuid, string>([
    [SAM, "Sam"],
    [RIA, "Ria"],
  ]);
  friends = new Map<Uuid, Set<Uuid>>([
    [SAM, new Set([RIA])],
    [RIA, new Set([SAM])],
  ]);
  appliedOps = new Map<string, PushOpResult>();
  workouts = new Map<Uuid, ServerWorkoutRecord>();
  customExercises = new Map<
    Uuid,
    { rev: number; row: PullResponse["customExercises"][number] }
  >();

  nextRev(userId: Uuid): number {
    const next = (this.revs.get(userId) ?? 0) + 1;
    this.revs.set(userId, next);
    return next;
  }

  unfriend(a: Uuid, b: Uuid): void {
    this.friends.get(a)?.delete(b);
    this.friends.get(b)?.delete(a);
    const revA = this.nextRev(a);
    const revB = this.nextRev(b);
    for (const [owner, author, rev] of [
      [a, b, revA],
      [b, a, revB],
    ] as const) {
      for (const rec of this.workouts.values()) {
        if (rec.workout.ownerId !== owner) continue;
        const { reactions, comments } = rec.workout;
        rec.workout.reactions = reactions.filter((r) => r.ownerId !== author);
        rec.workout.comments = comments.filter((c) => c.ownerId !== author);
        rec.rev = rev;
      }
    }
  }

  transportFor(userId: Uuid): SyncTransport {
    return {
      getMeta: async () => ({
        ok: true,
        status: 200,
        data: makeDefaultMeta(),
      }),

      push: async (req) => {
        const results: PushOpResult[] = [];
        let assignedRev: number | null = null;
        const getRev = (): number => {
          if (assignedRev === null) {
            assignedRev = this.nextRev(userId);
          }
          return assignedRev;
        };

        for (const op of req.ops) {
          const opKey = `${userId}:${op.opId}`;
          const prior = this.appliedOps.get(opKey);
          if (prior) {
            if (prior.status === "applied") {
              results.push({ opId: op.opId, status: "duplicate" });
            } else {
              results.push(prior);
            }
            continue;
          }

          if (op.entity === "workout") {
            const existing = this.workouts.get(op.id);
            if (op.kind === "delete") {
              if (existing && existing.workout.ownerId === userId) {
                existing.deleted = true;
                existing.rev = getRev();
                existing.workout.updatedAt = this.serverTime;
              }
              const res: PushOpResult = { opId: op.opId, status: "applied" };
              this.appliedOps.set(opKey, res);
              results.push(res);
              continue;
            }
            if (existing?.deleted) {
              const res: PushOpResult = {
                opId: op.opId,
                status: "rejected",
                code: "deleted",
                deletedEntity: "workout",
                deletedId: op.id,
                message: `workout ${op.id} is deleted`,
                current: null,
              };
              this.appliedOps.set(opKey, res);
              results.push(res);
              continue;
            }
            const rev = getRev();
            if (!existing) {
              this.workouts.set(op.id, {
                rev,
                deleted: false,
                workout: {
                  id: op.id,
                  ownerId: userId,
                  updatedAt: this.serverTime,
                  title: op.fields.title ?? "Workout",
                  notes: op.fields.notes ?? null,
                  startedAt: op.fields.startedAt ?? this.serverTime,
                  finishedAt: op.fields.finishedAt ?? null,
                  routineId: op.fields.routineId ?? null,
                  source: op.fields.source ?? "app",
                  private: false,
                  reactions: [],
                  comments: [],
                  entries: [],
                },
              });
            } else {
              existing.rev = rev;
              existing.workout = {
                ...existing.workout,
                ...op.fields,
                updatedAt: this.serverTime,
              };
            }
            const res: PushOpResult = { opId: op.opId, status: "applied" };
            this.appliedOps.set(opKey, res);
            results.push(res);
            continue;
          }

          if (op.entity === "exerciseEntry" && op.kind === "upsert") {
            const wId = op.fields.workoutId;
            const wRec = wId ? this.workouts.get(wId) : undefined;
            if (wRec?.deleted) {
              const res: PushOpResult = {
                opId: op.opId,
                status: "rejected",
                code: "deleted",
                deletedEntity: "workout",
                deletedId: wRec.workout.id,
                message: "workout deleted",
                current: null,
              };
              this.appliedOps.set(opKey, res);
              results.push(res);
              continue;
            }
            if (wRec) {
              wRec.rev = getRev();
              wRec.workout.updatedAt = this.serverTime;
              const existing = wRec.workout.entries.find((e) => e.id === op.id);
              if (!existing) {
                wRec.workout.entries.push({
                  id: op.id,
                  exerciseId: op.fields.exerciseId ?? BENCH,
                  position: op.fields.position ?? 0,
                  supersetGroup: op.fields.supersetGroup ?? null,
                  restSeconds: op.fields.restSeconds ?? null,
                  sides: op.fields.sides ?? null,
                  notes: op.fields.notes ?? null,
                  sets: [],
                });
              } else {
                Object.assign(existing, op.fields);
              }
            }
            const res: PushOpResult = { opId: op.opId, status: "applied" };
            this.appliedOps.set(opKey, res);
            results.push(res);
            continue;
          }

          if (op.entity === "set" && op.kind === "upsert") {
            let parentWorkout: ServerWorkoutRecord | undefined;
            if (op.fields.workoutId) {
              parentWorkout = this.workouts.get(op.fields.workoutId);
            } else {
              for (const rec of this.workouts.values()) {
                if (
                  rec.workout.entries.some((e) =>
                    e.sets.some((s) => s.id === op.id),
                  )
                ) {
                  parentWorkout = rec;
                  break;
                }
              }
            }
            if (parentWorkout?.deleted) {
              const res: PushOpResult = {
                opId: op.opId,
                status: "rejected",
                code: "deleted",
                deletedEntity: "workout",
                deletedId: parentWorkout.workout.id,
                message: "workout deleted",
                current: null,
              };
              this.appliedOps.set(opKey, res);
              results.push(res);
              continue;
            }
            if (parentWorkout) {
              parentWorkout.rev = getRev();
              parentWorkout.workout.updatedAt = this.serverTime;
              let targetEntry = op.fields.entryId
                ? parentWorkout.workout.entries.find(
                    (e) => e.id === op.fields.entryId,
                  )
                : parentWorkout.workout.entries.find((e) =>
                    e.sets.some((s) => s.id === op.id),
                  );
              if (!targetEntry) {
                targetEntry = parentWorkout.workout.entries[0];
              }
              if (targetEntry) {
                const existing = targetEntry.sets.find((s) => s.id === op.id);
                if (!existing) {
                  targetEntry.sets.push({
                    id: op.id,
                    position: op.fields.position ?? 0,
                    type: op.fields.type ?? "normal",
                    weightG: op.fields.weightG ?? null,
                    reps: op.fields.reps ?? null,
                    durationS: op.fields.durationS ?? null,
                    distanceM: op.fields.distanceM ?? null,
                    rpe: op.fields.rpe ?? null,
                    completedAt: op.fields.completedAt ?? null,
                    prKinds: op.fields.prKinds ? [...op.fields.prKinds] : [],
                  });
                } else {
                  Object.assign(existing, op.fields);
                }
              }
            }
            const res: PushOpResult = { opId: op.opId, status: "applied" };
            this.appliedOps.set(opKey, res);
            results.push(res);
            continue;
          }

          if (op.entity === "customExercise" && op.kind === "upsert") {
            const rev = getRev();
            const existing = this.customExercises.get(op.id);
            this.customExercises.set(op.id, {
              rev,
              row: {
                id: op.id,
                ownerId: userId,
                updatedAt: this.serverTime,
                name: op.fields.name ?? existing?.row.name ?? "Custom",
                kind: op.fields.kind ?? existing?.row.kind ?? "weightReps",
                equipment:
                  op.fields.equipment !== undefined
                    ? op.fields.equipment
                    : (existing?.row.equipment ?? null),
                primaryMuscles:
                  op.fields.primaryMuscles ??
                  existing?.row.primaryMuscles ??
                  [],
                secondaryMuscles:
                  op.fields.secondaryMuscles ??
                  existing?.row.secondaryMuscles ??
                  [],
                archived: op.fields.archived ?? existing?.row.archived ?? false,
                sides: op.fields.sides ?? existing?.row.sides ?? 1,
              },
            });
            const res: PushOpResult = { opId: op.opId, status: "applied" };
            this.appliedOps.set(opKey, res);
            results.push(res);
            continue;
          }

          if (
            (op.entity === "reaction" || op.entity === "comment") &&
            op.kind === "upsert"
          ) {
            getRev();
            // Written into the workout, in its owner's stream.
            const rec = Array.from(this.workouts.values()).find(
              (w) =>
                w.workout.id === op.fields.workoutId ||
                w.workout.reactions.some((r) => r.id === op.id),
            );
            if (rec) {
              rec.rev = this.nextRev(rec.workout.ownerId);
              if (op.entity === "comment") {
                rec.workout.comments.push({
                  id: op.id,
                  ownerId: userId,
                  text: op.fields.text ?? "",
                  createdAt: this.serverTime,
                });
              } else {
                const old = rec.workout.reactions.find((r) => r.id === op.id);
                rec.workout.reactions = rec.workout.reactions.filter(
                  (r) => r.id !== op.id,
                );
                if (op.fields.removed !== true) {
                  rec.workout.reactions.push({
                    id: op.id,
                    ownerId: userId,
                    setId: op.fields.setId ?? old?.setId ?? null,
                    emoji: op.fields.emoji ?? old?.emoji ?? "👏",
                    updatedAt: this.serverTime,
                  });
                }
              }
            }
            const res: PushOpResult = { opId: op.opId, status: "applied" };
            this.appliedOps.set(opKey, res);
            results.push(res);
            continue;
          }

          const res: PushOpResult = { opId: op.opId, status: "applied" };
          this.appliedOps.set(opKey, res);
          results.push(res);
        }

        return {
          ok: true,
          status: 200,
          data: {
            rev: assignedRev ?? this.revs.get(userId) ?? 0,
            results,
          },
        };
      },

      pull: async (params) => {
        const friendIds = Array.from(this.friends.get(userId) ?? []).sort();
        const ownerIds = [userId, ...friendIds];
        const owners: PullOwner[] = ownerIds.map((id) => ({
          userId: id,
          self: id === userId,
          displayName: this.names.get(id) ?? id,
          friendsSince: id === userId ? null : "2026-12-14T18:00:00.000Z",
        }));

        let cursorMap: Record<Uuid, number> = {};
        let reset = false;
        if (params.cursor !== null) {
          try {
            const parsed = JSON.parse(params.cursor) as {
              e: string;
              o: Record<Uuid, number>;
            };
            if (parsed.e !== this.epoch) {
              reset = true;
            } else {
              cursorMap = parsed.o;
            }
          } catch {
            reset = true;
          }
        }

        const nextCursor: Record<Uuid, number> = {};
        const workouts: PullWorkout[] = [];
        const customExercises: PullResponse["customExercises"] = [];
        const deleted: PullResponse["deleted"] = [];

        for (const ownerId of ownerIds) {
          const fromRev = reset ? 0 : (cursorMap[ownerId] ?? 0);
          const tip = this.revs.get(ownerId) ?? 0;
          nextCursor[ownerId] = tip;

          for (const rec of this.workouts.values()) {
            if (rec.workout.ownerId !== ownerId || rec.rev <= fromRev) {
              continue;
            }
            if (rec.deleted) {
              deleted.push({
                entity: "workout",
                id: rec.workout.id,
                ownerId,
              });
              continue;
            }
            if (ownerId === userId) {
              workouts.push(JSON.parse(JSON.stringify(rec.workout)));
            } else {
              // Friend visibility: only completed sets, and only entries with >= 1 completed set.
              const filteredEntries = rec.workout.entries
                .map((e) => ({
                  ...e,
                  sets: e.sets.filter((s) => s.completedAt !== null),
                }))
                .filter((e) => e.sets.length > 0);
              workouts.push(
                JSON.parse(
                  JSON.stringify({
                    ...rec.workout,
                    entries: filteredEntries,
                  }),
                ),
              );
            }
          }

          for (const rec of this.customExercises.values()) {
            if (rec.row.ownerId === ownerId && rec.rev > fromRev) {
              customExercises.push(JSON.parse(JSON.stringify(rec.row)));
            }
          }
        }

        return {
          ok: true,
          status: 200,
          data: {
            serverTime: this.serverTime,
            owners,
            profile: null,
            workouts,
            customExercises,
            routines: [],
            routineFolders: [],
            bodyWeights: [],
            people: Array.from(
              new Set(
                workouts.flatMap((w) =>
                  [...w.reactions, ...w.comments].map((r) => r.ownerId),
                ),
              ),
              (id) => ({ userId: id, displayName: this.names.get(id) ?? id }),
            ),
            deleted,
            cursor: JSON.stringify({ e: this.epoch, o: nextCursor }),
            hasMore: false,
            reset,
          },
        };
      },
    };
  }
}

/**
 * SyncEngine scenarios shared by every SyncStore implementation. Each test
 * file calls this once with its own harness.
 */
export function defineEngineSuite(harness: EngineSuiteHarness): void {
  describe("Worked examples from docs/sync/examples.md", () => {
    it("Example 1: logs a full workout offline, retries lost response as duplicate, then pulls cleanly", async () => {
      const server = new SimulatedSyncServer();
      const store = await makeSyncedStore(harness);
      const writer = createLocalWriter({ ownerId: SAM });

      const w1 = "0193c8a1-0000-7000-8000-000000001001";
      const e1 = "0193c8a1-0000-7000-8000-000000001002";
      const s1 = "0193c8a1-0000-7000-8000-000000001003";
      const s2 = "0193c8a1-0000-7000-8000-000000001004";
      const s3 = "0193c8a1-0000-7000-8000-000000001005";

      await store.transaction(async (tx) => {
        await writer.createWorkout(tx, w1, {
          title: "Push",
          startedAt: "2026-12-15T09:00:00.000Z",
          source: "app",
        });
      });

      await store.transaction(async (tx) => {
        await writer.createEntry(tx, e1, {
          workoutId: w1,
          exerciseId: BENCH,
          position: 0,
          restSeconds: 120,
        });
        await writer.createSet(tx, s1, {
          workoutId: w1,
          entryId: e1,
          position: 0,
          type: "normal",
          weightG: 100_000,
          reps: 5,
        });
        await writer.createSet(tx, s2, {
          workoutId: w1,
          entryId: e1,
          position: 1,
          type: "normal",
          weightG: 100_000,
          reps: 5,
        });
        await writer.createSet(tx, s3, {
          workoutId: w1,
          entryId: e1,
          position: 2,
          type: "normal",
          weightG: 100_000,
          reps: 5,
        });
      });

      await store.transaction(async (tx) => {
        await writer.patchSet(tx, s1, {
          completedAt: "2026-12-15T09:05:00.000Z",
          prKinds: [],
        });
        await writer.patchSet(tx, s2, {
          completedAt: "2026-12-15T09:08:10.000Z",
          reps: 4,
          prKinds: [],
        });
        await writer.patchSet(tx, s3, {
          completedAt: "2026-12-15T09:11:30.000Z",
          prKinds: [],
        });
        await writer.patchWorkout(tx, w1, {
          finishedAt: "2026-12-15T09:40:00.000Z",
        });
      });

      expect(store.getOutbox()).toHaveLength(9);

      const baseTransport = server.transportFor(SAM);
      let dropFirstPushResponse = true;
      let offline = true;
      const pushAttempts: PushRequest[] = [];
      const seenStatuses: string[] = [];

      const transport: SyncTransport = {
        getMeta: () =>
          offline
            ? Promise.resolve({
                ok: false,
                kind: "network",
                message: "offline",
              })
            : baseTransport.getMeta(),
        push: async (req, v) => {
          pushAttempts.push(req);
          if (offline) {
            return { ok: false, kind: "network", message: "offline" };
          }
          const res = await baseTransport.push(req, v);
          if (dropFirstPushResponse) {
            // Server committed, response lost before reaching phone!
            dropFirstPushResponse = false;
            return { ok: false, kind: "network", message: "connection reset" };
          }
          if (res.ok) {
            seenStatuses.push(...res.data.results.map((r) => r.status));
          }
          return res;
        },
        pull: (params, v) => baseTransport.pull(params, v),
      };

      const scheduler = new TestScheduler();
      const engine = createTestEngine({
        store,
        transport,
        selfUserId: SAM,
        scheduler,
        now: () => scheduler.nowMs,
        random: () => 1,
      });

      // Offline attempt fails and backs off.
      const rOffline = await engine.runCycle();
      expect(rOffline.status).toBe("backoff");
      expect(store.getOutbox()).toHaveLength(9);

      // Signal returns -> first push commits on server but response drops -> outbox stays intact!
      offline = false;
      const rLost = await engine.runCycle();
      expect(rLost.status).toBe("backoff");
      expect(store.getOutbox()).toHaveLength(9);

      // Retry resends exact same 9 ops -> server answers `duplicate` for every op, no sets doubled!
      const rRetry = await engine.runCycle();
      expect(rRetry.status).toBe("ok");
      expect(pushAttempts).toHaveLength(2);
      expect(seenStatuses).toEqual(Array(9).fill("duplicate"));
      expect(store.getOutbox()).toHaveLength(0);
      expect(store.listSets(w1)).toHaveLength(3);
      expect(store.listSets(w1).find((s) => s.id === s2)?.reps).toBe(4);
    });

    it("Example 2: watch command applied offline queues an outbox op and syncs when online", async () => {
      const server = new SimulatedSyncServer();
      const store = await makeSyncedStore(harness);
      const writer = createLocalWriter({ ownerId: SAM });

      const w1 = "0193c8a1-0000-7000-8000-000000002001";
      const e1 = "0193c8a1-0000-7000-8000-000000002002";
      const s4 = "0193c8a1-0000-7000-8000-000000002004";

      await store.transaction(async (tx) => {
        await writer.createWorkout(tx, w1, {
          title: "Push",
          startedAt: "2026-12-15T09:00:00.000Z",
        });
        await writer.createEntry(tx, e1, {
          workoutId: w1,
          exerciseId: BENCH,
          position: 0,
        });
        await writer.createSet(tx, s4, {
          workoutId: w1,
          entryId: e1,
          position: 0,
          weightG: 100_000,
          reps: 5,
        });
      });

      const baseTransport = server.transportFor(SAM);
      let online = true;
      const engine = createTestEngine({
        store,
        transport: {
          getMeta: () => baseTransport.getMeta(),
          push: (req, v) =>
            online
              ? baseTransport.push(req, v)
              : Promise.resolve({
                  ok: false,
                  kind: "network",
                  message: "offline",
                }),
          pull: (params, v) =>
            online
              ? baseTransport.pull(params, v)
              : Promise.resolve({
                  ok: false,
                  kind: "network",
                  message: "offline",
                }),
        },
        selfUserId: SAM,
      });

      await engine.runCycle();
      expect(store.getOutbox()).toHaveLength(0);

      // Phone goes offline, watch completes s4 -> phone writes s4 + outbox op atomically.
      online = false;
      await store.transaction(async (tx) => {
        await writer.patchSet(tx, s4, {
          completedAt: "2026-12-15T09:14:30.512Z",
          prKinds: ["weight"],
        });
      });

      const offlineResult = await engine.runCycle();
      expect(offlineResult.status).toBe("backoff");
      expect(store.getOutbox()).toHaveLength(1);

      // Phone returns online -> op pushes and reaches server.
      online = true;
      const onlineResult = await engine.runCycle();
      expect(onlineResult.status).toBe("ok");
      expect(store.getOutbox()).toHaveLength(0);
      const serverSet = server.workouts.get(w1)?.workout.entries[0]?.sets[0];
      expect(serverSet?.completedAt).toBe("2026-12-15T09:14:30.512Z");
      expect(serverSet?.prKinds).toEqual(["weight"]);
    });

    it("Example 3: friend sees only completed sets mid-workout, updates live, then switches to last workout", async () => {
      const server = new SimulatedSyncServer();
      server.serverTime = "2026-12-15T09:15:00.000Z";

      const samStore = await makeSyncedStore(harness);
      const samWriter = createLocalWriter({ ownerId: SAM });
      const samEngine = createTestEngine({
        store: samStore,
        transport: server.transportFor(SAM),
        selfUserId: SAM,
      });

      const riaStore = await makeSyncedStore(harness);
      const riaEngine = createTestEngine({
        store: riaStore,
        transport: server.transportFor(RIA),
        selfUserId: RIA,
        now: () => Date.parse("2026-12-15T09:15:00.000Z"),
      });

      const w2 = "0193c8a1-0000-7000-8000-000000003001";
      const e1 = "0193c8a1-0000-7000-8000-000000003002";
      const s1 = "0193c8a1-0000-7000-8000-000000003003";
      const s2 = "0193c8a1-0000-7000-8000-000000003004";
      const s3 = "0193c8a1-0000-7000-8000-000000003005";

      await samStore.transaction(async (tx) => {
        await samWriter.createWorkout(tx, w2, {
          title: "Push",
          startedAt: "2026-12-15T09:00:00.000Z",
        });
        await samWriter.createEntry(tx, e1, {
          workoutId: w2,
          exerciseId: BENCH,
          position: 0,
        });
        await samWriter.createSet(tx, s1, {
          workoutId: w2,
          entryId: e1,
          position: 0,
          completedAt: "2026-12-15T09:05:00.000Z",
        });
        await samWriter.createSet(tx, s2, {
          workoutId: w2,
          entryId: e1,
          position: 1,
          completedAt: "2026-12-15T09:10:00.000Z",
        });
        // Set 3 is planned (completedAt: null) -> must not be visible to Ria!
        await samWriter.createSet(tx, s3, {
          workoutId: w2,
          entryId: e1,
          position: 2,
          completedAt: null,
        });
      });

      await samEngine.runCycle();
      await riaEngine.runCycle();

      expect(riaStore.listSets(w2)).toHaveLength(2);
      const activity1 = selectFriendActivity(
        riaStore.listWorkouts(SAM).map((w) => ({
          workout: w,
          entries: riaStore.listEntries(w.id),
          sets: riaStore.listSets(w.id),
        })),
        Date.parse("2026-12-15T09:16:00.000Z"),
        riaStore.getMetadata().serverClockOffsetMs,
      );
      expect(activity1.kind).toBe("training_now");
      if (activity1.kind === "training_now") {
        expect(activity1.completedSetCount).toBe(2);
        expect(activity1.currentExerciseId).toBe(BENCH);
      }

      // Sam completes set 3 and pushes; Ria pulls after live `changed` nudge.
      server.serverTime = "2026-12-15T09:20:00.000Z";
      await samStore.transaction(async (tx) => {
        await samWriter.patchSet(tx, s3, {
          completedAt: "2026-12-15T09:20:00.000Z",
        });
      });
      await samEngine.runCycle();
      await riaEngine.runCycle();
      expect(riaStore.listSets(w2)).toHaveLength(3);

      // Sam finishes workout -> Ria's next pull transitions Sam to last_workout.
      server.serverTime = "2026-12-15T09:40:00.000Z";
      await samStore.transaction(async (tx) => {
        await samWriter.patchWorkout(tx, w2, {
          finishedAt: "2026-12-15T09:40:00.000Z",
        });
      });
      await samEngine.runCycle();
      await riaEngine.runCycle();

      const activity2 = selectFriendActivity(
        riaStore.listWorkouts(SAM).map((w) => ({
          workout: w,
          entries: riaStore.listEntries(w.id),
          sets: riaStore.listSets(w.id),
        })),
        Date.parse("2026-12-15T09:41:00.000Z"),
        riaStore.getMetadata().serverClockOffsetMs,
      );
      expect(activity2.kind).toBe("last_workout");
    });

    it("Example 4: unfriending wipes all ex-friend rows on both devices, with the reactions on them", async () => {
      const server = new SimulatedSyncServer();

      const samStore = await makeSyncedStore(harness);
      const samWriter = createLocalWriter({ ownerId: SAM });
      const samEngine = createTestEngine({
        store: samStore,
        transport: server.transportFor(SAM),
        selfUserId: SAM,
      });

      const riaStore = await makeSyncedStore(harness);
      const riaWriter = createLocalWriter({ ownerId: RIA });
      const riaEngine = createTestEngine({
        store: riaStore,
        transport: server.transportFor(RIA),
        selfUserId: RIA,
      });

      const samW = "0193c8a1-0000-7000-8000-000000004001";
      const samCustom = "0193c8a1-0000-7000-8000-000000004002";
      const riaW = "0193c8a1-0000-7000-8000-000000004010";
      const riaE = "0193c8a1-0000-7000-8000-000000004011";
      const riaS = "0193c8a1-0000-7000-8000-000000004012";
      const r1 = reactionId(SAM, riaS);

      await samStore.transaction(async (tx) => {
        await samWriter.createWorkout(tx, samW, {
          title: "Sam Workout",
          startedAt: "2026-12-15T08:00:00.000Z",
        });
        await samWriter.createCustomExercise(tx, samCustom, {
          name: "Sam Press",
          kind: "weightReps",
        });
      });
      await riaStore.transaction(async (tx) => {
        await riaWriter.createWorkout(tx, riaW, {
          title: "Ria Workout",
          startedAt: "2026-12-15T08:30:00.000Z",
        });
        await riaWriter.createEntry(tx, riaE, {
          workoutId: riaW,
          exerciseId: BENCH,
          position: 0,
        });
        await riaWriter.createSet(tx, riaS, {
          workoutId: riaW,
          entryId: riaE,
          position: 0,
          completedAt: "2026-12-15T08:40:00.000Z",
          prKinds: ["weight"],
        });
      });

      await samEngine.runCycle();
      await riaEngine.runCycle();

      // Sam reacts to Ria's PR set.
      await samStore.transaction(async (tx) => {
        await samWriter.createReaction(
          tx,
          r1,
          { workoutId: riaW, setId: riaS, removed: false },
          RIA,
        );
      });
      await samEngine.runCycle();
      await riaEngine.runCycle();

      expect(riaStore.listWorkouts(SAM)).toHaveLength(1);
      expect(riaStore.listCustomExercises(SAM)).toHaveLength(1);
      expect(riaStore.listReactions(SAM)).toHaveLength(1);
      expect(samStore.listWorkouts(RIA)).toHaveLength(1);

      // Ria unfriends Sam.
      server.unfriend(RIA, SAM);

      await riaEngine.runCycle();
      expect(riaStore.listWorkouts(SAM)).toHaveLength(0);
      expect(riaStore.listCustomExercises(SAM)).toHaveLength(0);
      expect(riaStore.listReactions(SAM)).toHaveLength(0);
      expect(riaStore.getMetadata().owners.map((o) => o.userId)).toEqual([RIA]);

      await samEngine.runCycle();
      expect(samStore.listWorkouts(RIA)).toHaveLength(0);
      expect(samStore.listEntries(riaW)).toHaveLength(0);
      expect(samStore.listSets(riaW)).toHaveLength(0);
      expect(samStore.getMetadata().owners.map((o) => o.userId)).toEqual([SAM]);
      // Sam's own reaction was on Ria's workout, so it goes with it.
      expect(samStore.listReactions(SAM)).toHaveLength(0);
    });

    it("Example 5: multi-page first sync interrupted mid-page survives restart and runs pendingPrRecompute once on completion", async () => {
      const store = await harness.create();
      const writer = createLocalWriter({ ownerId: SAM });
      const wOld = "0193c8a1-0000-7000-8000-000000005001";
      const wNew = "0193c8a1-0000-7000-8000-000000005099";
      const eNew = "0193c8a1-0000-7000-8000-000000005098";
      const sNew = "0193c8a1-0000-7000-8000-000000005097";

      const pages: PullResponse[] = [
        makeEmptyPull({
          workouts: [
            {
              id: wOld,
              ownerId: SAM,
              updatedAt: "2026-12-10T10:00:00.000Z",
              title: "Old Squat",
              notes: null,
              startedAt: "2026-12-10T09:00:00.000Z",
              finishedAt: "2026-12-10T10:00:00.000Z",
              routineId: null,
              source: "app",
              private: false,
              reactions: [],
              comments: [],
              entries: [],
            },
          ],
          cursor: "page-1",
          hasMore: true,
        }),
        makeEmptyPull({
          cursor: "page-2",
          hasMore: false,
        }),
      ];

      let pullCalls = 0;
      const pushedBatches: PushRequest[] = [];
      const seenCursors: Array<string | null> = [];

      const transport: SyncTransport = {
        getMeta: async () => ({
          ok: true,
          status: 200,
          data: makeDefaultMeta(),
        }),
        push: async (req) => {
          pushedBatches.push(req);
          return {
            ok: true,
            status: 200,
            data: {
              rev: 10,
              results: req.ops.map((op) => ({
                opId: op.opId,
                status: "applied",
              })),
            },
          };
        },
        pull: async (params) => {
          seenCursors.push(params.cursor);
          pullCalls += 1;
          const page1 = pages[0];
          const page2 = pages[1];
          if (!page1 || !page2) {
            throw new Error("missing test pages");
          }
          if (pullCalls === 1) {
            return { ok: true, status: 200, data: page1 };
          }
          if (pullCalls === 2) {
            // Simulate app killed / network drop right before page 2!
            return { ok: false, kind: "network", message: "app killed" };
          }
          return { ok: true, status: 200, data: page2 };
        },
      };

      const progressEvents: SyncEngineEvent[] = [];
      const engine1 = createTestEngine({
        store,
        transport,
        selfUserId: SAM,
        recomputePrs: async () => {
          throw new Error("should not run while hasMore is true");
        },
        onEvent: (ev) => {
          if (ev.type === "pull_progress") progressEvents.push(ev);
        },
      });

      const firstAttempt = await engine1.runCycle();
      expect(firstAttempt.status).toBe("backoff");
      // Page 1 committed cursor & pendingPrRecompute, while firstSyncDone is still false!
      expect(store.getMetadata().cursor).toBe("page-1");
      expect(store.getMetadata().pendingPrRecompute).toBe(true);
      expect(store.getMetadata().firstSyncDone).toBe(false);
      expect(progressEvents).toHaveLength(1);

      // Simulate restart by opening a new store on the persisted state
      // AND logging a new set before page 2 arrives.
      const restartedStore = await harness.restart(store);
      await restartedStore.transaction(async (tx) => {
        await writer.createWorkout(tx, wNew, {
          title: "Live Push",
          startedAt: "2026-12-15T09:00:00.000Z",
        });
        await writer.createEntry(tx, eNew, {
          workoutId: wNew,
          exerciseId: BENCH,
          position: 0,
        });
        await writer.createSet(tx, sNew, {
          workoutId: wNew,
          entryId: eNew,
          position: 0,
          weightG: 80_000,
          reps: 5,
          completedAt: "2026-12-15T09:05:00.000Z",
          prKinds: ["weight"],
        });
      });

      let recomputeCalls = 0;
      const engine2 = createTestEngine({
        store: restartedStore,
        transport,
        selfUserId: SAM,
        recomputePrs: async (tx) => {
          recomputeCalls += 1;
          // Recompute clears false provisional PR badge on sNew and appends a patch op.
          await writer.patchSet(tx, sNew, { prKinds: [] });
        },
      });

      const secondAttempt = await engine2.runCycle();
      expect(secondAttempt.status).toBe("ok");
      if (secondAttempt.status === "ok") {
        expect(secondAttempt.prRecomputed).toBe(true);
      }
      expect(recomputeCalls).toBe(1);
      // Resumed from persisted cursor "page-1", NOT from null, and did NOT push provisional PRs prematurely!
      expect(seenCursors).toEqual([null, "page-1", "page-1"]);
      expect(pushedBatches).toHaveLength(0);
      expect(restartedStore.getMetadata().firstSyncDone).toBe(true);
      expect(restartedStore.getMetadata().pendingPrRecompute).toBe(false);
      // All 3 newly logged rows + the recomputed PR patch are queued for the next cycle.
      expect(restartedStore.getOutbox()).toHaveLength(4);
      expect(restartedStore.getOutbox()[3]?.rowId).toBe(sNew);
      expect(restartedStore.listSets(wNew)[0]?.prKinds).toEqual([]);

      // Next cycle pushes both the new workout/entry/set and the corrected PR patch together.
      const thirdAttempt = await engine2.runCycle();
      expect(thirdAttempt.status).toBe("ok");
      expect(pushedBatches).toHaveLength(1);
      expect(pushedBatches[0]?.ops).toHaveLength(4);
      expect(restartedStore.getOutbox()).toHaveLength(0);
    });
  });

  describe("SyncEngine edge cases and protocol rules", () => {
    it("preserves local pending ops (including null clears) and pending deletes during pull", async () => {
      const store = await harness.create();
      const writer = createLocalWriter({ ownerId: SAM });

      const w1 = "0193c8a1-0000-7000-8000-000000006001";
      const e1 = "0193c8a1-0000-7000-8000-000000006002";
      const e2 = "0193c8a1-0000-7000-8000-000000006003";
      const s1 = "0193c8a1-0000-7000-8000-000000006004";
      const sLocalNew = "0193c8a1-0000-7000-8000-000000006005";

      // Seed initial synced state.
      await store.transaction(async (tx) => {
        await tx.upsertWorkout({
          id: w1,
          ownerId: SAM,
          updatedAt: "2026-12-15T09:00:00.000Z",
          title: "Old Title",
          notes: null,
          startedAt: "2026-12-15T09:00:00.000Z",
          finishedAt: null,
          routineId: null,
          source: "app",
          private: false,
          syncError: false,
        });
        await tx.upsertEntry({
          id: e1,
          ownerId: SAM,
          workoutId: w1,
          exerciseId: BENCH,
          position: 0,
          supersetGroup: null,
          restSeconds: 120,
          notes: null,
          sides: null,
          syncError: false,
        });
        await tx.upsertEntry({
          id: e2,
          ownerId: SAM,
          workoutId: w1,
          exerciseId: BENCH,
          position: 1,
          supersetGroup: null,
          restSeconds: 120,
          notes: null,
          sides: null,
          syncError: false,
        });
        await tx.upsertSet({
          id: s1,
          ownerId: SAM,
          workoutId: w1,
          entryId: e1,
          position: 0,
          type: "normal",
          weightG: 100_000,
          reps: 5,
          durationS: null,
          distanceM: null,
          rpe: 8,
          completedAt: null,
          ...EVEN_SET,
          prKinds: [],
          syncError: false,
        });
      });

      // While pull is in flight, user edits w1.title, clears s1.rpe to null,
      // adds sLocalNew, and deletes e2.
      const transport: SyncTransport = {
        getMeta: async () => ({
          ok: true,
          status: 200,
          data: makeDefaultMeta(),
        }),
        push: async () => ({
          ok: true,
          status: 200,
          data: { rev: 1, results: [] },
        }),
        pull: async () => {
          await store.transaction(async (tx) => {
            await writer.patchWorkout(tx, w1, { title: "Local Pending Title" });
            await writer.patchSet(tx, s1, { rpe: null });
            await writer.createSet(tx, sLocalNew, {
              workoutId: w1,
              entryId: e1,
              position: 1,
              reps: 8,
            });
            await writer.deleteRow(tx, "exerciseEntry", e2);
          });

          return {
            ok: true,
            status: 200,
            data: makeEmptyPull({
              workouts: [
                {
                  id: w1,
                  ownerId: SAM,
                  updatedAt: "2026-12-15T09:10:00.000Z",
                  title: "Server Title",
                  notes: "Server Note From Other Device",
                  startedAt: "2026-12-15T09:00:00.000Z",
                  finishedAt: null,
                  routineId: null,
                  source: "app",
                  private: false,
                  reactions: [],
                  comments: [],
                  entries: [
                    {
                      id: e1,
                      exerciseId: BENCH,
                      position: 0,
                      supersetGroup: null,
                      restSeconds: 120,
                      notes: null,
                      sets: [
                        {
                          id: s1,
                          position: 0,
                          type: "normal",
                          weightG: 105_000,
                          reps: 6,
                          durationS: null,
                          distanceM: null,
                          rpe: 9,
                          completedAt: null,
                          prKinds: [],
                        },
                      ],
                    },
                    {
                      id: e2,
                      exerciseId: BENCH,
                      position: 1,
                      supersetGroup: null,
                      restSeconds: 120,
                      notes: null,
                      sets: [
                        {
                          id: "0193c8a1-0000-7000-8000-000000006099",
                          position: 0,
                          type: "normal",
                          weightG: 50_000,
                          reps: 10,
                          durationS: null,
                          distanceM: null,
                          rpe: null,
                          completedAt: null,
                          prKinds: [],
                        },
                      ],
                    },
                  ],
                },
              ],
            }),
          };
        },
      };

      const engine = createTestEngine({ store, transport, selfUserId: SAM });
      await engine.runCycle();

      const w = store.getWorkout(w1);
      // Pending field title stayed local; non-pending field notes took server value!
      expect(w?.title).toBe("Local Pending Title");
      expect(w?.notes).toBe("Server Note From Other Device");

      // Pending delete on e2 skipped e2 AND its nested set.
      expect(store.listEntries(w1).map((e) => e.id)).toEqual([e1]);

      // Pending null clear on s1.rpe stayed null; weightG/reps took server values!
      const sets = store.listSets(w1);
      expect(sets.map((s) => s.id)).toEqual([s1, sLocalNew]);
      expect(sets.find((s) => s.id === s1)?.rpe).toBeNull();
      expect(sets.find((s) => s.id === s1)?.weightG).toBe(105_000);
      // Locally created set missing from server response survived replacement!
      expect(sets.find((s) => s.id === sLocalNew)?.reps).toBe(8);
    });

    it("reads sides from pull, defaults it when the server omits it, and keeps a pending local change", async () => {
      const store = await makeSyncedStore(harness);
      const writer = createLocalWriter({ ownerId: SAM });
      const w1 = "0193c8a1-0000-7000-8000-000000006101";
      const eOld = "0193c8a1-0000-7000-8000-000000006102";
      const eTwo = "0193c8a1-0000-7000-8000-000000006103";
      const ePending = "0193c8a1-0000-7000-8000-000000006104";
      const eNewer = "0193c8a1-0000-7000-8000-000000006105";
      const cOld = "0193c8a1-0000-7000-8000-000000006111";
      const cTwo = "0193c8a1-0000-7000-8000-000000006112";
      const cPending = "0193c8a1-0000-7000-8000-000000006113";

      await store.transaction(async (tx) => {
        await writer.createWorkout(tx, w1, {
          title: "Arms",
          startedAt: "2026-12-15T09:00:00.000Z",
        });
        await writer.createEntry(tx, ePending, {
          workoutId: w1,
          exerciseId: BENCH,
          position: 2,
        });
        await writer.createCustomExercise(tx, cPending, {
          name: "Pending",
          kind: "weightReps",
        });
        await tx.deleteOutboxByOpIds(
          (await tx.listOutbox()).map((op) => op.opId),
        );
        await writer.patchEntry(tx, ePending, { sides: 1 });
        await writer.patchCustomExercise(tx, cPending, { sides: 2 });
        await expect(
          writer.patchEntry(tx, ePending, { sides: 3 as 2 }),
        ).rejects.toThrow("sides must be 1 or 2");
      });
      expect(store.getOutbox().map((op) => op.fields)).toEqual([
        { sides: 1 },
        { sides: 2 },
      ]);

      const entry = (id: Uuid, position: number, extra: object) => ({
        id,
        exerciseId: BENCH,
        position,
        supersetGroup: null,
        restSeconds: null,
        notes: null,
        sets: [],
        ...extra,
      });
      const custom = (id: Uuid, extra: object) => ({
        id,
        ownerId: SAM,
        updatedAt: "2026-12-15T09:30:00.000Z",
        name: id,
        kind: "weightReps",
        equipment: null,
        primaryMuscles: [],
        secondaryMuscles: [],
        archived: false,
        ...extra,
      });
      const page = makeEmptyPull({
        workouts: [
          {
            id: w1,
            ownerId: SAM,
            updatedAt: "2026-12-15T09:30:00.000Z",
            title: "Arms",
            notes: null,
            startedAt: "2026-12-15T09:00:00.000Z",
            finishedAt: null,
            routineId: null,
            source: "app",
            private: false,
            reactions: [],
            comments: [],
            entries: [
              entry(eOld, 0, {}),
              entry(eTwo, 1, { sides: 2 }),
              entry(ePending, 2, { sides: 2 }),
              entry(eNewer, 3, { sides: 7 }),
            ],
          },
        ],
        customExercises: [
          custom(cOld, {}),
          custom(cTwo, { sides: 2 }),
          custom(cPending, { sides: 1 }),
        ],
      });
      await store.transaction((tx) =>
        applyPullPageInTx(tx, page, {
          wasNoCursor: false,
          serverClockOffsetMs: 0,
          nowMs: 0,
          generateId: () => crypto.randomUUID(),
        }),
      );

      expect(store.listEntries(w1).map((e) => [e.id, e.sides])).toEqual([
        [eOld, null],
        [eTwo, 2],
        [ePending, 1],
        [eNewer, null],
      ]);
      expect(
        new Map(store.listCustomExercises(SAM).map((c) => [c.id, c.sides])),
      ).toEqual(
        new Map([
          [cOld, 1],
          [cTwo, 2],
          [cPending, 2],
        ]),
      );
    });

    it("handles delete-vs-set race: emits notice for app workout, stays silent and counts skipped Hevy workouts", async () => {
      const store = await makeSyncedStore(harness);
      const writer = createLocalWriter({ ownerId: SAM });

      const wApp = "0193c8a1-0000-7000-8000-000000007001";
      const eApp = "0193c8a1-0000-7000-8000-000000007002";
      const sApp1 = "0193c8a1-0000-7000-8000-000000007003";
      const sApp2 = "0193c8a1-0000-7000-8000-000000007004";
      const wHevy = "0193c8a1-0000-7000-8000-000000007010";

      // Seed wApp already synced, then log two sets offline (second stays in outbox after batch 1).
      await store.transaction(async (tx) => {
        await tx.upsertWorkout({
          id: wApp,
          ownerId: SAM,
          updatedAt: "2026-12-15T08:00:00.000Z",
          title: "Push",
          notes: null,
          startedAt: "2026-12-15T08:00:00.000Z",
          finishedAt: null,
          routineId: null,
          source: "app",
          private: false,
          syncError: false,
        });
        await tx.upsertEntry({
          id: eApp,
          ownerId: SAM,
          workoutId: wApp,
          exerciseId: BENCH,
          position: 0,
          supersetGroup: null,
          restSeconds: null,
          notes: null,
          sides: null,
          syncError: false,
        });
        await writer.createSet(tx, sApp1, {
          workoutId: wApp,
          entryId: eApp,
          position: 0,
          reps: 5,
        });
        await writer.createSet(tx, sApp2, {
          workoutId: wApp,
          entryId: eApp,
          position: 1,
          reps: 5,
        });
        await writer.createWorkout(tx, wHevy, {
          title: "Old Hevy Push",
          startedAt: "2025-01-01T08:00:00.000Z",
          source: "hevy",
        });
      });

      const events: SyncEngineEvent[] = [];
      const transport: SyncTransport = {
        getMeta: async () => ({
          ok: true,
          status: 200,
          data: makeDefaultMeta(),
        }),
        push: async (req) => ({
          ok: true,
          status: 200,
          data: {
            rev: 2,
            results: req.ops.map((op) => ({
              opId: op.opId,
              status: "rejected" as const,
              code: "deleted" as const,
              deletedEntity: "workout" as const,
              deletedId: op.id === wHevy ? wHevy : wApp,
              message: "workout deleted",
              current: null,
            })),
          },
        }),
        pull: async () => ({ ok: true, status: 200, data: makeEmptyPull() }),
      };

      // maxPushOps: 1 forces sApp1 to be pushed first while sApp2 is still pending in outbox!
      const engine = createTestEngine({
        store,
        transport,
        selfUserId: SAM,
        maxPushOps: 1,
        onEvent: (ev) => events.push(ev),
      });

      await engine.runCycle();

      // wApp, eApp, sApp1, sApp2 all deleted locally and sApp2 dropped from outbox immediately!
      expect(store.getWorkout(wApp)).toBeNull();
      expect(store.listEntries(wApp)).toHaveLength(0);
      expect(store.listSets(wApp)).toHaveLength(0);
      expect(store.getWorkout(wHevy)).toBeNull();
      expect(store.getOutbox()).toHaveLength(0);

      // Notice emitted ONLY for app workout, not Hevy workout.
      expect(
        events.filter((e) => e.type === "workoutDeletedElsewhere"),
      ).toEqual([{ type: "workoutDeletedElsewhere", workoutId: wApp }]);
      expect(store.getMetadata().hevyDeletedSkippedIds).toEqual([wHevy]);
      // The local rows changed with nothing pulled, and the event says so.
      const done = events.find((e) => e.type === "cycle_succeeded");
      expect(done).toMatchObject({ pulledRows: 0 });
      expect(
        done?.type === "cycle_succeeded" ? done.rejectedOps : 0,
      ).toBeGreaterThan(0);
    });

    it("reports a rejection on the next cycle_succeeded when its own pull failed", async () => {
      const store = await makeSyncedStore(harness);
      const writer = createLocalWriter({ ownerId: SAM });
      const w = "0193c8a1-0000-7000-8000-000000007101";
      await store.transaction((tx) =>
        writer.createWorkout(tx, w, {
          title: "Push",
          startedAt: "2026-12-15T08:00:00.000Z",
        }),
      );

      const events: SyncEngineEvent[] = [];
      let pulls = 0;
      const transport: SyncTransport = {
        getMeta: async () => ({
          ok: true,
          status: 200,
          data: makeDefaultMeta(),
        }),
        push: async (req) => ({
          ok: true,
          status: 200,
          data: {
            rev: 2,
            results: req.ops.map((op) => ({
              opId: op.opId,
              status: "rejected" as const,
              code: "invalid" as const,
              message: "bad title",
              current: null,
            })),
          },
        }),
        pull: async () =>
          ++pulls === 1
            ? {
                ok: false,
                kind: "http",
                status: 500,
                errorBody: null,
                retryAfterMs: null,
              }
            : { ok: true, status: 200, data: makeEmptyPull() },
      };
      const engine = createTestEngine({
        store,
        transport,
        selfUserId: SAM,
        onEvent: (ev) => events.push(ev),
      });

      expect((await engine.runCycle()).status).toBe("backoff");
      expect(events.some((e) => e.type === "cycle_succeeded")).toBe(false);
      await engine.runCycle();
      const done = events.filter((e) => e.type === "cycle_succeeded");
      expect(done).toHaveLength(1);
      expect(done[0]).toMatchObject({ rejectedOps: 1, pulledRows: 0 });
    });

    it("reports rows from a committed page on the next cycle_succeeded when a later page failed", async () => {
      const store = await makeSyncedStore(harness);
      const events: SyncEngineEvent[] = [];
      let pulls = 0;
      const transport: SyncTransport = {
        getMeta: async () => ({
          ok: true,
          status: 200,
          data: makeDefaultMeta(),
        }),
        push: async () => ({
          ok: true,
          status: 200,
          data: { rev: 1, results: [] },
        }),
        pull: async () => {
          pulls += 1;
          if (pulls === 1)
            return {
              ok: true,
              status: 200,
              data: {
                ...makeEmptyPull(),
                cursor: "c1",
                hasMore: true,
                profile: {
                  id: SAM,
                  displayName: "Sam",
                  weightUnit: "lb",
                  updatedAt: "2026-12-15T08:00:00.000Z",
                },
              },
            };
          if (pulls === 2)
            return {
              ok: false,
              kind: "http",
              status: 500,
              errorBody: null,
              retryAfterMs: null,
            };
          return { ok: true, status: 200, data: makeEmptyPull() };
        },
      };
      const engine = createTestEngine({
        store,
        transport,
        selfUserId: SAM,
        onEvent: (ev) => events.push(ev),
      });

      expect((await engine.runCycle()).status).toBe("backoff");
      const second = await engine.runCycle();
      expect(second).toMatchObject({ status: "ok", pulledRows: 0 });
      const done = events.filter((e) => e.type === "cycle_succeeded");
      expect(done).toHaveLength(1);
      expect(done[0]).toMatchObject({ pulledRows: 1 });
    });

    it("marks rejected creates sync_error BEFORE applying current so new rows survive whole-workout replacement, and silently drops forbidden reactions", async () => {
      const store = await makeSyncedStore(harness);
      const writer = createLocalWriter({ ownerId: SAM });

      const w1 = "0193c8a1-0000-7000-8000-000000008001";
      const e1 = "0193c8a1-0000-7000-8000-000000008002";
      const eNew = "0193c8a1-0000-7000-8000-000000008003";
      const sGood = "0193c8a1-0000-7000-8000-000000008004";
      const sBad = "0193c8a1-0000-7000-8000-000000008005";
      const rBad = reactionId(SAM, "0193c8a1-0000-7000-8000-000000008099");

      await store.transaction(async (tx) => {
        await tx.upsertWorkout({
          id: w1,
          ownerId: SAM,
          updatedAt: "2026-12-15T08:00:00.000Z",
          title: "Push",
          notes: null,
          startedAt: "2026-12-15T08:00:00.000Z",
          finishedAt: null,
          routineId: null,
          source: "app",
          private: false,
          syncError: false,
        });
        await tx.upsertEntry({
          id: e1,
          ownerId: SAM,
          workoutId: w1,
          exerciseId: BENCH,
          position: 0,
          supersetGroup: null,
          restSeconds: null,
          notes: null,
          sides: null,
          syncError: false,
        });
        await tx.upsertEntry({
          id: eNew,
          ownerId: SAM,
          workoutId: w1,
          exerciseId: BENCH,
          position: 1,
          supersetGroup: null,
          restSeconds: null,
          notes: null,
          sides: null,
          syncError: false,
        });
        await tx.upsertSet({
          id: sGood,
          ownerId: SAM,
          workoutId: w1,
          entryId: e1,
          position: 0,
          type: "normal",
          weightG: 100_000,
          reps: 5,
          durationS: null,
          distanceM: null,
          rpe: null,
          completedAt: null,
          ...EVEN_SET,
          prKinds: [],
          syncError: false,
        });

        await writer.createSet(tx, sBad, {
          workoutId: w1,
          entryId: eNew,
          position: 0,
          reps: 100,
        });
        await writer.createReaction(tx, rBad, {
          workoutId: "0193c8a1-0000-7000-8000-000000008098",
          setId: "0193c8a1-0000-7000-8000-000000008099",
        });
      });

      const serverCurrentWorkout: PullWorkout = {
        id: w1,
        ownerId: SAM,
        updatedAt: "2026-12-15T08:05:00.000Z",
        title: "Push (Server Copy)",
        notes: null,
        startedAt: "2026-12-15T08:00:00.000Z",
        finishedAt: null,
        routineId: null,
        source: "app",
        private: false,
        reactions: [],
        comments: [],
        entries: [
          {
            id: e1,
            exerciseId: BENCH,
            position: 0,
            supersetGroup: null,
            restSeconds: null,
            notes: null,
            sets: [
              {
                id: sGood,
                position: 0,
                type: "normal",
                weightG: 100_000,
                reps: 5,
                durationS: null,
                distanceM: null,
                rpe: null,
                completedAt: null,
                prKinds: [],
              },
            ],
          },
        ],
      };

      const transport: SyncTransport = {
        getMeta: async () => ({
          ok: true,
          status: 200,
          data: makeDefaultMeta(),
        }),
        push: async (req) => ({
          ok: true,
          status: 200,
          data: {
            rev: 5,
            results: req.ops.map((op) =>
              op.entity === "reaction"
                ? {
                    opId: op.opId,
                    status: "rejected" as const,
                    code: "forbidden" as const,
                    message: "not friends",
                    current: null,
                  }
                : {
                    opId: op.opId,
                    status: "rejected" as const,
                    code: "invalid" as const,
                    message: "reps out of range",
                    current: serverCurrentWorkout,
                  },
            ),
          },
        }),
        pull: async () => ({ ok: true, status: 200, data: makeEmptyPull() }),
      };

      const engine = createTestEngine({ store, transport, selfUserId: SAM });
      await engine.runCycle();

      // Reaction silently deleted with no sync error.
      expect(store.listReactions()).toHaveLength(0);

      // Rejected set sBad marked syncError AND preserved along with its parent entry eNew!
      const sets = store.listSets(w1);
      expect(sets.map((s) => s.id).sort()).toEqual([sGood, sBad].sort());
      expect(sets.find((s) => s.id === sBad)?.syncError).toBe(true);
      expect(
        store
          .listEntries(w1)
          .map((e) => e.id)
          .sort(),
      ).toEqual([e1, eNew].sort());
      // Parent workout reconciled from `current` snapshot.
      expect(store.getWorkout(w1)?.title).toBe("Push (Server Copy)");
      // Exactly 1 sync_errors entry logged for sBad.
      expect(store.getSyncErrors()).toHaveLength(1);
      expect(store.getSyncErrors()[0]).toEqual(
        expect.objectContaining({
          rowId: sBad,
          code: "invalid",
          message: "reps out of range",
        }),
      );
    });

    it("drops a comment the server says is deleted and keeps syncing", async () => {
      const store = await makeSyncedStore(harness);
      const writer = createLocalWriter({ ownerId: SAM });
      const w1 = "0193c8a1-0000-7000-8000-000000008101";
      const c1 = "0193c8a1-0000-7000-8000-000000008102";
      await store.transaction(async (tx) => {
        await writer.createWorkout(tx, w1, {
          title: "Push",
          startedAt: "2026-12-15T08:00:00.000Z",
        });
        await writer.createComment(tx, c1, { workoutId: w1, text: "Nice" });
      });

      let pulls = 0;
      const transport: SyncTransport = {
        getMeta: async () => ({
          ok: true,
          status: 200,
          data: makeDefaultMeta(),
        }),
        push: async (req) => ({
          ok: true,
          status: 200,
          data: {
            rev: 5,
            results: req.ops.map((op) =>
              op.entity === "comment"
                ? {
                    opId: op.opId,
                    status: "rejected" as const,
                    code: "deleted" as const,
                    deletedEntity: "comment" as const,
                    deletedId: c1,
                    message: "comment is deleted",
                    current: null,
                  }
                : { opId: op.opId, status: "applied" as const },
            ),
          },
        }),
        pull: async () => {
          pulls += 1;
          return { ok: true, status: 200, data: makeEmptyPull() };
        },
      };
      const engine = createTestEngine({ store, transport, selfUserId: SAM });

      expect((await engine.runCycle()).status).toBe("ok");
      expect(pulls).toBe(1);
      await store.transaction(async (tx) => {
        expect(await tx.listOutbox()).toEqual([]);
        expect(await tx.getComment(c1)).toBeNull();
      });
      expect(store.getSyncErrors()).toEqual([]);
    });

    it("batches up to 200 ops / 256 KiB UTF-8, halves on 413 immediately, and drops oversized single op with sync_error", async () => {
      const store = await harness.create();
      const writer = createLocalWriter({ ownerId: SAM });

      // Check UTF-8 byte batching directly with multi-byte notes (each within 2,000 char limit).
      const bigNote = "💪".repeat(1_000); // 2,000 UTF-16 code units = 4,000 UTF-8 bytes
      await store.transaction(async (tx) => {
        for (let i = 0; i < 70; i++) {
          await writer.createWorkout(
            tx,
            `0193c8a1-0000-7000-8000-000000009${String(i).padStart(3, "0")}`,
            {
              title: `W${i}`,
              startedAt: "2026-12-15T09:00:00.000Z",
              notes: bigNote,
            },
          );
        }
      });
      const batch = buildPushBatch(store.getOutbox());
      expect(batch.byteLength).toBeLessThanOrEqual(TARGET_PUSH_BYTES);
      expect(batch.entries.length).toBeGreaterThan(50);
      expect(batch.entries.length).toBeLessThan(70);

      // Now test 413 halving + single-op 413 drop.
      const store413 = await makeSyncedStore(harness);
      const wOversized = "0193c8a1-0000-7000-8000-000000009100";
      await store413.transaction(async (tx) => {
        await writer.createWorkout(tx, wOversized, {
          title: "Too Big",
          startedAt: "2026-12-15T09:00:00.000Z",
        });
        for (let i = 1; i <= 5; i++) {
          await writer.createWorkout(
            tx,
            `0193c8a1-0000-7000-8000-00000000910${i}`,
            {
              title: `Good ${i}`,
              startedAt: "2026-12-15T09:00:00.000Z",
            },
          );
        }
      });

      const pushBatchSizes: number[] = [];
      const transport: SyncTransport = {
        getMeta: async () => ({
          ok: true,
          status: 200,
          data: makeDefaultMeta(),
        }),
        push: async (req) => {
          pushBatchSizes.push(req.ops.length);
          // Any batch containing wOversized OR > 2 ops gets 413!
          if (
            req.ops.length > 2 ||
            req.ops.some((op) => op.id === wOversized)
          ) {
            return {
              ok: false,
              kind: "http",
              status: 413,
              errorBody: { error: "too_large", message: "payload too large" },
              retryAfterMs: null,
            };
          }
          return {
            ok: true,
            status: 200,
            data: {
              rev: 1,
              results: req.ops.map((op) => ({
                opId: op.opId,
                status: "applied",
              })),
            },
          };
        },
        pull: async () => ({ ok: true, status: 200, data: makeEmptyPull() }),
      };

      const engine = createTestEngine({
        store: store413,
        transport,
        selfUserId: SAM,
      });
      const succeeded: SyncEngineEvent[] = [];
      engine.subscribe((e) => {
        if (e.type === "cycle_succeeded") succeeded.push(e);
      });
      const res = await engine.runCycle();
      expect(res.status).toBe("ok");
      // Screens re-read on this count, so the row's "Not synced" shows.
      expect(succeeded).toEqual([
        expect.objectContaining({ rejectedOps: 1, pulledRows: 0 }),
      ]);
      // 6 -> 3 -> 1 (dropped with sync_error!), then remaining 5 -> 2 (ok), 3 -> 1 (ok), 2 (ok)!
      expect(pushBatchSizes).toEqual([6, 3, 1, 5, 2, 3, 1, 2]);
      expect(store413.getOutbox()).toHaveLength(0);
      expect(store413.getWorkout(wOversized)?.syncError).toBe(true);
      expect(store413.getSyncErrors()).toEqual([
        expect.objectContaining({
          rowId: wOversized,
          code: "too_large",
        }),
      ]);
    });

    it("resets synced rows on reset:true while keeping pending ops, sync_error rows, and their parent workout/entries", async () => {
      const store = await harness.create();
      const writer = createLocalWriter({ ownerId: SAM });

      const wDeleteMe = "0193c8a1-0000-7000-8000-000000010001";
      const wProtected = "0193c8a1-0000-7000-8000-000000010002";
      const eProtected = "0193c8a1-0000-7000-8000-000000010003";
      const sError = "0193c8a1-0000-7000-8000-000000010004";
      const sPending = "0193c8a1-0000-7000-8000-000000010005";

      await store.transaction(async (tx) => {
        await tx.setMetadata({
          cursor: "stale-epoch-cursor",
          lastProtocolVersion: PROTOCOL_VERSION,
        });
        await tx.upsertWorkout({
          id: wDeleteMe,
          ownerId: SAM,
          updatedAt: "2026-12-14T09:00:00.000Z",
          title: "Stale Workout",
          notes: null,
          startedAt: "2026-12-14T09:00:00.000Z",
          finishedAt: "2026-12-14T10:00:00.000Z",
          routineId: null,
          source: "app",
          private: false,
          syncError: false,
        });
        await tx.upsertWorkout({
          id: wProtected,
          ownerId: SAM,
          updatedAt: "2026-12-15T09:00:00.000Z",
          title: "Protected Parent",
          notes: null,
          startedAt: "2026-12-15T09:00:00.000Z",
          finishedAt: null,
          routineId: null,
          source: "app",
          private: false,
          syncError: false,
        });
        await tx.upsertEntry({
          id: eProtected,
          ownerId: SAM,
          workoutId: wProtected,
          exerciseId: BENCH,
          position: 0,
          supersetGroup: null,
          restSeconds: null,
          notes: null,
          sides: null,
          syncError: false,
        });
        await tx.upsertSet({
          id: sError,
          ownerId: SAM,
          workoutId: wProtected,
          entryId: eProtected,
          position: 0,
          type: "normal",
          weightG: 100_000,
          reps: 5,
          durationS: null,
          distanceM: null,
          rpe: null,
          completedAt: null,
          ...EVEN_SET,
          prKinds: [],
          syncError: true,
        });
      });

      const transport: SyncTransport = {
        getMeta: async () => ({
          ok: true,
          status: 200,
          data: makeDefaultMeta(),
        }),
        push: async () => ({
          ok: true,
          status: 200,
          data: { rev: 1, results: [] },
        }),
        pull: async () => {
          // User logs a pending set while pull is in flight.
          await store.transaction(async (tx) => {
            await writer.createSet(tx, sPending, {
              workoutId: wProtected,
              entryId: eProtected,
              position: 1,
              reps: 6,
            });
          });
          return {
            ok: true,
            status: 200,
            data: makeEmptyPull({
              cursor: "new-epoch-cursor",
              hasMore: false,
              reset: true,
            }),
          };
        },
      };

      let recomputed = false;
      const engine = createTestEngine({
        store,
        transport,
        selfUserId: SAM,
        recomputePrs: async () => {
          recomputed = true;
        },
      });

      await engine.runCycle();

      expect(store.getWorkout(wDeleteMe)).toBeNull();
      expect(store.getWorkout(wProtected)).not.toBeNull();
      expect(store.listEntries(wProtected).map((e) => e.id)).toEqual([
        eProtected,
      ]);
      expect(
        store
          .listSets(wProtected)
          .map((s) => s.id)
          .sort(),
      ).toEqual([sError, sPending].sort());
      expect(recomputed).toBe(true);
      expect(store.getMetadata().cursor).toBe("new-epoch-cursor");
    });

    it("discards cursor on protocol version upgrade and checks /v1/meta at launch and after >1 hour", async () => {
      const store = await harness.create();
      await store.transaction(async (tx) => {
        await tx.setMetadata({
          cursor: "v1-cursor",
          lastProtocolVersion: 1,
          firstSyncDone: true,
        });
      });

      const scheduler = new TestScheduler();
      let metaCalls = 0;
      const pullCursors: Array<string | null> = [];
      const seenProtocolHeaders: number[] = [];

      const transport: SyncTransport = {
        getMeta: async () => {
          metaCalls += 1;
          return {
            ok: true,
            status: 200,
            data: makeDefaultMeta({
              protocolVersion: 2,
              minProtocolVersion: 1,
            }),
          };
        },
        push: async (_req, v) => {
          seenProtocolHeaders.push(v);
          return { ok: true, status: 200, data: { rev: 1, results: [] } };
        },
        pull: async (params, v) => {
          seenProtocolHeaders.push(v);
          pullCursors.push(params.cursor);
          return {
            ok: true,
            status: 200,
            data: makeEmptyPull({ cursor: "v2-cursor", hasMore: false }),
          };
        },
      };

      let recomputed = 0;
      const engine = createTestEngine({
        store,
        transport,
        protocolVersion: 2,
        now: () => scheduler.nowMs,
        recomputePrs: async () => {
          recomputed += 1;
        },
      });

      // Cycle 1: checks /v1/meta, discards v1-cursor, pulls with cursor=null, runs PR recompute.
      await engine.runCycle();
      expect(metaCalls).toBe(1);
      expect(pullCursors).toEqual([null]);
      expect(seenProtocolHeaders).toEqual([2]);
      expect(store.getMetadata().lastProtocolVersion).toBe(2);
      expect(store.getMetadata().cursor).toBe("v2-cursor");
      expect(recomputed).toBe(1);

      // Cycle 2 within 1 hour: does NOT re-check /v1/meta, uses v2-cursor.
      scheduler.nowMs += 30 * 60 * 1000;
      await engine.runCycle();
      expect(metaCalls).toBe(1);
      expect(pullCursors).toEqual([null, "v2-cursor"]);

      // Cycle 3 after > 1 hour: re-checks /v1/meta.
      scheduler.nowMs += 31 * 60 * 1000;
      await engine.runCycle();
      expect(metaCalls).toBe(2);
    });

    it("surfaces protocol_too_old (426 / meta) and protocol_too_new (400 / meta) without losing outbox", async () => {
      const store1 = await harness.create();
      const writer = createLocalWriter({ ownerId: SAM });
      await store1.transaction(async (tx) => {
        await writer.createWorkout(tx, "0193c8a1-0000-7000-8000-000000011001", {
          title: "Offline Push",
          startedAt: "2026-12-15T09:00:00.000Z",
        });
      });

      const engineOld = createTestEngine({
        store: store1,
        transport: {
          getMeta: async () => ({
            ok: true,
            status: 200,
            data: makeDefaultMeta({
              protocolVersion: 3,
              minProtocolVersion: 2,
            }),
          }),
          push: async () => {
            throw new Error("should not push");
          },
          pull: async () => {
            throw new Error("should not pull");
          },
        },
        protocolVersion: 1,
      });

      const rOld = await engineOld.runCycle();
      expect(rOld).toEqual({
        status: "blocked",
        block: {
          kind: "protocol_too_old",
          minProtocolVersion: 2,
          serverProtocolVersion: 3,
        },
      });
      expect(store1.getOutbox()).toHaveLength(1);

      // Also test direct 400 protocol_too_new on push (e.g. server downgraded or meta skipped).
      const store2 = await makeSyncedStore(harness);
      await store2.transaction(async (tx) => {
        await tx.setMetadata({ lastProtocolVersion: 2 });
        await writer.createWorkout(tx, "0193c8a1-0000-7000-8000-000000011002", {
          title: "Push",
          startedAt: "2026-12-15T09:00:00.000Z",
        });
      });
      const engineNew = createTestEngine({
        store: store2,
        transport: {
          getMeta: async () => ({
            ok: true,
            status: 200,
            data: makeDefaultMeta({
              protocolVersion: 2,
              minProtocolVersion: 1,
            }),
          }),
          push: async () => ({
            ok: false,
            kind: "http",
            status: 400,
            errorBody: { error: "protocol_too_new", protocolVersion: 1 },
            retryAfterMs: null,
          }),
          pull: async () => {
            throw new Error("should not pull");
          },
        },
        protocolVersion: 2,
      });

      const rNew = await engineNew.runCycle();
      expect(rNew).toEqual({
        status: "blocked",
        block: {
          kind: "protocol_too_new",
          serverProtocolVersion: 1,
        },
      });
      expect(store2.getOutbox()).toHaveLength(1);

      // Live close codes also transition engine cleanly.
      const engineLive = createTestEngine({
        store: await harness.create(),
        transport: {
          getMeta: async () => ({
            ok: true,
            status: 200,
            data: makeDefaultMeta(),
          }),
          push: async () => ({
            ok: true,
            status: 200,
            data: { rev: 1, results: [] },
          }),
          pull: async () => ({ ok: true, status: 200, data: makeEmptyPull() }),
        },
      });
      engineLive.handleLiveCloseCode(WS_CLOSE_PROTOCOL_TOO_OLD);
      expect(engineLive.getState().block).toEqual({ kind: "protocol_too_old" });
    });

    it("enforces full retry/backoff matrix, Retry-After, 401 stop + resume, other 4xx stop, and immediate triggers", async () => {
      const store = await makeSyncedStore(harness);
      const writer = createLocalWriter({ ownerId: SAM });
      const scheduler = new TestScheduler();

      await store.transaction(async (tx) => {
        await writer.createWorkout(tx, "0193c8a1-0000-7000-8000-000000012001", {
          title: "Backoff Test",
          startedAt: "2026-12-15T09:00:00.000Z",
        });
      });

      const firstOpId = store.getOutbox()[0]?.opId;
      if (!firstOpId) {
        throw new Error("expected queued op");
      }

      const pushResponses: Array<HttpResult<PushResponse>> = [
        {
          ok: false,
          kind: "http",
          status: 500,
          errorBody: null,
          retryAfterMs: null,
        },
        {
          ok: false,
          kind: "http",
          status: 429,
          errorBody: null,
          retryAfterMs: 20_000,
        },
        {
          ok: false,
          kind: "http",
          status: 401,
          errorBody: { error: "unauthorized" },
          retryAfterMs: null,
        },
        {
          ok: true,
          status: 200,
          data: {
            rev: 1,
            results: [{ opId: firstOpId, status: "applied" }],
          },
        },
      ];
      let pushIdx = 0;
      let pullCalls = 0;

      const engine = createTestEngine({
        store,
        transport: {
          getMeta: async () => ({
            ok: true,
            status: 200,
            data: makeDefaultMeta(),
          }),
          push: async () => {
            const next = pushResponses[pushIdx++];
            if (!next) {
              throw new Error("unexpected push");
            }
            return next;
          },
          pull: async () => {
            pullCalls += 1;
            return { ok: true, status: 200, data: makeEmptyPull() };
          },
        },
        scheduler,
        now: () => scheduler.nowMs,
        random: () => 1,
      });

      // Launch -> hits 500 (client jitter backoff 1s, no Retry-After).
      engine.start();
      await flushMicrotasks();
      expect(engine.getState().status).toBe("backoff");
      expect(engine.getState().attempt).toBe(1);
      expect(pullCalls).toBe(0); // Push failure MUST NOT pull!

      // local_write during backoff does NOT bypass backoff.
      engine.trigger("local_write");
      await flushMicrotasks();
      expect(pushIdx).toBe(1);

      // foreground DOES bypass client jitter immediately -> hits 429 Retry-After 20s.
      engine.trigger("foreground");
      await flushMicrotasks();
      expect(pushIdx).toBe(2);
      expect(engine.getState().status).toBe("backoff");

      // foreground during server-mandated Retry-After MUST NOT bypass the 20s floor.
      engine.trigger("foreground");
      await flushMicrotasks();
      expect(pushIdx).toBe(2);

      // Advance 20s -> backoff timer fires -> hits 401 -> blocks preserving outbox!
      await scheduler.advanceBy(20_000);
      expect(pushIdx).toBe(3);
      expect(engine.getState().block).toEqual({ kind: "unauthorized" });
      expect(store.getOutbox()).toHaveLength(1);

      // Normal triggers stay blocked while unauthorized.
      engine.trigger("online");
      await flushMicrotasks();
      expect(pushIdx).toBe(3);

      // resumeAfterAuth clears 401 block and pushes preserved outbox + pulls!
      engine.resumeAfterAuth();
      await flushMicrotasks();
      expect(pushIdx).toBe(4);
      expect(pullCalls).toBe(1);
      expect(store.getOutbox()).toHaveLength(0);
      expect(engine.getState().status).toBe("idle");
      expect(engine.getState().attempt).toBe(0);

      // Live 4401 also blocks with unauthorized.
      engine.handleLiveCloseCode(WS_CLOSE_UNAUTHORIZED);
      expect(engine.getState().block).toEqual({ kind: "unauthorized" });

      // Other 4xx (e.g. 400 bad_request) stops loop for session with client_error.
      const engine4xx = createTestEngine({
        store: await harness.create(),
        transport: {
          getMeta: async () => ({
            ok: true,
            status: 200,
            data: makeDefaultMeta(),
          }),
          push: async () => ({
            ok: true,
            status: 200,
            data: { rev: 0, results: [] },
          }),
          pull: async () => ({
            ok: false,
            kind: "http",
            status: 400,
            errorBody: { error: "bad_request", message: "bad limit" },
            retryAfterMs: null,
          }),
        },
      });
      const r4xx = await engine4xx.runCycle();
      expect(r4xx).toEqual({
        status: "blocked",
        block: {
          kind: "client_error",
          status: 400,
          code: "bad_request",
          message: "bad limit",
        },
      });
    });

    it("tries again after a refusal only when someone asks, and keeps the outbox", async () => {
      const store = await makeSyncedStore(harness);
      const writer = createLocalWriter({ ownerId: SAM });
      await store.transaction(async (tx) => {
        await writer.createWorkout(tx, "0193c8a1-0000-7000-8000-000000012101", {
          title: "Refused once",
          startedAt: "2026-12-15T09:00:00.000Z",
        });
      });
      let refuse = true;
      let pushes = 0;
      const events: SyncEngineEvent[] = [];
      const engine = createTestEngine({
        store,
        transport: {
          getMeta: async () => ({
            ok: true,
            status: 200,
            data: makeDefaultMeta(),
          }),
          push: async ({ ops }) => {
            pushes += 1;
            return refuse
              ? {
                  ok: false,
                  kind: "http",
                  status: 403,
                  errorBody: null,
                  retryAfterMs: null,
                }
              : {
                  ok: true,
                  status: 200,
                  data: {
                    rev: 1,
                    results: ops.map(({ opId }) => ({
                      opId,
                      status: "applied",
                    })),
                  },
                };
          },
          pull: async () => ({ ok: true, status: 200, data: makeEmptyPull() }),
        },
        onEvent: (e) => events.push(e),
      });
      engine.start();
      await flushMicrotasks();
      expect(engine.getState().block).toMatchObject({ kind: "client_error" });
      expect(pushes).toBe(1);

      // Nothing the app does by itself asks the same thing of the server again.
      for (const reason of [
        "local_write",
        "foreground",
        "online",
        "live_hello",
      ] as const)
        await engine.requestCycle(reason);
      expect(pushes).toBe(1);

      await engine.requestCycle("manual_refresh");
      expect(pushes).toBe(2);
      expect(engine.getState().block).toMatchObject({ kind: "client_error" });
      expect(store.getOutbox()).toHaveLength(1);

      refuse = false;
      await engine.requestCycle("manual_refresh");
      expect(engine.getState()).toMatchObject({ status: "idle", block: null });
      expect(store.getOutbox()).toHaveLength(0);
      expect(
        events
          .map((e) => e.type)
          .filter((t) => t === "blocked" || t === "unblocked"),
      ).toEqual(["blocked", "unblocked", "blocked", "unblocked"]);
      engine.stop();
    });

    it("says why a sync failed until one works", async () => {
      const http = (status: number): HttpErrorResult => ({
        ok: false,
        kind: "http",
        status,
        errorBody: null,
        retryAfterMs: null,
      });
      let answer: HttpResult<PullResponse>;
      const failures: unknown[] = [];
      const engine = createTestEngine({
        store: await harness.create(),
        transport: {
          getMeta: async () => ({
            ok: true,
            status: 200,
            data: makeDefaultMeta(),
          }),
          push: async () => ({
            ok: true,
            status: 200,
            data: { rev: 1, results: [] },
          }),
          pull: async () => answer,
        },
        onEvent: (e) => {
          if (e.type === "cycle_backoff") failures.push(e.failure);
        },
      });
      const cases: [HttpResult<PullResponse>, SyncFailure][] = [
        [
          { ok: false, kind: "network", message: "Network request failed" },
          { kind: "unreachable", timedOut: false },
        ],
        [
          {
            ok: false,
            kind: "network",
            message: "Request timed out",
            timeout: "total",
          },
          { kind: "unreachable", timedOut: true },
        ],
        [http(502), { kind: "server_error", status: 502 }],
        [http(429), { kind: "server_error", status: 429 }],
        // A Wi-Fi sign-in page answers 200 with a page of its own.
        [{ ...http(500), notJson: true }, { kind: "not_lite" }],
        [
          {
            ok: true,
            status: 200,
            data: makeEmptyPull({ owners: [] }),
          },
          { kind: "server_error", status: 200 },
        ],
      ];
      for (const [next, failure] of cases) {
        answer = next;
        await engine.runCycle();
        expect(engine.getState().failure).toEqual(failure);
        expect(failures.at(-1)).toEqual(failure);
      }
      answer = { ok: true, status: 200, data: makeEmptyPull() };
      await engine.runCycle();
      expect(engine.getState().failure).toBeNull();
    });

    it("calls a crash in the app's own code local, and says when the phone can't save", async () => {
      let crash = "undefined is not a function";
      const engine = createTestEngine({
        store: await harness.create(),
        transport: {
          getMeta: async () => ({
            ok: true,
            status: 200,
            data: makeDefaultMeta(),
          }),
          push: async () => ({
            ok: true,
            status: 200,
            data: { rev: 1, results: [] },
          }),
          pull: async () => {
            throw new Error(crash);
          },
        },
      });
      for (const [message, storage] of [
        [crash, null],
        ["database or disk is full", "full"],
        ["disk I/O error", "broken"],
      ] as const) {
        crash = message;
        await engine.runCycle();
        expect(engine.getState().failure).toEqual({ kind: "local", storage });
      }
    });

    it("enforces single-flight push-then-pull, rejects missing owners without wiping data, and ignores unknown fields/enums", async () => {
      const store = await harness.create();
      await store.transaction(async (tx) => {
        await tx.upsertWorkout({
          id: "w-existing",
          ownerId: SAM,
          updatedAt: "2026-12-15T08:00:00.000Z",
          title: "Keep Me",
          notes: null,
          startedAt: "2026-12-15T08:00:00.000Z",
          finishedAt: null,
          routineId: null,
          source: "app",
          private: false,
          syncError: false,
        });
      });

      let activeRequests = 0;
      let maxConcurrent = 0;
      let pullNum = 0;

      const transport: SyncTransport = {
        getMeta: async () => ({
          ok: true,
          status: 200,
          data: makeDefaultMeta(),
        }),
        push: async () => ({
          ok: true,
          status: 200,
          data: { rev: 1, results: [] },
        }),
        pull: async (_params: PullRequestParams) => {
          activeRequests += 1;
          maxConcurrent = Math.max(maxConcurrent, activeRequests);
          await Promise.resolve();
          pullNum += 1;
          try {
            if (pullNum === 1) {
              // Broken server returning empty owners list -> must discard and NOT wipe w-existing!
              return {
                ok: true,
                status: 200,
                data: makeEmptyPull({ owners: [] }),
              };
            }
            // Newer server sending unknown top-level keys, unknown row fields, and unknown enum values.
            const forwardCompatPage = {
              ...makeEmptyPull(),
              futureTopLevelKey: { hello: true },
              workouts: [
                {
                  id: "w-future",
                  ownerId: SAM,
                  updatedAt: "2026-12-15T09:00:00.000Z",
                  title: "Future Workout",
                  notes: null,
                  startedAt: "2026-12-15T09:00:00.000Z",
                  finishedAt: null,
                  routineId: null,
                  source: "garmin",
                  unknownWorkoutField: 123,
                  private: false,
                  reactions: [],
                  comments: [],
                  entries: [
                    {
                      id: "e-future",
                      exerciseId: BENCH,
                      position: 0,
                      supersetGroup: null,
                      restSeconds: null,
                      notes: null,
                      sets: [
                        {
                          id: "s-future",
                          position: 0,
                          type: "myorep",
                          weightG: 60_000,
                          reps: 12,
                          durationS: null,
                          distanceM: null,
                          rpe: null,
                          completedAt: "2026-12-15T09:05:00.000Z",
                          prKinds: ["weight", "futurePrKind"],
                          unknownSetField: "ignored",
                        },
                      ],
                    },
                  ],
                },
              ],
            } as unknown as PullResponse;

            return { ok: true, status: 200, data: forwardCompatPage };
          } finally {
            activeRequests -= 1;
          }
        },
      };

      const engine = createTestEngine({ store, transport, selfUserId: SAM });

      // Launch two concurrent runCycle calls -> must serialize cleanly (maxConcurrent === 1).
      const [r1, r2] = await Promise.all([
        engine.runCycle(),
        engine.runCycle(),
      ]);
      expect(maxConcurrent).toBe(1);
      expect(r1.status).toBe("backoff");
      expect(r2.status).toBe("ok");

      // Existing workout survived the broken empty-owners response.
      expect(store.getWorkout("w-existing")).not.toBeNull();
      // Forward-compat row stored cleanly with unknown enum strings preserved.
      expect(store.getWorkout("w-future")?.source).toBe("garmin");
      expect(store.listSets("w-future")[0]?.type).toBe("myorep");
      expect(store.listSets("w-future")[0]?.prKinds).toEqual([
        "weight",
        "futurePrKind",
      ]);
    });

    it("rolls back store transactions cleanly when an error is thrown", async () => {
      const store = await harness.create();
      await store.transaction(async (tx) => {
        await tx.setMetadata({ cursor: "c-before" });
      });

      await expect(
        store.transaction(async (tx) => {
          await tx.setMetadata({ cursor: "c-should-rollback" });
          await tx.upsertWorkout({
            id: "w-rollback",
            ownerId: SAM,
            updatedAt: null,
            title: "Should Not Commit",
            notes: null,
            startedAt: "2026-12-15T09:00:00.000Z",
            finishedAt: null,
            routineId: null,
            source: "app",
            private: false,
            syncError: false,
          });
          throw new Error("boom");
        }),
      ).rejects.toThrow("boom");

      expect(store.getMetadata().cursor).toBe("c-before");
      expect(store.getWorkout("w-rollback")).toBeNull();
    });

    it("B1: preserves ALL multiple rejected creates in one workout when current snapshot is returned", async () => {
      const store = await makeSyncedStore(harness);
      const writer = createLocalWriter({ ownerId: SAM });

      const w1 = "0193c8a1-0000-7000-8000-000000020001";
      const e1 = "0193c8a1-0000-7000-8000-000000020002";
      const sBad1 = "0193c8a1-0000-7000-8000-000000020003";
      const sBad2 = "0193c8a1-0000-7000-8000-000000020004";

      await store.transaction(async (tx) => {
        await tx.upsertWorkout({
          id: w1,
          ownerId: SAM,
          updatedAt: "2026-12-15T08:00:00.000Z",
          title: "Push",
          notes: null,
          startedAt: "2026-12-15T08:00:00.000Z",
          finishedAt: null,
          routineId: null,
          source: "app",
          private: false,
          syncError: false,
        });
        await tx.upsertEntry({
          id: e1,
          ownerId: SAM,
          workoutId: w1,
          exerciseId: BENCH,
          position: 0,
          supersetGroup: null,
          restSeconds: null,
          notes: null,
          sides: null,
          syncError: false,
        });
        await writer.createSet(tx, sBad1, {
          workoutId: w1,
          entryId: e1,
          position: 0,
          reps: 5,
        });
        await writer.createSet(tx, sBad2, {
          workoutId: w1,
          entryId: e1,
          position: 1,
          reps: 6,
        });
      });

      const serverCurrent: PullWorkout = {
        id: w1,
        ownerId: SAM,
        updatedAt: "2026-12-15T08:05:00.000Z",
        title: "Push",
        notes: null,
        startedAt: "2026-12-15T08:00:00.000Z",
        finishedAt: null,
        routineId: null,
        source: "app",
        private: false,
        reactions: [],
        comments: [],
        entries: [
          {
            id: e1,
            exerciseId: BENCH,
            position: 0,
            supersetGroup: null,
            restSeconds: null,
            notes: null,
            sets: [],
          },
        ],
      };

      const engine = createTestEngine({
        store,
        transport: {
          getMeta: async () => ({
            ok: true,
            status: 200,
            data: makeDefaultMeta(),
          }),
          push: async (req) => ({
            ok: true,
            status: 200,
            data: {
              rev: 1,
              results: req.ops.map((op) => ({
                opId: op.opId,
                status: "rejected" as const,
                code: "invalid" as const,
                message: "invalid set",
                current: serverCurrent,
              })),
            },
          }),
          pull: async () => ({ ok: true, status: 200, data: makeEmptyPull() }),
        },
        selfUserId: SAM,
      });

      await engine.runCycle();

      expect(store.getOutbox()).toHaveLength(0);
      expect(store.getSyncErrors()).toHaveLength(2);
      const sets = store.listSets(w1);
      expect(sets.map((s) => s.id).sort()).toEqual([sBad1, sBad2].sort());
      expect(sets.every((s) => s.syncError)).toBe(true);
    });

    it("B2 & M1: strictly serializes 3+ concurrent runCycle calls and drains dirty triggers", async () => {
      const store = await harness.create();
      const writer = createLocalWriter({ ownerId: SAM });
      let active = 0;
      let maxActive = 0;
      let pullNum = 0;
      const seenCursors: Array<string | null> = [];
      const pushedOps: string[] = [];

      const engine = createTestEngine({
        store,
        transport: {
          getMeta: async () => ({
            ok: true,
            status: 200,
            data: makeDefaultMeta(),
          }),
          push: async (req) => {
            active += 1;
            maxActive = Math.max(maxActive, active);
            await Promise.resolve();
            for (const op of req.ops) {
              pushedOps.push(op.id);
            }
            active -= 1;
            return {
              ok: true,
              status: 200,
              data: {
                rev: 1,
                results: req.ops.map((op) => ({
                  opId: op.opId,
                  status: "applied",
                })),
              },
            };
          },
          pull: async (params) => {
            active += 1;
            maxActive = Math.max(maxActive, active);
            seenCursors.push(params.cursor);
            pullNum += 1;
            const currentPull = pullNum;
            if (currentPull === 1) {
              // Local write + trigger while pull 1 is in flight!
              await store.transaction(async (tx) => {
                await writer.createWorkout(
                  tx,
                  "0193c8a1-0000-7000-8000-000000021001",
                  {
                    title: "Logged Mid-Pull",
                    startedAt: "2026-12-15T09:00:00.000Z",
                  },
                );
              });
              engine.trigger("local_write");
            }
            await Promise.resolve();
            active -= 1;
            return {
              ok: true,
              status: 200,
              data: makeEmptyPull({ cursor: `c-${currentPull}` }),
            };
          },
        },
        selfUserId: SAM,
      });

      const results = await Promise.all([
        engine.runCycle(),
        engine.runCycle(),
        engine.runCycle(),
      ]);
      await flushMicrotasks();

      expect(maxActive).toBe(1);
      expect(results.every((r) => r.status === "ok")).toBe(true);
      // Strict sequential cursors: never repeated or regressed!
      expect(seenCursors[0]).toBeNull();
      expect(seenCursors[1]).toBe("c-1");
      expect(seenCursors[2]).toBe("c-2");
      expect(store.getMetadata().cursor).toBe(`c-${pullNum}`);
      // Dirty local write triggered mid-pull was NOT stranded!
      expect(pushedOps).toContain("0193c8a1-0000-7000-8000-000000021001");
      expect(store.getOutbox()).toHaveLength(0);
    });

    it("M3 & M4: multi-page reset disables firstSyncDone until final page, and authoritative tombstones delete syncError rows", async () => {
      const store = await harness.create();
      const wErrored = "0193c8a1-0000-7000-8000-000000022001";
      const eErrored = "0193c8a1-0000-7000-8000-000000022002";
      const sErrored = "0193c8a1-0000-7000-8000-000000022003";

      await store.transaction(async (tx) => {
        await tx.setMetadata({
          cursor: "c-old",
          lastProtocolVersion: PROTOCOL_VERSION,
          firstSyncDone: true,
        });
        await tx.upsertWorkout({
          id: wErrored,
          ownerId: SAM,
          updatedAt: "2026-12-15T08:00:00.000Z",
          title: "To Be Tombstoned",
          notes: null,
          startedAt: "2026-12-15T08:00:00.000Z",
          finishedAt: null,
          routineId: null,
          source: "app",
          private: false,
          syncError: false,
        });
        await tx.upsertEntry({
          id: eErrored,
          ownerId: SAM,
          workoutId: wErrored,
          exerciseId: BENCH,
          position: 0,
          supersetGroup: null,
          restSeconds: null,
          notes: null,
          sides: null,
          syncError: false,
        });
        await tx.upsertSet({
          id: sErrored,
          ownerId: SAM,
          workoutId: wErrored,
          entryId: eErrored,
          position: 0,
          type: "normal",
          weightG: 100_000,
          reps: 5,
          durationS: null,
          distanceM: null,
          rpe: null,
          completedAt: null,
          ...EVEN_SET,
          prKinds: [],
          syncError: true,
        });
      });

      let pullCount = 0;
      let observedFirstSyncDoneMidReset: boolean | null = null;
      const engine = createTestEngine({
        store,
        transport: {
          getMeta: async () => ({
            ok: true,
            status: 200,
            data: makeDefaultMeta(),
          }),
          push: async () => ({
            ok: true,
            status: 200,
            data: { rev: 1, results: [] },
          }),
          pull: async () => {
            pullCount += 1;
            if (pullCount === 1) {
              return {
                ok: true,
                status: 200,
                data: makeEmptyPull({
                  cursor: "reset-p1",
                  hasMore: true,
                  reset: true,
                }),
              };
            }
            // Observe persisted state after page 1 before page 2 arrives.
            observedFirstSyncDoneMidReset = store.getMetadata().firstSyncDone;
            return {
              ok: true,
              status: 200,
              data: makeEmptyPull({
                cursor: "reset-p2",
                hasMore: false,
                reset: false,
                deleted: [{ entity: "workout", id: wErrored, ownerId: SAM }],
              }),
            };
          },
        },
        selfUserId: SAM,
      });

      await engine.runCycle();

      // Multi-page reset flipped firstSyncDone back to false during page 1, then true on page 2.
      expect(observedFirstSyncDoneMidReset).toBe(false);
      expect(store.getMetadata().firstSyncDone).toBe(true);
      // Authoritative tombstone deleted wErrored even though sErrored had syncError: true!
      expect(store.getWorkout(wErrored)).toBeNull();
      expect(store.listSets(wErrored)).toHaveLength(0);
    });

    it("M5: deleted-parent rejection cascades to pending ops on locally removed children", async () => {
      const store = await makeSyncedStore(harness);
      const writer = createLocalWriter({ ownerId: SAM });

      const w1 = "0193c8a1-0000-7000-8000-000000023001";
      const e1 = "0193c8a1-0000-7000-8000-000000023002";
      const s1 = "0193c8a1-0000-7000-8000-000000023003";

      await store.transaction(async (tx) => {
        await tx.upsertWorkout({
          id: w1,
          ownerId: SAM,
          updatedAt: "2026-12-15T08:00:00.000Z",
          title: "Push",
          notes: null,
          startedAt: "2026-12-15T08:00:00.000Z",
          finishedAt: null,
          routineId: null,
          source: "app",
          private: false,
          syncError: false,
        });
        await tx.upsertEntry({
          id: e1,
          ownerId: SAM,
          workoutId: w1,
          exerciseId: BENCH,
          position: 0,
          supersetGroup: null,
          restSeconds: null,
          notes: null,
          sides: null,
          syncError: false,
        });
        await tx.upsertSet({
          id: s1,
          ownerId: SAM,
          workoutId: w1,
          entryId: e1,
          position: 0,
          type: "normal",
          weightG: 100_000,
          reps: 5,
          durationS: null,
          distanceM: null,
          rpe: null,
          completedAt: null,
          ...EVEN_SET,
          prKinds: [],
          syncError: false,
        });

        // Patch s1, patch s1 again, then locally delete s1 (removing s1 from local table!).
        await writer.patchSet(tx, s1, { reps: 6 });
        await writer.patchSet(tx, s1, { reps: 7 });
        await writer.deleteRow(tx, "set", s1);
      });

      let pushCalls = 0;
      const engine = createTestEngine({
        store,
        maxPushOps: 1,
        transport: {
          getMeta: async () => ({
            ok: true,
            status: 200,
            data: makeDefaultMeta(),
          }),
          push: async (req) => {
            pushCalls += 1;
            return {
              ok: true,
              status: 200,
              data: {
                rev: 2,
                results: req.ops.map((op) => ({
                  opId: op.opId,
                  status: "rejected" as const,
                  code: "deleted" as const,
                  deletedEntity: "workout" as const,
                  deletedId: w1,
                  message: "workout deleted",
                  current: null,
                })),
              },
            };
          },
          pull: async () => ({ ok: true, status: 200, data: makeEmptyPull() }),
        },
        selfUserId: SAM,
      });

      await engine.runCycle();

      // Only 1 push was needed because both later ops on locally-deleted s1 were dropped!
      expect(pushCalls).toBe(1);
      expect(store.getOutbox()).toHaveLength(0);
      expect(store.getWorkout(w1)).toBeNull();
    });

    it("M6, M7 & M8: aborts active cycle on 4401, rejects malformed pull/push payloads, and isolates throwing listeners", async () => {
      const store = await harness.create();
      await store.transaction(async (tx) => {
        await tx.upsertWorkout({
          id: "w-safe",
          ownerId: SAM,
          updatedAt: "2026-12-15T08:00:00.000Z",
          title: "Safe",
          notes: null,
          startedAt: "2026-12-15T08:00:00.000Z",
          finishedAt: null,
          routineId: null,
          source: "app",
          private: false,
          syncError: false,
        });
      });

      // M7: malformed owner object (missing userId) MUST be rejected without wiping w-safe.
      const engineBadOwner = createTestEngine({
        store,
        selfUserId: SAM,
        transport: {
          getMeta: async () => ({
            ok: true,
            status: 200,
            data: makeDefaultMeta(),
          }),
          push: async () => ({
            ok: true,
            status: 200,
            data: { rev: 1, results: [] },
          }),
          pull: async () => ({
            ok: true,
            status: 200,
            data: makeEmptyPull({
              owners: [{ self: true } as unknown as PullOwner],
            }),
          }),
        },
        onEvent: () => {
          // M8: throwing listener must not break sync or leave engine stuck!
          throw new Error("UI listener crashed");
        },
      });

      const badOwnerRes = await engineBadOwner.runCycle();
      expect(badOwnerRes.status).toBe("backoff");
      expect(engineBadOwner.getState().status).toBe("backoff");
      expect(store.getWorkout("w-safe")).not.toBeNull();

      // M6: 4401 arriving mid-page-1 aborts before page 2 and preserves blocked state.
      let pullCalls = 0;
      const engineAbort = createTestEngine({
        store: await harness.create(),
        selfUserId: SAM,
        transport: {
          getMeta: async () => ({
            ok: true,
            status: 200,
            data: makeDefaultMeta(),
          }),
          push: async () => ({
            ok: true,
            status: 200,
            data: { rev: 1, results: [] },
          }),
          pull: async () => {
            pullCalls += 1;
            engineAbort.handleLiveCloseCode(WS_CLOSE_UNAUTHORIZED);
            return {
              ok: true,
              status: 200,
              data: makeEmptyPull({ hasMore: true, cursor: "p1" }),
            };
          },
        },
      });

      const abortRes = await engineAbort.runCycle();
      expect(pullCalls).toBe(1);
      expect(abortRes).toEqual({
        status: "blocked",
        block: { kind: "unauthorized" },
      });
      expect(engineAbort.getState().status).toBe("blocked");
    });

    it("M10 & M11: enforces local write validation, immutable fields, and patches routines before deleting a routine folder", async () => {
      const store = await harness.create();
      const writer = createLocalWriter({ ownerId: SAM });

      const folderId = "0193c8a1-0000-7000-8000-000000024001";
      const routineId = "0193c8a1-0000-7000-8000-000000024002";

      await store.transaction(async (tx) => {
        await writer.createRoutineFolder(tx, folderId, {
          name: "PPL",
          position: 0,
        });
        await writer.createRoutine(tx, routineId, {
          name: "Push A",
          folderId,
          position: 0,
          exercises: [],
        });
      });

      // Deleting folder MUST patch routine.folderId -> null BEFORE deleting folder!
      await store.transaction(async (tx) => {
        await writer.deleteRow(tx, "routineFolder", folderId);
      });

      const outbox = store.getOutbox();
      expect(
        outbox.slice(-2).map((op) => ({
          entity: op.entity,
          rowId: op.rowId,
          kind: op.kind,
          fields: op.fields,
        })),
      ).toEqual([
        {
          entity: "routine",
          rowId: routineId,
          kind: "upsert",
          fields: { folderId: null },
        },
        {
          entity: "routineFolder",
          rowId: folderId,
          kind: "delete",
          fields: null,
        },
      ]);
      expect(store.listRoutines()[0]?.folderId).toBeNull();
      expect(store.listRoutineFolders()).toHaveLength(0);

      // M10: invalid limits, unknown fields, and immutable field changes throw before mutation.
      await expect(
        store.transaction(async (tx) => {
          await writer.createWorkout(
            tx,
            "0193c8a1-0000-7000-8000-000000024010",
            {
              title: "x".repeat(101),
              startedAt: "2026-12-15T09:00:00.000Z",
            },
          );
        }),
      ).rejects.toThrow(/title/);

      await expect(
        store.transaction(async (tx) => {
          await writer.createReaction(
            tx,
            "0193c8a1-0000-7000-8000-000000024099",
            {
              workoutId: "0193c8a1-0000-7000-8000-000000024088",
              setId: "0193c8a1-0000-7000-8000-000000024077",
            },
          );
        }),
      ).rejects.toThrow(/reactionId/);
    });

    it("Round 2 B1 & M5: rejects malformed deletedId targeting unrelated workout, malformed current missing entries, and reset missing workouts", async () => {
      const store = await makeSyncedStore(harness);
      const writer = createLocalWriter({ ownerId: SAM });

      const wA = "0193c8a1-0000-7000-8000-000000030001";
      const wB = "0193c8a1-0000-7000-8000-000000030002";
      const eA = "0193c8a1-0000-7000-8000-000000030003";
      const sA = "0193c8a1-0000-7000-8000-000000030004";

      await store.transaction(async (tx) => {
        await writer.createWorkout(tx, wA, {
          title: "Workout A",
          startedAt: "2026-12-15T09:00:00.000Z",
        });
        await writer.createEntry(tx, eA, {
          workoutId: wA,
          exerciseId: BENCH,
          position: 0,
        });
        await writer.createSet(tx, sA, {
          workoutId: wA,
          entryId: eA,
          position: 0,
          reps: 5,
        });
        await writer.createWorkout(tx, wB, {
          title: "Unrelated Workout B",
          startedAt: "2026-12-15T09:10:00.000Z",
        });
      });

      // B1: server rejects wA with deletedId pointing to UNRELATED workout wB!
      const engineBadDelete = createTestEngine({
        store,
        selfUserId: SAM,
        transport: {
          getMeta: async () => ({
            ok: true,
            status: 200,
            data: makeDefaultMeta(),
          }),
          push: async (req) => ({
            ok: true,
            status: 200,
            data: {
              rev: 1,
              results: req.ops.map((op) =>
                op.id === wA
                  ? {
                      opId: op.opId,
                      status: "rejected" as const,
                      code: "deleted" as const,
                      deletedEntity: "workout" as const,
                      deletedId: wB,
                      message: "malicious/corrupt deletedId",
                      current: null,
                    }
                  : { opId: op.opId, status: "applied" as const },
              ),
            },
          }),
          pull: async () => ({ ok: true, status: 200, data: makeEmptyPull() }),
        },
      });

      const rBadDelete = await engineBadDelete.runCycle();
      expect(rBadDelete.status).toBe("backoff");
      expect(store.getWorkout(wB)).not.toBeNull();
      expect(store.getOutbox()).toHaveLength(4);

      // M5: rejection `current` missing `entries` array MUST be rejected before touching local data.
      const engineBadCurrent = createTestEngine({
        store,
        selfUserId: SAM,
        transport: {
          getMeta: async () => ({
            ok: true,
            status: 200,
            data: makeDefaultMeta(),
          }),
          push: async (req) => ({
            ok: true,
            status: 200,
            data: {
              rev: 1,
              results: req.ops.map((op) => ({
                opId: op.opId,
                status: "rejected" as const,
                code: "invalid" as const,
                message: "bad",
                current: {
                  id: wA,
                  ownerId: SAM,
                } as unknown as PullWorkout,
              })),
            },
          }),
          pull: async () => ({ ok: true, status: 200, data: makeEmptyPull() }),
        },
      });

      const rBadCurrent = await engineBadCurrent.runCycle();
      expect(rBadCurrent.status).toBe("backoff");
      expect(store.listEntries(wA)).toHaveLength(1);
      expect(store.listSets(wA)).toHaveLength(1);

      // M5: reset pull response missing `workouts` array MUST be rejected without wiping history.
      const storeReset = await makeSyncedStore(harness);
      await storeReset.transaction(async (tx) => {
        await tx.upsertWorkout({
          id: wA,
          ownerId: SAM,
          updatedAt: "2026-12-15T08:00:00.000Z",
          title: "Keep History",
          notes: null,
          startedAt: "2026-12-15T08:00:00.000Z",
          finishedAt: null,
          routineId: null,
          source: "app",
          private: false,
          syncError: false,
        });
      });

      const engineBadReset = createTestEngine({
        store: storeReset,
        selfUserId: SAM,
        transport: {
          getMeta: async () => ({
            ok: true,
            status: 200,
            data: makeDefaultMeta(),
          }),
          push: async () => ({
            ok: true,
            status: 200,
            data: { rev: 1, results: [] },
          }),
          pull: async () => {
            const broken = {
              ...makeEmptyPull({ reset: true, cursor: "bad-reset" }),
            } as Record<string, unknown>;
            broken.workouts = undefined;
            return {
              ok: true,
              status: 200,
              data: broken as unknown as PullResponse,
            };
          },
        },
      });

      const rBadReset = await engineBadReset.runCycle();
      expect(rBadReset.status).toBe("backoff");
      expect(storeReset.getWorkout(wA)).not.toBeNull();
      expect(storeReset.getMetadata().cursor).toBe("initial-cursor");
    });

    it("Round 2 M1, M2, M3 & M4: stop/start does not strand work, failed recompute defers push, stop in progress aborts recompute, Retry-After holds across trigger/restart", async () => {
      // M1: stop() then start() while a reactive pull is in flight does not strand work.
      const store1 = await makeSyncedStore(harness);
      const pull1Gate = Promise.withResolvers<void>();
      let pullCount1 = 0;

      const engine1 = createTestEngine({
        store: store1,
        selfUserId: SAM,
        transport: {
          getMeta: async () => ({
            ok: true,
            status: 200,
            data: makeDefaultMeta(),
          }),
          push: async () => ({
            ok: true,
            status: 200,
            data: { rev: 1, results: [] },
          }),
          pull: async () => {
            pullCount1 += 1;
            if (pullCount1 === 1) {
              await pull1Gate.promise;
            }
            return {
              ok: true,
              status: 200,
              data: makeEmptyPull({ cursor: `c-${pullCount1}` }),
            };
          },
        },
      });

      engine1.start();
      await flushMicrotasks();
      expect(pullCount1).toBe(1);

      // Stop then immediately start while pull #1 is still awaiting.
      engine1.stop();
      engine1.start();
      pull1Gate.resolve();
      await flushMicrotasks();

      // Pull #2 must have run cleanly and engine returned to idle (NOT stranded in syncing!).
      expect(pullCount1).toBe(2);
      expect(engine1.getState().status).toBe("idle");
      expect(store1.getMetadata().cursor).toBe("c-2");

      // M2: failed recompute leaves pendingPrRecompute true and defers push until recompute succeeds!
      const store2 = await harness.create();
      const writer = createLocalWriter({ ownerId: SAM });
      await store2.transaction(async (tx) => {
        await writer.createWorkout(tx, "0193c8a1-0000-7000-8000-000000031001", {
          title: "Provisional",
          startedAt: "2026-12-15T09:00:00.000Z",
        });
      });

      const events2: string[] = [];
      let recomputeAttempts = 0;
      const engine2 = createTestEngine({
        store: store2,
        selfUserId: SAM,
        transport: {
          getMeta: async () => ({
            ok: true,
            status: 200,
            data: makeDefaultMeta(),
          }),
          push: async (req) => {
            events2.push("push");
            return {
              ok: true,
              status: 200,
              data: {
                rev: 1,
                results: req.ops.map((op) => ({
                  opId: op.opId,
                  status: "applied",
                })),
              },
            };
          },
          pull: async () => {
            events2.push("pull");
            return {
              ok: true,
              status: 200,
              data: makeEmptyPull({ cursor: "done-1", hasMore: false }),
            };
          },
        },
        recomputePrs: async () => {
          recomputeAttempts += 1;
          events2.push(`recompute-${recomputeAttempts}`);
          if (recomputeAttempts === 1) {
            throw new Error("transient recompute error");
          }
        },
      });

      // Cycle 1: pull completes, recompute throws -> backoff, pendingPrRecompute stays true, no push!
      const c1 = await engine2.runCycle();
      expect(c1.status).toBe("backoff");
      expect(store2.getMetadata().pendingPrRecompute).toBe(true);
      expect(events2).toEqual(["pull", "recompute-1"]);

      // Cycle 2: STILL defers push until recompute succeeds!
      const c2 = await engine2.runCycle();
      expect(c2.status).toBe("ok");
      expect(store2.getMetadata().pendingPrRecompute).toBe(false);
      expect(events2).toEqual(["pull", "recompute-1", "pull", "recompute-2"]);

      // Cycle 3: now pushes!
      const c3 = await engine2.runCycle();
      expect(c3.status).toBe("ok");
      expect(events2).toEqual([
        "pull",
        "recompute-1",
        "pull",
        "recompute-2",
        "push",
        "pull",
      ]);

      // M3: calling stop() inside pull_progress listener prevents recompute from running.
      const store3 = await harness.create();
      let recomputeRan = false;
      const engine3 = createTestEngine({
        store: store3,
        selfUserId: SAM,
        transport: {
          getMeta: async () => ({
            ok: true,
            status: 200,
            data: makeDefaultMeta(),
          }),
          push: async () => ({
            ok: true,
            status: 200,
            data: { rev: 1, results: [] },
          }),
          pull: async () => ({
            ok: true,
            status: 200,
            data: makeEmptyPull({ hasMore: false }),
          }),
        },
        recomputePrs: async () => {
          recomputeRan = true;
        },
        onEvent: (ev) => {
          if (ev.type === "pull_progress") {
            engine3.stop();
          }
        },
      });
      const r3 = await engine3.runCycle();
      expect(r3).toEqual({ status: "stopped" });
      expect(recomputeRan).toBe(false);
      expect(store3.getMetadata().pendingPrRecompute).toBe(true);

      // M4: Retry-After floor after manual runCycle is NOT bypassed by trigger("foreground") or stop/start.
      const store4 = await makeSyncedStore(harness);
      const scheduler4 = new TestScheduler();
      let pullCalls4 = 0;
      const engine4 = createTestEngine({
        store: store4,
        selfUserId: SAM,
        scheduler: scheduler4,
        now: () => scheduler4.nowMs,
        transport: {
          getMeta: async () => ({
            ok: true,
            status: 200,
            data: makeDefaultMeta(),
          }),
          push: async () => ({
            ok: true,
            status: 200,
            data: { rev: 1, results: [] },
          }),
          pull: async () => {
            pullCalls4 += 1;
            if (pullCalls4 === 1) {
              return {
                ok: false,
                kind: "http",
                status: 429,
                errorBody: { error: "rate_limited" },
                retryAfterMs: 20_000,
              };
            }
            return { ok: true, status: 200, data: makeEmptyPull() };
          },
        },
      });

      const r4 = await engine4.runCycle();
      expect(r4.status).toBe("backoff");
      expect(pullCalls4).toBe(1);

      engine4.trigger("foreground");
      await flushMicrotasks();
      expect(pullCalls4).toBe(1);

      engine4.stop();
      engine4.start();
      await flushMicrotasks();
      expect(pullCalls4).toBe(1);

      await scheduler4.advanceBy(20_000);
      expect(pullCalls4).toBe(2);
    });

    it("Round 2 M6 & minor store limits: blocks editing a friend's row, oversized fields > 16 KiB, and fractional supersetGroup", async () => {
      const store = await harness.create();
      const samWriter = createLocalWriter({ ownerId: SAM });

      const riaWorkoutId = "0193c8a1-0000-7000-8000-000000032001";
      await store.transaction(async (tx) => {
        await tx.upsertWorkout({
          id: riaWorkoutId,
          ownerId: RIA,
          updatedAt: "2026-12-15T09:00:00.000Z",
          title: "Ria Push",
          notes: null,
          startedAt: "2026-12-15T09:00:00.000Z",
          finishedAt: null,
          routineId: null,
          source: "app",
          private: false,
          syncError: false,
        });
      });

      // M6: Sam cannot patch or delete Ria's workout!
      await expect(
        store.transaction(async (tx) => {
          await samWriter.patchWorkout(tx, riaWorkoutId, { title: "Hacked" });
        }),
      ).rejects.toThrow(/another user/);

      await expect(
        store.transaction(async (tx) => {
          await samWriter.deleteRow(tx, "workout", riaWorkoutId);
        }),
      ).rejects.toThrow(/another user/);

      // Fractional supersetGroup rejected.
      await expect(
        store.transaction(async (tx) => {
          await samWriter.createEntry(
            tx,
            "0193c8a1-0000-7000-8000-000000032002",
            {
              workoutId: "0193c8a1-0000-7000-8000-000000032003",
              exerciseId: BENCH,
              position: 0,
              supersetGroup: 1.5,
            },
          );
        }),
      ).rejects.toThrow(/supersetGroup/);

      // Routine fields exceeding 16 KiB rejected before mutation.
      const hugeExercises = Array.from({ length: 12 }, () => ({
        exerciseId: BENCH,
        supersetGroup: null,
        restSeconds: 120,
        notes: "a".repeat(1500),
        sets: [],
      }));
      await expect(
        store.transaction(async (tx) => {
          await samWriter.createRoutine(
            tx,
            "0193c8a1-0000-7000-8000-000000032004",
            {
              name: "Too Large Routine",
              position: 0,
              exercises: hugeExercises,
            },
          );
        }),
      ).rejects.toThrow(/16384/);

      // Round 3 M6: creating a workout with an existing friend's ID is rejected!
      await expect(
        store.transaction(async (tx) => {
          await samWriter.createWorkout(tx, riaWorkoutId, {
            title: "Hijack Friend Workout",
            startedAt: "2026-12-15T10:00:00.000Z",
          });
        }),
      ).rejects.toThrow(/another user/);
      expect(store.getWorkout(riaWorkoutId)?.ownerId).toBe(RIA);

      // Repeated create on an existing owned row is rejected instead of clearing saved fields!
      const samWorkoutId = "0193c8a1-0000-7000-8000-000000032005";
      await store.transaction(async (tx) => {
        await samWriter.createWorkout(tx, samWorkoutId, {
          title: "Sam Push",
          notes: "Keep these notes",
          startedAt: "2026-12-15T09:00:00.000Z",
          finishedAt: "2026-12-15T10:00:00.000Z",
        });
      });
      await expect(
        store.transaction(async (tx) => {
          await samWriter.createWorkout(tx, samWorkoutId, {
            title: "Sam Push",
            startedAt: "2026-12-15T09:00:00.000Z",
          });
        }),
      ).rejects.toThrow(/already exists/);
      expect(store.getWorkout(samWorkoutId)?.notes).toBe("Keep these notes");
      expect(store.getWorkout(samWorkoutId)?.finishedAt).toBe(
        "2026-12-15T10:00:00.000Z",
      );
    });

    it("Round 3 B1, M3, M4 & M5: rejects non-deletable tombstones, unrelated current snapshots, rolls back mid-tx aborts, and keeps Retry-After across checkMeta", async () => {
      // B1: malformed `deleted` rejection on non-deletable `profile` MUST NOT discard unsent profile patches.
      const storeB1 = await makeSyncedStore(harness);
      const writer = createLocalWriter({ ownerId: SAM });
      await storeB1.transaction(async (tx) => {
        await writer.patchProfile(tx, { displayName: "Sam 1" });
        await writer.patchProfile(tx, { displayName: "Sam 2" });
      });

      const engineB1 = createTestEngine({
        store: storeB1,
        selfUserId: SAM,
        maxPushOps: 1,
        transport: {
          getMeta: async () => ({
            ok: true,
            status: 200,
            data: makeDefaultMeta(),
          }),
          push: async (req) => ({
            ok: true,
            status: 200,
            data: {
              rev: 1,
              results: req.ops.map((op) => ({
                opId: op.opId,
                status: "rejected" as const,
                code: "deleted" as const,
                deletedEntity: "profile" as unknown as "workout",
                deletedId: SAM,
                message: "bogus profile delete",
                current: null,
              })),
            },
          }),
          pull: async () => ({ ok: true, status: 200, data: makeEmptyPull() }),
        },
      });

      const rB1 = await engineB1.runCycle();
      expect(rB1.status).toBe("backoff");
      expect(storeB1.getOutbox()).toHaveLength(2);

      // M5: rejecting workout A with structurally valid `current` for UNRELATED workout B MUST NOT touch B!
      const storeM5 = await makeSyncedStore(harness);
      const wA = "0193c8a1-0000-7000-8000-000000040001";
      const wB = "0193c8a1-0000-7000-8000-000000040002";
      const eB = "0193c8a1-0000-7000-8000-000000040003";
      const sB = "0193c8a1-0000-7000-8000-000000040004";
      await storeM5.transaction(async (tx) => {
        await tx.upsertWorkout({
          id: wB,
          ownerId: SAM,
          updatedAt: "2026-12-15T08:00:00.000Z",
          title: "Workout B",
          notes: null,
          startedAt: "2026-12-15T08:00:00.000Z",
          finishedAt: null,
          routineId: null,
          source: "app",
          private: false,
          syncError: false,
        });
        await tx.upsertEntry({
          id: eB,
          ownerId: SAM,
          workoutId: wB,
          exerciseId: BENCH,
          position: 0,
          supersetGroup: null,
          restSeconds: null,
          notes: null,
          sides: null,
          syncError: false,
        });
        await tx.upsertSet({
          id: sB,
          ownerId: SAM,
          workoutId: wB,
          entryId: eB,
          position: 0,
          type: "normal",
          weightG: 100_000,
          reps: 5,
          durationS: null,
          distanceM: null,
          rpe: null,
          completedAt: null,
          ...EVEN_SET,
          prKinds: [],
          syncError: false,
        });
        await writer.createWorkout(tx, wA, {
          title: "Workout A",
          startedAt: "2026-12-15T09:00:00.000Z",
        });
      });

      const engineM5 = createTestEngine({
        store: storeM5,
        selfUserId: SAM,
        transport: {
          getMeta: async () => ({
            ok: true,
            status: 200,
            data: makeDefaultMeta(),
          }),
          push: async (req) => ({
            ok: true,
            status: 200,
            data: {
              rev: 2,
              results: req.ops.map((op) => ({
                opId: op.opId,
                status: "rejected" as const,
                code: "invalid" as const,
                message: "bad A",
                current: {
                  id: wB,
                  ownerId: SAM,
                  updatedAt: "2026-12-15T09:05:00.000Z",
                  title: "Wiped B",
                  notes: null,
                  startedAt: "2026-12-15T08:00:00.000Z",
                  finishedAt: null,
                  routineId: null,
                  source: "app",
                  private: false,
                  reactions: [],
                  comments: [],
                  entries: [],
                },
              })),
            },
          }),
          pull: async () => ({ ok: true, status: 200, data: makeEmptyPull() }),
        },
      });

      const rM5 = await engineM5.runCycle();
      expect(rM5.status).toBe("backoff");
      expect(storeM5.listSets(wB)).toHaveLength(1);
      expect(storeM5.getWorkout(wB)?.title).toBe("Workout B");

      // M3: 4401 arriving mid-transaction rolls back outbox deletion instead of committing it!
      const baseStoreM3 = await makeSyncedStore(harness);
      await baseStoreM3.transaction(async (tx) => {
        await writer.createWorkout(tx, wA, {
          title: "Mid-Tx Abort",
          startedAt: "2026-12-15T09:00:00.000Z",
        });
      });
      let engineM3: SyncEngine | null = null;
      const wrappedStoreM3 = {
        transaction<T>(
          fn: Parameters<SyncStore["transaction"]>[0],
        ): Promise<T> {
          return baseStoreM3.transaction(async (tx) => {
            const proxiedTx = {
              ...tx,
              async deleteOutboxByOpIds(opIds: readonly Uuid[]) {
                await tx.deleteOutboxByOpIds(opIds);
                engineM3?.handleLiveCloseCode(WS_CLOSE_UNAUTHORIZED);
              },
            };
            return fn(proxiedTx) as Promise<T>;
          });
        },
      };
      engineM3 = createTestEngine({
        store: wrappedStoreM3,
        selfUserId: SAM,
        transport: {
          getMeta: async () => ({
            ok: true,
            status: 200,
            data: makeDefaultMeta(),
          }),
          push: async (req) => ({
            ok: true,
            status: 200,
            data: {
              rev: 1,
              results: req.ops.map((op) => ({
                opId: op.opId,
                status: "applied",
              })),
            },
          }),
          pull: async () => ({ ok: true, status: 200, data: makeEmptyPull() }),
        },
      });
      const rM3 = await engineM3.runCycle();
      expect(rM3).toEqual({
        status: "blocked",
        block: { kind: "unauthorized" },
      });
      // Transaction rolled back cleanly, so outbox entry was NOT deleted!
      expect(baseStoreM3.getOutbox()).toHaveLength(1);

      // M4: explicit checkMeta() MUST NOT clear an active 429 Retry-After floor!
      const storeM4 = await makeSyncedStore(harness);
      const schedulerM4 = new TestScheduler();
      let pullCallsM4 = 0;
      const engineM4 = createTestEngine({
        store: storeM4,
        selfUserId: SAM,
        scheduler: schedulerM4,
        now: () => schedulerM4.nowMs,
        transport: {
          getMeta: async () => ({
            ok: true,
            status: 200,
            data: makeDefaultMeta(),
          }),
          push: async () => ({
            ok: true,
            status: 200,
            data: { rev: 1, results: [] },
          }),
          pull: async () => {
            pullCallsM4 += 1;
            return {
              ok: false,
              kind: "http",
              status: 429,
              errorBody: { error: "rate_limited" },
              retryAfterMs: 20_000,
            };
          },
        },
      });

      await engineM4.runCycle();
      expect(pullCallsM4).toBe(1);
      const metaCheck = await engineM4.checkMeta();
      expect(metaCheck.ok).toBe(true);
      // Calling runCycle again before 20s MUST still respect Retry-After!
      const blockedByRetryAfter = await engineM4.runCycle();
      expect(blockedByRetryAfter.status).toBe("backoff");
      expect(pullCallsM4).toBe(1);

      // M5 ownership guard: workout `current` referencing a friend's existing entry ID rolls back cleanly.
      const storeCrossOwner = await makeSyncedStore(harness);
      const riaEntryId = "0193c8a1-0000-7000-8000-000000049999";
      await storeCrossOwner.transaction(async (tx) => {
        await tx.upsertEntry({
          id: riaEntryId,
          ownerId: RIA,
          workoutId: "0193c8a1-0000-7000-8000-000000049998",
          exerciseId: BENCH,
          position: 0,
          supersetGroup: null,
          restSeconds: null,
          notes: null,
          sides: null,
          syncError: false,
        });
        await writer.createWorkout(tx, wA, {
          title: "Sam Workout",
          startedAt: "2026-12-15T09:00:00.000Z",
        });
      });

      const engineCrossOwner = createTestEngine({
        store: storeCrossOwner,
        // Deliberately omit selfUserId AND owners metadata to verify local ownership checks still hold!
        transport: {
          getMeta: async () => ({
            ok: true,
            status: 200,
            data: makeDefaultMeta(),
          }),
          push: async (req) => ({
            ok: true,
            status: 200,
            data: {
              rev: 1,
              results: req.ops.map((op) => ({
                opId: op.opId,
                status: "rejected" as const,
                code: "invalid" as const,
                message: "bad",
                current: {
                  id: wA,
                  ownerId: SAM,
                  updatedAt: "2026-12-15T09:05:00.000Z",
                  title: "Sam Workout",
                  notes: null,
                  startedAt: "2026-12-15T09:00:00.000Z",
                  finishedAt: null,
                  routineId: null,
                  source: "app",
                  private: false,
                  reactions: [],
                  comments: [],
                  entries: [
                    {
                      id: riaEntryId,
                      exerciseId: BENCH,
                      position: 0,
                      supersetGroup: null,
                      restSeconds: null,
                      notes: null,
                      sets: [],
                    },
                  ],
                },
              })),
            },
          }),
          pull: async () => ({ ok: true, status: 200, data: makeEmptyPull() }),
        },
      });

      const rCrossOwner = await engineCrossOwner.runCycle();
      expect(rCrossOwner.status).toBe("backoff");
      expect(storeCrossOwner.getOutbox()).toHaveLength(1);
      expect(
        storeCrossOwner.listEntries().find((e) => e.id === riaEntryId)?.ownerId,
      ).toBe(RIA);
    });
  });
}
