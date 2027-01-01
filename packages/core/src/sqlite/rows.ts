import { normalizeSides } from "../protocol/sides.ts";
import {
  normalizeRightSides,
  normalizeSetSide,
} from "../protocol/split-sets.ts";
import type { DoneAs, SyncEntity, Uuid } from "../protocol/types.ts";
import { normalizeWeekdays } from "../protocol/weekdays.ts";
import type {
  OutboxEntry,
  StoredBodyWeight,
  StoredComment,
  StoredCustomExercise,
  StoredExerciseEntry,
  StoredExerciseNote,
  StoredExerciseSetting,
  StoredInboxMark,
  StoredProfile,
  StoredReaction,
  StoredRoutine,
  StoredRoutineFolder,
  StoredWorkout,
  StoredWorkoutSet,
  SyncErrorEntry,
} from "../sync/store.ts";
import type { SplitFields } from "../workout/split-sets.ts";
import type { SqlRow, SqlValue } from "./driver.ts";

/**
 * Column lists, encoders and decoders for every table the store writes.
 * Kept apart from the store so tests can read a database file directly and
 * get back the same `Stored*` shapes.
 */

function text(row: SqlRow, column: string): string {
  return String(row[column]);
}

function textOrNull(row: SqlRow, column: string): string | null {
  const value = row[column];
  return value === null || value === undefined ? null : String(value);
}

function num(row: SqlRow, column: string): number {
  return Number(row[column]);
}

export function numOrNull(row: SqlRow, column: string): number | null {
  const value = row[column];
  return value === null || value === undefined ? null : Number(value);
}

function bool(row: SqlRow, column: string): boolean {
  return Number(row[column]) === 1;
}

function json<T>(row: SqlRow, column: string): T {
  return JSON.parse(String(row[column])) as T;
}

function flag(value: boolean): number {
  return value ? 1 : 0;
}

/** `Date.parse` as an integer, or null when the timestamp is null or unparsable. */
export function timestampMs(value: string | null): number | null {
  if (value === null) return null;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? null : ms;
}

export interface TableCodec<T> {
  table: string;
  columns: readonly string[];
  encode(row: T): SqlValue[];
  decode(row: SqlRow): T;
  ownerOf(row: T): Uuid;
}

export const profileCodec: TableCodec<StoredProfile> = {
  table: "profiles",
  columns: [
    "id",
    "display_name",
    "weight_unit",
    "private_by_default",
    "updated_at",
    "sync_error",
  ],
  encode: (r) => [
    r.id,
    r.displayName,
    r.weightUnit,
    flag(r.privateByDefault),
    r.updatedAt,
    flag(r.syncError),
  ],
  decode: (r) => ({
    id: text(r, "id"),
    displayName: text(r, "display_name"),
    weightUnit: text(r, "weight_unit"),
    privateByDefault: bool(r, "private_by_default"),
    updatedAt: textOrNull(r, "updated_at"),
    syncError: bool(r, "sync_error"),
  }),
  ownerOf: (r) => r.id,
};

export const workoutCodec: TableCodec<StoredWorkout> = {
  table: "workouts",
  columns: [
    "id",
    "owner_id",
    "updated_at",
    "updated_at_ms",
    "title",
    "notes",
    "started_at",
    "started_at_ms",
    "finished_at",
    "routine_id",
    "source",
    "private",
    "sync_error",
  ],
  encode: (r) => [
    r.id,
    r.ownerId,
    r.updatedAt,
    timestampMs(r.updatedAt),
    r.title,
    r.notes,
    r.startedAt,
    timestampMs(r.startedAt),
    r.finishedAt,
    r.routineId,
    r.source,
    flag(r.private),
    flag(r.syncError),
  ],
  decode: (r) => ({
    id: text(r, "id"),
    ownerId: text(r, "owner_id"),
    updatedAt: textOrNull(r, "updated_at"),
    title: text(r, "title"),
    notes: textOrNull(r, "notes"),
    startedAt: text(r, "started_at"),
    finishedAt: textOrNull(r, "finished_at"),
    routineId: textOrNull(r, "routine_id"),
    source: text(r, "source"),
    private: bool(r, "private"),
    syncError: bool(r, "sync_error"),
  }),
  ownerOf: (r) => r.ownerId,
};

