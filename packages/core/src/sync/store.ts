import {
  EXERCISE_NOTES_PROTOCOL_VERSION,
  EXERCISE_SETTINGS_PROTOCOL_VERSION,
  INBOX_PROTOCOL_VERSION,
  MAX_COMMENT_LENGTH,
  MAX_DISPLAY_NAME_LENGTH,
  MAX_NOTES_LENGTH,
  MAX_OP_FIELDS_BYTES,
  MAX_ROUTINE_EXERCISES,
  MAX_ROUTINE_SETS_PER_EXERCISE,
  MAX_TITLE_LENGTH,
  PRIVATE_DEFAULT_PROTOCOL_VERSION,
  SPLIT_SETS_PROTOCOL_VERSION,
  WEEKDAYS_PROTOCOL_VERSION,
} from "../protocol/constants.ts";
import { normalizeDoneAs } from "../protocol/done-as.ts";
import {
  createUuidv7Generator,
  exerciseNoteId,
  exerciseSettingId,
  inboxMarkId,
  reactionId,
  workoutReactionId,
} from "../protocol/ids.ts";
import {
  DEFAULT_REACTION_EMOJI,
  type ReactionEmoji,
} from "../protocol/reactions.ts";
import { normalizeSides } from "../protocol/sides.ts";
import {
  normalizeRightSides,
  normalizeSetSide,
} from "../protocol/split-sets.ts";
import type {
  BodyWeightCreateFields,
  CommentCreateFields,
  CustomExerciseCreateFields,
  DeletableEntity,
  DoneAs,
  EntityPatchMap,
  ExerciseEntryCreateFields,
  ExerciseKind,
  InboxMarkFields,
  OpenString,
  OpKind,
  PrKind,
  PullOwner,
  PullPerson,
  ReactionCreateFields,
  RoutineCreateFields,
  RoutineExerciseTemplate,
  RoutineFolderCreateFields,
  RoutineRightSide,
  SetCreateFields,
  SetPatch,
  SetSide,
  SetType,
  Sides,
  SyncEntity,
  Timestamp,
  Uuid,
  Weekday,
  WeightUnit,
  WorkoutCreateFields,
  WorkoutSource,
} from "../protocol/types.ts";
import { utf8ByteLength } from "../protocol/utf8.ts";
import { normalizeWeekdays } from "../protocol/weekdays.ts";

export interface StoredProfile {
  id: Uuid;
  displayName: string;
  weightUnit: OpenString<WeightUnit>;
  /** New workouts start as "Only me". False until this phone hears otherwise. */
  privateByDefault: boolean;
  updatedAt: Timestamp | null;
  syncError: boolean;
}

export interface StoredWorkout {
  id: Uuid;
  ownerId: Uuid;
  updatedAt: Timestamp | null;
  title: string;
  notes: string | null;
  startedAt: Timestamp;
  finishedAt: Timestamp | null;
  routineId: Uuid | null;
  source: OpenString<WorkoutSource>;
  /** Only you can see it. Always false on a friend's workout. */
  private: boolean;
  syncError: boolean;
}

export interface StoredExerciseEntry {
  id: Uuid;
  ownerId: Uuid;
  workoutId: Uuid;
  exerciseId: Uuid;
  position: number;
  supersetGroup: number | null;
  restSeconds: number | null;
  notes: string | null;
  /**
   * The user's override for this entry, or null for the exercise's default.
   * Use `resolveEffectiveSides` for the number that multiplies volume.
   */
  sides: Sides | null;
  syncError: boolean;
}

export interface StoredWorkoutSet {
  id: Uuid;
  ownerId: Uuid;
  workoutId: Uuid;
  entryId: Uuid;
  position: number;
  type: OpenString<SetType>;
  weightG: number | null;
  reps: number | null;
  durationS: number | null;
  distanceM: number | null;
  rpe: number | null;
  /**
   * When the set was logged. On a split set it's the side logged first, so it
   * doesn't mean the other side is done.
   */
  completedAt: Timestamp | null;
  prKinds: Array<OpenString<PrKind>>;
  /** Which side the fields above belong to, or null for an even set. */
  side: SetSide | null;
  otherWeightG: number | null;
  otherReps: number | null;
  otherCompletedAt: Timestamp | null;
  syncError: boolean;
}

/** The split fields of a set that isn't split. */
export const EVEN_SET = {
  side: null,
  otherWeightG: null,
  otherReps: null,
  otherCompletedAt: null,
} as const satisfies Partial<StoredWorkoutSet>;

export interface StoredCustomExercise {
  id: Uuid;
  ownerId: Uuid;
  updatedAt: Timestamp | null;
  name: string;
  kind: OpenString<ExerciseKind>;
  equipment: string | null;
  primaryMuscles: string[];
  secondaryMuscles: string[];
  archived: boolean;
  /** The default for entries that don't override it. */
  sides: Sides;
  syncError: boolean;
}

export interface StoredRoutineFolder {
  id: Uuid;
  ownerId: Uuid;
  updatedAt: Timestamp | null;
  name: string;
  position: number;
  syncError: boolean;
}

export interface StoredRoutine {
  id: Uuid;
  ownerId: Uuid;
  updatedAt: Timestamp | null;
  name: string;
  folderId: Uuid | null;
  position: number;
  notes: string | null;
  exercises: RoutineExerciseTemplate[];
  /** Ascending. Empty means unscheduled. */
  weekdays: Weekday[];
  /** The right side of the planned sets that have one. */
  rightSides: RoutineRightSide[];
  syncError: boolean;
}

export interface StoredBodyWeight {
  id: Uuid;
  ownerId: Uuid;
  updatedAt: Timestamp | null;
  measuredAt: Timestamp;
  weightG: number;
  syncError: boolean;
}

/** One per exercise, with `exerciseNoteId` as its ID. Clearing it leaves the row. */
export interface StoredExerciseNote {
  id: Uuid;
  ownerId: Uuid;
  updatedAt: Timestamp | null;
  exerciseId: Uuid;
  text: string | null;
  syncError: boolean;
}

/** How you do an exercise. One per exercise, with `exerciseSettingId` as its ID. */
export interface StoredExerciseSetting {
  id: Uuid;
  ownerId: Uuid;
  updatedAt: Timestamp | null;
  exerciseId: Uuid;
  /** A newer server may send one this build doesn't know. Read it with `normalizeDoneAs`. */
  doneAs: DoneAs;
  syncError: boolean;
}

/** How far you've read or cleared notifications. One per key, with `inboxMarkId` as its ID. */
export interface StoredInboxMark {
  id: Uuid;
  ownerId: Uuid;
  /** Null until the server has all of it. */
  updatedAt: Timestamp | null;
  /** `INBOX_ALL`, or one notification's key. */
  key: string;
  /** Server time in ms. Everything up to then has been read. */
  seenMs: number | null;
  /** Server time in ms. Everything up to then has been swiped away. */
  clearedMs: number | null;
  syncError: boolean;
}

export interface StoredReaction {
  id: Uuid;
  ownerId: Uuid;
  targetOwnerId: Uuid | null;
  updatedAt: Timestamp | null;
  workoutId: Uuid;
  /** Null for a reaction to the whole workout. */
  setId: Uuid | null;
  /** As the server sent it. Draw it with `displayReactionEmoji`. */
  emoji: OpenString<ReactionEmoji>;
  removed: boolean;
  syncError: boolean;
}

export interface StoredComment {
  id: Uuid;
  /** The author. */
  ownerId: Uuid;
  /** The workout's owner. */
  targetOwnerId: Uuid | null;
  workoutId: Uuid;
  text: string;
  /** Server time, or null until the server has it. */
  createdAt: Timestamp | null;
  syncError: boolean;
}

export interface OutboxEntry {
  seq: number;
  opId: Uuid;
  entity: SyncEntity;
  rowId: Uuid;
  kind: OpKind;
  fields: Record<string, unknown> | null;
  createdAt: number;
  /** Local-only ancestry hints (never sent on the wire) used for cascading deleted rejections. */
  parentWorkoutId?: Uuid | null;
  parentEntryId?: Uuid | null;
  /**
   * The oldest protocol version that knows this op. Missing means any. The op
   * is held while the server speaks less, and later ops pass it.
   */
  minProtocol?: number;
}

export interface SyncMetadata {
  cursor: string | null;
  lastProtocolVersion: number | null;
  firstSyncDone: boolean;
  pendingPrRecompute: boolean;
  serverClockOffsetMs: number;
  owners: PullOwner[];
  hevyDeletedSkippedIds: Uuid[];
  /**
   * Nothing up to this moment is unread, whatever the inbox marks say. Server
   * time in ms. Null until the first full sync ends. Never synced.
   */
  activitySeenMs: number | null;
  /** The last page of a pull is still to come, so some friends' rows are older than others. */
  pullUnfinished: boolean;
  /** `repairFinishTimes` has run on this install. Never synced. */
  finishTimesRepaired: boolean;
}

