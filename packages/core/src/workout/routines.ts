import {
  MAX_NOTES_LENGTH,
  MAX_OP_FIELDS_BYTES,
  MAX_ROUTINE_EXERCISES,
  MAX_ROUTINE_SETS_PER_EXERCISE,
  MAX_TITLE_LENGTH,
} from "../protocol/constants.ts";
import { normalizeRightSides } from "../protocol/split-sets.ts";
import type {
  RoutineCreateFields,
  RoutineExerciseTemplate,
  RoutinePatch,
  RoutineRightSide,
  RoutineSetTemplate,
  SetType,
  Timestamp,
  Uuid,
  Weekday,
} from "../protocol/types.ts";
import { utf8ByteLength } from "../protocol/utf8.ts";
import { normalizeWeekdays } from "../protocol/weekdays.ts";
import type { SqlDatabase } from "../sqlite/driver.ts";
import { readLastEntrySides, readLastSetWasSplit } from "../sqlite/volume.ts";
import {
  type LocalWriter,
  newWorkoutPrivacy,
  type StoredRoutineFolder,
  type SyncStoreTx,
} from "../sync/store.ts";
import { ActiveWorkoutExistsError } from "./copy-workout.ts";
import { compareByPosition } from "./order.ts";
import { createRightSideReader, plannedSplit } from "./planned-sides.ts";
import { canHaveSides } from "./set-actions.ts";

const VALID_SET_TYPES: ReadonlySet<string> = new Set<SetType>([
  "normal",
  "warmup",
  "drop",
  "failure",
]);

const COPY_NAME_SUFFIX = " (Copy)";
const CANONICAL_UUID_RE =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const INT32_MIN = -2_147_483_648;
const INT32_MAX = 2_147_483_647;

function normalizeSetType(type: string): SetType {
  return VALID_SET_TYPES.has(type) ? (type as SetType) : "normal";
}

/**
 * Thrown when a referenced routine does not exist or is not owned by `ownerId`.
 */
export class RoutineNotFoundError extends Error {
  readonly code = "ROUTINE_NOT_FOUND" as const;
  readonly routineId: Uuid;

  constructor(routineId: Uuid) {
    super(`Routine ${routineId} not found`);
    this.name = "RoutineNotFoundError";
    this.routineId = routineId;
  }
}

/**
 * Thrown when a referenced routine folder does not exist or is not owned by
 * `ownerId`.
 */
export class RoutineFolderNotFoundError extends Error {
  readonly code = "ROUTINE_FOLDER_NOT_FOUND" as const;
  readonly folderId: Uuid;

  constructor(folderId: Uuid) {
    super(`Routine folder ${folderId} not found`);
    this.name = "RoutineFolderNotFoundError";
    this.folderId = folderId;
  }
}

export type RoutineValidationReason =
  | "empty_name"
  | "name_too_long"
  | "notes_too_long"
  | "invalid_text"
  | "too_many_exercises"
  | "too_many_sets"
  | "payload_too_large"
  | "invalid_exercise"
  | "invalid_set"
  | "invalid_position"
  | "invalid_weekdays"
  | "invalid_right_sides"
  | "duplicate_routine_id";

/**
 * Thrown when routine or routine-folder input violates domain or protocol
 * constraints (empty name, max lengths, exercise/set caps, field bounds, or
 * `MAX_OP_FIELDS_BYTES`).
 */
export class RoutineValidationError extends Error {
  readonly code = "ROUTINE_VALIDATION_ERROR" as const;
  readonly reason: RoutineValidationReason;

  constructor(reason: RoutineValidationReason, message: string) {
    super(message);
    this.name = "RoutineValidationError";
    this.reason = reason;
  }
}

export interface CreateRoutineOptions {
  /** Owner creating the routine (must match `writer`'s owner). */
  ownerId: Uuid;
  routineId: Uuid;
  name: string;
  folderId?: Uuid | null | undefined;
  notes?: string | null | undefined;
  exercises: readonly RoutineExerciseTemplate[];
  weekdays?: readonly Weekday[] | undefined;
  /** The right side of the planned sets that have one. */
  rightSides?: readonly RoutineRightSide[] | undefined;
}

export interface CreateRoutineResult {
  routineId: Uuid;
  name: string;
  folderId: Uuid | null;
  position: number;
  exerciseCount: number;
  setCount: number;
}