export const entryCodec: TableCodec<StoredExerciseEntry> = {
  table: "exercise_entries",
  columns: [
    "id",
    "owner_id",
    "workout_id",
    "exercise_id",
    "position",
    "superset_group",
    "rest_seconds",
    "notes",
    "sides",
    "sync_error",
  ],
  encode: (r) => [
    r.id,
    r.ownerId,
    r.workoutId,
    r.exerciseId,
    r.position,
    r.supersetGroup,
    r.restSeconds,
    r.notes,
    r.sides,
    flag(r.syncError),
  ],
  decode: (r) => ({
    id: text(r, "id"),
    ownerId: text(r, "owner_id"),
    workoutId: text(r, "workout_id"),
    exerciseId: text(r, "exercise_id"),
    position: num(r, "position"),
    supersetGroup: numOrNull(r, "superset_group"),
    restSeconds: numOrNull(r, "rest_seconds"),
    notes: textOrNull(r, "notes"),
    sides: normalizeSides(numOrNull(r, "sides")),
    syncError: bool(r, "sync_error"),
  }),
  ownerOf: (r) => r.ownerId,
};

/** The columns of `sets s` that {@link splitFieldsOf} reads. */
export const SPLIT_COLUMNS_SQL =
  "s.weight_g, s.reps, s.completed_at, s.side, s.other_weight_g, s.other_reps, s.other_completed_at";

/** Both sides of a set, from a row with {@link SPLIT_COLUMNS_SQL}. */
export function splitFieldsOf(r: SqlRow): SplitFields {
  return {
    weightG: numOrNull(r, "weight_g"),
    reps: numOrNull(r, "reps"),
    completedAt: textOrNull(r, "completed_at"),
    side: normalizeSetSide(textOrNull(r, "side")),
    otherWeightG: numOrNull(r, "other_weight_g"),
    otherReps: numOrNull(r, "other_reps"),
    otherCompletedAt: textOrNull(r, "other_completed_at"),
  };
}

export const setCodec: TableCodec<StoredWorkoutSet> = {
  table: "sets",
  columns: [
    "id",
    "owner_id",
    "workout_id",
    "entry_id",
    "position",
    "type",
    "weight_g",
    "reps",
    "duration_s",
    "distance_m",
    "rpe",
    "completed_at",
    "completed_at_ms",
    "pr_kinds_json",
    "side",
    "other_weight_g",
    "other_reps",
    "other_completed_at",
    "sync_error",
  ],
  encode: (r) => [
    r.id,
    r.ownerId,
    r.workoutId,
    r.entryId,
    r.position,
    r.type,
    r.weightG,
    r.reps,
    r.durationS,
    r.distanceM,
    r.rpe,
    r.completedAt,
    timestampMs(r.completedAt),
    JSON.stringify(r.prKinds),
    r.side,
    r.otherWeightG,
    r.otherReps,
    r.otherCompletedAt,
    flag(r.syncError),
  ],
  decode: (r) => ({
    id: text(r, "id"),
    ownerId: text(r, "owner_id"),
    workoutId: text(r, "workout_id"),
    entryId: text(r, "entry_id"),
    position: num(r, "position"),
    type: text(r, "type"),
    durationS: numOrNull(r, "duration_s"),
    distanceM: numOrNull(r, "distance_m"),
    rpe: numOrNull(r, "rpe"),
    prKinds: json(r, "pr_kinds_json"),
    ...splitFieldsOf(r),
    syncError: bool(r, "sync_error"),
  }),
  ownerOf: (r) => r.ownerId,
};

export const customExerciseCodec: TableCodec<StoredCustomExercise> = {
  table: "custom_exercises",
  columns: [
    "id",
    "owner_id",
    "updated_at",
    "name",
    "kind",
    "equipment",
    "primary_muscles_json",
    "secondary_muscles_json",
    "archived",
    "sides",
    "sync_error",
  ],
  encode: (r) => [
    r.id,
    r.ownerId,
    r.updatedAt,
    r.name,
    r.kind,
    r.equipment,
    JSON.stringify(r.primaryMuscles),
    JSON.stringify(r.secondaryMuscles),
    flag(r.archived),
    r.sides,
    flag(r.syncError),
  ],
  decode: (r) => ({
    id: text(r, "id"),
    ownerId: text(r, "owner_id"),
    updatedAt: textOrNull(r, "updated_at"),
    name: text(r, "name"),
    kind: text(r, "kind"),
    equipment: textOrNull(r, "equipment"),
    primaryMuscles: json(r, "primary_muscles_json"),
    secondaryMuscles: json(r, "secondary_muscles_json"),
    archived: bool(r, "archived"),
    sides: normalizeSides(numOrNull(r, "sides")) ?? 1,
    syncError: bool(r, "sync_error"),
  }),
  ownerOf: (r) => r.ownerId,
};