export interface SyncErrorEntry {
  id: Uuid;
  opId: Uuid;
  entity: SyncEntity;
  rowId: Uuid;
  code: string;
  message: string;
  createdAt: number;
}

/**
 * One handled watch command (`watch_inbox` in live-and-watch.md). Local only, never synced.
 * Stores keep insertion order: SQLite would use an INTEGER PRIMARY KEY, a UNIQUE `msg_id`
 * and an index on `(set_id, msg_id)`.
 */
export interface WatchInboxEntry {
  msgId: Uuid;
  /** The command's setId, or null for a command that failed to parse. */
  setId: Uuid | null;
  /** The side the command named, or null. */
  side: "left" | "right" | null;
  ok: boolean;
  /** Set when `ok` is false. `WatchHandledFailureReason` has the values. */
  reason: string | null;
  handledAt: number;
}

export function createInitialSyncMetadata(): SyncMetadata {
  return {
    cursor: null,
    lastProtocolVersion: null,
    firstSyncDone: false,
    pendingPrRecompute: false,
    serverClockOffsetMs: 0,
    owners: [],
    hevyDeletedSkippedIds: [],
    activitySeenMs: null,
    pullUnfinished: false,
    finishTimesRepaired: false,
  };
}

/** The rows a caller is about to work through. See `SyncStoreTx.withWorkoutRows`. */
export interface WorkoutRowIds {
  /** Every entry and set of these workouts is included. */
  workoutIds: Uuid[];
  /**
   * Entries and sets to write that may not exist, or may sit in a workout not
   * named above. Leaving out one that exists there can change the order rows
   * come back in.
   */
  entryIds: Uuid[];
  setIds: Uuid[];
}

/**
 * Transactional storage handle. Every method runs inside one atomic transaction.
 * Backed by SQLite in apps/mobile and by MemorySyncStore in tests.
 */
export interface SyncStoreTx {
  /**
   * Runs `fn` with a transaction that may read these rows ahead and hold writes
   * until `fn` returns. It changes how many statements run, not the result, if
   * `ids` covers every existing row that `fn` writes.
   * Inside `fn`, use only the transaction it gets, and await each write before
   * the next call. If `fn` throws, held writes are lost, so let the error roll
   * the whole transaction back.
   */
  withWorkoutRows<T>(
    ids: WorkoutRowIds,
    fn: (tx: SyncStoreTx) => Promise<T>,
  ): Promise<T>;

  // Sync metadata
  getMetadata(): Promise<SyncMetadata>;
  setMetadata(patch: Partial<SyncMetadata>): Promise<void>;

  // Outbox
  /** Returns pending outbox rows strictly ordered by `seq ASC`. */
  listOutbox(limit?: number): Promise<OutboxEntry[]>;
  /**
   * Like `listOutbox`, without ops held back from a server at
   * `protocolVersion`. The limit counts only the ops returned, so held ops
   * can't hide later ones. Use `listOutbox` to protect local values.
   */
  listSendableOutbox(
    protocolVersion: number,
    limit?: number,
  ): Promise<OutboxEntry[]>;
  /** The ops for these rows that need a server above protocol 1. */
  listHeldOutbox(rowIds: readonly Uuid[]): Promise<OutboxEntry[]>;
  appendOutbox(op: Omit<OutboxEntry, "seq">): Promise<OutboxEntry>;
  /** Like `appendOutbox`, but the op is sent before everything already queued. */
  prependOutbox(op: Omit<OutboxEntry, "seq">): Promise<OutboxEntry>;
  /** Replaces the fields of a queued op. */
  updateOutboxFields(
    opId: Uuid,
    fields: Record<string, unknown>,
  ): Promise<void>;
  deleteOutboxByOpIds(opIds: readonly Uuid[]): Promise<void>;
  deleteOutboxByRowIds(rowIds: readonly Uuid[]): Promise<void>;

  // Sync errors
  addSyncError(entry: SyncErrorEntry): Promise<void>;
  listSyncErrors(): Promise<SyncErrorEntry[]>;
  markRowSyncError(
    entity: SyncEntity,
    id: Uuid,
    syncError: boolean,
  ): Promise<void>;

  // Profiles
  getProfile(id: Uuid): Promise<StoredProfile | null>;
  upsertProfile(row: StoredProfile): Promise<void>;

  // Workouts, entries, sets
  getWorkout(id: Uuid): Promise<StoredWorkout | null>;
  listWorkouts(ownerId?: Uuid): Promise<StoredWorkout[]>;
  upsertWorkout(row: StoredWorkout): Promise<void>;
  deleteWorkout(id: Uuid): Promise<void>;

  getEntry(id: Uuid): Promise<StoredExerciseEntry | null>;
  listEntriesByWorkout(workoutId: Uuid): Promise<StoredExerciseEntry[]>;
  upsertEntry(row: StoredExerciseEntry): Promise<void>;
  deleteEntry(id: Uuid): Promise<void>;

  getSet(id: Uuid): Promise<StoredWorkoutSet | null>;
  listSetsByWorkout(workoutId: Uuid): Promise<StoredWorkoutSet[]>;
  listSetsByEntry(entryId: Uuid): Promise<StoredWorkoutSet[]>;
  upsertSet(row: StoredWorkoutSet): Promise<void>;
  deleteSet(id: Uuid): Promise<void>;

  // Custom exercises
  getCustomExercise(id: Uuid): Promise<StoredCustomExercise | null>;
  upsertCustomExercise(row: StoredCustomExercise): Promise<void>;
  deleteCustomExercise(id: Uuid): Promise<void>;

  // Routine folders
  getRoutineFolder(id: Uuid): Promise<StoredRoutineFolder | null>;
  upsertRoutineFolder(row: StoredRoutineFolder): Promise<void>;
  deleteRoutineFolder(id: Uuid): Promise<void>;

  // Routines
  getRoutine(id: Uuid): Promise<StoredRoutine | null>;
  listRoutinesByFolder(folderId: Uuid): Promise<StoredRoutine[]>;
  upsertRoutine(row: StoredRoutine): Promise<void>;
  deleteRoutine(id: Uuid): Promise<void>;

  // Body weights
  getBodyWeight(id: Uuid): Promise<StoredBodyWeight | null>;
  upsertBodyWeight(row: StoredBodyWeight): Promise<void>;
  deleteBodyWeight(id: Uuid): Promise<void>;

  // Lasting exercise notes
  getExerciseNote(id: Uuid): Promise<StoredExerciseNote | null>;
  listExerciseNotes(): Promise<StoredExerciseNote[]>;
  upsertExerciseNote(row: StoredExerciseNote): Promise<void>;

  // How each exercise is done
  getExerciseSetting(id: Uuid): Promise<StoredExerciseSetting | null>;
  listExerciseSettings(): Promise<StoredExerciseSetting[]>;
  upsertExerciseSetting(row: StoredExerciseSetting): Promise<void>;

  // How far notifications have been read
  getInboxMark(id: Uuid): Promise<StoredInboxMark | null>;
  /** With `unsent`, only those without an `updatedAt`. They pile up, so a pull reads no more than that. */
  listInboxMarks(options?: { unsent?: boolean }): Promise<StoredInboxMark[]>;
  upsertInboxMark(row: StoredInboxMark): Promise<void>;

  // Reactions
  getReaction(id: Uuid): Promise<StoredReaction | null>;
  upsertReaction(row: StoredReaction): Promise<void>;
  listReactionsByWorkout(workoutId: Uuid): Promise<StoredReaction[]>;
  deleteReaction(id: Uuid): Promise<void>;

  // Comments
  getComment(id: Uuid): Promise<StoredComment | null>;
  listCommentsByWorkout(workoutId: Uuid): Promise<StoredComment[]>;
  upsertComment(row: StoredComment): Promise<void>;
  deleteComment(id: Uuid): Promise<void>;
  /**
   * Server time in ms of the newest reaction or comment by someone else on
   * `ownerId`'s workouts, or null.
   */
  getLatestIncomingActivityMs(ownerId: Uuid): Promise<number | null>;

  // Names of reaction and comment authors. Not owners: they own nothing here.
  upsertPeople(people: readonly PullPerson[]): Promise<void>;
  /** Drops people with no reaction or comment left. */
  prunePeople(): Promise<void>;