export interface UpdateRoutineOptions {
  /** Owner updating the routine (must match `writer`'s owner). */
  ownerId: Uuid;
  routineId: Uuid;
  name?: string | undefined;
  folderId?: Uuid | null | undefined;
  position?: number | undefined;
  notes?: string | null | undefined;
  exercises?: readonly RoutineExerciseTemplate[] | undefined;
  weekdays?: readonly Weekday[] | undefined;
  /** The right side of the planned sets that have one. */
  rightSides?: readonly RoutineRightSide[] | undefined;
}

export interface UpdateRoutineResult {
  routineId: Uuid;
  name: string;
  folderId: Uuid | null;
  position: number;
  exerciseCount: number;
  setCount: number;
}

export interface DeleteRoutineOptions {
  /** Owner deleting the routine (must match `writer`'s owner). */
  ownerId: Uuid;
  routineId: Uuid;
}

export interface DeleteRoutineResult {
  routineId: Uuid;
}

export interface DuplicateRoutineOptions {
  /** Owner duplicating the routine (must match `writer`'s owner). */
  ownerId: Uuid;
  sourceRoutineId: Uuid;
  routineId: Uuid;
  name?: string | undefined;
}

export interface DuplicateRoutineResult {
  routineId: Uuid;
  sourceRoutineId: Uuid;
  name: string;
  folderId: Uuid | null;
  position: number;
  exerciseCount: number;
  setCount: number;
}

export interface ReorderRoutinesOptions {
  /** Owner reordering routines (must match `writer`'s owner). */
  ownerId: Uuid;
  orderedRoutineIds: readonly Uuid[];
}

export interface ReorderRoutinesResult {
  updatedRoutineIds: Uuid[];
}

export interface CreateRoutineFolderOptions {
  /** Owner creating the folder (must match `writer`'s owner). */
  ownerId: Uuid;
  folderId: Uuid;
  name: string;
}

export interface CreateRoutineFolderResult {
  folderId: Uuid;
  name: string;
  position: number;
}

export interface RenameRoutineFolderOptions {
  /** Owner renaming the folder (must match `writer`'s owner). */
  ownerId: Uuid;
  folderId: Uuid;
  name: string;
}

export interface RenameRoutineFolderResult {
  folderId: Uuid;
  name: string;
  position: number;
}

export interface DeleteRoutineFolderOptions {
  /** Owner deleting the folder (must match `writer`'s owner). */
  ownerId: Uuid;
  folderId: Uuid;
}

export interface DeleteRoutineFolderResult {
  folderId: Uuid;
  /** IDs of routines unassigned (`folderId: null`) before deleting the folder. */
  unassignedRoutineIds: Uuid[];
}

export interface StartWorkoutFromRoutineOptions {
  /** Owner starting the workout (must match `writer`'s owner). */
  ownerId: Uuid;
  routineId: Uuid;
  workoutId: Uuid;
  startedAt: Timestamp;
  /** RN-safe ID generator for created exercise entries and planned sets. */
  nextId: () => Uuid;
  /** Hide the workout from friends from the start. Defaults to the owner's setting. */
  private?: boolean | undefined;
}

export interface StartWorkoutFromRoutineResult {
  workoutId: Uuid;
  routineId: Uuid;
  entryCount: number;
  setCount: number;
}

function validateTrimmedName(name: string, entityLabel: string): string {
  const trimmed = name.trim();
  if (trimmed.length === 0) {
    throw new RoutineValidationError(
      "empty_name",
      `${entityLabel} name must not be empty`,
    );
  }
  if (trimmed.includes("\0") || !trimmed.isWellFormed()) {
    throw new RoutineValidationError(
      "invalid_text",
      `${entityLabel} name must not contain NUL bytes or unpaired surrogates`,
    );
  }
  if (trimmed.length > MAX_TITLE_LENGTH) {
    throw new RoutineValidationError(
      "name_too_long",
      `${entityLabel} name must be at most ${MAX_TITLE_LENGTH} characters (got ${trimmed.length})`,
    );
  }
  return trimmed;
}

function validateNotes(notes: string | null): string | null {
  if (notes !== null) {
    if (notes.includes("\0") || !notes.isWellFormed()) {
      throw new RoutineValidationError(
        "invalid_text",
        "notes must not contain NUL bytes or unpaired surrogates",
      );
    }
    if (notes.length > MAX_NOTES_LENGTH) {
      throw new RoutineValidationError(
        "notes_too_long",
        `notes must be at most ${MAX_NOTES_LENGTH} characters (got ${notes.length})`,
      );
    }
  }
  return notes;
}

