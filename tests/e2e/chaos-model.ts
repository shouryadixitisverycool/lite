// The chaos suite's source of truth. Every write a scenario makes goes
// through Logger, which writes to the device's store (and so its outbox) and
// records the same change in a Model. At the end, the model, Postgres, the
// logging device, a friend's device and freshly synced oracle devices must
// all agree exactly.

import type pg from "pg";
import type {
  MemorySyncStore,
  SyncStoreTx,
  Uuid,
} from "../../packages/core/src/index.ts";
import { uuidv7 } from "../../packages/core/src/index.ts";
import type { Device } from "./client.ts";

export interface ViewSet {
  id: Uuid;
  position: number;
  weightG: number | null;
  reps: number | null;
  completedAt: string | null;
}

export interface ViewEntry {
  id: Uuid;
  exerciseId: Uuid;
  position: number;
  notes: string | null;
  sets: ViewSet[];
}

export interface ViewWorkout {
  id: Uuid;
  title: string;
  notes: string | null;
  startedAt: string;
  finishedAt: string | null;
  entries: ViewEntry[];
}

interface FlatWorkout {
  id: Uuid;
  title: string;
  notes: string | null;
  startedAt: string;
  finishedAt: string | null;
}
interface FlatEntry {
  id: Uuid;
  workoutId: Uuid;
  exerciseId: Uuid;
  position: number;
  notes: string | null;
}
interface FlatSet {
  id: Uuid;
  workoutId: Uuid;
  entryId: Uuid;
  position: number;
  weightG: number | null;
  reps: number | null;
  completedAt: string | null;
}

function ts(v: string | Date | null): string | null {
  if (v === null) return null;
  return new Date(v).toISOString();
}

/**
 * Builds a sorted, comparable view. With `friend`, applies the visibility
 * rules a friend's pull follows: completed sets only, and only entries that
 * have at least one.
 */
export function buildView(
  workouts: FlatWorkout[],
  entries: FlatEntry[],
  sets: FlatSet[],
  friend: boolean,
): ViewWorkout[] {
  const setsByEntry = new Map<Uuid, ViewSet[]>();
  for (const s of sets) {
    if (friend && s.completedAt === null) continue;
    const list = setsByEntry.get(s.entryId) ?? [];
    list.push({
      id: s.id,
      position: s.position,
      weightG: s.weightG,
      reps: s.reps,
      completedAt: ts(s.completedAt),
    });
    setsByEntry.set(s.entryId, list);
  }
  const entriesByWorkout = new Map<Uuid, ViewEntry[]>();
  for (const e of entries) {
    const es = (setsByEntry.get(e.id) ?? []).sort((a, b) =>
      a.id.localeCompare(b.id),
    );
    if (friend && es.length === 0) continue;
    const list = entriesByWorkout.get(e.workoutId) ?? [];
    list.push({
      id: e.id,
      exerciseId: e.exerciseId,
      position: e.position,
      notes: e.notes,
      sets: es,
    });
    entriesByWorkout.set(e.workoutId, list);
  }
  return workouts
    .map((w) => ({
      id: w.id,
      title: w.title,
      notes: w.notes,
      startedAt: ts(w.startedAt) as string,
      finishedAt: ts(w.finishedAt),
      entries: (entriesByWorkout.get(w.id) ?? []).sort((a, b) =>
        a.id.localeCompare(b.id),
      ),
    }))
    .sort((a, b) => a.id.localeCompare(b.id));
}

/** One owner's workouts as a device's store has them. */
export function storeView(
  store: MemorySyncStore,
  ownerId: Uuid,
  friend: boolean,
): ViewWorkout[] {
  const workouts = store.listWorkouts(ownerId);
  const entries: FlatEntry[] = [];
  const sets: FlatSet[] = [];
  for (const w of workouts) {
    entries.push(...store.listEntries(w.id));
    sets.push(...store.listSets(w.id));
  }
  return buildView(workouts, entries, sets, friend);
}

