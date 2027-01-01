import type { SyncEntity, Uuid } from "../protocol/types.ts";
import {
  createInitialSyncMetadata,
  type OutboxEntry,
  type StoredBodyWeight,
  type StoredComment,
  type StoredCustomExercise,
  type StoredExerciseEntry,
  type StoredExerciseNote,
  type StoredExerciseSetting,
  type StoredInboxMark,
  type StoredProfile,
  type StoredReaction,
  type StoredRoutine,
  type StoredRoutineFolder,
  type StoredWorkout,
  type StoredWorkoutSet,
  type SyncErrorEntry,
  type SyncMetadata,
  type SyncStore,
  type SyncStoreTx,
  type WatchInboxEntry,
} from "./store.ts";

export interface MemoryStoreState {
  metadata: SyncMetadata;
  nextSeq: number;
  outbox: OutboxEntry[];
  syncErrors: SyncErrorEntry[];
  profiles: Map<Uuid, StoredProfile>;
  workouts: Map<Uuid, StoredWorkout>;
  entries: Map<Uuid, StoredExerciseEntry>;
  sets: Map<Uuid, StoredWorkoutSet>;
  customExercises: Map<Uuid, StoredCustomExercise>;
  routineFolders: Map<Uuid, StoredRoutineFolder>;
  routines: Map<Uuid, StoredRoutine>;
  bodyWeights: Map<Uuid, StoredBodyWeight>;
  /** Optional so older snapshots still load. */
  exerciseNotes?: Map<Uuid, StoredExerciseNote>;
  exerciseSettings?: Map<Uuid, StoredExerciseSetting>;
  inboxMarks?: Map<Uuid, StoredInboxMark>;
  reactions: Map<Uuid, StoredReaction>;
  comments: Map<Uuid, StoredComment>;
  /** Display names of reaction and comment authors, by user ID. */
  people: Map<Uuid, string>;
  /** Oldest first, in insertion order. Optional so older snapshots still load. */
  watchInbox?: WatchInboxEntry[];
}

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function cloneMap<V>(source: Map<Uuid, V>): Map<Uuid, V> {
  const next = new Map<Uuid, V>();
  for (const [key, value] of source) {
    next.set(key, cloneJson(value));
  }
  return next;
}

function cloneState(state: MemoryStoreState): MemoryStoreState {
  return {
    metadata: cloneJson(state.metadata),
    nextSeq: state.nextSeq,
    outbox: cloneJson(state.outbox),
    syncErrors: cloneJson(state.syncErrors),
    profiles: cloneMap(state.profiles),
    workouts: cloneMap(state.workouts),
    entries: cloneMap(state.entries),
    sets: cloneMap(state.sets),
    customExercises: cloneMap(state.customExercises),
    routineFolders: cloneMap(state.routineFolders),
    routines: cloneMap(state.routines),
    bodyWeights: cloneMap(state.bodyWeights),
    exerciseNotes: cloneMap(state.exerciseNotes ?? new Map()),
    exerciseSettings: cloneMap(state.exerciseSettings ?? new Map()),
    inboxMarks: cloneMap(state.inboxMarks ?? new Map()),
    reactions: cloneMap(state.reactions),
    comments: cloneMap(state.comments),
    people: new Map(state.people),
    watchInbox: cloneJson(state.watchInbox ?? []),
  };
}

function createEmptyState(): MemoryStoreState {
  return {
    metadata: createInitialSyncMetadata(),
    nextSeq: 1,
    outbox: [],
    syncErrors: [],
    profiles: new Map(),
    workouts: new Map(),
    entries: new Map(),
    sets: new Map(),
    customExercises: new Map(),
    routineFolders: new Map(),
    routines: new Map(),
    bodyWeights: new Map(),
    exerciseNotes: new Map(),
    exerciseSettings: new Map(),
    inboxMarks: new Map(),
    reactions: new Map(),
    comments: new Map(),
    people: new Map(),
    watchInbox: [],
  };
}

const DELETED: unique symbol = Symbol("deleted");

class ClosedTransactionError extends Error {
  constructor() {
    super("SyncStoreTx used after its transaction finished");
  }
}

/**
 * One table as a transaction sees it: the committed map plus this
 * transaction's changes. Reads, writes and iteration behave like a `Map`,
 * including where a key lands after delete-then-set, so ordering matches the
 * old copy-the-whole-map store. The committed map isn't touched until
 * `commit()`, so readers outside the transaction never see half a write, and
 * rollback is dropping the overlay. Stored rows are never mutated in place;
 * every change goes through `set()` with a new object.
 */