function validatePosition(position: number): number {
  if (!Number.isInteger(position) || position < 0 || position > INT32_MAX) {
    throw new RoutineValidationError(
      "invalid_position",
      `position must be an integer between 0 and ${INT32_MAX} (got ${position})`,
    );
  }
  return position;
}

function validateOptionalIntRange(
  reason: "invalid_exercise" | "invalid_set",
  label: string,
  value: number | null,
  min: number,
  max: number,
): void {
  if (value === null) return;
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new RoutineValidationError(
      reason,
      `${label} must be an integer between ${min} and ${max} (got ${value})`,
    );
  }
}

function sanitizeRoutineExercises(
  exercises: readonly RoutineExerciseTemplate[],
  options: { normalizeUnknownSetType?: boolean } = {},
): RoutineExerciseTemplate[] {
  if (exercises.length > MAX_ROUTINE_EXERCISES) {
    throw new RoutineValidationError(
      "too_many_exercises",
      `Routine must have at most ${MAX_ROUTINE_EXERCISES} exercises (got ${exercises.length})`,
    );
  }

  return exercises.map((exercise, exIndex) => {
    if (
      typeof exercise.exerciseId !== "string" ||
      !CANONICAL_UUID_RE.test(exercise.exerciseId)
    ) {
      throw new RoutineValidationError(
        "invalid_exercise",
        `Exercise at index ${exIndex} must have a valid UUID exerciseId`,
      );
    }
    validateOptionalIntRange(
      "invalid_exercise",
      "supersetGroup",
      exercise.supersetGroup,
      INT32_MIN,
      INT32_MAX,
    );
    validateOptionalIntRange(
      "invalid_exercise",
      "restSeconds",
      exercise.restSeconds,
      0,
      3_600,
    );
    validateNotes(exercise.notes);

    if (exercise.sets.length > MAX_ROUTINE_SETS_PER_EXERCISE) {
      throw new RoutineValidationError(
        "too_many_sets",
        `Exercise at index ${exIndex} must have at most ${MAX_ROUTINE_SETS_PER_EXERCISE} sets (got ${exercise.sets.length})`,
      );
    }

    const sets: RoutineSetTemplate[] = exercise.sets.map((set, setIndex) => {
      let type: SetType;
      if (VALID_SET_TYPES.has(set.type)) {
        type = set.type as SetType;
      } else if (options.normalizeUnknownSetType) {
        type = "normal";
      } else {
        throw new RoutineValidationError(
          "invalid_set",
          `Set at exercise ${exIndex}, set ${setIndex} has invalid type "${set.type}"`,
        );
      }
      validateOptionalIntRange(
        "invalid_set",
        "weightG",
        set.weightG,
        -500_000,
        1_000_000,
      );
      validateOptionalIntRange("invalid_set", "reps", set.reps, 0, 1_000);
      validateOptionalIntRange(
        "invalid_set",
        "durationS",
        set.durationS,
        0,
        86_400,
      );
      validateOptionalIntRange(
        "invalid_set",
        "distanceM",
        set.distanceM,
        0,
        1_000_000,
      );
      return {
        type,
        weightG: set.weightG,
        reps: set.reps,
        durationS: set.durationS,
        distanceM: set.distanceM,
      };
    });

    return {
      exerciseId: exercise.exerciseId,
      supersetGroup: exercise.supersetGroup,
      restSeconds: exercise.restSeconds,
      notes: exercise.notes,
      sets,
    };
  });
}

function validateWeekdays(value: readonly Weekday[]): Weekday[] {
  const days = normalizeWeekdays(value);
  if (days === null) {
    throw new RoutineValidationError(
      "invalid_weekdays",
      "Weekdays must be different integers from 1 (Monday) to 7 (Sunday)",
    );
  }
  return days;
}

function validateRightSides(
  value: readonly RoutineRightSide[],
): RoutineRightSide[] {
  const items = normalizeRightSides(value);
  if (items === null) {
    throw new RoutineValidationError(
      "invalid_right_sides",
      "A right side needs its set's number and whole numbers in range",
    );
  }
  assertOpBytes({ rightSides: items });
  return items;
}

/** Leaves out `weekdays` and `rightSides`, which the writer sends in ops of their own. */
function assertOpFieldsByteLimit(
  fields: RoutineCreateFields | RoutinePatch,
): void {
  const { weekdays: _, rightSides: __, ...op } = fields;
  assertOpBytes(op);
}