  // Bulk maintenance operations used during pull application
  /**
   * Deletes everything that isn't on the listed users' side. A reaction or
   * comment belongs with its workout, so it goes by the workout's owner.
   */
  deleteRowsNotOwnedBy(ownerIds: ReadonlySet<Uuid>): Promise<void>;
  resetSyncedRows(pendingRowIds: ReadonlySet<Uuid>): Promise<void>;

  // Watch inbox (live-and-watch.md, "How a watch tap reaches the outbox").
  // Untouched by pull, resets and owner cleanup.
  getWatchInboxEntry(msgId: Uuid): Promise<WatchInboxEntry | null>;
  /**
   * The highest msgId recorded with `ok: true` for `setId` and `side` (lowercase string order), or
   * null. Failed results never shadow an older command for the same set.
   */
  getLatestWatchInboxMsgIdForSet(
    setId: Uuid,
    side: WatchInboxEntry["side"],
  ): Promise<Uuid | null>;
  /**
   * Appends an entry, then deletes the oldest entries (by insertion order) so at most `keep`
   * remain. Throws if `msgId` is already present.
   */
  insertWatchInboxEntry(entry: WatchInboxEntry, keep: number): Promise<void>;
  /** The newest `limit` entries by insertion order, oldest first. */
  listRecentWatchInbox(limit: number): Promise<WatchInboxEntry[]>;
}

export interface SyncStore {
  transaction<T>(fn: (tx: SyncStoreTx) => Promise<T>): Promise<T>;
}

export interface LocalWriterOptions {
  ownerId: Uuid;
  generateId?: () => Uuid;
  now?: () => number;
}

/**
 * Helpers for atomic local writes + outbox appends inside an active SyncStoreTx.
 * Every helper updates the local row and appends its field-patch op in the same transaction.
 */
export interface LocalWriter {
  createWorkout(
    tx: SyncStoreTx,
    id: Uuid,
    fields: WorkoutCreateFields,
  ): Promise<OutboxEntry>;
  patchWorkout(
    tx: SyncStoreTx,
    id: Uuid,
    fields: EntityPatchMap["workout"],
  ): Promise<OutboxEntry>;
  createEntry(
    tx: SyncStoreTx,
    id: Uuid,
    fields: ExerciseEntryCreateFields,
  ): Promise<OutboxEntry>;
  patchEntry(
    tx: SyncStoreTx,
    id: Uuid,
    fields: EntityPatchMap["exerciseEntry"],
  ): Promise<OutboxEntry>;
  createSet(
    tx: SyncStoreTx,
    id: Uuid,
    fields: SetCreateFields,
  ): Promise<OutboxEntry>;
  patchSet(
    tx: SyncStoreTx,
    id: Uuid,
    fields: EntityPatchMap["set"],
  ): Promise<OutboxEntry>;
  patchProfile(
    tx: SyncStoreTx,
    fields: EntityPatchMap["profile"],
  ): Promise<OutboxEntry>;
  createCustomExercise(
    tx: SyncStoreTx,
    id: Uuid,
    fields: CustomExerciseCreateFields,
  ): Promise<OutboxEntry>;
  patchCustomExercise(
    tx: SyncStoreTx,
    id: Uuid,
    fields: EntityPatchMap["customExercise"],
  ): Promise<OutboxEntry>;
  createRoutineFolder(
    tx: SyncStoreTx,
    id: Uuid,
    fields: RoutineFolderCreateFields,
  ): Promise<OutboxEntry>;
  patchRoutineFolder(
    tx: SyncStoreTx,
    id: Uuid,
    fields: EntityPatchMap["routineFolder"],
  ): Promise<OutboxEntry>;
  createRoutine(
    tx: SyncStoreTx,
    id: Uuid,
    fields: RoutineCreateFields,
  ): Promise<OutboxEntry>;
  patchRoutine(
    tx: SyncStoreTx,
    id: Uuid,
    fields: EntityPatchMap["routine"],
  ): Promise<OutboxEntry>;
  createBodyWeight(
    tx: SyncStoreTx,
    id: Uuid,
    fields: BodyWeightCreateFields,
  ): Promise<OutboxEntry>;
  patchBodyWeight(
    tx: SyncStoreTx,
    id: Uuid,
    fields: EntityPatchMap["bodyWeight"],
  ): Promise<OutboxEntry>;
  createReaction(
    tx: SyncStoreTx,
    id: Uuid,
    fields: ReactionCreateFields,
    targetOwnerId?: Uuid | null,
  ): Promise<OutboxEntry>;
  patchReaction(
    tx: SyncStoreTx,
    id: Uuid,
    fields: EntityPatchMap["reaction"],
  ): Promise<OutboxEntry>;
  createComment(
    tx: SyncStoreTx,
    id: Uuid,
    fields: CommentCreateFields,
  ): Promise<OutboxEntry>;
  /** Sets your lasting note on an exercise. Null clears it. */
  setExerciseNote(
    tx: SyncStoreTx,
    exerciseId: Uuid,
    text: string | null,
  ): Promise<OutboxEntry>;
  /**
   * Stores how you do an exercise. Use `setExerciseDoneAs` in
   * workout/exercise-settings.ts, which also changes the running workout.
   */
  setExerciseSetting(
    tx: SyncStoreTx,
    exerciseId: Uuid,
    doneAs: DoneAs,
  ): Promise<OutboxEntry>;
  /**
   * Moves a mark forward and never back. Null if it's already there, or if the
   * server doesn't know marks yet. The next pull from one that does sends it.
   */
  setInboxMark(
    tx: SyncStoreTx,
    key: string,
    upTo: { seenMs?: number; clearedMs?: number },
  ): Promise<OutboxEntry | null>;
  deleteRow(
    tx: SyncStoreTx,
    entity: DeletableEntity,
    id: Uuid,
  ): Promise<OutboxEntry>;
}

/** An inbox mark on the wire. Times that are missing are left out, since null can't be sent. */
export function inboxMarkFields(
  key: string,
  seenMs: number | null | undefined,
  clearedMs: number | null | undefined,
): InboxMarkFields & Record<string, unknown> {
  const at = (ms: number) => new Date(ms).toISOString();
  return {
    key,
    ...(typeof seenMs === "number" ? { seenAt: at(seenMs) } : {}),
    ...(typeof clearedMs === "number" ? { clearedAt: at(clearedMs) } : {}),
  };
}

/** Deletes the reactions and comments on a workout that's going away locally. */
export async function deleteWorkoutSocialRows(
  tx: SyncStoreTx,
  workoutId: Uuid,
): Promise<void> {
  for (const row of await tx.listReactionsByWorkout(workoutId)) {
    await tx.deleteReaction(row.id);
  }
  for (const row of await tx.listCommentsByWorkout(workoutId)) {
    await tx.deleteComment(row.id);
  }
}

function pickAllowedFields(
  obj: object,
  allowedKeys: readonly string[],
): Record<string, unknown> {
  const allowed = new Set(allowedKeys);
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(obj)) {
    if (value !== undefined) {
      if (!allowed.has(key)) {
        throw new Error(`Unknown field in local write: ${key}`);
      }
      result[key] = value;
    }
  }
  return result;
}

function assertStringLength(
  label: string,
  value: string,
  min: number,
  max: number,
): void {
  if (value.length < min || value.length > max) {
    throw new Error(
      `${label} must be between ${min} and ${max} characters (got ${value.length})`,
    );
  }
}

function assertOptionalNotes(notes: string | null | undefined): void {
  if (typeof notes === "string" && notes.length > MAX_NOTES_LENGTH) {
    throw new Error(
      `notes must be at most ${MAX_NOTES_LENGTH} characters (got ${notes.length})`,
    );
  }
}

function assertIntRange(
  label: string,
  value: number,
  min: number,
  max: number,
): void {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(
      `${label} must be an integer between ${min} and ${max} (got ${value})`,
    );
  }
}

function assertOptionalIntRange(
  label: string,
  value: number | null | undefined,
  min: number,
  max: number,
): void {
  if (value !== undefined && value !== null) {
    assertIntRange(label, value, min, max);
  }
}

function assertOptionalRpe(value: number | null | undefined): void {
  if (value === undefined || value === null) return;
  if (
    !Number.isFinite(value) ||
    value < 1 ||
    value > 10 ||
    Math.abs(value * 2 - Math.round(value * 2)) > 1e-6
  ) {
    throw new Error(`rpe must be 1..10 in steps of 0.5 (got ${value})`);
  }
}

function assertOptionalInteger(
  label: string,
  value: number | null | undefined,
): void {
  if (value !== undefined && value !== null && !Number.isInteger(value)) {
    throw new Error(`${label} must be an integer (got ${value})`);
  }
}

function assertOptionalSides(value: number | null | undefined): void {
  if (value !== undefined && value !== null && normalizeSides(value) === null) {
    throw new Error(`sides must be 1 or 2 (got ${value})`);
  }
}

