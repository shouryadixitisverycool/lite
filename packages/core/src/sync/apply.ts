import {
  EXERCISE_NOTES_PROTOCOL_VERSION,
  EXERCISE_SETTINGS_PROTOCOL_VERSION,
  INBOX_PROTOCOL_VERSION,
  MAX_PUSH_OPS,
  PROTOCOL_VERSION,
  SPLIT_SETS_PROTOCOL_VERSION,
  TARGET_PUSH_BYTES,
  WEEKDAYS_PROTOCOL_VERSION,
} from "../protocol/constants.ts";
import { INBOX_ALL, inboxMarkId } from "../protocol/ids.ts";
import { normalizeSides } from "../protocol/sides.ts";
import {
  normalizeRightSides,
  normalizeSetSide,
} from "../protocol/split-sets.ts";
import type {
  DeletableEntity,
  PullBodyWeight,
  PullCustomExercise,
  PullDeletedTombstone,
  PullExerciseNote,
  PullExerciseSetting,
  PullInboxMark,
  PullProfile,
  PullResponse,
  PullRoutine,
  PullRoutineFolder,
  PullWorkout,
  PushCurrentSnapshot,
  PushOpRejectedResult,
  PushResponse,
  SyncOp,
  Uuid,
} from "../protocol/types.ts";
import { utf8ByteLength } from "../protocol/utf8.ts";
import { normalizeWeekdays } from "../protocol/weekdays.ts";
import { settleSides } from "../workout/split-sets.ts";
import type {
  LocalWriter,
  OutboxEntry,
  StoredBodyWeight,
  StoredCustomExercise,
  StoredExerciseEntry,
  StoredExerciseNote,
  StoredExerciseSetting,
  StoredInboxMark,
  StoredProfile,
  StoredRoutine,
  StoredRoutineFolder,
  StoredWorkout,
  StoredWorkoutSet,
  SyncStoreTx,
  WorkoutRowIds,
} from "./store.ts";
import {
  createLocalWriter,
  deleteWorkoutSocialRows,
  inboxMarkFields,
} from "./store.ts";

/** Entities with tombstones: the ones a push may delete, and that a `deleted` rejection may name. */
export const DELETABLE_ENTITIES: ReadonlySet<string> = new Set<string>([
  "workout",
  "exerciseEntry",
  "set",
  "routine",
  "routineFolder",
  "bodyWeight",
  "comment",
]);

export interface PendingOpSummary {
  rowIds: Set<Uuid>;
  deleteIds: Set<Uuid>;
  upsertIds: Set<Uuid>;
  upsertFields: Map<Uuid, Set<string>>;
  /** Rows with at least one op the server can take now. */
  sendableIds: Set<Uuid>;
}

export interface PullPageCounts {
  rows: number;
  sets: number;
}

export interface PushBatch {
  entries: OutboxEntry[];
  ops: SyncOp[];
  byteLength: number;
}

export interface WorkoutDeletedNotice {
  type: "workoutDeletedElsewhere";
  workoutId: Uuid;
}

/** The server refused a comment, usually because its workout is gone or private now. */
export interface CommentNotPostedNotice {
  type: "commentNotPosted";
  workoutId: Uuid;
  /** What the author wrote, so the app can offer it back. */
  text: string;
}

export interface PushApplyOutcome {
  appliedCount: number;
  duplicateCount: number;
  rejectedCount: number;
  syncErrorCount: number;
  hevyDeletedSkipped: Uuid[];
  notices: Array<WorkoutDeletedNotice | CommentNotPostedNotice>;
}

export function outboxEntryToWireOp(entry: OutboxEntry): SyncOp {
  if (entry.kind === "delete") {
    return {
      opId: entry.opId,
      entity: entry.entity as DeletableEntity,
      id: entry.rowId,
      kind: "delete",
    };
  }
  return {
    opId: entry.opId,
    entity: entry.entity,
    id: entry.rowId,
    kind: "upsert",
    fields: entry.fields ?? {},
  } as SyncOp;
}

/**
 * Selects a push batch from the head of the outbox in seq order,
 * capped at maxOps and targeting <= maxBytes of UTF-8 JSON.
 * Always includes at least one op when the outbox is non-empty.
 */
export function buildPushBatch(
  outbox: readonly OutboxEntry[],
  maxOps: number = MAX_PUSH_OPS,
  maxBytes: number = TARGET_PUSH_BYTES,
): PushBatch {
  const entries: OutboxEntry[] = [];
  const ops: SyncOp[] = [];
  // Empty envelope: {"ops":[]} = 10 UTF-8 bytes.
  let byteLength = 10;
  const limit = Math.max(1, maxOps);

  for (const entry of outbox) {
    if (entries.length >= limit) {
      break;
    }
    const wireOp = outboxEntryToWireOp(entry);
    const opBytes = utf8ByteLength(JSON.stringify(wireOp));
    const nextBytes = byteLength + (entries.length > 0 ? 1 : 0) + opBytes;
    if (entries.length > 0 && nextBytes > maxBytes) {
      break;
    }
    entries.push(entry);
    ops.push(wireOp);
    byteLength = nextBytes;
  }

  return { entries, ops, byteLength };
}

export function summarizePendingOps(
  outbox: readonly OutboxEntry[],
  protocolVersion: number = PROTOCOL_VERSION,
): PendingOpSummary {
  const rowIds = new Set<Uuid>();
  const deleteIds = new Set<Uuid>();
  const upsertIds = new Set<Uuid>();
  const upsertFields = new Map<Uuid, Set<string>>();
  const sendableIds = new Set<Uuid>();

  for (const entry of outbox) {
    rowIds.add(entry.rowId);
    if ((entry.minProtocol ?? 1) <= protocolVersion) {
      sendableIds.add(entry.rowId);
    }
    if (entry.kind === "delete") {
      deleteIds.add(entry.rowId);
    } else if (entry.fields) {
      let fieldSet = upsertFields.get(entry.rowId);
      if (!fieldSet) {
        fieldSet = new Set<string>();
        upsertFields.set(entry.rowId, fieldSet);
      }
      for (const key of Object.keys(entry.fields)) {
        fieldSet.add(key);
      }
    }
  }

  for (const entry of outbox) {
    if (entry.kind === "upsert" && !deleteIds.has(entry.rowId)) {
      upsertIds.add(entry.rowId);
    }
  }

  for (const deletedId of deleteIds) {
    upsertFields.delete(deletedId);
  }

  return { rowIds, deleteIds, upsertIds, upsertFields, sendableIds };
}

export function countPullPageRows(page: PullResponse): PullPageCounts {
  let rows = 0;
  let sets = 0;

  if (page.profile !== null && page.profile !== undefined) {
    rows += 1;
  }

  const workouts = page.workouts ?? [];
  for (const workout of workouts) {
    rows += 1;
    const entries = workout.entries ?? [];
    for (const entry of entries) {
      rows += 1;
      const entrySets = entry.sets ?? [];
      rows += entrySets.length;
      sets += entrySets.length;
    }
    rows += (workout.reactions ?? []).length + (workout.comments ?? []).length;
  }

  rows += (page.customExercises ?? []).length;
  rows += (page.routines ?? []).length;
  rows += (page.routineFolders ?? []).length;
  rows += (page.bodyWeights ?? []).length;
  rows += (page.exerciseNotes ?? []).length;
  rows += (page.exerciseSettings ?? []).length;
  rows += (page.inboxMarks ?? []).length;
  rows += (page.deleted ?? []).length;

  return { rows, sets };
}