class TxTable<V extends { id: Uuid }> {
  private readonly changes = new Map<Uuid, V | typeof DELETED>();
  /** Committed keys deleted and set again in this transaction: they move to the end. */
  private readonly moved = new Set<Uuid>();

  private readonly base: Map<Uuid, V>;

  constructor(base: Map<Uuid, V>) {
    this.base = base;
  }

  get(id: Uuid): V | undefined {
    const change = this.changes.get(id);
    if (change !== undefined) return change === DELETED ? undefined : change;
    return this.base.get(id);
  }

  set(id: Uuid, value: V): void {
    if (this.changes.get(id) === DELETED) {
      // Only committed keys keep a tombstone, and a Map appends a key that
      // was deleted and set again.
      this.changes.delete(id);
      this.moved.add(id);
    }
    this.changes.set(id, value);
  }

  delete(id: Uuid): void {
    if (this.base.has(id)) {
      this.moved.delete(id);
      this.changes.set(id, DELETED);
    } else {
      this.changes.delete(id);
    }
  }

  /** Rows matching `match`, in `Map` order. */
  filter(match: (value: V) => boolean): V[] {
    const out: V[] = [];
    if (this.changes.size === 0) {
      for (const value of this.base.values()) if (match(value)) out.push(value);
      return out;
    }
    for (const [id, value] of this.base) {
      const change = this.changes.get(id);
      if (change === undefined) {
        if (match(value)) out.push(value);
      } else if (change !== DELETED && !this.moved.has(id) && match(change)) {
        out.push(change);
      }
    }
    for (const [id, change] of this.changes) {
      if (change === DELETED) continue;
      if (this.base.has(id) && !this.moved.has(id)) continue;
      if (match(change)) out.push(change);
    }
    return out;
  }

  /** Every `[id, row]` pair, copied out so callers can delete while looping. */
  entries(): [Uuid, V][] {
    const out: [Uuid, V][] = [];
    if (this.changes.size === 0) {
      for (const pair of this.base) out.push(pair);
      return out;
    }
    for (const [id, value] of this.base) {
      const change = this.changes.get(id);
      if (change === undefined) {
        out.push([id, value]);
      } else if (change !== DELETED && !this.moved.has(id)) {
        out.push([id, change]);
      }
    }
    for (const [id, change] of this.changes) {
      if (change === DELETED) continue;
      if (this.base.has(id) && !this.moved.has(id)) continue;
      out.push([id, change]);
    }
    return out;
  }

  commit(): void {
    for (const [id, change] of this.changes) {
      if (change === DELETED) {
        this.base.delete(id);
      } else {
        if (this.moved.has(id)) this.base.delete(id);
        this.base.set(id, change);
      }
    }
  }
}

/**
 * The state a transaction works on. Tables are overlays (`TxTable`). The
 * outbox and sync errors are copied on first write, shallowly: entries are
 * never mutated after they're stored. `commit()` publishes everything at once.
 */
class TxState {
  metadata: SyncMetadata;
  nextSeq: number;
  private outboxCopy: OutboxEntry[] | null = null;
  private opIdsCopy: Set<string> | null = null;
  private syncErrorsCopy: SyncErrorEntry[] | null = null;
  private watchInboxCopy: WatchInboxEntry[] | null = null;
  readonly profiles: TxTable<StoredProfile>;
  readonly workouts: TxTable<StoredWorkout>;
  readonly entries: TxTable<StoredExerciseEntry>;
  readonly sets: TxTable<StoredWorkoutSet>;
  readonly customExercises: TxTable<StoredCustomExercise>;
  readonly routineFolders: TxTable<StoredRoutineFolder>;
  readonly routines: TxTable<StoredRoutine>;
  readonly bodyWeights: TxTable<StoredBodyWeight>;
  readonly exerciseNotes: TxTable<StoredExerciseNote>;
  readonly exerciseSettings: TxTable<StoredExerciseSetting>;
  readonly inboxMarks: TxTable<StoredInboxMark>;
  readonly reactions: TxTable<StoredReaction>;
  readonly comments: TxTable<StoredComment>;
  people: ReadonlyMap<Uuid, string>;

  private readonly base: MemoryStoreState;
  private readonly baseOpIds: Set<string>;