function assertOwned(entity: string, rowOwnerId: Uuid, ownerId: Uuid): void {
  if (rowOwnerId !== ownerId) {
    throw new Error(`Cannot modify ${entity} owned by another user`);
  }
}

function assertRoutineExercises(
  exercises: readonly RoutineExerciseTemplate[],
): void {
  if (exercises.length > MAX_ROUTINE_EXERCISES) {
    throw new Error(
      `routine exercises must have at most ${MAX_ROUTINE_EXERCISES} entries (got ${exercises.length})`,
    );
  }
  for (const entry of exercises) {
    assertOptionalNotes(entry.notes);
    assertOptionalInteger("supersetGroup", entry.supersetGroup);
    assertOptionalIntRange("restSeconds", entry.restSeconds, 0, 3_600);
    if (entry.sets.length > MAX_ROUTINE_SETS_PER_EXERCISE) {
      throw new Error(
        `routine exercise must have at most ${MAX_ROUTINE_SETS_PER_EXERCISE} sets (got ${entry.sets.length})`,
      );
    }
    for (const set of entry.sets) {
      assertOptionalIntRange("weightG", set.weightG, -500_000, 1_000_000);
      assertOptionalIntRange("reps", set.reps, 0, 1_000);
      assertOptionalIntRange("durationS", set.durationS, 0, 86_400);
      assertOptionalIntRange("distanceM", set.distanceM, 0, 1_000_000);
    }
  }
}

const WORKOUT_FIELDS = [
  "title",
  "notes",
  "startedAt",
  "finishedAt",
  "routineId",
  "source",
  "private",
] as const;
const ENTRY_FIELDS = [
  "workoutId",
  "exerciseId",
  "position",
  "supersetGroup",
  "restSeconds",
  "notes",
  "sides",
] as const;
const SET_FIELDS = [
  "workoutId",
  "entryId",
  "position",
  "type",
  "weightG",
  "reps",
  "durationS",
  "distanceM",
  "rpe",
  "completedAt",
  "prKinds",
  "side",
  "otherWeightG",
  "otherReps",
  "otherCompletedAt",
] as const;
const PROFILE_FIELDS = [
  "displayName",
  "weightUnit",
  "privateByDefault",
] as const;
const CUSTOM_EXERCISE_FIELDS = [
  "name",
  "kind",
  "equipment",
  "primaryMuscles",
  "secondaryMuscles",
  "archived",
  "sides",
] as const;
const ROUTINE_FOLDER_FIELDS = ["name", "position"] as const;
const ROUTINE_FIELDS = [
  "name",
  "folderId",
  "position",
  "notes",
  "exercises",
  "weekdays",
  "rightSides",
] as const;
const BODY_WEIGHT_FIELDS = ["measuredAt", "weightG"] as const;
const REACTION_FIELDS = ["workoutId", "setId", "emoji", "removed"] as const;
const COMMENT_FIELDS = ["workoutId", "text"] as const;

function readWeekdays(value: unknown): Weekday[] {
  const days = normalizeWeekdays(value);
  if (days === null) {
    throw new Error(
      "routine.weekdays must be different integers from 1 (Monday) to 7 (Sunday)",
    );
  }
  return days;
}

function readRightSides(value: unknown): RoutineRightSide[] {
  const items = normalizeRightSides(value);
  if (items === null) {
    throw new Error("routine.rightSides has an invalid item");
  }
  return items;
}

function assertSplitFields(fields: SetPatch): void {
  if (fields.side != null && normalizeSetSide(fields.side) === null) {
    throw new Error(`side is not one a set can have (got ${fields.side})`);
  }
  assertOptionalIntRange(
    "otherWeightG",
    fields.otherWeightG,
    -500_000,
    1_000_000,
  );
  assertOptionalIntRange("otherReps", fields.otherReps, 0, 1_000);
}

/**
 * Fields that came after protocol 1, by entity, with the version that added
 * them. Older servers reject such a field, so it goes in an op of its own that
 * can wait while the rest syncs. Fields of one version can share that op. To
 * add one, add it here and patch it without older fields, also right after a
 * create (see `createRoutine`). If its entity can be deleted, `deleteRow` has
 * to drop the waiting op too.
 */
const FIELD_PROTOCOLS: Partial<
  Record<SyncEntity, Readonly<Record<string, number>>>
> = {
  routine: {
    weekdays: WEEKDAYS_PROTOCOL_VERSION,
    rightSides: SPLIT_SETS_PROTOCOL_VERSION,
  },
  set: {
    side: SPLIT_SETS_PROTOCOL_VERSION,
    otherWeightG: SPLIT_SETS_PROTOCOL_VERSION,
    otherReps: SPLIT_SETS_PROTOCOL_VERSION,
    otherCompletedAt: SPLIT_SETS_PROTOCOL_VERSION,
  },
  profile: { privateByDefault: PRIVATE_DEFAULT_PROTOCOL_VERSION },
};

/** Entities that came after protocol 1's. All their ops wait for that version. */
const ENTITY_PROTOCOLS: Partial<Record<SyncEntity, number>> = {
  exerciseNote: EXERCISE_NOTES_PROTOCOL_VERSION,
  exerciseSetting: EXERCISE_SETTINGS_PROTOCOL_VERSION,
  inboxMark: INBOX_PROTOCOL_VERSION,
};

/** The oldest server version that takes an upsert with these fields, or undefined for any. */
function minProtocolOf(
  entity: SyncEntity,
  fields: Record<string, unknown>,
): number | undefined {
  const whole = ENTITY_PROTOCOLS[entity];
  if (whole !== undefined) return whole;
  const versions = FIELD_PROTOCOLS[entity] ?? {};
  const names = Object.keys(fields);
  const late = names.find((name) => versions[name] !== undefined);
  if (late === undefined) return undefined;
  const version = versions[late];
  for (const name of names) {
    // `splitSetPatch` says when a set's `prKinds` comes along.
    if (versions[name] === version || (entity === "set" && name === "prKinds"))
      continue;
    throw new Error(
      `${entity}.${late} must be patched on its own, without ${name}`,
    );
  }
  return version;
}

/** The older fields that say what was lifted. */
const LIFT_FIELDS = new Set([
  "type",
  "weightG",
  "reps",
  "durationS",
  "distanceM",
  "completedAt",
]);

/**
 * Splits a set's fields into the op every server takes and the op with the
 * other side. `prKinds` goes with the change that earned the record. Without
 * one the server reads it as a recount, and friends get no alert. On an even
 * set it never waits, because nothing would update it there.
 */
function splitSetPatch(
  fields: Record<string, unknown>,
  side: SetSide | null,
): {
  early: Record<string, unknown>;
  late: Record<string, unknown>;
} {
  const early: Record<string, unknown> = {};
  const late: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(fields)) {
    const isLate = FIELD_PROTOCOLS.set?.[name] !== undefined;
    (isLate ? late : early)[name] = value;
  }
  if (
    side !== null &&
    early.prKinds !== undefined &&
    Object.keys(late).length > 0 &&
    !Object.keys(early).some((name) => LIFT_FIELDS.has(name))
  ) {
    late.prKinds = early.prKinds;
    delete early.prKinds;
  }
  return { early, late };
}

/**
 * What a new workout's create says about who can see it. Every way to start a
 * workout spreads this into the create, so it's never visible first and hidden
 * after.
 *
 * It says nothing when this phone has the default as Friends. The server then
 * uses the owner's latest one, which another phone may have changed.
 */
export async function newWorkoutPrivacy(
  tx: SyncStoreTx,
  ownerId: Uuid,
): Promise<{ private?: true }> {
  const profile = await tx.getProfile(ownerId);
  return profile?.privateByDefault ? { private: true } : {};
}