function assertOpBytes(op: RoutinePatch): void {
  const bytes = utf8ByteLength(JSON.stringify(op));
  if (bytes > MAX_OP_FIELDS_BYTES) {
    throw new RoutineValidationError(
      "payload_too_large",
      `Routine payload exceeds ${MAX_OP_FIELDS_BYTES} bytes (got ${bytes})`,
    );
  }
}

function countSets(exercises: readonly RoutineExerciseTemplate[]): number {
  let total = 0;
  for (const exercise of exercises) {
    total += exercise.sets.length;
  }
  return total;
}

function defaultDuplicateName(sourceName: string): string {
  const trimmed = sourceName.trim();
  const candidate = `${trimmed}${COPY_NAME_SUFFIX}`;
  if (candidate.length <= MAX_TITLE_LENGTH) {
    return candidate;
  }
  const maxBase = MAX_TITLE_LENGTH - COPY_NAME_SUFFIX.length;
  let base = trimmed.slice(0, maxBase);
  const lastCode = base.charCodeAt(base.length - 1);
  if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
    base = base.slice(0, -1);
  }
  return `${base.trimEnd()}${COPY_NAME_SUFFIX}`;
}

async function loadOwnedFolderIds(
  db: SqlDatabase,
  ownerId: Uuid,
): Promise<Set<Uuid>> {
  const rows = await db.all<{ id: string }>(
    "SELECT id FROM routine_folders INDEXED BY routine_folders_owner WHERE owner_id = ?",
    [ownerId],
  );
  return new Set(rows.map((row) => String(row.id)));
}

function resolveEffectiveFolderId(
  folderId: Uuid | null,
  ownedFolderIds: ReadonlySet<Uuid>,
): Uuid | null {
  return folderId !== null && ownedFolderIds.has(folderId) ? folderId : null;
}

async function assertOwnedFolder(
  tx: SyncStoreTx,
  ownerId: Uuid,
  folderId: Uuid,
): Promise<StoredRoutineFolder> {
  const folder = await tx.getRoutineFolder(folderId);
  if (!folder || folder.ownerId !== ownerId) {
    throw new RoutineFolderNotFoundError(folderId);
  }
  return folder;
}

/** The position after the last routine in a folder, or in the unfiled list. */
export async function computeNextRoutinePosition(
  db: SqlDatabase,
  ownerId: Uuid,
  folderId: Uuid | null,
): Promise<number> {
  if (folderId !== null) {
    const row = await db.get<{ max_position: number | null }>(
      "SELECT MAX(position) AS max_position FROM routines INDEXED BY routines_owner WHERE owner_id = ? AND folder_id = ?",
      [ownerId, folderId],
    );
    const nextPosition =
      row?.max_position === null || row?.max_position === undefined
        ? 0
        : Number(row.max_position) + 1;
    return validatePosition(nextPosition);
  }

  // Unfiled routines include both `folder_id IS NULL` and routines pointing at
  // a missing/deleted folder (matching `readRoutines` and `docs/sync/data-model.md`).
  const [ownedFolderIds, rows] = await Promise.all([
    loadOwnedFolderIds(db, ownerId),
    db.all<{ folder_id: string | null; position: number }>(
      "SELECT folder_id, position FROM routines INDEXED BY routines_owner WHERE owner_id = ?",
      [ownerId],
    ),
  ]);
  let maxPosition: number | null = null;
  for (const row of rows) {
    const rawFolderId =
      row.folder_id === null || row.folder_id === undefined
        ? null
        : String(row.folder_id);
    if (resolveEffectiveFolderId(rawFolderId, ownedFolderIds) !== null) {
      continue;
    }
    const pos = Number(row.position);
    if (maxPosition === null || pos > maxPosition) {
      maxPosition = pos;
    }
  }
  return validatePosition(maxPosition === null ? 0 : maxPosition + 1);
}

async function computeNextFolderPosition(
  db: SqlDatabase,
  ownerId: Uuid,
): Promise<number> {
  const row = await db.get<{ max_position: number | null }>(
    "SELECT MAX(position) AS max_position FROM routine_folders INDEXED BY routine_folders_owner WHERE owner_id = ?",
    [ownerId],
  );
  const nextPosition =
    row?.max_position === null || row?.max_position === undefined
      ? 0
      : Number(row.max_position) + 1;
  return validatePosition(nextPosition);
}

/**
 * Creates a new routine for `ownerId` at the next available position in its
 * folder (or unfiled list), validating name, folder ownership, exercise/set
 * caps, and the 16 KiB `MAX_OP_FIELDS_BYTES` cap.
 *
 * Must run inside a `SyncStore.transaction` so any error rolls back atomically.
 */