  constructor(base: MemoryStoreState, baseOpIds: Set<string>) {
    this.base = base;
    this.baseOpIds = baseOpIds;
    this.metadata = base.metadata;
    this.nextSeq = base.nextSeq;
    this.profiles = new TxTable(base.profiles);
    this.workouts = new TxTable(base.workouts);
    this.entries = new TxTable(base.entries);
    this.sets = new TxTable(base.sets);
    this.customExercises = new TxTable(base.customExercises);
    this.routineFolders = new TxTable(base.routineFolders);
    this.routines = new TxTable(base.routines);
    this.bodyWeights = new TxTable(base.bodyWeights);
    base.exerciseNotes ??= new Map();
    this.exerciseNotes = new TxTable(base.exerciseNotes);
    base.exerciseSettings ??= new Map();
    this.exerciseSettings = new TxTable(base.exerciseSettings);
    base.inboxMarks ??= new Map();
    this.inboxMarks = new TxTable(base.inboxMarks);
    this.reactions = new TxTable(base.reactions);
    this.comments = new TxTable(base.comments);
    this.people = base.people;
  }

  get outbox(): readonly OutboxEntry[] {
    return this.outboxCopy ?? this.base.outbox;
  }

  hasOpId(opId: string): boolean {
    return (this.opIdsCopy ?? this.baseOpIds).has(opId);
  }

  appendOutbox(entry: OutboxEntry): void {
    if (this.outboxCopy === null || this.opIdsCopy === null) {
      this.outboxCopy = this.base.outbox.slice();
      this.opIdsCopy = new Set(this.baseOpIds);
    }
    this.outboxCopy.push(entry);
    this.opIdsCopy.add(entry.opId);
  }

  /** Replaces the whole outbox, keeping each entry's opId. */
  setOutbox(entries: OutboxEntry[]): void {
    this.outboxCopy = entries;
    this.opIdsCopy = new Set(entries.map((e) => e.opId));
  }

  removeOutbox(remove: (entry: OutboxEntry) => boolean): void {
    const kept: OutboxEntry[] = [];
    const opIds = new Set<string>();
    for (const entry of this.outbox) {
      if (remove(entry)) continue;
      kept.push(entry);
      opIds.add(entry.opId);
    }
    this.outboxCopy = kept;
    this.opIdsCopy = opIds;
  }

  get syncErrors(): readonly SyncErrorEntry[] {
    return this.syncErrorsCopy ?? this.base.syncErrors;
  }

  addSyncError(entry: SyncErrorEntry): void {
    this.syncErrorsCopy ??= this.base.syncErrors.slice();
    this.syncErrorsCopy.push(entry);
  }

  get watchInbox(): readonly WatchInboxEntry[] {
    return this.watchInboxCopy ?? this.base.watchInbox ?? [];
  }

  insertWatchInbox(row: WatchInboxEntry, keep: number): void {
    const current = this.watchInbox;
    if (current.some((e) => e.msgId === row.msgId)) {
      throw new Error(`Duplicate watch inbox msgId: ${row.msgId}`);
    }
    const next = [...current, row];
    this.watchInboxCopy = next.slice(Math.max(0, next.length - keep));
  }

  /** Publishes the changes. Returns the outbox opId index to keep. */
  commit(): Set<string> {
    this.base.metadata = this.metadata;
    this.base.nextSeq = this.nextSeq;
    if (this.outboxCopy !== null) this.base.outbox = this.outboxCopy;
    if (this.syncErrorsCopy !== null)
      this.base.syncErrors = this.syncErrorsCopy;
    if (this.watchInboxCopy !== null)
      this.base.watchInbox = this.watchInboxCopy;
    this.profiles.commit();
    this.workouts.commit();
    this.entries.commit();
    this.sets.commit();
    this.customExercises.commit();
    this.routineFolders.commit();
    this.routines.commit();
    this.bodyWeights.commit();
    this.exerciseNotes.commit();
    this.exerciseSettings.commit();
    this.inboxMarks.commit();
    this.reactions.commit();
    this.comments.commit();
    this.base.people = new Map(this.people);
    return this.opIdsCopy ?? this.baseOpIds;
  }
}

/**
 * In-memory reference SyncStore with serialized, rollback-capable transactions.
 * Suitable for unit tests, simulations, and contract verification.
 *
 * A transaction writes to an overlay over the committed state (`TxState`) and
 * publishes it only when the callback resolves, so a transaction costs what
 * it touches, not the size of the store. The getters below read committed
 * state only.
 */
export class MemorySyncStore implements SyncStore {
  private readonly state: MemoryStoreState;
  /** opIds in `state.outbox`, for the duplicate check in appendOutbox. */
  private opIds: Set<string>;
  private txChain: Promise<void> = Promise.resolve();