function workoutRowIds(workouts: readonly PullWorkout[]): WorkoutRowIds {
  const entries = workouts.flatMap((w) => w.entries ?? []);
  return {
    workoutIds: workouts.map((w) => w.id),
    entryIds: entries.map((e) => e.id),
    setIds: entries.flatMap((e) => (e.sets ?? []).map((s) => s.id)),
  };
}

function pickField<T, K extends keyof T>(
  existing: T | null,
  serverValue: T[K],
  pendingFields: ReadonlySet<string> | undefined,
  key: K,
): T[K] {
  if (existing && pendingFields?.has(String(key))) {
    return existing[key];
  }
  return serverValue;
}

export async function applyProfileRow(
  tx: SyncStoreTx,
  profile: PullProfile,
  pending: PendingOpSummary,
): Promise<void> {
  if (pending.deleteIds.has(profile.id)) {
    return;
  }
  const existing = await tx.getProfile(profile.id);
  const fields = pending.upsertFields.get(profile.id);
  const next: StoredProfile = {
    id: profile.id,
    displayName: pickField(
      existing,
      profile.displayName,
      fields,
      "displayName",
    ),
    weightUnit: pickField(existing, profile.weightUnit, fields, "weightUnit"),
    privateByDefault: pickField(
      existing,
      // Missing from an older server, which doesn't mean it was turned off.
      typeof profile.privateByDefault === "boolean"
        ? profile.privateByDefault
        : (existing?.privateByDefault ?? false),
      fields,
      "privateByDefault",
    ),
    updatedAt: profile.updatedAt,
    syncError: existing?.syncError ?? false,
  };
  await tx.upsertProfile(next);
}

/**
 * Who swaps a set's sides. "local" does it on this phone only, which is right
 * for a friend's set. With `skipRefused`, a set the server has refused a change
 * to stays as it is.
 */
type SetRepair = { writer: LocalWriter; skipRefused: boolean } | "local";

/**
 * Stores a pulled set. An app from before split sets can untick the first side
 * while the other is done, and then `completedAt` is null on a set that has a
 * lift in it. `settleSides` swaps the two. For your own set, the swap goes
 * through a writer, or the server would keep the old order and a later change to
 * one field would land on the wrong side there.
 */
async function storePulledSet(
  tx: SyncStoreTx,
  set: StoredWorkoutSet,
  repair: SetRepair | undefined,
): Promise<void> {
  const settled = settleSides(set);
  if (repair === "local") {
    await tx.upsertSet({ ...set, ...settled });
    return;
  }
  await tx.upsertSet(set);
  if (repair === undefined || (repair.skipRefused && set.syncError)) return;
  if (settled !== set) {
    const { weightG, reps, completedAt, side } = settled;
    const { otherWeightG, otherReps, otherCompletedAt } = settled;
    await repair.writer.patchSet(tx, set.id, {
      weightG,
      reps,
      completedAt,
      side,
      otherWeightG,
      otherReps,
      otherCompletedAt,
    });
  }
}

function repairWriter(
  ownerId: Uuid,
  options: { nowMs: number; generateId: () => Uuid },
): LocalWriter {
  return createLocalWriter({
    ownerId,
    now: () => options.nowMs,
    generateId: options.generateId,
  });
}

export async function applyWorkoutReplacement(
  tx: SyncStoreTx,
  workout: PullWorkout,
  pending: PendingOpSummary,
  repair?: SetRepair,
): Promise<void> {
  if (pending.deleteIds.has(workout.id)) {
    return;
  }

  const existingWorkout = await tx.getWorkout(workout.id);
  if (existingWorkout && existingWorkout.ownerId !== workout.ownerId) {
    throw new Error(
      `Workout ${workout.id} owner mismatch: local ${existingWorkout.ownerId} vs server ${workout.ownerId}`,
    );
  }
  const workoutFields = pending.upsertFields.get(workout.id);
  const nextWorkout: StoredWorkout = {
    id: workout.id,
    ownerId: workout.ownerId,
    updatedAt: workout.updatedAt,
    title: pickField(existingWorkout, workout.title, workoutFields, "title"),
    notes: pickField(existingWorkout, workout.notes, workoutFields, "notes"),
    startedAt: pickField(
      existingWorkout,
      workout.startedAt,
      workoutFields,
      "startedAt",
    ),
    finishedAt: pickField(
      existingWorkout,
      workout.finishedAt,
      workoutFields,
      "finishedAt",
    ),
    routineId: pickField(
      existingWorkout,
      workout.routineId,
      workoutFields,
      "routineId",
    ),
    source: pickField(existingWorkout, workout.source, workoutFields, "source"),
    private: pickField(
      existingWorkout,
      workout.private ?? false,
      workoutFields,
      "private",
    ),
    syncError: existingWorkout?.syncError ?? false,
  };
  await tx.upsertWorkout(nextWorkout);

  const keptEntryIds = new Set<Uuid>();
  const keptSetIds = new Set<Uuid>();

  const entries = workout.entries ?? [];
  for (const entry of entries) {
    if (pending.deleteIds.has(entry.id)) {
      // Pending delete on an entry skips the entry and everything nested under it.
      continue;
    }

    const existingEntry = await tx.getEntry(entry.id);
    if (
      existingEntry &&
      (existingEntry.ownerId !== workout.ownerId ||
        existingEntry.workoutId !== workout.id)
    ) {
      throw new Error(
        `ExerciseEntry ${entry.id} ownership/workout mismatch in workout ${workout.id}`,
      );
    }
    const entryFields = pending.upsertFields.get(entry.id);
    const nextEntry: StoredExerciseEntry = {
      id: entry.id,
      ownerId: workout.ownerId,
      workoutId: workout.id,
      exerciseId: pickField(
        existingEntry,
        entry.exerciseId,
        entryFields,
        "exerciseId",
      ),
      position: pickField(
        existingEntry,
        entry.position,
        entryFields,
        "position",
      ),
      supersetGroup: pickField(
        existingEntry,
        entry.supersetGroup,
        entryFields,
        "supersetGroup",
      ),
      restSeconds: pickField(
        existingEntry,
        entry.restSeconds,
        entryFields,
        "restSeconds",
      ),
      notes: pickField(existingEntry, entry.notes, entryFields, "notes"),
      sides: pickField(
        existingEntry,
        normalizeSides(entry.sides),
        entryFields,
        "sides",
      ),
      syncError: existingEntry?.syncError ?? false,
    };
    await tx.upsertEntry(nextEntry);
    keptEntryIds.add(entry.id);

    const sets = entry.sets ?? [];
    for (const set of sets) {
      if (pending.deleteIds.has(set.id)) {
        continue;
      }

      const existingSet = await tx.getSet(set.id);
      if (
        existingSet &&
        (existingSet.ownerId !== workout.ownerId ||
          existingSet.workoutId !== workout.id ||
          existingSet.entryId !== entry.id)
      ) {
        throw new Error(
          `Set ${set.id} ownership/parent mismatch in workout ${workout.id}`,
        );
      }
      const setFields = pending.upsertFields.get(set.id);
      const nextSet: StoredWorkoutSet = {
        id: set.id,
        ownerId: workout.ownerId,
        workoutId: workout.id,
        entryId: entry.id,
        position: pickField(existingSet, set.position, setFields, "position"),
        type: pickField(existingSet, set.type, setFields, "type"),
        weightG: pickField(existingSet, set.weightG, setFields, "weightG"),
        reps: pickField(existingSet, set.reps, setFields, "reps"),
        durationS: pickField(
          existingSet,
          set.durationS,
          setFields,
          "durationS",
        ),
        distanceM: pickField(
          existingSet,
          set.distanceM,
          setFields,
          "distanceM",
        ),
        rpe: pickField(existingSet, set.rpe, setFields, "rpe"),
        completedAt: pickField(
          existingSet,
          set.completedAt,
          setFields,
          "completedAt",
        ),
        prKinds: pickField(
          existingSet,
          Array.isArray(set.prKinds) ? [...set.prKinds] : [],
          setFields,
          "prKinds",
        ),
        // Missing from an older server, which doesn't mean the set is even.
        side: pickField(
          existingSet,
          set.side === undefined
            ? (existingSet?.side ?? null)
            : normalizeSetSide(set.side),
          setFields,
          "side",
        ),
        otherWeightG: pickField(
          existingSet,
          set.otherWeightG === undefined
            ? (existingSet?.otherWeightG ?? null)
            : set.otherWeightG,
          setFields,
          "otherWeightG",
        ),
        otherReps: pickField(
          existingSet,
          set.otherReps === undefined
            ? (existingSet?.otherReps ?? null)
            : set.otherReps,
          setFields,
          "otherReps",
        ),
        otherCompletedAt: pickField(
          existingSet,
          set.otherCompletedAt === undefined
            ? (existingSet?.otherCompletedAt ?? null)
            : set.otherCompletedAt,
          setFields,
          "otherCompletedAt",
        ),
        syncError: existingSet?.syncError ?? false,
      };
      await storePulledSet(tx, nextSet, repair);
      keptSetIds.add(set.id);
    }
  }

  // Delete local sets and entries missing from the server snapshot unless protected.
  const localSets = await tx.listSetsByWorkout(workout.id);
  const localEntries = await tx.listEntriesByWorkout(workout.id);
  const retainedEntryIds = new Set<Uuid>(keptEntryIds);

  for (const localSet of localSets) {
    if (keptSetIds.has(localSet.id)) {
      continue;
    }
    const hasOps = pending.upsertIds.has(localSet.id);
    // With no op the server can take now, its create has already arrived. So
    // another device deleted the set, and an op that waits can't bring it back.
    const canSend = pending.sendableIds.has(localSet.id);
    if ((hasOps && canSend) || localSet.syncError) {
      retainedEntryIds.add(localSet.entryId);
    } else {
      await tx.deleteSet(localSet.id);
      if (hasOps) await tx.deleteOutboxByRowIds([localSet.id]);
    }
  }

  for (const localEntry of localEntries) {
    if (retainedEntryIds.has(localEntry.id)) {
      continue;
    }
    const protectedEntry =
      pending.upsertIds.has(localEntry.id) || localEntry.syncError;
    if (!protectedEntry) {
      await tx.deleteEntry(localEntry.id);
    }
  }

  await applyWorkoutSocial(tx, workout, pending);
}