export const routineFolderCodec: TableCodec<StoredRoutineFolder> = {
  table: "routine_folders",
  columns: ["id", "owner_id", "updated_at", "name", "position", "sync_error"],
  encode: (r) => [
    r.id,
    r.ownerId,
    r.updatedAt,
    r.name,
    r.position,
    flag(r.syncError),
  ],
  decode: (r) => ({
    id: text(r, "id"),
    ownerId: text(r, "owner_id"),
    updatedAt: textOrNull(r, "updated_at"),
    name: text(r, "name"),
    position: num(r, "position"),
    syncError: bool(r, "sync_error"),
  }),
  ownerOf: (r) => r.ownerId,
};

export const routineCodec: TableCodec<StoredRoutine> = {
  table: "routines",
  columns: [
    "id",
    "owner_id",
    "updated_at",
    "name",
    "folder_id",
    "position",
    "notes",
    "exercises_json",
    "weekdays_json",
    "right_sides_json",
    "sync_error",
  ],
  encode: (r) => [
    r.id,
    r.ownerId,
    r.updatedAt,
    r.name,
    r.folderId,
    r.position,
    r.notes,
    JSON.stringify(r.exercises),
    JSON.stringify(r.weekdays),
    JSON.stringify(r.rightSides),
    flag(r.syncError),
  ],
  decode: (r) => ({
    id: text(r, "id"),
    ownerId: text(r, "owner_id"),
    updatedAt: textOrNull(r, "updated_at"),
    name: text(r, "name"),
    folderId: textOrNull(r, "folder_id"),
    position: num(r, "position"),
    notes: textOrNull(r, "notes"),
    exercises: json(r, "exercises_json"),
    weekdays: normalizeWeekdays(json(r, "weekdays_json")) ?? [],
    rightSides: normalizeRightSides(json(r, "right_sides_json")) ?? [],
    syncError: bool(r, "sync_error"),
  }),
  ownerOf: (r) => r.ownerId,
};

export const bodyWeightCodec: TableCodec<StoredBodyWeight> = {
  table: "body_weights",
  columns: [
    "id",
    "owner_id",
    "updated_at",
    "measured_at",
    "weight_g",
    "sync_error",
  ],
  encode: (r) => [
    r.id,
    r.ownerId,
    r.updatedAt,
    r.measuredAt,
    r.weightG,
    flag(r.syncError),
  ],
  decode: (r) => ({
    id: text(r, "id"),
    ownerId: text(r, "owner_id"),
    updatedAt: textOrNull(r, "updated_at"),
    measuredAt: text(r, "measured_at"),
    weightG: num(r, "weight_g"),
    syncError: bool(r, "sync_error"),
  }),
  ownerOf: (r) => r.ownerId,
};

export const exerciseNoteCodec: TableCodec<StoredExerciseNote> = {
  table: "exercise_notes",
  columns: [
    "id",
    "owner_id",
    "updated_at",
    "exercise_id",
    "text",
    "sync_error",
  ],
  encode: (r) => [
    r.id,
    r.ownerId,
    r.updatedAt,
    r.exerciseId,
    r.text,
    flag(r.syncError),
  ],
  decode: (r) => ({
    id: text(r, "id"),
    ownerId: text(r, "owner_id"),
    updatedAt: textOrNull(r, "updated_at"),
    exerciseId: text(r, "exercise_id"),
    text: textOrNull(r, "text"),
    syncError: bool(r, "sync_error"),
  }),
  ownerOf: (r) => r.ownerId,
};

export const exerciseSettingCodec: TableCodec<StoredExerciseSetting> = {
  table: "exercise_settings",
  columns: [
    "id",
    "owner_id",
    "updated_at",
    "exercise_id",
    "done_as",
    "sync_error",
  ],
  encode: (r) => [
    r.id,
    r.ownerId,
    r.updatedAt,
    r.exerciseId,
    r.doneAs,
    flag(r.syncError),
  ],
  decode: (r) => ({
    id: text(r, "id"),
    ownerId: text(r, "owner_id"),
    updatedAt: textOrNull(r, "updated_at"),
    exerciseId: text(r, "exercise_id"),
    doneAs: text(r, "done_as") as DoneAs,
    syncError: bool(r, "sync_error"),
  }),
  ownerOf: (r) => r.ownerId,
};