  constructor(initial?: MemoryStoreState) {
    this.state = initial ? cloneState(initial) : createEmptyState();
    this.opIds = new Set(this.state.outbox.map((op) => op.opId));
  }

  /**
   * Returns a deep copy of the entire store state, useful for simulating restarts or assertions.
   */
  snapshot(): MemoryStoreState {
    return cloneState(this.state);
  }

  getMetadata(): SyncMetadata {
    return cloneJson(this.state.metadata);
  }

  getOutbox(): OutboxEntry[] {
    return cloneJson(this.state.outbox);
  }

  getSyncErrors(): SyncErrorEntry[] {
    return cloneJson(this.state.syncErrors);
  }

  getProfile(id: Uuid): StoredProfile | null {
    const row = this.state.profiles.get(id);
    return row ? cloneJson(row) : null;
  }

  getWorkout(id: Uuid): StoredWorkout | null {
    const row = this.state.workouts.get(id);
    return row ? cloneJson(row) : null;
  }

  listWorkouts(ownerId?: Uuid): StoredWorkout[] {
    const out: StoredWorkout[] = [];
    for (const row of this.state.workouts.values()) {
      if (ownerId === undefined || row.ownerId === ownerId) {
        out.push(cloneJson(row));
      }
    }
    return out;
  }

  listEntries(workoutId?: Uuid): StoredExerciseEntry[] {
    const out: StoredExerciseEntry[] = [];
    for (const row of this.state.entries.values()) {
      if (workoutId === undefined || row.workoutId === workoutId) {
        out.push(cloneJson(row));
      }
    }
    return out.sort(
      (a, b) => a.position - b.position || a.id.localeCompare(b.id),
    );
  }

  listSets(workoutId?: Uuid): StoredWorkoutSet[] {
    const out: StoredWorkoutSet[] = [];
    for (const row of this.state.sets.values()) {
      if (workoutId === undefined || row.workoutId === workoutId) {
        out.push(cloneJson(row));
      }
    }
    return out.sort(
      (a, b) => a.position - b.position || a.id.localeCompare(b.id),
    );
  }

  listCustomExercises(ownerId?: Uuid): StoredCustomExercise[] {
    const out: StoredCustomExercise[] = [];
    for (const row of this.state.customExercises.values()) {
      if (ownerId === undefined || row.ownerId === ownerId) {
        out.push(cloneJson(row));
      }
    }
    return out;
  }

  listRoutineFolders(ownerId?: Uuid): StoredRoutineFolder[] {
    const out: StoredRoutineFolder[] = [];
    for (const row of this.state.routineFolders.values()) {
      if (ownerId === undefined || row.ownerId === ownerId) {
        out.push(cloneJson(row));
      }
    }
    return out;
  }

  listRoutines(ownerId?: Uuid): StoredRoutine[] {
    const out: StoredRoutine[] = [];
    for (const row of this.state.routines.values()) {
      if (ownerId === undefined || row.ownerId === ownerId) {
        out.push(cloneJson(row));
      }
    }
    return out;
  }

  listBodyWeights(ownerId?: Uuid): StoredBodyWeight[] {
    const out: StoredBodyWeight[] = [];
    for (const row of this.state.bodyWeights.values()) {
      if (ownerId === undefined || row.ownerId === ownerId) {
        out.push(cloneJson(row));
      }
    }
    return out;
  }

  listReactions(ownerId?: Uuid): StoredReaction[] {
    const out: StoredReaction[] = [];
    for (const row of this.state.reactions.values()) {
      if (ownerId === undefined || row.ownerId === ownerId) {
        out.push(cloneJson(row));
      }
    }
    return out;
  }

  listComments(workoutId?: Uuid): StoredComment[] {
    return cloneJson(
      Array.from(this.state.comments.values()).filter(
        (row) => workoutId === undefined || row.workoutId === workoutId,
      ),
    );
  }

  /** Names of reaction and comment authors, by user ID. */
  getPeople(): Record<Uuid, string> {
    return Object.fromEntries(this.state.people);
  }

  /** Watch inbox rows, oldest first. */
  getWatchInbox(): WatchInboxEntry[] {
    return cloneJson(this.state.watchInbox ?? []);
  }