export async function createRoutine(
  tx: SyncStoreTx,
  writer: LocalWriter,
  db: SqlDatabase,
  options: CreateRoutineOptions,
): Promise<CreateRoutineResult> {
  const { ownerId, routineId } = options;
  const name = validateTrimmedName(options.name, "Routine");
  const folderId = options.folderId ?? null;
  const notes = validateNotes(options.notes ?? null);
  const exercises = sanitizeRoutineExercises(options.exercises);
  const weekdays = validateWeekdays(options.weekdays ?? []);
  const rightSides = validateRightSides(options.rightSides ?? []);

  if (folderId !== null) {
    await assertOwnedFolder(tx, ownerId, folderId);
  }

  const position = await computeNextRoutinePosition(db, ownerId, folderId);
  const fields: RoutineCreateFields = {
    name,
    folderId,
    position,
    notes,
    exercises,
    weekdays,
    rightSides,
  };
  assertOpFieldsByteLimit(fields);

  await writer.createRoutine(tx, routineId, fields);
  const created = await tx.getRoutine(routineId);
  if (created && created.ownerId !== ownerId) {
    throw new Error(
      `writer owner (${created.ownerId}) does not match options.ownerId (${ownerId})`,
    );
  }

  return {
    routineId,
    name,
    folderId,
    position,
    exerciseCount: exercises.length,
    setCount: countSets(exercises),
  };
}

/**
 * Updates an existing routine owned by `ownerId`, validating ownership, folder
 * ownership (when moving folders), limits, and `MAX_OP_FIELDS_BYTES`.
 *
 * When `folderId` changes and `position` is omitted, the routine is appended
 * to the end of the destination folder (or unfiled list).
 */
export async function updateRoutine(
  tx: SyncStoreTx,
  writer: LocalWriter,
  db: SqlDatabase,
  options: UpdateRoutineOptions,
): Promise<UpdateRoutineResult> {
  const { ownerId, routineId } = options;
  const existing = await tx.getRoutine(routineId);
  if (!existing || existing.ownerId !== ownerId) {
    throw new RoutineNotFoundError(routineId);
  }

  const existingFolder =
    existing.folderId !== null
      ? await tx.getRoutineFolder(existing.folderId)
      : null;
  const effectiveExistingFolderId =
    existingFolder && existingFolder.ownerId === ownerId
      ? existing.folderId
      : null;

  const patch: RoutinePatch = {};

  if (options.name !== undefined) {
    patch.name = validateTrimmedName(options.name, "Routine");
  }
  if (options.folderId !== undefined) {
    if (options.folderId !== null) {
      await assertOwnedFolder(tx, ownerId, options.folderId);
    }
    if (options.folderId !== existing.folderId) {
      patch.folderId = options.folderId;
    }
  }
  if (options.position !== undefined) {
    patch.position = validatePosition(options.position);
  } else if (
    options.folderId !== undefined &&
    options.folderId !== effectiveExistingFolderId
  ) {
    patch.position = await computeNextRoutinePosition(
      db,
      ownerId,
      options.folderId,
    );
  }
  if (options.notes !== undefined) {
    patch.notes = validateNotes(options.notes);
  }
  if (options.exercises !== undefined) {
    patch.exercises = sanitizeRoutineExercises(options.exercises);
  }

  if (Object.keys(patch).length > 0) {
    assertOpFieldsByteLimit(patch);
    await writer.patchRoutine(tx, routineId, patch);
  }
  if (options.weekdays !== undefined) {
    const weekdays = validateWeekdays(options.weekdays);
    // On its own, since an older server rejects an op with this field.
    if (weekdays.join() !== existing.weekdays.join()) {
      await writer.patchRoutine(tx, routineId, { weekdays });
    }
  }
  if (options.rightSides !== undefined) {
    const rightSides = validateRightSides(options.rightSides);
    if (JSON.stringify(rightSides) !== JSON.stringify(existing.rightSides)) {
      await writer.patchRoutine(tx, routineId, { rightSides });
    }
  }

  const finalName = patch.name ?? existing.name;
  const finalFolderId =
    options.folderId !== undefined
      ? options.folderId
      : effectiveExistingFolderId;
  const finalPosition = patch.position ?? existing.position;
  const finalExercises = patch.exercises ?? existing.exercises;

  return {
    routineId,
    name: finalName,
    folderId: finalFolderId,
    position: finalPosition,
    exerciseCount: finalExercises.length,
    setCount: countSets(finalExercises),
  };
}