export const inboxMarkCodec: TableCodec<StoredInboxMark> = {
  table: "inbox_marks",
  columns: [
    "id",
    "owner_id",
    "updated_at",
    "key",
    "seen_ms",
    "cleared_ms",
    "sync_error",
  ],
  encode: (r) => [
    r.id,
    r.ownerId,
    r.updatedAt,
    r.key,
    r.seenMs,
    r.clearedMs,
    flag(r.syncError),
  ],
  decode: (r) => ({
    id: text(r, "id"),
    ownerId: text(r, "owner_id"),
    updatedAt: textOrNull(r, "updated_at"),
    key: text(r, "key"),
    seenMs: numOrNull(r, "seen_ms"),
    clearedMs: numOrNull(r, "cleared_ms"),
    syncError: bool(r, "sync_error"),
  }),
  ownerOf: (r) => r.ownerId,
};

export const reactionCodec: TableCodec<StoredReaction> = {
  table: "reactions",
  columns: [
    "id",
    "owner_id",
    "target_owner_id",
    "updated_at",
    "updated_at_ms",
    "workout_id",
    "set_id",
    "emoji",
    "removed",
    "sync_error",
  ],
  encode: (r) => [
    r.id,
    r.ownerId,
    r.targetOwnerId,
    r.updatedAt,
    timestampMs(r.updatedAt),
    r.workoutId,
    r.setId,
    r.emoji,
    flag(r.removed),
    flag(r.syncError),
  ],
  decode: (r) => ({
    id: text(r, "id"),
    ownerId: text(r, "owner_id"),
    targetOwnerId: textOrNull(r, "target_owner_id"),
    updatedAt: textOrNull(r, "updated_at"),
    workoutId: text(r, "workout_id"),
    setId: textOrNull(r, "set_id"),
    emoji: text(r, "emoji"),
    removed: bool(r, "removed"),
    syncError: bool(r, "sync_error"),
  }),
  ownerOf: (r) => r.targetOwnerId ?? r.ownerId,
};

export const commentCodec: TableCodec<StoredComment> = {
  table: "comments",
  columns: [
    "id",
    "owner_id",
    "target_owner_id",
    "workout_id",
    "text",
    "created_at",
    "created_at_ms",
    "sync_error",
  ],
  encode: (r) => [
    r.id,
    r.ownerId,
    r.targetOwnerId,
    r.workoutId,
    r.text,
    r.createdAt,
    timestampMs(r.createdAt),
    flag(r.syncError),
  ],
  decode: (r) => ({
    id: text(r, "id"),
    ownerId: text(r, "owner_id"),
    targetOwnerId: textOrNull(r, "target_owner_id"),
    workoutId: text(r, "workout_id"),
    text: text(r, "text"),
    createdAt: textOrNull(r, "created_at"),
    syncError: bool(r, "sync_error"),
  }),
  ownerOf: (r) => r.targetOwnerId ?? r.ownerId,
};

/** Tables that belong with the owner of the workout in `target_owner_id`. */
export const SOCIAL_TABLES = [reactionCodec.table, commentCodec.table] as const;

/** Tables keyed by `owner_id`. Profiles are keyed by `id` and handled apart. */
export const OWNED_TABLES = [
  workoutCodec.table,
  entryCodec.table,
  setCodec.table,
  customExerciseCodec.table,
  routineFolderCodec.table,
  routineCodec.table,
  bodyWeightCodec.table,
  exerciseNoteCodec.table,
  exerciseSettingCodec.table,
  inboxMarkCodec.table,
] as const;

export const ENTITY_TABLES: Readonly<Record<SyncEntity, string>> = {
  profile: profileCodec.table,
  workout: workoutCodec.table,
  exerciseEntry: entryCodec.table,
  set: setCodec.table,
  customExercise: customExerciseCodec.table,
  routineFolder: routineFolderCodec.table,
  routine: routineCodec.table,
  bodyWeight: bodyWeightCodec.table,
  reaction: reactionCodec.table,
  comment: commentCodec.table,
  exerciseNote: exerciseNoteCodec.table,
  exerciseSetting: exerciseSettingCodec.table,
  inboxMark: inboxMarkCodec.table,
};

interface OutboxAncestry {
  parentWorkoutId?: Uuid | null;
  parentEntryId?: Uuid | null;
}