export async function applyCustomExerciseRow(
  tx: SyncStoreTx,
  row: PullCustomExercise,
  pending: PendingOpSummary,
): Promise<void> {
  if (pending.deleteIds.has(row.id)) {
    return;
  }
  const existing = await tx.getCustomExercise(row.id);
  if (existing && existing.ownerId !== row.ownerId) {
    throw new Error(`CustomExercise ${row.id} owner mismatch`);
  }
  const fields = pending.upsertFields.get(row.id);
  const next: StoredCustomExercise = {
    id: row.id,
    ownerId: row.ownerId,
    updatedAt: row.updatedAt,
    name: pickField(existing, row.name, fields, "name"),
    kind: pickField(existing, row.kind, fields, "kind"),
    equipment: pickField(existing, row.equipment, fields, "equipment"),
    primaryMuscles: pickField(
      existing,
      Array.isArray(row.primaryMuscles) ? [...row.primaryMuscles] : [],
      fields,
      "primaryMuscles",
    ),
    secondaryMuscles: pickField(
      existing,
      Array.isArray(row.secondaryMuscles) ? [...row.secondaryMuscles] : [],
      fields,
      "secondaryMuscles",
    ),
    archived: pickField(existing, row.archived, fields, "archived"),
    sides: pickField(existing, normalizeSides(row.sides) ?? 1, fields, "sides"),
    syncError: existing?.syncError ?? false,
  };
  await tx.upsertCustomExercise(next);
}

export async function applyRoutineFolderRow(
  tx: SyncStoreTx,
  row: PullRoutineFolder,
  pending: PendingOpSummary,
): Promise<void> {
  if (pending.deleteIds.has(row.id)) {
    return;
  }
  const existing = await tx.getRoutineFolder(row.id);
  if (existing && existing.ownerId !== row.ownerId) {
    throw new Error(`RoutineFolder ${row.id} owner mismatch`);
  }
  const fields = pending.upsertFields.get(row.id);
  const next: StoredRoutineFolder = {
    id: row.id,
    ownerId: row.ownerId,
    updatedAt: row.updatedAt,
    name: pickField(existing, row.name, fields, "name"),
    position: pickField(existing, row.position, fields, "position"),
    syncError: existing?.syncError ?? false,
  };
  await tx.upsertRoutineFolder(next);
}

export async function applyRoutineRow(
  tx: SyncStoreTx,
  row: PullRoutine,
  pending: PendingOpSummary,
): Promise<void> {
  if (pending.deleteIds.has(row.id)) {
    return;
  }
  const existing = await tx.getRoutine(row.id);
  if (existing && existing.ownerId !== row.ownerId) {
    throw new Error(`Routine ${row.id} owner mismatch`);
  }
  const fields = pending.upsertFields.get(row.id);
  const next: StoredRoutine = {
    id: row.id,
    ownerId: row.ownerId,
    updatedAt: row.updatedAt,
    name: pickField(existing, row.name, fields, "name"),
    folderId: pickField(existing, row.folderId, fields, "folderId"),
    position: pickField(existing, row.position, fields, "position"),
    notes: pickField(existing, row.notes, fields, "notes"),
    exercises: pickField(existing, row.exercises, fields, "exercises"),
    weekdays: pickField(
      existing,
      // Missing from an older server, which doesn't mean the days are gone.
      normalizeWeekdays(row.weekdays) ?? existing?.weekdays ?? [],
      fields,
      "weekdays",
    ),
    rightSides: pickField(
      existing,
      normalizeRightSides(row.rightSides) ?? existing?.rightSides ?? [],
      fields,
      "rightSides",
    ),
    syncError: existing?.syncError ?? false,
  };
  await tx.upsertRoutine(next);
}

export async function applyBodyWeightRow(
  tx: SyncStoreTx,
  row: PullBodyWeight,
  pending: PendingOpSummary,
): Promise<void> {
  if (pending.deleteIds.has(row.id)) {
    return;
  }
  const existing = await tx.getBodyWeight(row.id);
  if (existing && existing.ownerId !== row.ownerId) {
    throw new Error(`BodyWeight ${row.id} owner mismatch`);
  }
  const fields = pending.upsertFields.get(row.id);
  const next: StoredBodyWeight = {
    id: row.id,
    ownerId: row.ownerId,
    updatedAt: row.updatedAt,
    measuredAt: pickField(existing, row.measuredAt, fields, "measuredAt"),
    weightG: pickField(existing, row.weightG, fields, "weightG"),
    syncError: existing?.syncError ?? false,
  };
  await tx.upsertBodyWeight(next);
}

