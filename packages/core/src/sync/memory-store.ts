import type { SyncEntity, Uuid } from "../protocol/types.ts";
import {
  createInitialSyncMetadata,
  type OutboxEntry,
  type StoredBodyWeight,
  type StoredCustomExercise,
  type StoredExerciseEntry,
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
  reactions: Map<Uuid, StoredReaction>;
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
    reactions: cloneMap(state.reactions),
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
    reactions: new Map(),
    watchInbox: [],
  };
}

/**
 * In-memory reference SyncStore with serialized, rollback-capable transactions.
 * Suitable for unit tests, simulations, and contract verification.
 */
export class MemorySyncStore implements SyncStore {
  private state: MemoryStoreState;
  private txChain: Promise<void> = Promise.resolve();

  constructor(initial?: MemoryStoreState) {
    this.state = initial ? cloneState(initial) : createEmptyState();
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

  /** Watch inbox rows, oldest first. */
  getWatchInbox(): WatchInboxEntry[] {
    return cloneJson(this.state.watchInbox ?? []);
  }

  transaction<T>(fn: (tx: SyncStoreTx) => Promise<T>): Promise<T> {
    const run = async (): Promise<T> => {
      const working = cloneState(this.state);
      const tx = this.createTx(working);
      const result = await fn(tx);
      this.state = working;
      return result;
    };

    const next = this.txChain.then(run, run);
    this.txChain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private createTx(working: MemoryStoreState): SyncStoreTx {
    return {
      async getMetadata() {
        return cloneJson(working.metadata);
      },

      async setMetadata(patch) {
        working.metadata = cloneJson({
          ...working.metadata,
          ...patch,
        });
      },

      async listOutbox(limit) {
        const items =
          limit === undefined
            ? working.outbox
            : working.outbox.slice(0, Math.max(0, limit));
        return cloneJson(items);
      },

      async appendOutbox(op) {
        if (working.outbox.some((existing) => existing.opId === op.opId)) {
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
        };
        working.outbox.push(entry);
        return cloneJson(entry);
      },

      async deleteOutboxByOpIds(opIds) {
        if (opIds.length === 0) return;
        const removeSet = new Set(opIds);
        working.outbox = working.outbox.filter((op) => !removeSet.has(op.opId));
      },

      async deleteOutboxByRowIds(rowIds) {
        if (rowIds.length === 0) return;
        const removeSet = new Set(rowIds);
        working.outbox = working.outbox.filter(
          (op) => !removeSet.has(op.rowId),
        );
      },

      async addSyncError(entry) {
        working.syncErrors.push(cloneJson(entry));
      },

      async listSyncErrors() {
        return cloneJson(working.syncErrors);
      },

      async markRowSyncError(entity: SyncEntity, id: Uuid, syncError: boolean) {
        switch (entity) {
          case "profile": {
            const row = working.profiles.get(id);
            if (row) row.syncError = syncError;
            break;
          }
          case "workout": {
            const row = working.workouts.get(id);
            if (row) row.syncError = syncError;
            break;
          }
          case "exerciseEntry": {
            const row = working.entries.get(id);
            if (row) row.syncError = syncError;
            break;
          }
          case "set": {
            const row = working.sets.get(id);
            if (row) row.syncError = syncError;
            break;
          }
          case "customExercise": {
            const row = working.customExercises.get(id);
            if (row) row.syncError = syncError;
            break;
          }
          case "routineFolder": {
            const row = working.routineFolders.get(id);
            if (row) row.syncError = syncError;
            break;
          }
          case "routine": {
            const row = working.routines.get(id);
            if (row) row.syncError = syncError;
            break;
          }
          case "bodyWeight": {
            const row = working.bodyWeights.get(id);
            if (row) row.syncError = syncError;
            break;
          }
          case "reaction": {
            const row = working.reactions.get(id);
            if (row) row.syncError = syncError;
            break;
          }
        }
      },

      async getProfile(id) {
        const row = working.profiles.get(id);
        return row ? cloneJson(row) : null;
      },

      async upsertProfile(row) {
        working.profiles.set(row.id, cloneJson(row));
      },

      async getWorkout(id) {
        const row = working.workouts.get(id);
        return row ? cloneJson(row) : null;
      },

      async listWorkouts(ownerId) {
        const out: StoredWorkout[] = [];
        for (const row of working.workouts.values()) {
          if (ownerId === undefined || row.ownerId === ownerId) {
            out.push(cloneJson(row));
          }
        }
        return out;
      },

      async upsertWorkout(row) {
        working.workouts.set(row.id, cloneJson(row));
      },

      async deleteWorkout(id) {
        working.workouts.delete(id);
      },

      async getEntry(id) {
        const row = working.entries.get(id);
        return row ? cloneJson(row) : null;
      },

      async listEntriesByWorkout(workoutId) {
        const out: StoredExerciseEntry[] = [];
        for (const row of working.entries.values()) {
          if (row.workoutId === workoutId) {
            out.push(cloneJson(row));
          }
        }
        return out;
      },

      async upsertEntry(row) {
        working.entries.set(row.id, cloneJson(row));
      },

      async deleteEntry(id) {
        working.entries.delete(id);
      },

      async getSet(id) {
        const row = working.sets.get(id);
        return row ? cloneJson(row) : null;
      },

      async listSetsByWorkout(workoutId) {
        const out: StoredWorkoutSet[] = [];
        for (const row of working.sets.values()) {
          if (row.workoutId === workoutId) {
            out.push(cloneJson(row));
          }
        }
        return out;
      },

      async listSetsByEntry(entryId) {
        const out: StoredWorkoutSet[] = [];
        for (const row of working.sets.values()) {
          if (row.entryId === entryId) {
            out.push(cloneJson(row));
          }
        }
        return out;
      },

      async upsertSet(row) {
        working.sets.set(row.id, cloneJson(row));
      },

      async deleteSet(id) {
        working.sets.delete(id);
      },

      async getCustomExercise(id) {
        const row = working.customExercises.get(id);
        return row ? cloneJson(row) : null;
      },

      async upsertCustomExercise(row) {
        working.customExercises.set(row.id, cloneJson(row));
      },

      async deleteCustomExercise(id) {
        working.customExercises.delete(id);
      },

      async getRoutineFolder(id) {
        const row = working.routineFolders.get(id);
        return row ? cloneJson(row) : null;
      },

      async upsertRoutineFolder(row) {
        working.routineFolders.set(row.id, cloneJson(row));
      },

      async deleteRoutineFolder(id) {
        working.routineFolders.delete(id);
      },

      async getRoutine(id) {
        const row = working.routines.get(id);
        return row ? cloneJson(row) : null;
      },

      async listRoutinesByFolder(folderId) {
        const out: StoredRoutine[] = [];
        for (const row of working.routines.values()) {
          if (row.folderId === folderId) {
            out.push(cloneJson(row));
          }
        }
        return out;
      },

      async upsertRoutine(row) {
        working.routines.set(row.id, cloneJson(row));
      },

      async deleteRoutine(id) {
        working.routines.delete(id);
      },

      async getBodyWeight(id) {
        const row = working.bodyWeights.get(id);
        return row ? cloneJson(row) : null;
      },

      async upsertBodyWeight(row) {
        working.bodyWeights.set(row.id, cloneJson(row));
      },

      async deleteBodyWeight(id) {
        working.bodyWeights.delete(id);
      },

      async getReaction(id) {
        const row = working.reactions.get(id);
        return row ? cloneJson(row) : null;
      },

      async upsertReaction(row) {
        working.reactions.set(row.id, cloneJson(row));
      },

      async deleteReaction(id) {
        working.reactions.delete(id);
      },

      async deleteRowsNotOwnedBy(ownerIds) {
        for (const [id] of working.profiles) {
          if (!ownerIds.has(id)) {
            working.profiles.delete(id);
          }
        }
        for (const [id, row] of working.workouts) {
          if (!ownerIds.has(row.ownerId)) {
            working.workouts.delete(id);
          }
        }
        for (const [id, row] of working.entries) {
          if (!ownerIds.has(row.ownerId)) {
            working.entries.delete(id);
          }
        }
        for (const [id, row] of working.sets) {
          if (!ownerIds.has(row.ownerId)) {
            working.sets.delete(id);
          }
        }
        for (const [id, row] of working.customExercises) {
          if (!ownerIds.has(row.ownerId)) {
            working.customExercises.delete(id);
          }
        }
        for (const [id, row] of working.routineFolders) {
          if (!ownerIds.has(row.ownerId)) {
            working.routineFolders.delete(id);
          }
        }
        for (const [id, row] of working.routines) {
          if (!ownerIds.has(row.ownerId)) {
            working.routines.delete(id);
          }
        }
        for (const [id, row] of working.bodyWeights) {
          if (!ownerIds.has(row.ownerId)) {
            working.bodyWeights.delete(id);
          }
        }
        for (const [id, row] of working.reactions) {
          if (!ownerIds.has(row.ownerId)) {
            working.reactions.delete(id);
          }
        }
      },

      async resetSyncedRows(pendingRowIds) {
        const keepSets = new Set<Uuid>();
        const keepEntries = new Set<Uuid>();
        const keepWorkouts = new Set<Uuid>();

        for (const [id, setRow] of working.sets) {
          if (pendingRowIds.has(id) || setRow.syncError) {
            keepSets.add(id);
            keepEntries.add(setRow.entryId);
            keepWorkouts.add(setRow.workoutId);
          }
        }

        for (const [id, entryRow] of working.entries) {
          if (pendingRowIds.has(id) || entryRow.syncError) {
            keepEntries.add(id);
            keepWorkouts.add(entryRow.workoutId);
          }
        }

        for (const [id, workoutRow] of working.workouts) {
          if (pendingRowIds.has(id) || workoutRow.syncError) {
            keepWorkouts.add(id);
          }
        }

        for (const [id] of working.sets) {
          if (!keepSets.has(id)) working.sets.delete(id);
        }
        for (const [id] of working.entries) {
          if (!keepEntries.has(id)) working.entries.delete(id);
        }
        for (const [id] of working.workouts) {
          if (!keepWorkouts.has(id)) working.workouts.delete(id);
        }

        const pruneSimple = <T extends { syncError: boolean }>(
          table: Map<Uuid, T>,
        ) => {
          for (const [id, row] of table) {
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
        pruneSimple(working.reactions);
      },

      async getWatchInboxEntry(msgId) {
        const key = msgId.toLowerCase();
        const row = (working.watchInbox ?? []).find((e) => e.msgId === key);
        return row ? cloneJson(row) : null;
      },

      async getLatestWatchInboxMsgIdForSet(setId) {
        let latest: Uuid | null = null;
        for (const row of working.watchInbox ?? []) {
          if (
            row.ok &&
            row.setId === setId &&
            (latest === null || row.msgId > latest)
          ) {
            latest = row.msgId;
          }
        }
        return latest;
      },

      async insertWatchInboxEntry(entry, keep) {
        const inbox = working.watchInbox ?? [];
        const row = { ...cloneJson(entry), msgId: entry.msgId.toLowerCase() };
        if (inbox.some((e) => e.msgId === row.msgId)) {
          throw new Error(`Duplicate watch inbox msgId: ${row.msgId}`);
        }
        inbox.push(row);
        working.watchInbox = inbox.slice(Math.max(0, inbox.length - keep));
      },

      async listRecentWatchInbox(limit) {
        const inbox = working.watchInbox ?? [];
        return cloneJson(inbox.slice(Math.max(0, inbox.length - limit)));
      },
    };
  }
}