/** One owner's live workouts as Postgres has them. */
export async function serverView(
  db: pg.Client,
  ownerId: Uuid,
  friend: boolean,
): Promise<ViewWorkout[]> {
  const w = await db.query(
    `SELECT id, title, notes, started_at AS "startedAt", finished_at AS "finishedAt"
       FROM workouts WHERE owner_id = $1 AND NOT deleted`,
    [ownerId],
  );
  const e = await db.query(
    `SELECT e.id, e.workout_id AS "workoutId", e.exercise_id AS "exerciseId",
            e.position, e.notes
       FROM exercise_entries e JOIN workouts w ON w.id = e.workout_id
      WHERE e.owner_id = $1 AND NOT e.deleted AND NOT w.deleted`,
    [ownerId],
  );
  const s = await db.query(
    `SELECT s.id, s.workout_id AS "workoutId", s.entry_id AS "entryId",
            s.position, s.weight_g AS "weightG", s.reps,
            s.completed_at AS "completedAt"
       FROM sets s
       JOIN exercise_entries e ON e.id = s.entry_id
       JOIN workouts w ON w.id = s.workout_id
      WHERE s.owner_id = $1 AND NOT s.deleted AND NOT e.deleted AND NOT w.deleted`,
    [ownerId],
  );
  return buildView(w.rows, e.rows, s.rows, friend);
}

/** What the user did, independent of any store or server. */
export class Model {
  readonly workouts = new Map<Uuid, FlatWorkout>();
  readonly entries = new Map<Uuid, FlatEntry>();
  readonly sets = new Map<Uuid, FlatSet>();
  /** Every opId any logger created, in order. */
  readonly opIds: Uuid[] = [];
  /** Ops a scenario expects the server to reject (a delete won the race). */
  readonly rejectedOpIds = new Set<Uuid>();

  view(friend: boolean): ViewWorkout[] {
    return buildView(
      [...this.workouts.values()],
      [...this.entries.values()],
      [...this.sets.values()],
      friend,
    );
  }

  setCount(): number {
    return this.sets.size;
  }
}

export interface SetSpec {
  weightG: number;
  reps: number;
  /** ISO time, or null for a planned set. */
  completedAt: string | null;
}

/**
 * Writes through a device's LocalWriter and mirrors each write in the model.
 * `trigger` mimics the app: after a local write it nudges the sync loop.
 */
export class Logger {
  readonly device: Device;
  readonly model: Model;
  trigger: boolean;

  constructor(device: Device, model: Model, trigger = true) {
    this.device = device;
    this.model = model;
    this.trigger = trigger;
  }

  private async write(
    fn: (
      tx: SyncStoreTx,
      w: Device["writer"],
    ) => Promise<Array<{ opId: Uuid }>>,
  ): Promise<void> {
    const ops = await this.device.write(fn);
    for (const op of ops) this.model.opIds.push(op.opId);
    if (this.trigger) this.device.engine.trigger("local_write");
  }

  async startWorkout(
    title: string,
    startedAt: string,
    opts: { notes?: string; finishedAt?: string } = {},
  ): Promise<Uuid> {
    const id = uuidv7();
    await this.write(async (tx, w) => [
      await w.createWorkout(tx, id, {
        title,
        startedAt,
        ...(opts.notes !== undefined ? { notes: opts.notes } : {}),
        ...(opts.finishedAt !== undefined
          ? { finishedAt: opts.finishedAt }
          : {}),
      }),
    ]);
    this.model.workouts.set(id, {
      id,
      title,
      notes: opts.notes ?? null,
      startedAt,
      finishedAt: opts.finishedAt ?? null,
    });
    return id;
  }

  /**
   * Adds one exercise with its sets in a single transaction, the way the app
   * adds an exercise from a routine.
   */
  async addExercise(
    workoutId: Uuid,
    exerciseId: Uuid,
    position: number,
    sets: SetSpec[],
    notes?: string,
  ): Promise<{ entryId: Uuid; setIds: Uuid[] }> {
    const entryId = uuidv7();
    const setIds = sets.map(() => uuidv7());
    await this.write(async (tx, w) => {
      const ops = [
        await w.createEntry(tx, entryId, {
          workoutId,
          exerciseId,
          position,
          ...(notes !== undefined ? { notes } : {}),
        }),
      ];
      for (const [i, s] of sets.entries()) {
        ops.push(
          await w.createSet(tx, setIds[i] as Uuid, {
            workoutId,
            entryId,
            position: i,
            type: "normal",
            weightG: s.weightG,
            reps: s.reps,
            ...(s.completedAt !== null ? { completedAt: s.completedAt } : {}),
          }),
        );
      }
      return ops;
    });
    this.model.entries.set(entryId, {
      id: entryId,
      workoutId,
      exerciseId,
      position,
      notes: notes ?? null,
    });
    for (const [i, s] of sets.entries()) {
      const id = setIds[i] as Uuid;
      this.model.sets.set(id, {
        id,
        workoutId,
        entryId,
        position: i,
        weightG: s.weightG,
        reps: s.reps,
        completedAt: s.completedAt,
      });
    }
    return { entryId, setIds };
  }