/**
 * Deletes a routine owned by `ownerId` via `writer.deleteRow`.
 */
export async function deleteRoutine(
  tx: SyncStoreTx,
  writer: LocalWriter,
  options: DeleteRoutineOptions,
): Promise<DeleteRoutineResult> {
  const { ownerId, routineId } = options;
  const existing = await tx.getRoutine(routineId);
  if (!existing || existing.ownerId !== ownerId) {
    throw new RoutineNotFoundError(routineId);
  }
  await writer.deleteRow(tx, "routine", routineId);
  return { routineId };
}

/**
 * Clones an existing routine owned by `ownerId` at the next available position
 * in its folder (or unfiled if the source folder no longer exists).
 *
 * Must run inside a `SyncStore.transaction` so any error rolls back atomically.
 */
export async function duplicateRoutine(
  tx: SyncStoreTx,
  writer: LocalWriter,
  db: SqlDatabase,
  options: DuplicateRoutineOptions,
): Promise<DuplicateRoutineResult> {
  const { ownerId, sourceRoutineId, routineId } = options;
  const source = await tx.getRoutine(sourceRoutineId);
  if (!source || source.ownerId !== ownerId) {
    throw new RoutineNotFoundError(sourceRoutineId);
  }

  const name =
    options.name !== undefined
      ? validateTrimmedName(options.name, "Routine")
      : defaultDuplicateName(source.name);

  let folderId = source.folderId;
  if (folderId !== null) {
    const folder = await tx.getRoutineFolder(folderId);
    if (!folder || folder.ownerId !== ownerId) {
      folderId = null;
    }
  }

  const notes = validateNotes(source.notes);
  const exercises = sanitizeRoutineExercises(source.exercises, {
    normalizeUnknownSetType: true,
  });
  const position = await computeNextRoutinePosition(db, ownerId, folderId);
  const { weekdays, rightSides } = source;

  const fields: RoutineCreateFields = {
    name,
    folderId,
    position,
    notes,
    exercises,
    weekdays,
    rightSides,
  };
  assertOpFieldsByteLimit(fields);

  await writer.createRoutine(tx, routineId, fields);
  const created = await tx.getRoutine(routineId);
  if (created && created.ownerId !== ownerId) {
    throw new Error(
      `writer owner (${created.ownerId}) does not match options.ownerId (${ownerId})`,
    );
  }

  return {
    routineId,
    sourceRoutineId,
    name,
    folderId,
    position,
    exerciseCount: exercises.length,
    setCount: countSets(exercises),
  };
}

/**
 * Reorders `orderedRoutineIds` for `ownerId`, patching only routines whose
 * `position` actually changed.
 *
 * Routines are grouped by their effective folder (treating missing/deleted
 * folder references as unfiled, matching `readRoutines`). Within each touched
 * folder group, explicitly listed routines are placed first in the given order
 * and any remaining routines in that same group follow in their existing
 * `(position, id)` order so positions never collide.
 */