export async function applyExerciseNoteRow(
  tx: SyncStoreTx,
  row: PullExerciseNote,
  pending: PendingOpSummary,
): Promise<void> {
  const existing = await tx.getExerciseNote(row.id);
  if (existing && existing.ownerId !== row.ownerId) {
    throw new Error(`ExerciseNote ${row.id} owner mismatch`);
  }
  const fields = pending.upsertFields.get(row.id);
  await tx.upsertExerciseNote({
    id: row.id,
    ownerId: row.ownerId,
    updatedAt: row.updatedAt,
    exerciseId: row.exerciseId,
    text: pickField(existing, row.text, fields, "text"),
    syncError: existing?.syncError ?? false,
  });
}

export async function applyExerciseSettingRow(
  tx: SyncStoreTx,
  row: PullExerciseSetting,
  pending: PendingOpSummary,
): Promise<void> {
  const existing = await tx.getExerciseSetting(row.id);
  if (existing && existing.ownerId !== row.ownerId) {
    throw new Error(`ExerciseSetting ${row.id} owner mismatch`);
  }
  const fields = pending.upsertFields.get(row.id);
  await tx.upsertExerciseSetting({
    id: row.id,
    ownerId: row.ownerId,
    updatedAt: row.updatedAt,
    exerciseId: row.exerciseId,
    doneAs: pickField(existing, row.doneAs, fields, "doneAs"),
    syncError: existing?.syncError ?? false,
  });
}

const laterMs = (a: number | null, b: number | null): number | null =>
  a === null ? b : b === null ? a : Math.max(a, b);

const markMs = (at: string | null): number | null => {
  const ms = at === null ? Number.NaN : Date.parse(at);
  return Number.isNaN(ms) ? null : ms;
};

/**
 * Merges a mark: the later time wins on both sides, waiting op or not. One the
 * server doesn't have all of keeps no `updatedAt`, so a last page queues it, once
 * no older op for it waits.
 */
export async function applyInboxMarkRow(
  tx: SyncStoreTx,
  row: PullInboxMark,
  serverMs: number | null,
): Promise<void> {
  const existing = await tx.getInboxMark(row.id);
  if (existing && existing.ownerId !== row.ownerId) {
    throw new Error(`InboxMark ${row.id} owner mismatch`);
  }
  const theirs = { seen: markMs(row.seenAt), cleared: markMs(row.clearedAt) };
  // The server cuts a time in the future back to its own. So do we, or this
  // phone would go on hiding what the others show.
  const cut = (ms: number | null | undefined) =>
    typeof ms === "number" && serverMs !== null
      ? Math.min(ms, serverMs)
      : (ms ?? null);
  const mine = {
    seen: cut(existing?.seenMs),
    cleared: cut(existing?.clearedMs),
  };
  const ahead = (ms: number | null, server: number | null) =>
    ms !== null && (server === null || ms > server);
  const unsent =
    existing !== null &&
    existing.updatedAt === null &&
    !existing.syncError &&
    (ahead(mine.seen, theirs.seen) || ahead(mine.cleared, theirs.cleared));
  await tx.upsertInboxMark({
    id: row.id,
    ownerId: row.ownerId,
    updatedAt: unsent ? null : row.updatedAt,
    key: row.key,
    seenMs: laterMs(mine.seen, theirs.seen),
    clearedMs: laterMs(mine.cleared, theirs.cleared),
    syncError: existing?.syncError ?? false,
  });
}

/**
 * Replaces a workout's reactions and comments with the server's copy, by the
 * same pending-op rules as its sets.
 */
async function applyWorkoutSocial(
  tx: SyncStoreTx,
  workout: PullWorkout,
  pending: PendingOpSummary,
): Promise<void> {
  const keep = new Set<Uuid>();
  const localReactions = new Map(
    (await tx.listReactionsByWorkout(workout.id)).map((r) => [r.id, r]),
  );
  for (const row of workout.reactions ?? []) {
    if (pending.deleteIds.has(row.id)) continue;
    const existing = localReactions.get(row.id) ?? null;
    const fields = pending.upsertFields.get(row.id);
    keep.add(row.id);
    await tx.upsertReaction({
      id: row.id,
      ownerId: row.ownerId,
      targetOwnerId: workout.ownerId,
      updatedAt: row.updatedAt,
      workoutId: workout.id,
      setId: row.setId,
      emoji: pickField(existing, row.emoji, fields, "emoji"),
      removed: pickField(existing, false, fields, "removed"),
      syncError: existing?.syncError ?? false,
    });
  }
  for (const row of localReactions.values()) {
    if (keep.has(row.id) || pending.upsertIds.has(row.id) || row.syncError) {
      continue;
    }
    await tx.deleteReaction(row.id);
  }

  const localComments = await tx.listCommentsByWorkout(workout.id);
  for (const row of workout.comments ?? []) {
    if (pending.deleteIds.has(row.id)) continue;
    keep.add(row.id);
    await tx.upsertComment({
      id: row.id,
      ownerId: row.ownerId,
      targetOwnerId: workout.ownerId,
      workoutId: workout.id,
      text: row.text,
      createdAt: row.createdAt,
      syncError: false,
    });
  }
  for (const row of localComments) {
    if (keep.has(row.id) || pending.upsertIds.has(row.id) || row.syncError) {
      continue;
    }
    await tx.deleteComment(row.id);
  }
}

/**
 * Applies an authoritative server tombstone from pull (`deleted`).
 * Per docs/sync/push-pull.md, tombstones delete the row and its children unless
 * there is a pending outbox op for the row (or its children). Unlike replacement
 * and reset, `sync_error` alone does not prevent an authoritative tombstone.
 */
async function applyTombstone(
  tx: SyncStoreTx,
  tombstone: PullDeletedTombstone,
  pending: PendingOpSummary,
): Promise<void> {
  const { entity, id } = tombstone;
  if (pending.rowIds.has(id)) {
    if (pending.sendableIds.has(id)) {
      return;
    }
    // Every pending op is held for a newer server, so no push would ever
    // report this delete back. The delete wins now, as it would there.
    await tx.deleteOutboxByRowIds([id]);
  }

  switch (entity) {
    case "workout": {
      const workout = await tx.getWorkout(id);
      if (!workout) return;
      const entries = await tx.listEntriesByWorkout(id);
      const sets = await tx.listSetsByWorkout(id);
      const keptEntryIds = new Set<Uuid>();
      let hasPendingChild = false;

      for (const s of sets) {
        if (pending.sendableIds.has(s.id)) {
          hasPendingChild = true;
          keptEntryIds.add(s.entryId);
        } else {
          await tx.deleteSet(s.id);
          if (pending.rowIds.has(s.id)) await tx.deleteOutboxByRowIds([s.id]);
        }
      }
      for (const e of entries) {
        if (pending.rowIds.has(e.id) || keptEntryIds.has(e.id)) {
          hasPendingChild = true;
        } else {
          await tx.deleteEntry(e.id);
        }
      }
      if (!hasPendingChild) {
        // A pending reaction or comment doesn't keep the workout: it's a
        // friend's, and they took it away.
        await deleteWorkoutSocialRows(tx, id);
        await tx.deleteWorkout(id);
      }
      break;
    }
    case "routine":
      await tx.deleteRoutine(id);
      break;
    case "routineFolder":
      await tx.deleteRoutineFolder(id);
      break;
    case "bodyWeight":
      await tx.deleteBodyWeight(id);
      break;
    default:
      // Unknown entity tombstone from a newer server; ignore safely.
      break;
  }
}