  async completeSet(
    setId: Uuid,
    completedAt: string,
    patch: { reps?: number; weightG?: number } = {},
  ): Promise<void> {
    await this.write(async (tx, w) => [
      await w.patchSet(tx, setId, { completedAt, ...patch }),
    ]);
    const s = this.model.sets.get(setId);
    if (!s) throw new Error(`unknown set ${setId}`);
    s.completedAt = completedAt;
    if (patch.reps !== undefined) s.reps = patch.reps;
    if (patch.weightG !== undefined) s.weightG = patch.weightG;
  }

  async patchSet(
    setId: Uuid,
    patch: { reps?: number; weightG?: number },
  ): Promise<void> {
    await this.write(async (tx, w) => [await w.patchSet(tx, setId, patch)]);
    const s = this.model.sets.get(setId);
    if (!s) throw new Error(`unknown set ${setId}`);
    if (patch.reps !== undefined) s.reps = patch.reps;
    if (patch.weightG !== undefined) s.weightG = patch.weightG;
  }

  async patchWorkoutTitle(workoutId: Uuid, title: string): Promise<void> {
    await this.write(async (tx, w) => [
      await w.patchWorkout(tx, workoutId, { title }),
    ]);
    const m = this.model.workouts.get(workoutId);
    if (!m) throw new Error(`unknown workout ${workoutId}`);
    m.title = title;
  }

  /** Adds one set to an existing exercise. */
  async addSet(
    workoutId: Uuid,
    entryId: Uuid,
    position: number,
    spec: SetSpec,
  ): Promise<Uuid> {
    const id = uuidv7();
    await this.write(async (tx, w) => [
      await w.createSet(tx, id, {
        workoutId,
        entryId,
        position,
        type: "normal",
        weightG: spec.weightG,
        reps: spec.reps,
        ...(spec.completedAt !== null ? { completedAt: spec.completedAt } : {}),
      }),
    ]);
    this.model.sets.set(id, {
      id,
      workoutId,
      entryId,
      position,
      weightG: spec.weightG,
      reps: spec.reps,
      completedAt: spec.completedAt,
    });
    return id;
  }

  /** Un-ticks a set: it becomes planned again and friends stop seeing it. */
  async uncompleteSet(setId: Uuid): Promise<void> {
    await this.write(async (tx, w) => [
      await w.patchSet(tx, setId, { completedAt: null }),
    ]);
    const s = this.model.sets.get(setId);
    if (!s) throw new Error(`unknown set ${setId}`);
    s.completedAt = null;
  }

  /** Deletes a workout; the server cascades to its entries and sets. */
  async deleteWorkout(workoutId: Uuid): Promise<void> {
    await this.write(async (tx, w) => [
      await w.deleteRow(tx, "workout", workoutId),
    ]);
    this.model.workouts.delete(workoutId);
    for (const [id, e] of this.model.entries) {
      if (e.workoutId === workoutId) this.model.entries.delete(id);
    }
    for (const [id, x] of this.model.sets) {
      if (x.workoutId === workoutId) this.model.sets.delete(id);
    }
  }

  async deleteSet(setId: Uuid): Promise<void> {
    await this.write(async (tx, w) => [await w.deleteRow(tx, "set", setId)]);
    this.model.sets.delete(setId);
  }

  /** Finish: set finishedAt and delete incomplete sets, in one transaction. */
  async finish(workoutId: Uuid, finishedAt: string): Promise<void> {
    const incomplete = [...this.model.sets.values()].filter(
      (s) => s.workoutId === workoutId && s.completedAt === null,
    );
    await this.write(async (tx, w) => {
      const ops = [await w.patchWorkout(tx, workoutId, { finishedAt })];
      for (const s of incomplete) {
        ops.push(await w.deleteRow(tx, "set", s.id));
      }
      return ops;
    });
    const m = this.model.workouts.get(workoutId);
    if (!m) throw new Error(`unknown workout ${workoutId}`);
    m.finishedAt = finishedAt;
    for (const s of incomplete) this.model.sets.delete(s.id);
  }
}

/** Decodes the opaque pull cursor (base64url JSON) for consistency checks. */
export function decodeCursor(cursor: string): {
  v: number;
  e: string;
  o: Record<string, number>;
} {
  return JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
}