export async function reorderRoutines(
  tx: SyncStoreTx,
  writer: LocalWriter,
  db: SqlDatabase,
  options: ReorderRoutinesOptions,
): Promise<ReorderRoutinesResult> {
  const { ownerId, orderedRoutineIds } = options;
  if (orderedRoutineIds.length === 0) {
    return { updatedRoutineIds: [] };
  }

  const seen = new Set<Uuid>();
  for (const id of orderedRoutineIds) {
    if (seen.has(id)) {
      throw new RoutineValidationError(
        "duplicate_routine_id",
        `Duplicate routineId in orderedRoutineIds: ${id}`,
      );
    }
    seen.add(id);
  }

  const [ownedFolderIds, rows] = await Promise.all([
    loadOwnedFolderIds(db, ownerId),
    db.all<{
      id: string;
      folder_id: string | null;
      position: number;
    }>(
      "SELECT id, folder_id, position FROM routines INDEXED BY routines_owner WHERE owner_id = ?",
      [ownerId],
    ),
  ]);

  const byId = new Map<
    Uuid,
    { id: Uuid; effectiveFolderId: Uuid | null; position: number }
  >();
  for (const row of rows) {
    const id = String(row.id);
    const rawFolderId =
      row.folder_id === null || row.folder_id === undefined
        ? null
        : String(row.folder_id);
    byId.set(id, {
      id,
      effectiveFolderId: resolveEffectiveFolderId(rawFolderId, ownedFolderIds),
      position: Number(row.position),
    });
  }

  const orderedByGroup = new Map<Uuid | null, Uuid[]>();
  for (const id of orderedRoutineIds) {
    const item = byId.get(id);
    if (!item) {
      throw new RoutineNotFoundError(id);
    }
    const list = orderedByGroup.get(item.effectiveFolderId);
    if (list) {
      list.push(id);
    } else {
      orderedByGroup.set(item.effectiveFolderId, [id]);
    }
  }

  const updatedRoutineIds: Uuid[] = [];
  for (const [groupFolderId, explicitIds] of orderedByGroup.entries()) {
    const remaining: Array<{ id: Uuid; position: number }> = [];
    for (const item of byId.values()) {
      if (item.effectiveFolderId === groupFolderId && !seen.has(item.id)) {
        remaining.push(item);
      }
    }
    remaining.sort(compareByPosition);

    const groupOrder: Uuid[] = [
      ...explicitIds,
      ...remaining.map((item) => item.id),
    ];
    for (let index = 0; index < groupOrder.length; index++) {
      const id = groupOrder[index];
      if (id === undefined) continue;
      const existing = byId.get(id);
      if (!existing || existing.position === index) continue;
      await writer.patchRoutine(tx, id, { position: index });
      updatedRoutineIds.push(id);
    }
  }

  return { updatedRoutineIds };
}

/**
 * Creates a routine folder for `ownerId` at the next available position.
 *
 * Must run inside a `SyncStore.transaction` so any error rolls back atomically.
 */
export async function createRoutineFolder(
  tx: SyncStoreTx,
  writer: LocalWriter,
  db: SqlDatabase,
  options: CreateRoutineFolderOptions,
): Promise<CreateRoutineFolderResult> {
  const { ownerId, folderId } = options;
  const name = validateTrimmedName(options.name, "Routine folder");
  const position = await computeNextFolderPosition(db, ownerId);

  await writer.createRoutineFolder(tx, folderId, { name, position });
  const created = await tx.getRoutineFolder(folderId);
  if (created && created.ownerId !== ownerId) {
    throw new Error(
      `writer owner (${created.ownerId}) does not match options.ownerId (${ownerId})`,
    );
  }

  return { folderId, name, position };
}

/**
 * Renames a routine folder owned by `ownerId`.
 */
export async function renameRoutineFolder(
  tx: SyncStoreTx,
  writer: LocalWriter,
  options: RenameRoutineFolderOptions,
): Promise<RenameRoutineFolderResult> {
  const { ownerId, folderId } = options;
  const existing = await assertOwnedFolder(tx, ownerId, folderId);
  const name = validateTrimmedName(options.name, "Routine folder");

  await writer.patchRoutineFolder(tx, folderId, { name });
  return { folderId, name, position: existing.position };
}

/**
 * Deletes a routine folder owned by `ownerId`.
 *
 * Per `docs/sync/data-model.md`, any routines currently assigned to the folder
 * are patched to `folderId: null` first in the same transaction before the
 * folder itself is deleted.
 */
export async function deleteRoutineFolder(
  tx: SyncStoreTx,
  writer: LocalWriter,
  options: DeleteRoutineFolderOptions,
): Promise<DeleteRoutineFolderResult> {
  const { ownerId, folderId } = options;
  await assertOwnedFolder(tx, ownerId, folderId);

  const routinesInFolder = (await tx.listRoutinesByFolder(folderId))
    .filter((routine) => routine.ownerId === ownerId)
    .sort(compareByPosition);

  const unassignedRoutineIds: Uuid[] = [];
  for (const routine of routinesInFolder) {
    await writer.patchRoutine(tx, routine.id, { folderId: null });
    unassignedRoutineIds.push(routine.id);
  }

  await writer.deleteRow(tx, "routineFolder", folderId);
  return { folderId, unassignedRoutineIds };
}

/**
 * Starts a new active workout from an owned routine.
 *
 * Refuses with {@link ActiveWorkoutExistsError} if `ownerId` already has an
 * unfinished workout, and throws {@link RoutineNotFoundError} if `routineId`
 * does not exist or belongs to another user.
 *
 * Creates the workout (`title: routine.name`, `routineId`, `startedAt`),
 * each `exercise_entry` (preserving `exerciseId`, `supersetGroup`,
 * `restSeconds`, `notes`, `position`, plus the `sides` override of the owner's
 * latest entry for the exercise), and all planned sets (`completedAt: null`,
 * `rpe: null`, `prKinds: []`). Sets with a right side in `rightSides` start
 * split. An exercise without any starts split too when the owner's last set of
 * it was, with the routine's numbers on both sides. Uses the injected `nextId` so it is RN-safe.
 *
 * Must run inside a `SyncStore.transaction` so any error rolls back atomically.
 */