export interface ApplyPullPageOptions {
  wasNoCursor: boolean;
  serverClockOffsetMs: number;
  /** The version spoken with the server. Defaults to this build's. */
  protocolVersion?: number;
  nowMs: number;
  generateId: () => Uuid;
}

/**
 * Applies a single pull page inside an active SyncStoreTx following the exact
 * 5-step order in docs/sync/push-pull.md ("Applying a page").
 */
export async function applyPullPageInTx(
  tx: SyncStoreTx,
  page: PullResponse,
  options: ApplyPullPageOptions,
): Promise<PullPageCounts> {
  // Read pending ops inside the transaction to prevent TOCTOU races with local writes.
  const outbox = await tx.listOutbox();
  const pending = summarizePendingOps(outbox, options.protocolVersion);

  // 1. If reset is true, delete every synced row except rows with pending ops or sync_error,
  //    plus the workouts and entries those rows belong to.
  //    Your own profile stays until the server's replaces it in step 4. An older server
  //    doesn't send every field, and "Only me" must not turn into "Friends" on the way.
  //    It doesn't send exercise notes or settings at all, so those stay too. Without an `updatedAt`
  //    they count as unconfirmed, and stay until a server that knows them has answered.
  //    Inbox marks always stay that way: merging can only move them forward.
  if (page.reset) {
    const selfId = page.owners.find((o) => o.self)?.userId;
    const own = selfId === undefined ? null : await tx.getProfile(selfId);
    const keptNotes = (await tx.listExerciseNotes()).filter(
      (note) => page.exerciseNotes === undefined || note.updatedAt === null,
    );
    const keptSettings = (await tx.listExerciseSettings()).filter(
      (setting) =>
        page.exerciseSettings === undefined || setting.updatedAt === null,
    );
    const keptMarks = await tx.listInboxMarks();
    await tx.resetSyncedRows(
      new Set([
        ...pending.upsertIds,
        ...keptNotes.map((note) => note.id),
        ...keptSettings.map((setting) => setting.id),
        ...keptMarks.map((mark) => mark.id),
      ]),
    );
    if (own) await tx.upsertProfile(own);
    for (const note of keptNotes) {
      await tx.upsertExerciseNote({ ...note, updatedAt: null });
    }
    for (const setting of keptSettings) {
      await tx.upsertExerciseSetting({ ...setting, updatedAt: null });
    }
    for (const mark of keptMarks) {
      await tx.upsertInboxMark({ ...mark, updatedAt: null });
    }
  }

  // A server restored while it was too old for marks says nothing about a reset
  // once it knows them. So a pull from the start checks them all again.
  if (options.wasNoCursor && !page.reset) {
    for (const mark of await tx.listInboxMarks()) {
      if (mark.updatedAt !== null)
        await tx.upsertInboxMark({ ...mark, updatedAt: null });
    }
  }

  // 2. Delete every local row whose owner isn't in `owners` (unfriending wipe).
  //    A friend whose friendsSince changed is a new friendship with the same person. This
  //    phone missed the unfriending, so their old rows go too and the server resends the rest.
  const prevMeta = await tx.getMetadata();
  const friendsSince = new Map(
    prevMeta.owners.map((o) => [o.userId, o.friendsSince]),
  );
  const allowedOwners = new Set<Uuid>(
    page.owners
      .filter(
        (o) =>
          !friendsSince.has(o.userId) ||
          friendsSince.get(o.userId) === o.friendsSince,
      )
      .map((o) => o.userId),
  );
  await tx.deleteRowsNotOwnedBy(allowedOwners);

  // 3. Apply `deleted` tombstones unless the row (or a child) has pending ops.
  for (const tombstone of page.deleted ?? []) {
    await applyTombstone(tx, tombstone, pending);
  }

  // 4. Apply each entity list, workouts by replacement, with pending-op rules.
  if (page.profile !== null && page.profile !== undefined) {
    await applyProfileRow(tx, page.profile, pending);
  }
  const self = page.owners.find((o) => o.self)?.userId;
  const ownRepair: SetRepair | undefined =
    self === undefined
      ? undefined
      : { writer: repairWriter(self, options), skipRefused: false };
  const workouts = page.workouts ?? [];
  if (workouts.length > 0) {
    await tx.withWorkoutRows(workoutRowIds(workouts), async (batch) => {
      for (const workout of workouts) {
        await applyWorkoutReplacement(
          batch,
          workout,
          pending,
          workout.ownerId === self ? ownRepair : "local",
        );
      }
    });
  }
  for (const customExercise of page.customExercises ?? []) {
    await applyCustomExerciseRow(tx, customExercise, pending);
  }
  for (const folder of page.routineFolders ?? []) {
    await applyRoutineFolderRow(tx, folder, pending);
  }
  for (const routine of page.routines ?? []) {
    await applyRoutineRow(tx, routine, pending);
  }
  for (const bodyWeight of page.bodyWeights ?? []) {
    await applyBodyWeightRow(tx, bodyWeight, pending);
  }
  for (const note of page.exerciseNotes ?? []) {
    await applyExerciseNoteRow(tx, note, pending);
  }
  for (const setting of page.exerciseSettings ?? []) {
    await applyExerciseSettingRow(tx, setting, pending);
  }
  const serverMs = markMs(page.serverTime);
  for (const mark of page.inboxMarks ?? []) {
    await applyInboxMarkRow(tx, mark, serverMs);
  }
  // The pull is complete, so the server doesn't have the rows still unconfirmed:
  // it lost them in a restore. Queue them only now, so its own wins if it has one.
  if (!page.hasMore) {
    const selfId = page.owners.find((o) => o.self)?.userId;
    // One the server refused stays an error, not a new try at every pull.
    const isLost = (
      row: StoredExerciseNote | StoredExerciseSetting | StoredInboxMark,
    ) =>
      row.updatedAt === null &&
      !row.syncError &&
      row.ownerId === selfId &&
      !pending.rowIds.has(row.id);
    const queue = (
      entity: "exerciseNote" | "exerciseSetting" | "inboxMark",
      rowId: Uuid,
      fields: Record<string, unknown>,
      minProtocol: number,
    ) =>
      tx.appendOutbox({
        opId: options.generateId(),
        entity,
        rowId,
        kind: "upsert",
        fields,
        createdAt: options.nowMs,
        minProtocol,
      });
    if (page.exerciseNotes !== undefined) {
      for (const note of (await tx.listExerciseNotes()).filter(isLost)) {
        const { exerciseId, text } = note;
        await queue(
          "exerciseNote",
          note.id,
          { exerciseId, text },
          EXERCISE_NOTES_PROTOCOL_VERSION,
        );
      }
    }
    if (page.exerciseSettings !== undefined) {
      for (const row of (await tx.listExerciseSettings()).filter(isLost)) {
        const { exerciseId, doneAs } = row;
        await queue(
          "exerciseSetting",
          row.id,
          { exerciseId, doneAs },
          EXERCISE_SETTINGS_PROTOCOL_VERSION,
        );
      }
    }
    if (page.inboxMarks !== undefined) {
      // Cut back like the server would, so the next pull finds them equal.
      const cut = (ms: number | null) =>
        ms === null || serverMs === null ? ms : Math.min(ms, serverMs);
      for (const row of (await tx.listInboxMarks({ unsent: true })).filter(
        isLost,
      )) {
        const seenMs = cut(row.seenMs);
        const clearedMs = cut(row.clearedMs);
        await tx.upsertInboxMark({ ...row, seenMs, clearedMs });
        await queue(
          "inboxMark",
          row.id,
          inboxMarkFields(row.key, seenMs, clearedMs),
          INBOX_PROTOCOL_VERSION,
        );
      }
    }
  }
  await tx.upsertPeople(page.people ?? []);
  await tx.prunePeople();

  // 5. Save cursor, owners, clock offset, and persisted firstSyncDone / pendingPrRecompute flags.
  //    On a multi-page reset (`reset: true` and `hasMore: true`), firstSyncDone drops back to false
  //    so Hevy import stays disabled until the full resync completes.
  const shouldMarkPrRecompute =
    prevMeta.pendingPrRecompute || options.wasNoCursor || page.reset;
  const nextFirstSyncDone = page.reset
    ? !page.hasMore
    : prevMeta.firstSyncDone || !page.hasMore;

  await tx.setMetadata({
    cursor: page.cursor,
    owners: page.owners,
    serverClockOffsetMs: options.serverClockOffsetMs,
    pendingPrRecompute: shouldMarkPrRecompute,
    firstSyncDone: nextFirstSyncDone,
    pullUnfinished: page.hasMore,
  });

  // 6. What's already there when a phone first catches up isn't news, unless
  //    another phone says how far you had read.
  if (!page.hasMore && prevMeta.activitySeenMs === null && self !== undefined) {
    const read = await tx.getInboxMark(inboxMarkId(self, INBOX_ALL));
    const latest = await tx.getLatestIncomingActivityMs(self);
    await tx.setMetadata({
      activitySeenMs: read?.seenMs ?? laterMs(latest, serverMs) ?? 0,
    });
  }

  return countPullPageRows(page);
}