export function encodeOutboxAncestry(op: OutboxAncestry): string | null {
  const ancestry: OutboxAncestry = {};
  if (op.parentWorkoutId !== undefined) {
    ancestry.parentWorkoutId = op.parentWorkoutId;
  }
  if (op.parentEntryId !== undefined) {
    ancestry.parentEntryId = op.parentEntryId;
  }
  return Object.keys(ancestry).length === 0 ? null : JSON.stringify(ancestry);
}

export function decodeOutboxRow(r: SqlRow): OutboxEntry {
  const fieldsJson = textOrNull(r, "fields_json");
  const ancestryJson = textOrNull(r, "ancestry_json");
  const ancestry: OutboxAncestry =
    ancestryJson === null ? {} : (JSON.parse(ancestryJson) as OutboxAncestry);
  const minProtocol = num(r, "min_protocol");
  return {
    seq: num(r, "seq"),
    opId: text(r, "op_id"),
    entity: text(r, "entity") as SyncEntity,
    rowId: text(r, "row_id"),
    kind: text(r, "kind") as OutboxEntry["kind"],
    fields:
      fieldsJson === null
        ? null
        : (JSON.parse(fieldsJson) as Record<string, unknown>),
    createdAt: num(r, "created_at"),
    ...ancestry,
    ...(minProtocol > 1 ? { minProtocol } : {}),
  };
}

export function decodeSyncErrorRow(r: SqlRow): SyncErrorEntry {
  return {
    id: text(r, "id"),
    opId: text(r, "op_id"),
    entity: text(r, "entity") as SyncEntity,
    rowId: text(r, "row_id"),
    code: text(r, "code"),
    message: text(r, "message"),
    createdAt: num(r, "created_at"),
  };
}

export function selectSql(codec: TableCodec<unknown>): string {
  return `SELECT ${codec.columns.join(", ")} FROM ${codec.table}`;
}

export function upsertSql(codec: TableCodec<unknown>): string {
  const [key, ...rest] = codec.columns;
  const placeholders = codec.columns.map(() => "?").join(", ");
  const updates = rest.map((c) => `${c} = excluded.${c}`).join(", ");
  return `INSERT INTO ${codec.table} (${codec.columns.join(", ")}) VALUES (${placeholders}) ON CONFLICT(${key}) DO UPDATE SET ${updates}`;
}

/**
 * `upsertSql` for many rows in one statement. Its one parameter is a JSON
 * array with an `encode()` result per row, so no column may hold a BLOB.
 */
export function bulkUpsertSql(codec: TableCodec<unknown>): string {
  const [key, ...rest] = codec.columns;
  const values = codec.columns.map((_, i) => `value ->> ${i}`).join(", ");
  const updates = rest.map((c) => `${c} = excluded.${c}`).join(", ");
  // SQLite needs the WHERE to tell ON CONFLICT from a join's ON.
  return `INSERT INTO ${codec.table} (${codec.columns.join(", ")}) SELECT ${values} FROM json_each(?) WHERE true ON CONFLICT(${key}) DO UPDATE SET ${updates}`;
}

/** The outbox columns `encodeOutboxOp` fills, in its order: all but `seq`. */
export const OUTBOX_COLUMNS = [
  "op_id",
  "entity",
  "row_id",
  "kind",
  "fields_json",
  "created_at",
  "ancestry_json",
  "min_protocol",
] as const;

export function encodeOutboxOp(op: Omit<OutboxEntry, "seq">): SqlValue[] {
  return [
    op.opId,
    op.entity,
    op.rowId,
    op.kind,
    op.fields ? JSON.stringify(op.fields) : null,
    op.createdAt,
    encodeOutboxAncestry(op),
    op.minProtocol ?? 1,
  ];
}

/** What `appendOutbox` returns: the op as SQLite stored it. */
export function queuedOp(
  op: Omit<OutboxEntry, "seq">,
  values: readonly SqlValue[],
  seq: number,
): OutboxEntry {
  const fieldsJson = values[OUTBOX_COLUMNS.indexOf("fields_json")];
  return {
    seq,
    opId: op.opId,
    entity: op.entity,
    rowId: op.rowId,
    kind: op.kind,
    fields:
      typeof fieldsJson === "string"
        ? (JSON.parse(fieldsJson) as Record<string, unknown>)
        : null,
    createdAt: op.createdAt,
    ...(op.parentWorkoutId !== undefined
      ? { parentWorkoutId: op.parentWorkoutId }
      : {}),
    ...(op.parentEntryId !== undefined
      ? { parentEntryId: op.parentEntryId }
      : {}),
    ...(op.minProtocol !== undefined ? { minProtocol: op.minProtocol } : {}),
  };
}