export async function startWorkoutFromRoutine(
  tx: SyncStoreTx,
  writer: LocalWriter,
  db: SqlDatabase,
  options: StartWorkoutFromRoutineOptions,
): Promise<StartWorkoutFromRoutineResult> {
  const { ownerId, routineId, workoutId, startedAt, nextId } = options;

  const activeRow = await db.get<{ id: string }>(
    "SELECT id FROM workouts INDEXED BY workouts_owner_in_progress WHERE owner_id = ? AND finished_at IS NULL ORDER BY started_at_ms DESC, id DESC LIMIT 1",
    [ownerId],
  );
  if (activeRow) {
    const existingWorkoutId = String(activeRow.id);
    throw new ActiveWorkoutExistsError(
      existingWorkoutId,
      `Cannot start workout from routine: an active workout (${existingWorkoutId}) is already in progress`,
    );
  }

  const routine = await tx.getRoutine(routineId);
  if (!routine || routine.ownerId !== ownerId) {
    throw new RoutineNotFoundError(routineId);
  }

  await writer.createWorkout(tx, workoutId, {
    title: routine.name,
    notes: null,
    startedAt,
    finishedAt: null,
    routineId: routine.id,
    source: "app",
    ...(options.private === undefined
      ? await newWorkoutPrivacy(tx, ownerId)
      : { private: options.private }),
  });
  const createdWorkout = await tx.getWorkout(workoutId);
  if (createdWorkout && createdWorkout.ownerId !== ownerId) {
    throw new Error(
      `writer owner (${createdWorkout.ownerId}) does not match options.ownerId (${ownerId})`,
    );
  }

  let setCount = 0;
  const rightSideOf = createRightSideReader(routine.rightSides);
  const rightsByEntry = routine.exercises.map((exercise) =>
    exercise.sets.map((set) => rightSideOf(exercise.exerciseId, set)),
  );
  // An exercise can be in the routine twice, with sides on one of the two.
  const plannedSplits = new Set(
    routine.exercises
      .filter((_, i) => rightsByEntry[i]?.some((right) => right !== null))
      .map((exercise) => exercise.exerciseId),
  );
  for (let entryPos = 0; entryPos < routine.exercises.length; entryPos++) {
    const exercise = routine.exercises[entryPos];
    if (!exercise) continue;
    const sides = await readLastEntrySides(db, {
      ownerId,
      exerciseId: exercise.exerciseId,
    });
    const rights = rightsByEntry[entryPos] ?? [];
    const splittable = await canHaveSides(tx, exercise.exerciseId);
    const splitLastTime =
      splittable &&
      !plannedSplits.has(exercise.exerciseId) &&
      (await readLastSetWasSplit(db, {
        ownerId,
        exerciseId: exercise.exerciseId,
      }));
    const entryId = nextId();
    await writer.createEntry(tx, entryId, {
      workoutId,
      exerciseId: exercise.exerciseId,
      position: entryPos,
      supersetGroup: exercise.supersetGroup,
      restSeconds: exercise.restSeconds,
      notes: exercise.notes,
      ...(sides !== null ? { sides } : {}),
    });

    for (let setPos = 0; setPos < exercise.sets.length; setPos++) {
      const plannedSet = exercise.sets[setPos];
      if (!plannedSet) continue;
      // Drops, timed and distance sets start even, whatever the routine or the last workout has.
      const right =
        !splittable || plannedSet.type === "drop"
          ? null
          : (rights[setPos] ?? (splitLastTime ? plannedSet : null));
      await writer.createSet(tx, nextId(), {
        workoutId,
        entryId,
        position: setPos,
        type: normalizeSetType(plannedSet.type),
        weightG: plannedSet.weightG,
        reps: plannedSet.reps,
        durationS: plannedSet.durationS,
        distanceM: plannedSet.distanceM,
        rpe: null,
        completedAt: null,
        prKinds: [],
        ...(right === null ? {} : plannedSplit(plannedSet, right)),
      });
      setCount++;
    }
  }

  return {
    workoutId,
    routineId: routine.id,
    entryCount: routine.exercises.length,
    setCount,
  };
}