async function applyCurrentSnapshot(
  tx: SyncStoreTx,
  entity: OutboxEntry["entity"],
  current: PushCurrentSnapshot,
  pending: PendingOpSummary,
  repair: SetRepair | undefined,
): Promise<void> {
  switch (entity) {
    case "profile":
      await applyProfileRow(tx, current as PullProfile, pending);
      break;
    case "workout":
    case "exerciseEntry":
    case "set":
      // Spec: for set or exerciseEntry, `current` is the whole parent workout.
      await applyWorkoutReplacement(
        tx,
        current as PullWorkout,
        pending,
        repair,
      );
      break;
    case "customExercise":
      await applyCustomExerciseRow(tx, current as PullCustomExercise, pending);
      break;
    case "routineFolder":
      await applyRoutineFolderRow(tx, current as PullRoutineFolder, pending);
      break;
    case "routine":
      await applyRoutineRow(tx, current as PullRoutine, pending);
      break;
    case "bodyWeight":
      await applyBodyWeightRow(tx, current as PullBodyWeight, pending);
      break;
    case "exerciseNote":
      await applyExerciseNoteRow(tx, current as PullExerciseNote, pending);
      break;
    case "exerciseSetting":
      await applyExerciseSettingRow(
        tx,
        current as PullExerciseSetting,
        pending,
      );
      break;
    case "inboxMark":
      await applyInboxMarkRow(tx, current as PullInboxMark, null);
      break;
    case "reaction":
    case "comment":
      // The server never sends a copy of these on their own.
      break;
  }
}

export interface ApplyPushResponseOptions {
  selfUserId: Uuid | null;
  nowMs: number;
  generateId: () => Uuid;
  /** The version spoken with the server. Defaults to this build's. */
  protocolVersion?: number;
}

/** A change that only removes a reaction, which the server always accepts. */
function isReactionTakeBack(op: OutboxEntry): boolean {
  return (
    op.fields?.removed === true &&
    Object.keys(op.fields).every((key) => key === "removed")
  );
}

/**
 * Queues a whole routine ahead of its other ops. A server restored from a
 * backup can lack a routine that a pending op, such as held weekdays, kept on
 * this device through the reset. A failed create marks the row `sync_error`,
 * so this can't repeat forever.
 */
async function requeueRoutineCreate(
  tx: SyncStoreTx,
  routine: StoredRoutine,
  options: ApplyPushResponseOptions,
): Promise<void> {
  const { id, name, folderId, position, notes, exercises } = routine;
  const { weekdays, rightSides } = routine;
  const op = {
    entity: "routine",
    rowId: id,
    kind: "upsert",
    createdAt: options.nowMs,
  } as const;
  // Each goes to the front, so the create is queued last.
  if (rightSides.length > 0) {
    await tx.prependOutbox({
      ...op,
      opId: options.generateId(),
      fields: { rightSides },
      minProtocol: SPLIT_SETS_PROTOCOL_VERSION,
    });
  }
  if (weekdays.length > 0) {
    await tx.prependOutbox({
      ...op,
      opId: options.generateId(),
      fields: { weekdays },
      minProtocol: WEEKDAYS_PROTOCOL_VERSION,
    });
  }
  await tx.prependOutbox({
    ...op,
    opId: options.generateId(),
    fields: { name, folderId, position, notes, exercises },
  });
}

/**
 * Applies a push response in one atomic transaction in strict phases:
 * 1. Delete every outbox row whose op came back applied, duplicate, or rejected.
 * 2. Process `deleted` rejections (cascading local deletes and pending child outbox drops),
 *    expected reaction `forbidden`/`invalid` rejections, and `not_found` on a routine edit,
 *    which queues the whole routine again.
 * 3. Mark ALL remaining ordinary rejected rows `sync_error = true` and append their
 *    `sync_errors` records BEFORE applying any `current` snapshot, so multiple rejected
 *    creates in the same workout all survive whole-workout replacement.
 * 4. Apply non-null `current` snapshots using pull pending-op + `sync_error` rules.
 */