  transaction<T>(fn: (tx: SyncStoreTx) => Promise<T>): Promise<T> {
    const run = async (): Promise<T> => {
      const working = new TxState(this.state, this.opIds);
      const state = { active: true };
      const tx = this.createTx(working, state);
      try {
        const result = await fn(tx);
        state.active = false;
        this.opIds = working.commit();
        return result;
      } catch (error) {
        state.active = false;
        throw error;
      }
    };

    const next = this.txChain.then(run, run);
    this.txChain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private createTx(working: TxState, state: { active: boolean }): SyncStoreTx {
    const check = (): void => {
      if (!state.active) throw new ClosedTransactionError();
    };

    return {
      withWorkoutRows(_ids, fn) {
        check();
        return fn(this);
      },

      async getMetadata() {
        check();
        return cloneJson(working.metadata);
      },

      async setMetadata(patch) {
        check();
        working.metadata = cloneJson({
          ...working.metadata,
          ...patch,
        });
      },

      async listOutbox(limit) {
        check();
        const items =
          limit === undefined
            ? working.outbox
            : working.outbox.slice(0, Math.max(0, limit));
        return cloneJson(items as OutboxEntry[]);
      },

      async listHeldOutbox(rowIds) {
        check();
        const wanted = new Set(rowIds);
        return cloneJson(
          working.outbox.filter(
            (op) => (op.minProtocol ?? 1) > 1 && wanted.has(op.rowId),
          ) as OutboxEntry[],
        );
      },

      async listSendableOutbox(protocolVersion, limit) {
        check();
        const items = working.outbox
          .filter((op) => (op.minProtocol ?? 1) <= protocolVersion)
          .slice(0, limit === undefined ? undefined : Math.max(0, limit));
        return cloneJson(items);
      },

      async appendOutbox(op) {
        check();
        if (working.hasOpId(op.opId)) {
          throw new Error(`Duplicate outbox opId: ${op.opId}`);
        }
        const entry: OutboxEntry = {
          seq: working.nextSeq++,
          opId: op.opId,
          entity: op.entity,
          rowId: op.rowId,
          kind: op.kind,
          fields: op.fields ? cloneJson(op.fields) : null,
          createdAt: op.createdAt,
          ...(op.parentWorkoutId !== undefined
            ? { parentWorkoutId: op.parentWorkoutId }
            : {}),
          ...(op.parentEntryId !== undefined
            ? { parentEntryId: op.parentEntryId }
            : {}),
          ...(op.minProtocol !== undefined
            ? { minProtocol: op.minProtocol }
            : {}),
        };
        working.appendOutbox(entry);
        return cloneJson(entry);
      },

      async prependOutbox(op) {
        check();
        if (working.hasOpId(op.opId)) {
          throw new Error(`Duplicate outbox opId: ${op.opId}`);
        }
        const first = working.outbox[0];
        const entry: OutboxEntry = {
          ...cloneJson(op),
          seq: first ? first.seq - 1 : working.nextSeq++,
        };
        working.setOutbox([entry, ...working.outbox]);
        return cloneJson(entry);
      },

      async updateOutboxFields(opId, fields) {
        check();
        working.setOutbox(
          working.outbox.map((op) =>
            op.opId === opId ? { ...op, fields: cloneJson(fields) } : op,
          ),
        );
      },

      async deleteOutboxByOpIds(opIds) {
        check();
        if (opIds.length === 0) return;
        const removeSet = new Set(opIds);
        working.removeOutbox((op) => removeSet.has(op.opId));
      },

      async deleteOutboxByRowIds(rowIds) {
        check();
        if (rowIds.length === 0) return;
        const removeSet = new Set(rowIds);
        working.removeOutbox((op) => removeSet.has(op.rowId));
      },

      async addSyncError(entry) {
        check();
        working.addSyncError(cloneJson(entry));
      },

      async listSyncErrors() {
        check();
        return cloneJson(working.syncErrors as SyncErrorEntry[]);
      },

      async markRowSyncError(entity: SyncEntity, id: Uuid, syncError: boolean) {
        check();
        switch (entity) {
          case "profile": {
            const row = working.profiles.get(id);
            if (row) working.profiles.set(id, { ...row, syncError });
            break;
          }
          case "workout": {
            const row = working.workouts.get(id);
            if (row) working.workouts.set(id, { ...row, syncError });
            break;
          }
          case "exerciseEntry": {
            const row = working.entries.get(id);
            if (row) working.entries.set(id, { ...row, syncError });
            break;
          }
          case "set": {
            const row = working.sets.get(id);
            if (row) working.sets.set(id, { ...row, syncError });
            break;
          }
          case "customExercise": {
            const row = working.customExercises.get(id);
            if (row) working.customExercises.set(id, { ...row, syncError });
            break;
          }
          case "routineFolder": {
            const row = working.routineFolders.get(id);
            if (row) working.routineFolders.set(id, { ...row, syncError });
            break;
          }
          case "routine": {
            const row = working.routines.get(id);
            if (row) working.routines.set(id, { ...row, syncError });
            break;
          }
          case "bodyWeight": {
            const row = working.bodyWeights.get(id);
            if (row) working.bodyWeights.set(id, { ...row, syncError });
            break;
          }
          case "reaction": {
            const row = working.reactions.get(id);
            if (row) working.reactions.set(id, { ...row, syncError });
            break;
          }
          case "comment": {
            const row = working.comments.get(id);
            if (row) working.comments.set(id, { ...row, syncError });
            break;
          }
          case "exerciseNote": {
            const row = working.exerciseNotes.get(id);
            if (row) working.exerciseNotes.set(id, { ...row, syncError });
            break;
          }
          case "exerciseSetting": {
            const row = working.exerciseSettings.get(id);
            if (row) working.exerciseSettings.set(id, { ...row, syncError });
            break;
          }
          case "inboxMark": {
            const row = working.inboxMarks.get(id);
            if (row) working.inboxMarks.set(id, { ...row, syncError });
            break;
          }
        }
      },

      async getProfile(id) {
        check();
        const row = working.profiles.get(id);
        return row ? cloneJson(row) : null;
      },

      async upsertProfile(row) {
        check();
        working.profiles.set(row.id, cloneJson(row));
      },

      async getWorkout(id) {
        check();
        const row = working.workouts.get(id);
        return row ? cloneJson(row) : null;
      },

      async listWorkouts(ownerId) {
        check();
        return working.workouts
          .filter((row) => ownerId === undefined || row.ownerId === ownerId)
          .map((row) => cloneJson(row));
      },

      async upsertWorkout(row) {
        check();
        working.workouts.set(row.id, cloneJson(row));
      },

      async deleteWorkout(id) {
        check();
        working.workouts.delete(id);
      },

      async getEntry(id) {
        check();
        const row = working.entries.get(id);
        return row ? cloneJson(row) : null;
      },

      async listEntriesByWorkout(workoutId) {
        check();
        return working.entries
          .filter((row) => row.workoutId === workoutId)
          .map((row) => cloneJson(row));
      },

      async upsertEntry(row) {
        check();
        working.entries.set(row.id, cloneJson(row));
      },

      async deleteEntry(id) {
        check();
        working.entries.delete(id);
      },

      async getSet(id) {
        check();
        const row = working.sets.get(id);
        return row ? cloneJson(row) : null;
      },

      async listSetsByWorkout(workoutId) {
        check();
        return working.sets
          .filter((row) => row.workoutId === workoutId)
          .map((row) => cloneJson(row));
      },

      async listSetsByEntry(entryId) {
        check();
        return working.sets
          .filter((row) => row.entryId === entryId)
          .map((row) => cloneJson(row));
      },

      async upsertSet(row) {
        check();
        working.sets.set(row.id, cloneJson(row));
      },

      async deleteSet(id) {
        check();
        working.sets.delete(id);
      },

      async getCustomExercise(id) {
        check();
        const row = working.customExercises.get(id);
        return row ? cloneJson(row) : null;
      },

      async upsertCustomExercise(row) {
        check();
        working.customExercises.set(row.id, cloneJson(row));
      },

      async deleteCustomExercise(id) {
        check();
        working.customExercises.delete(id);
      },

      async getRoutineFolder(id) {
        check();
        const row = working.routineFolders.get(id);
        return row ? cloneJson(row) : null;
      },

      async upsertRoutineFolder(row) {
        check();
        working.routineFolders.set(row.id, cloneJson(row));
      },

      async deleteRoutineFolder(id) {
        check();
        working.routineFolders.delete(id);
      },

      async getRoutine(id) {
        check();
        const row = working.routines.get(id);
        return row ? cloneJson(row) : null;
      },

      async listRoutinesByFolder(folderId) {
        check();
        return working.routines
          .filter((row) => row.folderId === folderId)
          .map((row) => cloneJson(row));
      },

      async upsertRoutine(row) {
        check();
        working.routines.set(row.id, cloneJson(row));
      },

      async deleteRoutine(id) {
        check();
        working.routines.delete(id);
      },

      async getBodyWeight(id) {
        check();
        const row = working.bodyWeights.get(id);
        return row ? cloneJson(row) : null;
      },

      async upsertBodyWeight(row) {
        check();
        working.bodyWeights.set(row.id, cloneJson(row));
      },

      async deleteBodyWeight(id) {
        check();
        working.bodyWeights.delete(id);
      },

      async getExerciseNote(id) {
        check();
        const row = working.exerciseNotes.get(id);
        return row ? cloneJson(row) : null;
      },

      async listExerciseNotes() {
        check();
        return [...working.exerciseNotes.entries()].map(([, row]) =>
          cloneJson(row),
        );
      },

      async upsertExerciseNote(row) {
        check();
        working.exerciseNotes.set(row.id, cloneJson(row));
      },

      async getExerciseSetting(id) {
        check();
        const row = working.exerciseSettings.get(id);
        return row ? cloneJson(row) : null;
      },

      async listExerciseSettings() {
        check();
        return [...working.exerciseSettings.entries()].map(([, row]) =>
          cloneJson(row),
        );
      },

      async upsertExerciseSetting(row) {
        check();
        working.exerciseSettings.set(row.id, cloneJson(row));
      },

      async getInboxMark(id) {
        check();
        const row = working.inboxMarks.get(id);
        return row ? cloneJson(row) : null;
      },

      async listInboxMarks({ unsent = false } = {}) {
        check();
        return [...working.inboxMarks.entries()]
          .filter(([, row]) => !unsent || row.updatedAt === null)
          .map(([, row]) => cloneJson(row));
      },

      async upsertInboxMark(row) {
        check();
        working.inboxMarks.set(row.id, cloneJson(row));
      },

      async getReaction(id) {
        check();
        const row = working.reactions.get(id);
        return row ? cloneJson(row) : null;
      },

      async upsertReaction(row) {
        check();
        working.reactions.set(row.id, cloneJson(row));
      },

      async listReactionsByWorkout(workoutId) {
        check();
        return cloneJson(
          working.reactions.filter((row) => row.workoutId === workoutId),
        );
      },

      async deleteReaction(id) {
        check();
        working.reactions.delete(id);
      },

      async getComment(id) {
        check();
        const row = working.comments.get(id);
        return row ? cloneJson(row) : null;
      },

      async listCommentsByWorkout(workoutId) {
        check();
        return cloneJson(
          working.comments.filter((row) => row.workoutId === workoutId),
        );
      },

      async upsertComment(row) {
        check();
        working.comments.set(row.id, cloneJson(row));
      },

      async deleteComment(id) {
        check();
        working.comments.delete(id);
      },

      async getLatestIncomingActivityMs(ownerId) {
        check();
        let latest: number | null = null;
        const add = (at: string | null) => {
          const ms = at === null ? Number.NaN : Date.parse(at);
          if (!Number.isNaN(ms) && (latest === null || ms > latest)) {
            latest = ms;
          }
        };
        const incoming = (row: { ownerId: Uuid; targetOwnerId: Uuid | null }) =>
          row.targetOwnerId === ownerId && row.ownerId !== ownerId;
        for (const row of working.reactions.filter(incoming)) {
          if (!row.removed) add(row.updatedAt);
        }
        for (const row of working.comments.filter(incoming)) add(row.createdAt);
        return latest;
      },

      async upsertPeople(people) {
        check();
        const next = new Map(working.people);
        for (const p of people) next.set(p.userId, p.displayName);
        working.people = next;
      },

      async prunePeople() {
        check();
        const authors = new Set<Uuid>();
        for (const [, row] of working.reactions.entries()) {
          authors.add(row.ownerId);
        }
        for (const [, row] of working.comments.entries()) {
          authors.add(row.ownerId);
        }
        working.people = new Map(
          Array.from(working.people).filter(([id]) => authors.has(id)),
        );
      },

      async deleteRowsNotOwnedBy(ownerIds) {
        check();
        for (const [id] of working.profiles.entries()) {
          if (!ownerIds.has(id)) {
            working.profiles.delete(id);
          }
        }
        for (const [id, row] of working.workouts.entries()) {
          if (!ownerIds.has(row.ownerId)) {
            working.workouts.delete(id);
          }
        }
        for (const [id, row] of working.entries.entries()) {
          if (!ownerIds.has(row.ownerId)) {
            working.entries.delete(id);
          }
        }
        for (const [id, row] of working.sets.entries()) {
          if (!ownerIds.has(row.ownerId)) {
            working.sets.delete(id);
          }
        }
        for (const [id, row] of working.customExercises.entries()) {
          if (!ownerIds.has(row.ownerId)) {
            working.customExercises.delete(id);
          }
        }
        for (const [id, row] of working.routineFolders.entries()) {
          if (!ownerIds.has(row.ownerId)) {
            working.routineFolders.delete(id);
          }
        }
        for (const [id, row] of working.routines.entries()) {
          if (!ownerIds.has(row.ownerId)) {
            working.routines.delete(id);
          }
        }
        for (const [id, row] of working.bodyWeights.entries()) {
          if (!ownerIds.has(row.ownerId)) {
            working.bodyWeights.delete(id);
          }
        }
        for (const [id, row] of working.exerciseNotes.entries()) {
          if (!ownerIds.has(row.ownerId)) {
            working.exerciseNotes.delete(id);
          }
        }
        for (const [id, row] of working.exerciseSettings.entries()) {
          if (!ownerIds.has(row.ownerId)) {
            working.exerciseSettings.delete(id);
          }
        }
        for (const [id, row] of working.inboxMarks.entries()) {
          if (!ownerIds.has(row.ownerId)) {
            working.inboxMarks.delete(id);
          }
        }
        for (const [id, row] of working.reactions.entries()) {
          if (!ownerIds.has(row.targetOwnerId ?? row.ownerId)) {
            working.reactions.delete(id);
          }
        }
        for (const [id, row] of working.comments.entries()) {
          if (!ownerIds.has(row.targetOwnerId ?? row.ownerId)) {
            working.comments.delete(id);
          }
        }
      },

      async resetSyncedRows(pendingRowIds) {
        check();
        const keepSets = new Set<Uuid>();
        const keepEntries = new Set<Uuid>();
        const keepWorkouts = new Set<Uuid>();

        for (const [id, setRow] of working.sets.entries()) {
          if (pendingRowIds.has(id) || setRow.syncError) {
            keepSets.add(id);
            keepEntries.add(setRow.entryId);
            keepWorkouts.add(setRow.workoutId);
          }
        }

        for (const [id, entryRow] of working.entries.entries()) {
          if (pendingRowIds.has(id) || entryRow.syncError) {
            keepEntries.add(id);
            keepWorkouts.add(entryRow.workoutId);
          }
        }

        for (const [id, workoutRow] of working.workouts.entries()) {
          if (pendingRowIds.has(id) || workoutRow.syncError) {
            keepWorkouts.add(id);
          }
        }

        for (const [id] of working.sets.entries()) {
          if (!keepSets.has(id)) working.sets.delete(id);
        }
        for (const [id] of working.entries.entries()) {
          if (!keepEntries.has(id)) working.entries.delete(id);
        }
        for (const [id] of working.workouts.entries()) {
          if (!keepWorkouts.has(id)) working.workouts.delete(id);
        }

        const pruneSimple = <T extends { id: Uuid; syncError: boolean }>(
          table: TxTable<T>,
        ) => {
          for (const [id, row] of table.entries()) {
            if (!pendingRowIds.has(id) && !row.syncError) {
              table.delete(id);
            }
          }
        };

        pruneSimple(working.profiles);
        pruneSimple(working.customExercises);
        pruneSimple(working.routineFolders);
        pruneSimple(working.routines);
        pruneSimple(working.bodyWeights);
        pruneSimple(working.exerciseNotes);
        pruneSimple(working.exerciseSettings);
        pruneSimple(working.inboxMarks);
        pruneSimple(working.reactions);
        pruneSimple(working.comments);
      },

      async getWatchInboxEntry(msgId) {
        check();
        const key = msgId.toLowerCase();
        const row = working.watchInbox.find((e) => e.msgId === key);
        return row ? cloneJson(row) : null;
      },

      async getLatestWatchInboxMsgIdForSet(setId, side) {
        check();
        let latest: Uuid | null = null;
        for (const row of working.watchInbox) {
          if (
            row.ok &&
            row.setId === setId &&
            row.side === side &&
            (latest === null || row.msgId > latest)
          ) {
            latest = row.msgId;
          }
        }
        return latest;
      },

      async insertWatchInboxEntry(entry, keep) {
        check();
        const row = { ...cloneJson(entry), msgId: entry.msgId.toLowerCase() };
        working.insertWatchInbox(row, keep);
      },

      async listRecentWatchInbox(limit) {
        check();
        const inbox = working.watchInbox;
        return cloneJson(
          inbox.slice(Math.max(0, inbox.length - limit)) as WatchInboxEntry[],
        );
      },
    };
  }
}