export function createLocalWriter(options: LocalWriterOptions): LocalWriter {
  const ownerId = options.ownerId;
  const now = options.now ?? (() => Date.now());
  const generateId = options.generateId ?? createUuidv7Generator({ now });

  function assertFieldsSize(fields: Record<string, unknown>): void {
    const bytes = utf8ByteLength(JSON.stringify(fields));
    if (bytes > MAX_OP_FIELDS_BYTES) {
      throw new Error(
        `Operation fields exceed ${MAX_OP_FIELDS_BYTES} bytes (got ${bytes})`,
      );
    }
  }

  async function enqueueUpsert(
    tx: SyncStoreTx,
    entity: SyncEntity,
    rowId: Uuid,
    fields: Record<string, unknown>,
    ancestry?: { parentWorkoutId?: Uuid | null; parentEntryId?: Uuid | null },
  ): Promise<OutboxEntry> {
    assertFieldsSize(fields);
    const minProtocol = minProtocolOf(entity, fields);
    return tx.appendOutbox({
      opId: generateId(),
      entity,
      rowId,
      kind: "upsert",
      fields,
      createdAt: now(),
      ...(minProtocol !== undefined ? { minProtocol } : {}),
      ...(ancestry?.parentWorkoutId !== undefined
        ? { parentWorkoutId: ancestry.parentWorkoutId }
        : {}),
      ...(ancestry?.parentEntryId !== undefined
        ? { parentEntryId: ancestry.parentEntryId }
        : {}),
    });
  }

  /** Drops the ops of deleted rows that an older server would never take, so they don't outlive the rows. */
  async function dropHeldOps(
    tx: SyncStoreTx,
    rowIds: readonly Uuid[],
  ): Promise<void> {
    const held = await tx.listHeldOutbox(rowIds);
    if (held.length > 0) {
      await tx.deleteOutboxByOpIds(held.map((op) => op.opId));
    }
  }

  /**
   * Ops with the other side can wait for months. A `prKinds` in one must not
   * bring an old badge back when it's finally sent, so it follows every later
   * change. Joining the set takes it out, and then its new value needs an op
   * of its own. Returns whether it took any out.
   */
  async function updateWaitingPrKinds(
    tx: SyncStoreTx,
    set: StoredWorkoutSet,
  ): Promise<boolean> {
    let removed = false;
    for (const op of await tx.listHeldOutbox([set.id])) {
      if (op.fields?.prKinds === undefined) continue;
      const { prKinds: _, ...rest } = op.fields;
      if (set.side === null) removed = true;
      await tx.updateOutboxFields(
        op.opId,
        set.side === null ? rest : { ...rest, prKinds: set.prKinds },
      );
    }
    return removed;
  }

  /**
   * Queues `private: true` ahead of everything else. A long outbox takes
   * several pushes, and friends could pull the sets in the first ones before
   * a patch at the end arrived. See "Offline" in docs/sync/social.md.
   */
  async function enqueueHideWorkout(
    tx: SyncStoreTx,
    id: Uuid,
  ): Promise<OutboxEntry> {
    const pending = (await tx.listOutbox()).filter(
      (op) => op.entity === "workout" && op.rowId === id,
    );
    for (const op of pending) {
      if (op.fields?.private === false) {
        await tx.updateOutboxFields(op.opId, { ...op.fields, private: true });
      }
    }
    const patch = await tx.prependOutbox({
      opId: generateId(),
      entity: "workout",
      rowId: id,
      kind: "upsert",
      fields: { private: true },
      createdAt: now(),
    });
    // The patch needs the workout to exist, so a create that hasn't been sent
    // goes before it. A create names both required fields.
    const first = pending[0];
    if (first?.fields?.title !== undefined && first.fields.startedAt) {
      const { seq: _, ...create } = first;
      await tx.deleteOutboxByOpIds([first.opId]);
      await tx.prependOutbox({
        ...create,
        fields: { ...first.fields, private: true },
      });
    }
    return patch;
  }

  return {
    async createWorkout(tx, id, fields) {
      const sanitized = pickAllowedFields(fields, WORKOUT_FIELDS);
      assertFieldsSize(sanitized);
      const existing = await tx.getWorkout(id);
      if (existing) {
        assertOwned("workout", existing.ownerId, ownerId);
        throw new Error(
          `Workout ${id} already exists locally; use patchWorkout to update it`,
        );
      }
      assertStringLength("title", fields.title, 1, MAX_TITLE_LENGTH);
      assertOptionalNotes(fields.notes);
      await tx.upsertWorkout({
        id,
        ownerId,
        updatedAt: null,
        title: fields.title,
        notes: fields.notes ?? null,
        startedAt: fields.startedAt,
        finishedAt: fields.finishedAt ?? null,
        routineId: fields.routineId ?? null,
        source: fields.source ?? "app",
        private: fields.private ?? false,
        syncError: false,
      });
      return enqueueUpsert(tx, "workout", id, sanitized);
    },

    async patchWorkout(tx, id, fields) {
      const sanitized = pickAllowedFields(fields, WORKOUT_FIELDS);
      assertFieldsSize(sanitized);
      const existing = await tx.getWorkout(id);
      if (!existing) {
        throw new Error(`Workout ${id} not found locally`);
      }
      assertOwned("workout", existing.ownerId, ownerId);
      if (fields.title !== undefined) {
        assertStringLength("title", fields.title, 1, MAX_TITLE_LENGTH);
      }
      assertOptionalNotes(fields.notes);
      if (fields.source !== undefined && fields.source !== existing.source) {
        throw new Error("workout.source is immutable");
      }
      await tx.upsertWorkout({
        ...existing,
        ...(fields.title !== undefined ? { title: fields.title } : {}),
        ...(fields.notes !== undefined ? { notes: fields.notes } : {}),
        ...(fields.startedAt !== undefined
          ? { startedAt: fields.startedAt }
          : {}),
        ...(fields.finishedAt !== undefined
          ? { finishedAt: fields.finishedAt }
          : {}),
        ...(fields.routineId !== undefined
          ? { routineId: fields.routineId }
          : {}),
        ...(fields.source !== undefined ? { source: fields.source } : {}),
        ...(fields.private !== undefined ? { private: fields.private } : {}),
      });
      if (fields.private !== true) {
        return enqueueUpsert(tx, "workout", id, sanitized);
      }
      const { private: _, ...rest } = sanitized;
      const hidden = await enqueueHideWorkout(tx, id);
      return Object.keys(rest).length === 0
        ? hidden
        : enqueueUpsert(tx, "workout", id, rest);
    },

    async createEntry(tx, id, fields) {
      const sanitized = pickAllowedFields(fields, ENTRY_FIELDS);
      assertFieldsSize(sanitized);
      const existing = await tx.getEntry(id);
      if (existing) {
        assertOwned("exerciseEntry", existing.ownerId, ownerId);
        throw new Error(
          `ExerciseEntry ${id} already exists locally; use patchEntry to update it`,
        );
      }
      const parentWorkout = await tx.getWorkout(fields.workoutId);
      if (parentWorkout) {
        assertOwned("workout", parentWorkout.ownerId, ownerId);
      }
      assertIntRange("position", fields.position, 0, Number.MAX_SAFE_INTEGER);
      assertOptionalInteger("supersetGroup", fields.supersetGroup);
      assertOptionalIntRange("restSeconds", fields.restSeconds, 0, 3_600);
      assertOptionalNotes(fields.notes);
      assertOptionalSides(fields.sides);
      await tx.upsertEntry({
        id,
        ownerId,
        workoutId: fields.workoutId,
        exerciseId: fields.exerciseId,
        position: fields.position,
        supersetGroup: fields.supersetGroup ?? null,
        restSeconds: fields.restSeconds ?? null,
        notes: fields.notes ?? null,
        sides: fields.sides ?? null,
        syncError: false,
      });
      return enqueueUpsert(tx, "exerciseEntry", id, sanitized, {
        parentWorkoutId: fields.workoutId,
      });
    },

    async patchEntry(tx, id, fields) {
      const sanitized = pickAllowedFields(fields, ENTRY_FIELDS);
      assertFieldsSize(sanitized);
      const existing = await tx.getEntry(id);
      if (!existing) {
        throw new Error(`ExerciseEntry ${id} not found locally`);
      }
      assertOwned("exerciseEntry", existing.ownerId, ownerId);
      if (
        fields.workoutId !== undefined &&
        fields.workoutId !== existing.workoutId
      ) {
        throw new Error("exerciseEntry.workoutId is immutable");
      }
      if (fields.position !== undefined) {
        assertIntRange("position", fields.position, 0, Number.MAX_SAFE_INTEGER);
      }
      assertOptionalInteger("supersetGroup", fields.supersetGroup);
      assertOptionalIntRange("restSeconds", fields.restSeconds, 0, 3_600);
      assertOptionalNotes(fields.notes);
      assertOptionalSides(fields.sides);
      await tx.upsertEntry({
        ...existing,
        ...(fields.workoutId !== undefined
          ? { workoutId: fields.workoutId }
          : {}),
        ...(fields.exerciseId !== undefined
          ? { exerciseId: fields.exerciseId }
          : {}),
        ...(fields.position !== undefined ? { position: fields.position } : {}),
        ...(fields.supersetGroup !== undefined
          ? { supersetGroup: fields.supersetGroup }
          : {}),
        ...(fields.restSeconds !== undefined
          ? { restSeconds: fields.restSeconds }
          : {}),
        ...(fields.notes !== undefined ? { notes: fields.notes } : {}),
        ...(fields.sides !== undefined ? { sides: fields.sides } : {}),
      });
      return enqueueUpsert(tx, "exerciseEntry", id, sanitized, {
        parentWorkoutId: existing.workoutId,
      });
    },

    async createSet(tx, id, fields) {
      const sanitized = pickAllowedFields(fields, SET_FIELDS);
      assertFieldsSize(sanitized);
      const existing = await tx.getSet(id);
      if (existing) {
        assertOwned("set", existing.ownerId, ownerId);
        throw new Error(
          `Set ${id} already exists locally; use patchSet to update it`,
        );
      }
      const parentWorkout = await tx.getWorkout(fields.workoutId);
      if (parentWorkout) {
        assertOwned("workout", parentWorkout.ownerId, ownerId);
      }
      const parentEntry = await tx.getEntry(fields.entryId);
      if (parentEntry) {
        assertOwned("exerciseEntry", parentEntry.ownerId, ownerId);
        if (parentEntry.workoutId !== fields.workoutId) {
          throw new Error("set.workoutId must match entry.workoutId");
        }
      }
      assertIntRange("position", fields.position, 0, Number.MAX_SAFE_INTEGER);
      assertOptionalIntRange("weightG", fields.weightG, -500_000, 1_000_000);
      assertOptionalIntRange("reps", fields.reps, 0, 1_000);
      assertOptionalIntRange("durationS", fields.durationS, 0, 86_400);
      assertOptionalIntRange("distanceM", fields.distanceM, 0, 1_000_000);
      assertOptionalRpe(fields.rpe);
      assertSplitFields(fields);
      await tx.upsertSet({
        id,
        ownerId,
        workoutId: fields.workoutId,
        entryId: fields.entryId,
        position: fields.position,
        type: fields.type ?? "normal",
        weightG: fields.weightG ?? null,
        reps: fields.reps ?? null,
        durationS: fields.durationS ?? null,
        distanceM: fields.distanceM ?? null,
        rpe: fields.rpe ?? null,
        completedAt: fields.completedAt ?? null,
        prKinds: fields.prKinds ? [...fields.prKinds] : [],
        side: fields.side ?? null,
        otherWeightG: fields.otherWeightG ?? null,
        otherReps: fields.otherReps ?? null,
        otherCompletedAt: fields.otherCompletedAt ?? null,
        syncError: false,
      });
      const ancestry = {
        parentWorkoutId: fields.workoutId,
        parentEntryId: fields.entryId,
      };
      const { early, late } = splitSetPatch(sanitized, fields.side ?? null);
      const created = await enqueueUpsert(tx, "set", id, early, ancestry);
      if (Object.values(late).some((value) => value !== null)) {
        await enqueueUpsert(tx, "set", id, late, ancestry);
      }
      return created;
    },

    async patchSet(tx, id, fields) {
      const sanitized = pickAllowedFields(fields, SET_FIELDS);
      assertFieldsSize(sanitized);
      const existing = await tx.getSet(id);
      if (!existing) {
        throw new Error(`Set ${id} not found locally`);
      }
      assertOwned("set", existing.ownerId, ownerId);
      if (
        fields.workoutId !== undefined &&
        fields.workoutId !== existing.workoutId
      ) {
        throw new Error("set.workoutId is immutable");
      }
      if (fields.entryId !== undefined && fields.entryId !== existing.entryId) {
        throw new Error("set.entryId is immutable");
      }
      if (fields.position !== undefined) {
        assertIntRange("position", fields.position, 0, Number.MAX_SAFE_INTEGER);
      }
      assertOptionalIntRange("weightG", fields.weightG, -500_000, 1_000_000);
      assertOptionalIntRange("reps", fields.reps, 0, 1_000);
      assertOptionalIntRange("durationS", fields.durationS, 0, 86_400);
      assertOptionalIntRange("distanceM", fields.distanceM, 0, 1_000_000);
      assertOptionalRpe(fields.rpe);
      assertSplitFields(fields);
      const next: StoredWorkoutSet = {
        ...existing,
        ...(fields.workoutId !== undefined
          ? { workoutId: fields.workoutId }
          : {}),
        ...(fields.entryId !== undefined ? { entryId: fields.entryId } : {}),
        ...(fields.position !== undefined ? { position: fields.position } : {}),
        ...(fields.type !== undefined ? { type: fields.type } : {}),
        ...(fields.weightG !== undefined ? { weightG: fields.weightG } : {}),
        ...(fields.reps !== undefined ? { reps: fields.reps } : {}),
        ...(fields.durationS !== undefined
          ? { durationS: fields.durationS }
          : {}),
        ...(fields.distanceM !== undefined
          ? { distanceM: fields.distanceM }
          : {}),
        ...(fields.rpe !== undefined ? { rpe: fields.rpe } : {}),
        ...(fields.completedAt !== undefined
          ? { completedAt: fields.completedAt }
          : {}),
        ...(fields.prKinds !== undefined
          ? { prKinds: [...fields.prKinds] }
          : {}),
        ...(fields.side !== undefined ? { side: fields.side } : {}),
        ...(fields.otherWeightG !== undefined
          ? { otherWeightG: fields.otherWeightG }
          : {}),
        ...(fields.otherReps !== undefined
          ? { otherReps: fields.otherReps }
          : {}),
        ...(fields.otherCompletedAt !== undefined
          ? { otherCompletedAt: fields.otherCompletedAt }
          : {}),
      };
      await tx.upsertSet(next);
      const joins = existing.side !== null && next.side === null;
      if (joins || (next.side !== null && fields.prKinds !== undefined)) {
        const removed = await updateWaitingPrKinds(tx, next);
        if (removed) sanitized.prKinds ??= next.prKinds;
      }
      const ancestry = {
        parentWorkoutId: existing.workoutId,
        parentEntryId: existing.entryId,
      };
      const { early, late } = splitSetPatch(sanitized, next.side);
      if (Object.keys(late).length === 0) {
        return enqueueUpsert(tx, "set", id, early, ancestry);
      }
      if (Object.keys(early).length > 0) {
        await enqueueUpsert(tx, "set", id, early, ancestry);
      }
      return enqueueUpsert(tx, "set", id, late, ancestry);
    },

    async patchProfile(tx, fields) {
      const sanitized = pickAllowedFields(fields, PROFILE_FIELDS);
      assertFieldsSize(sanitized);
      if (fields.displayName !== undefined) {
        assertStringLength(
          "displayName",
          fields.displayName,
          1,
          MAX_DISPLAY_NAME_LENGTH,
        );
      }
      const existing = await tx.getProfile(ownerId);
      await tx.upsertProfile({
        id: ownerId,
        displayName: fields.displayName ?? existing?.displayName ?? "",
        weightUnit: fields.weightUnit ?? existing?.weightUnit ?? "kg",
        privateByDefault:
          fields.privateByDefault ?? existing?.privateByDefault ?? false,
        updatedAt: existing?.updatedAt ?? null,
        syncError: existing?.syncError ?? false,
      });
      return enqueueUpsert(tx, "profile", ownerId, sanitized);
    },

    async createCustomExercise(tx, id, fields) {
      const sanitized = pickAllowedFields(fields, CUSTOM_EXERCISE_FIELDS);
      assertFieldsSize(sanitized);
      const existing = await tx.getCustomExercise(id);
      if (existing) {
        assertOwned("customExercise", existing.ownerId, ownerId);
        throw new Error(
          `CustomExercise ${id} already exists locally; use patchCustomExercise to update it`,
        );
      }
      assertStringLength("name", fields.name, 1, MAX_TITLE_LENGTH);
      assertOptionalSides(fields.sides);
      await tx.upsertCustomExercise({
        id,
        ownerId,
        updatedAt: null,
        name: fields.name,
        kind: fields.kind,
        equipment: fields.equipment ?? null,
        primaryMuscles: fields.primaryMuscles ? [...fields.primaryMuscles] : [],
        secondaryMuscles: fields.secondaryMuscles
          ? [...fields.secondaryMuscles]
          : [],
        archived: fields.archived ?? false,
        sides: fields.sides ?? 1,
        syncError: false,
      });
      return enqueueUpsert(tx, "customExercise", id, sanitized);
    },

    async patchCustomExercise(tx, id, fields) {
      const sanitized = pickAllowedFields(fields, CUSTOM_EXERCISE_FIELDS);
      assertFieldsSize(sanitized);
      const existing = await tx.getCustomExercise(id);
      if (!existing) {
        throw new Error(`CustomExercise ${id} not found locally`);
      }
      assertOwned("customExercise", existing.ownerId, ownerId);
      if (fields.name !== undefined) {
        assertStringLength("name", fields.name, 1, MAX_TITLE_LENGTH);
      }
      if (fields.kind !== undefined && fields.kind !== existing.kind) {
        throw new Error("customExercise.kind is immutable");
      }
      assertOptionalSides(fields.sides);
      await tx.upsertCustomExercise({
        ...existing,
        ...(fields.name !== undefined ? { name: fields.name } : {}),
        ...(fields.kind !== undefined ? { kind: fields.kind } : {}),
        ...(fields.equipment !== undefined
          ? { equipment: fields.equipment }
          : {}),
        ...(fields.primaryMuscles !== undefined
          ? { primaryMuscles: [...fields.primaryMuscles] }
          : {}),
        ...(fields.secondaryMuscles !== undefined
          ? { secondaryMuscles: [...fields.secondaryMuscles] }
          : {}),
        ...(fields.archived !== undefined ? { archived: fields.archived } : {}),
        ...(fields.sides !== undefined ? { sides: fields.sides } : {}),
      });
      return enqueueUpsert(tx, "customExercise", id, sanitized);
    },

    async createRoutineFolder(tx, id, fields) {
      const sanitized = pickAllowedFields(fields, ROUTINE_FOLDER_FIELDS);
      assertFieldsSize(sanitized);
      const existing = await tx.getRoutineFolder(id);
      if (existing) {
        assertOwned("routineFolder", existing.ownerId, ownerId);
        throw new Error(
          `RoutineFolder ${id} already exists locally; use patchRoutineFolder to update it`,
        );
      }
      assertStringLength("name", fields.name, 1, MAX_TITLE_LENGTH);
      assertIntRange("position", fields.position, 0, Number.MAX_SAFE_INTEGER);
      await tx.upsertRoutineFolder({
        id,
        ownerId,
        updatedAt: null,
        name: fields.name,
        position: fields.position,
        syncError: false,
      });
      return enqueueUpsert(tx, "routineFolder", id, sanitized);
    },

    async patchRoutineFolder(tx, id, fields) {
      const sanitized = pickAllowedFields(fields, ROUTINE_FOLDER_FIELDS);
      assertFieldsSize(sanitized);
      const existing = await tx.getRoutineFolder(id);
      if (!existing) {
        throw new Error(`RoutineFolder ${id} not found locally`);
      }
      assertOwned("routineFolder", existing.ownerId, ownerId);
      if (fields.name !== undefined) {
        assertStringLength("name", fields.name, 1, MAX_TITLE_LENGTH);
      }
      if (fields.position !== undefined) {
        assertIntRange("position", fields.position, 0, Number.MAX_SAFE_INTEGER);
      }
      await tx.upsertRoutineFolder({
        ...existing,
        ...(fields.name !== undefined ? { name: fields.name } : {}),
        ...(fields.position !== undefined ? { position: fields.position } : {}),
      });
      return enqueueUpsert(tx, "routineFolder", id, sanitized);
    },

    async createRoutine(tx, id, fields) {
      // Older servers reject `weekdays` and `rightSides`, so each goes in its
      // own op, which can wait while the routine itself syncs.
      const {
        weekdays: _,
        rightSides: __,
        ...create
      } = pickAllowedFields(fields, ROUTINE_FIELDS);
      assertFieldsSize(create);
      const existing = await tx.getRoutine(id);
      if (existing) {
        assertOwned("routine", existing.ownerId, ownerId);
        throw new Error(
          `Routine ${id} already exists locally; use patchRoutine to update it`,
        );
      }
      assertStringLength("name", fields.name, 1, MAX_TITLE_LENGTH);
      assertIntRange("position", fields.position, 0, Number.MAX_SAFE_INTEGER);
      assertOptionalNotes(fields.notes);
      assertRoutineExercises(fields.exercises);
      const weekdays = readWeekdays(fields.weekdays ?? []);
      const rightSides = readRightSides(fields.rightSides ?? []);
      await tx.upsertRoutine({
        id,
        ownerId,
        updatedAt: null,
        name: fields.name,
        folderId: fields.folderId ?? null,
        position: fields.position,
        notes: fields.notes ?? null,
        exercises: fields.exercises,
        weekdays,
        rightSides,
        syncError: false,
      });
      const created = await enqueueUpsert(tx, "routine", id, create);
      if (weekdays.length > 0) {
        await enqueueUpsert(tx, "routine", id, { weekdays });
      }
      if (rightSides.length > 0) {
        await enqueueUpsert(tx, "routine", id, { rightSides });
      }
      return created;
    },

    async patchRoutine(tx, id, fields) {
      const sanitized = pickAllowedFields(fields, ROUTINE_FIELDS);
      assertFieldsSize(sanitized);
      const existing = await tx.getRoutine(id);
      if (!existing) {
        throw new Error(`Routine ${id} not found locally`);
      }
      assertOwned("routine", existing.ownerId, ownerId);
      if (fields.name !== undefined) {
        assertStringLength("name", fields.name, 1, MAX_TITLE_LENGTH);
      }
      if (fields.position !== undefined) {
        assertIntRange("position", fields.position, 0, Number.MAX_SAFE_INTEGER);
      }
      assertOptionalNotes(fields.notes);
      if (fields.exercises !== undefined) {
        assertRoutineExercises(fields.exercises);
      }
      const weekdays =
        fields.weekdays !== undefined
          ? readWeekdays(fields.weekdays)
          : undefined;
      if (weekdays !== undefined) {
        sanitized.weekdays = weekdays;
      }
      const rightSides =
        fields.rightSides !== undefined
          ? readRightSides(fields.rightSides)
          : undefined;
      if (rightSides !== undefined) {
        sanitized.rightSides = rightSides;
      }
      await tx.upsertRoutine({
        ...existing,
        ...(fields.name !== undefined ? { name: fields.name } : {}),
        ...(fields.folderId !== undefined ? { folderId: fields.folderId } : {}),
        ...(fields.position !== undefined ? { position: fields.position } : {}),
        ...(fields.notes !== undefined ? { notes: fields.notes } : {}),
        ...(fields.exercises !== undefined
          ? { exercises: fields.exercises }
          : {}),
        ...(weekdays !== undefined ? { weekdays } : {}),
        ...(rightSides !== undefined ? { rightSides } : {}),
      });
      return enqueueUpsert(tx, "routine", id, sanitized);
    },

    async createBodyWeight(tx, id, fields) {
      const sanitized = pickAllowedFields(fields, BODY_WEIGHT_FIELDS);
      assertFieldsSize(sanitized);
      const existing = await tx.getBodyWeight(id);
      if (existing) {
        assertOwned("bodyWeight", existing.ownerId, ownerId);
        throw new Error(
          `BodyWeight ${id} already exists locally; use patchBodyWeight to update it`,
        );
      }
      assertIntRange("weightG", fields.weightG, 1, 500_000);
      await tx.upsertBodyWeight({
        id,
        ownerId,
        updatedAt: null,
        measuredAt: fields.measuredAt,
        weightG: fields.weightG,
        syncError: false,
      });
      return enqueueUpsert(tx, "bodyWeight", id, sanitized);
    },

    async patchBodyWeight(tx, id, fields) {
      const sanitized = pickAllowedFields(fields, BODY_WEIGHT_FIELDS);
      assertFieldsSize(sanitized);
      const existing = await tx.getBodyWeight(id);
      if (!existing) {
        throw new Error(`BodyWeight ${id} not found locally`);
      }
      assertOwned("bodyWeight", existing.ownerId, ownerId);
      if (fields.weightG !== undefined) {
        assertIntRange("weightG", fields.weightG, 1, 500_000);
      }
      await tx.upsertBodyWeight({
        ...existing,
        ...(fields.measuredAt !== undefined
          ? { measuredAt: fields.measuredAt }
          : {}),
        ...(fields.weightG !== undefined ? { weightG: fields.weightG } : {}),
      });
      return enqueueUpsert(tx, "bodyWeight", id, sanitized);
    },

    async setExerciseNote(tx, exerciseId, text) {
      assertOptionalNotes(text);
      const id = exerciseNoteId(ownerId, exerciseId);
      const existing = await tx.getExerciseNote(id);
      await tx.upsertExerciseNote({
        id,
        ownerId,
        updatedAt: existing?.updatedAt ?? null,
        exerciseId,
        text,
        syncError: existing?.syncError ?? false,
      });
      return enqueueUpsert(tx, "exerciseNote", id, { exerciseId, text });
    },

    async setExerciseSetting(tx, exerciseId, doneAs) {
      if (normalizeDoneAs(doneAs) === null) {
        throw new RangeError(`Invalid doneAs: ${String(doneAs)}`);
      }
      const id = exerciseSettingId(ownerId, exerciseId);
      const existing = await tx.getExerciseSetting(id);
      await tx.upsertExerciseSetting({
        id,
        ownerId,
        updatedAt: existing?.updatedAt ?? null,
        exerciseId,
        doneAs,
        syncError: existing?.syncError ?? false,
      });
      return enqueueUpsert(tx, "exerciseSetting", id, { exerciseId, doneAs });
    },

    async setInboxMark(tx, key, upTo) {
      if (!/^[A-Za-z0-9:-]{1,100}$/.test(key)) {
        throw new RangeError(`Invalid inbox key: ${key}`);
      }
      const id = inboxMarkId(ownerId, key);
      const existing = await tx.getInboxMark(id);
      // Whole milliseconds, because that's all the wire carries.
      const later = (to: number | undefined, from: number | null = null) => {
        if (to === undefined) return undefined;
        if (!Number.isFinite(to)) throw new RangeError(`Invalid time: ${to}`);
        return from === null || Math.floor(to) > from
          ? Math.floor(to)
          : undefined;
      };
      const seenMs = later(upTo.seenMs, existing?.seenMs);
      const clearedMs = later(upTo.clearedMs, existing?.clearedMs);
      if (seenMs === undefined && clearedMs === undefined) return null;
      // Reading happens all the time. An op for each visit would pile up while
      // the server is too old, so the row waits instead of an op.
      const { lastProtocolVersion } = await tx.getMetadata();
      const sends = (lastProtocolVersion ?? 0) >= INBOX_PROTOCOL_VERSION;
      await tx.upsertInboxMark({
        id,
        ownerId,
        updatedAt: sends ? (existing?.updatedAt ?? null) : null,
        key,
        seenMs: seenMs ?? existing?.seenMs ?? null,
        clearedMs: clearedMs ?? existing?.clearedMs ?? null,
        syncError: existing?.syncError ?? false,
      });
      if (!sends) return null;
      return enqueueUpsert(
        tx,
        "inboxMark",
        id,
        inboxMarkFields(key, seenMs, clearedMs),
      );
    },

    async createReaction(tx, id, fields, targetOwnerId = null) {
      const sanitized = pickAllowedFields(fields, REACTION_FIELDS);
      assertFieldsSize(sanitized);
      const setId = fields.setId ?? null;
      const expectedId =
        setId === null
          ? workoutReactionId(ownerId, fields.workoutId)
          : reactionId(ownerId, setId);
      if (id.toLowerCase() !== expectedId) {
        throw new Error(
          `reaction.id must equal reactionId(ownerId, setId) or workoutReactionId(ownerId, workoutId) (${expectedId})`,
        );
      }
      const existing = await tx.getReaction(expectedId);
      if (existing) {
        assertOwned("reaction", existing.ownerId, ownerId);
        throw new Error(
          `Reaction ${expectedId} already exists locally; use patchReaction to update it`,
        );
      }
      const workout = await tx.getWorkout(fields.workoutId);
      await tx.upsertReaction({
        id: expectedId,
        ownerId,
        targetOwnerId: targetOwnerId ?? workout?.ownerId ?? null,
        updatedAt: null,
        workoutId: fields.workoutId,
        setId,
        emoji: fields.emoji ?? DEFAULT_REACTION_EMOJI,
        removed: fields.removed ?? false,
        syncError: false,
      });
      return enqueueUpsert(tx, "reaction", expectedId, sanitized);
    },

    async patchReaction(tx, id, fields) {
      const sanitized = pickAllowedFields(fields, REACTION_FIELDS);
      assertFieldsSize(sanitized);
      const existing = await tx.getReaction(id);
      if (!existing) {
        throw new Error(`Reaction ${id} not found locally`);
      }
      assertOwned("reaction", existing.ownerId, ownerId);
      if (
        fields.workoutId !== undefined &&
        fields.workoutId !== existing.workoutId
      ) {
        throw new Error("reaction.workoutId is immutable");
      }
      if (fields.setId !== undefined && fields.setId !== existing.setId) {
        throw new Error("reaction.setId is immutable");
      }
      await tx.upsertReaction({
        ...existing,
        ...(fields.workoutId !== undefined
          ? { workoutId: fields.workoutId }
          : {}),
        ...(fields.setId !== undefined ? { setId: fields.setId } : {}),
        ...(fields.emoji !== undefined ? { emoji: fields.emoji } : {}),
        ...(fields.removed !== undefined ? { removed: fields.removed } : {}),
      });
      return enqueueUpsert(tx, "reaction", id, sanitized);
    },

    async createComment(tx, id, fields) {
      const sanitized = pickAllowedFields(fields, COMMENT_FIELDS);
      const length = Array.from(fields.text).length;
      if (fields.text.trim() === "" || length > MAX_COMMENT_LENGTH) {
        throw new Error(
          `comment must be 1 to ${MAX_COMMENT_LENGTH} characters and not blank (got ${length})`,
        );
      }
      const workout = await tx.getWorkout(fields.workoutId);
      if (!workout) {
        throw new Error(`Workout ${fields.workoutId} not found locally`);
      }
      if (workout.private) {
        throw new Error("Cannot comment on a private workout");
      }
      if (await tx.getComment(id)) {
        throw new Error(`Comment ${id} already exists locally`);
      }
      await tx.upsertComment({
        id,
        ownerId,
        targetOwnerId: workout.ownerId,
        workoutId: workout.id,
        text: fields.text,
        createdAt: null,
        syncError: false,
      });
      return enqueueUpsert(tx, "comment", id, sanitized);
    },

    async deleteRow(tx, entity, id) {
      let parentWorkoutId: Uuid | null | undefined;
      let parentEntryId: Uuid | null | undefined;

      switch (entity) {
        case "workout": {
          const workout = await tx.getWorkout(id);
          if (workout) assertOwned("workout", workout.ownerId, ownerId);
          const sets = await tx.listSetsByWorkout(id);
          for (const s of sets) {
            await tx.deleteSet(s.id);
          }
          const entries = await tx.listEntriesByWorkout(id);
          for (const e of entries) {
            await tx.deleteEntry(e.id);
          }
          await deleteWorkoutSocialRows(tx, id);
          await tx.deleteWorkout(id);
          await dropHeldOps(
            tx,
            sets.map((s) => s.id),
          );
          break;
        }
        case "exerciseEntry": {
          const entry = await tx.getEntry(id);
          if (entry) assertOwned("exerciseEntry", entry.ownerId, ownerId);
          parentWorkoutId = entry?.workoutId ?? null;
          const sets = await tx.listSetsByEntry(id);
          for (const s of sets) {
            await tx.deleteSet(s.id);
          }
          await tx.deleteEntry(id);
          await dropHeldOps(
            tx,
            sets.map((s) => s.id),
          );
          break;
        }
        case "set": {
          const set = await tx.getSet(id);
          if (set) assertOwned("set", set.ownerId, ownerId);
          parentWorkoutId = set?.workoutId ?? null;
          parentEntryId = set?.entryId ?? null;
          await tx.deleteSet(id);
          await dropHeldOps(tx, [id]);
          break;
        }
        case "routine": {
          const routine = await tx.getRoutine(id);
          if (routine) assertOwned("routine", routine.ownerId, ownerId);
          await tx.deleteRoutine(id);
          await dropHeldOps(tx, [id]);
          break;
        }
        case "routineFolder": {
          const folder = await tx.getRoutineFolder(id);
          if (folder) assertOwned("routineFolder", folder.ownerId, ownerId);
          // Spec (data-model.md): patch each routine's folderId to null before deleting the folder.
          const routines = await tx.listRoutinesByFolder(id);
          for (const routine of routines) {
            assertOwned("routine", routine.ownerId, ownerId);
            await tx.upsertRoutine({ ...routine, folderId: null });
            await enqueueUpsert(tx, "routine", routine.id, { folderId: null });
          }
          await tx.deleteRoutineFolder(id);
          break;
        }
        case "bodyWeight": {
          const bw = await tx.getBodyWeight(id);
          if (bw) assertOwned("bodyWeight", bw.ownerId, ownerId);
          await tx.deleteBodyWeight(id);
          break;
        }
        case "comment": {
          const comment = await tx.getComment(id);
          // The workout's owner may delete anyone's comment on it.
          if (comment && comment.targetOwnerId !== ownerId) {
            assertOwned("comment", comment.ownerId, ownerId);
          }
          await tx.deleteComment(id);
          break;
        }
      }

      return tx.appendOutbox({
        opId: generateId(),
        entity,
        rowId: id,
        kind: "delete",
        fields: null,
        createdAt: now(),
        ...(parentWorkoutId !== undefined ? { parentWorkoutId } : {}),
        ...(parentEntryId !== undefined ? { parentEntryId } : {}),
      });
    },
  };
}