export async function applyPushResponseInTx(
  tx: SyncStoreTx,
  sentBatch: readonly OutboxEntry[],
  response: PushResponse,
  options: ApplyPushResponseOptions,
): Promise<PushApplyOutcome> {
  const sentByOpId = new Map<Uuid, OutboxEntry>();
  for (const entry of sentBatch) {
    sentByOpId.set(entry.opId, entry);
  }

  const outcome: PushApplyOutcome = {
    appliedCount: 0,
    duplicateCount: 0,
    rejectedCount: 0,
    syncErrorCount: 0,
    hevyDeletedSkipped: [],
    notices: [],
  };

  const opIdsToDelete: Uuid[] = [];
  const rejectedPairs: Array<{
    sentOp: OutboxEntry;
    result: PushOpRejectedResult;
  }> = [];

  for (const result of response.results) {
    const sentOp = sentByOpId.get(result.opId);
    if (!sentOp) {
      continue;
    }
    if (
      result.status === "applied" ||
      result.status === "duplicate" ||
      result.status === "rejected"
    ) {
      opIdsToDelete.push(result.opId);
    }
    if (result.status === "applied") {
      outcome.appliedCount += 1;
    } else if (result.status === "duplicate") {
      outcome.duplicateCount += 1;
    } else if (result.status === "rejected") {
      outcome.rejectedCount += 1;
      rejectedPairs.push({ sentOp, result });
    }
  }

  const meta = await tx.getMetadata();
  const selfUserId =
    options.selfUserId ??
    meta.owners.find((owner) => owner.self)?.userId ??
    null;

  // Pre-validate every rejection target and `current` snapshot identity/ownership BEFORE mutating
  // any local rows or outbox entries. A malformed server response rolls back instead of corrupting data.
  for (const { sentOp, result } of rejectedPairs) {
    if (result.code === "deleted") {
      if (sentOp.kind === "delete" || !DELETABLE_ENTITIES.has(sentOp.entity)) {
        throw new Error(
          `Invalid deleted rejection for op ${sentOp.opId}: ${sentOp.kind} on ${sentOp.entity} cannot receive deleted`,
        );
      }
      const targetEntity = result.deletedEntity;
      const targetId = result.deletedId;
      if (
        typeof targetEntity !== "string" ||
        typeof targetId !== "string" ||
        !DELETABLE_ENTITIES.has(targetEntity)
      ) {
        throw new Error(
          `Invalid deleted rejection for op ${sentOp.opId}: invalid deletedEntity or deletedId`,
        );
      }

      if (targetEntity === sentOp.entity) {
        if (targetId !== sentOp.rowId) {
          throw new Error(
            `Invalid deleted rejection for op ${sentOp.opId}: deletedId ${targetId} does not match rowId ${sentOp.rowId}`,
          );
        }
      } else if (
        sentOp.entity === "exerciseEntry" &&
        targetEntity === "workout"
      ) {
        const localEntry = await tx.getEntry(sentOp.rowId);
        const expectedWorkoutId =
          sentOp.parentWorkoutId ??
          (typeof sentOp.fields?.workoutId === "string"
            ? sentOp.fields.workoutId
            : null) ??
          localEntry?.workoutId ??
          null;
        if (expectedWorkoutId === null || targetId !== expectedWorkoutId) {
          throw new Error(
            `Invalid deleted rejection for op ${sentOp.opId}: deletedId ${targetId} does not match parent workout ${expectedWorkoutId ?? "unknown"}`,
          );
        }
      } else if (sentOp.entity === "set" && targetEntity === "exerciseEntry") {
        const localSet = await tx.getSet(sentOp.rowId);
        const expectedEntryId =
          sentOp.parentEntryId ??
          (typeof sentOp.fields?.entryId === "string"
            ? sentOp.fields.entryId
            : null) ??
          localSet?.entryId ??
          null;
        if (expectedEntryId === null || targetId !== expectedEntryId) {
          throw new Error(
            `Invalid deleted rejection for op ${sentOp.opId}: deletedId ${targetId} does not match parent entry ${expectedEntryId ?? "unknown"}`,
          );
        }
      } else if (sentOp.entity === "set" && targetEntity === "workout") {
        const localSet = await tx.getSet(sentOp.rowId);
        const expectedWorkoutId =
          sentOp.parentWorkoutId ??
          (typeof sentOp.fields?.workoutId === "string"
            ? sentOp.fields.workoutId
            : null) ??
          localSet?.workoutId ??
          null;
        if (expectedWorkoutId === null || targetId !== expectedWorkoutId) {
          throw new Error(
            `Invalid deleted rejection for op ${sentOp.opId}: deletedId ${targetId} does not match parent workout ${expectedWorkoutId ?? "unknown"}`,
          );
        }
      } else {
        throw new Error(
          `Invalid deleted rejection for op ${sentOp.opId}: entity ${sentOp.entity} cannot be deleted by ${targetEntity}`,
        );
      }
      continue;
    }

    if (result.current !== null) {
      const snapshot = result.current as unknown as Record<string, unknown>;
      const snapshotId = snapshot.id;
      if (typeof snapshotId !== "string") {
        throw new Error(
          `Invalid current snapshot for op ${sentOp.opId}: missing id`,
        );
      }
      if (selfUserId !== null) {
        if (sentOp.entity === "profile") {
          if (snapshotId !== selfUserId) {
            throw new Error(
              `Invalid current profile snapshot for op ${sentOp.opId}: id ${snapshotId} does not match self ${selfUserId}`,
            );
          }
        } else if (snapshot.ownerId !== selfUserId) {
          throw new Error(
            `Invalid current snapshot for op ${sentOp.opId}: ownerId does not match self ${selfUserId}`,
          );
        }
      } else if (sentOp.entity !== "profile") {
        // Even when selfUserId is not configured yet, never accept a snapshot whose ownerId
        // conflicts with an existing local row or whose ownerId is missing.
        if (
          typeof snapshot.ownerId !== "string" ||
          snapshot.ownerId.length === 0
        ) {
          throw new Error(
            `Invalid current snapshot for op ${sentOp.opId}: missing ownerId`,
          );
        }
        const existingLocalWorkout =
          sentOp.entity === "workout" ||
          sentOp.entity === "exerciseEntry" ||
          sentOp.entity === "set"
            ? await tx.getWorkout(snapshotId)
            : null;
        if (
          existingLocalWorkout &&
          existingLocalWorkout.ownerId !== snapshot.ownerId
        ) {
          throw new Error(
            `Invalid current snapshot for op ${sentOp.opId}: ownerId conflicts with local workout`,
          );
        }
      }

      if (sentOp.entity === "exerciseEntry") {
        const localEntry = await tx.getEntry(sentOp.rowId);
        const expectedWorkoutId =
          sentOp.parentWorkoutId ??
          (typeof sentOp.fields?.workoutId === "string"
            ? sentOp.fields.workoutId
            : null) ??
          localEntry?.workoutId ??
          null;
        if (expectedWorkoutId === null || snapshotId !== expectedWorkoutId) {
          throw new Error(
            `Invalid current workout snapshot for op ${sentOp.opId}: id ${snapshotId} does not match parent workout ${expectedWorkoutId ?? "unknown"}`,
          );
        }
      } else if (sentOp.entity === "set") {
        const localSet = await tx.getSet(sentOp.rowId);
        const expectedWorkoutId =
          sentOp.parentWorkoutId ??
          (typeof sentOp.fields?.workoutId === "string"
            ? sentOp.fields.workoutId
            : null) ??
          localSet?.workoutId ??
          null;
        if (expectedWorkoutId === null || snapshotId !== expectedWorkoutId) {
          throw new Error(
            `Invalid current workout snapshot for op ${sentOp.opId}: id ${snapshotId} does not match parent workout ${expectedWorkoutId ?? "unknown"}`,
          );
        }
      } else if (snapshotId !== sentOp.rowId) {
        throw new Error(
          `Invalid current snapshot for op ${sentOp.opId}: id ${snapshotId} does not match rowId ${sentOp.rowId}`,
        );
      }
    }
  }

  // Phase 1: delete acknowledged outbox entries.
  await tx.deleteOutboxByOpIds(opIdsToDelete);

  const hevySkippedSet = new Set<Uuid>(meta.hevyDeletedSkippedIds);
  const noticedWorkouts = new Set<Uuid>();
  let hevySkippedChanged = false;
  // Nobody wants the text back of a comment they deleted themselves.
  const deletedComments = new Set(
    (rejectedPairs.length > 0 ? [...sentBatch, ...(await tx.listOutbox())] : [])
      .filter((op) => op.entity === "comment" && op.kind === "delete")
      .map((op) => op.rowId),
  );

  const ordinaryRejections: Array<{
    sentOp: OutboxEntry;
    result: PushOpRejectedResult;
  }> = [];

  const requeuedRoutines = new Set<Uuid>();

  // Phase 2: authoritative `deleted` rejections, expected reaction rejections,
  // and routines the server lost.
  for (const pair of rejectedPairs) {
    const { sentOp, result } = pair;

    if (result.code === "deleted") {
      const targetEntity = result.deletedEntity ?? sentOp.entity;
      const targetId = result.deletedId ?? sentOp.rowId;
      // Always include the rejected op's own rowId as a known descendant.
      const rowIdsToDrop = new Set<Uuid>([targetId, sentOp.rowId]);
      const remainingOutbox = await tx.listOutbox();

      if (targetEntity === "workout") {
        const localWorkout = await tx.getWorkout(targetId);
        // The local row can already be gone (deleted on this device, or by an
        // earlier rejection). The workout's own create op still says "hevy".
        const isHevy = localWorkout
          ? localWorkout.source === "hevy"
          : sentOp.entity === "workout" && sentOp.fields?.source === "hevy";
        if (isHevy) {
          if (!hevySkippedSet.has(targetId)) {
            hevySkippedSet.add(targetId);
            outcome.hevyDeletedSkipped.push(targetId);
            hevySkippedChanged = true;
          }
        }
        if (localWorkout && !isHevy) {
          if (
            localWorkout.source === "app" &&
            selfUserId !== null &&
            localWorkout.ownerId === selfUserId &&
            !noticedWorkouts.has(targetId)
          ) {
            noticedWorkouts.add(targetId);
            outcome.notices.push({
              type: "workoutDeletedElsewhere",
              workoutId: targetId,
            });
          }
        }

        const sets = await tx.listSetsByWorkout(targetId);
        for (const s of sets) {
          rowIdsToDrop.add(s.id);
          await tx.deleteSet(s.id);
        }
        const entries = await tx.listEntriesByWorkout(targetId);
        const deletedEntryIds = new Set<Uuid>();
        for (const e of entries) {
          deletedEntryIds.add(e.id);
          rowIdsToDrop.add(e.id);
          await tx.deleteEntry(e.id);
        }
        await deleteWorkoutSocialRows(tx, targetId);
        await tx.deleteWorkout(targetId);

        for (const pendingOp of remainingOutbox) {
          // These never reach the server, so no rejection will hand the text back.
          const { workoutId, text } = pendingOp.fields ?? {};
          if (
            pendingOp.entity === "comment" &&
            workoutId === targetId &&
            typeof text === "string" &&
            !deletedComments.has(pendingOp.rowId)
          ) {
            outcome.notices.push({
              type: "commentNotPosted",
              workoutId: targetId,
              text,
            });
          }
          if (
            pendingOp.parentWorkoutId === targetId ||
            pendingOp.fields?.workoutId === targetId ||
            (pendingOp.parentEntryId !== undefined &&
              pendingOp.parentEntryId !== null &&
              deletedEntryIds.has(pendingOp.parentEntryId)) ||
            (typeof pendingOp.fields?.entryId === "string" &&
              deletedEntryIds.has(pendingOp.fields.entryId))
          ) {
            rowIdsToDrop.add(pendingOp.rowId);
          }
        }
      } else if (targetEntity === "exerciseEntry") {
        const sets = await tx.listSetsByEntry(targetId);
        for (const s of sets) {
          rowIdsToDrop.add(s.id);
          await tx.deleteSet(s.id);
        }
        await tx.deleteEntry(targetId);

        for (const pendingOp of remainingOutbox) {
          if (
            pendingOp.parentEntryId === targetId ||
            pendingOp.fields?.entryId === targetId
          ) {
            rowIdsToDrop.add(pendingOp.rowId);
          }
        }
      } else if (targetEntity === "set") {
        await tx.deleteSet(targetId);
      } else if (targetEntity === "routine") {
        await tx.deleteRoutine(targetId);
      } else if (targetEntity === "routineFolder") {
        await tx.deleteRoutineFolder(targetId);
      } else if (targetEntity === "bodyWeight") {
        await tx.deleteBodyWeight(targetId);
      } else if (targetEntity === "comment") {
        await tx.deleteComment(targetId);
      }

      await tx.deleteOutboxByRowIds(Array.from(rowIdsToDrop));
      continue;
    }

    if (
      sentOp.entity === "reaction" &&
      // `not_found` is a change to a reaction whose create was just refused.
      (result.code === "forbidden" ||
        result.code === "invalid" ||
        result.code === "not_found")
    ) {
      // Check whether a newer independent reaction create is queued for the same row.
      const remaining = await tx.listOutbox();
      const rowOps = remaining.filter((op) => op.rowId === sentOp.rowId);
      const hasNewerFullCreate = rowOps.some(
        (op) =>
          op.kind === "upsert" &&
          op.fields !== null &&
          typeof op.fields.workoutId === "string",
      );
      if (!hasNewerFullCreate) {
        // After a refused change the old reaction is still on the server, so a
        // queued take-back must go out, or it returns with the workout.
        const wasChange = typeof sentOp.fields?.workoutId !== "string";
        const toDrop = rowOps.filter(
          (op) => !(wasChange && isReactionTakeBack(op)),
        );
        if (toDrop.length > 0) {
          await tx.deleteOutboxByOpIds(toDrop.map((op) => op.opId));
        }
        await tx.deleteReaction(sentOp.rowId);
      }
      continue;
    }

    if (
      sentOp.entity === "comment" &&
      (result.code === "forbidden" || result.code === "invalid")
    ) {
      // After a refused delete the comment is still on the server, and no pull
      // would bring it back until the workout changes. So keep the local one.
      if (sentOp.kind === "delete") {
        continue;
      }
      await tx.deleteOutboxByRowIds([sentOp.rowId]);
      await tx.deleteComment(sentOp.rowId);
      const { workoutId, text } = sentOp.fields ?? {};
      if (
        typeof workoutId === "string" &&
        typeof text === "string" &&
        !deletedComments.has(sentOp.rowId)
      ) {
        outcome.notices.push({ type: "commentNotPosted", workoutId, text });
      }
      continue;
    }

    if (
      sentOp.entity === "routine" &&
      sentOp.kind === "upsert" &&
      result.code === "not_found"
    ) {
      if (requeuedRoutines.has(sentOp.rowId)) {
        continue;
      }
      const routine = await tx.getRoutine(sentOp.rowId);
      if (routine && !routine.syncError) {
        await requeueRoutineCreate(tx, routine, options);
        requeuedRoutines.add(routine.id);
        continue;
      }
    }

    ordinaryRejections.push(pair);
  }

  // Phase 3: mark ALL ordinary rejected rows sync_error and record sync_errors
  // BEFORE applying any `current` snapshot.
  for (const { sentOp, result } of ordinaryRejections) {
    await tx.markRowSyncError(sentOp.entity, sentOp.rowId, true);
    await tx.addSyncError({
      id: options.generateId(),
      opId: sentOp.opId,
      entity: sentOp.entity,
      rowId: sentOp.rowId,
      code: result.code,
      message: result.message,
      createdAt: options.nowMs,
    });
    outcome.syncErrorCount += 1;
  }

  // Phase 4: reconcile non-null `current` snapshots after all sync_error flags are set.
  if (ordinaryRejections.length > 0) {
    const currentPending = summarizePendingOps(
      await tx.listOutbox(),
      options.protocolVersion,
    );
    // The next push sends the repair at once. If the server refuses that too, the
    // set is marked by now, and repairing it again would go on forever. So any
    // set with a refused change waits for a pull.
    const repair: SetRepair | undefined =
      selfUserId === null
        ? undefined
        : { writer: repairWriter(selfUserId, options), skipRefused: true };
    for (const { sentOp, result } of ordinaryRejections) {
      if (result.current !== null) {
        await applyCurrentSnapshot(
          tx,
          sentOp.entity,
          result.current,
          currentPending,
          repair,
        );
      }
    }
  }

  if (hevySkippedChanged) {
    await tx.setMetadata({
      hevyDeletedSkippedIds: Array.from(hevySkippedSet),
    });
  }

  return outcome;
}
