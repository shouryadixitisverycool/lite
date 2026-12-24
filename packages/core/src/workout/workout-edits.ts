import { resolveEffectiveSides } from "../library/sides.ts";
import type {
  CustomExercisePatch,
  ExerciseEntryPatch,
  PrKind,
  SetPatch,
  SetType,
  Sides,
  Timestamp,
  Uuid,
  WorkoutPatch,
} from "../protocol/types.ts";
import type { SqlDatabase } from "../sqlite/driver.ts";
import {
  readExerciseWorkoutsFrom,
  readPriorExercisePrBests,
} from "../sqlite/pr-history.ts";
import type {
  LocalWriter,
  StoredCustomExercise,
  StoredExerciseEntry,
  StoredWorkoutSet,
  SyncStoreTx,
} from "../sync/store.ts";
import { compareByPosition } from "./order.ts";
import {
  type LoadExerciseWorkoutsFrom,
  type LoadPriorExercisePrBests,
  PR_KIND_ORDER,
  patchSetAndRecomputeExercisePrs,
  recomputeExercisePrs,
  recomputeExercisePrsAfterDeletion,
  recomputeExercisePrsFromWorkout,
  recomputeWorkoutExercisePrs,
} from "./pr-detection.ts";
import {
  type FillableValues,
  type LookupPreviousPerformance,
  planSetCompletion,
} from "./previous-performance.ts";
import { canHaveSides } from "./set-actions.ts";
import {
  assertSideOf,
  chooseSides,
  editSide,
  hasTwoSides,
  isAnySideLogged,
  isSplit,
  logSide,
  readSide,
  SetStaysEvenError,
  type SideChoice,
  type SideName,
} from "./split-sets.ts";

const VALID_SET_TYPES: ReadonlySet<string> = new Set<SetType>([
  "normal",
  "warmup",
  "drop",
  "failure",
]);

const VALID_PR_KINDS: ReadonlySet<string> = new Set<string>(PR_KIND_ORDER);

function filterValidPrKinds(kinds: readonly string[]): PrKind[] {
  return kinds.filter((kind): kind is PrKind => VALID_PR_KINDS.has(kind));
}

function assertOwned(entity: string, rowOwnerId: Uuid, ownerId: Uuid): void {
  if (rowOwnerId !== ownerId) {
    throw new Error(`Cannot modify ${entity} owned by another user`);
  }
}

/**
 * Builds SQLite-backed PR loaders when `db` is provided.
 *
 * IMPORTANT: `db` must be the same SQLite connection backing `tx` so reads
 * observe uncommitted writes and deletes made earlier in the transaction. Pass
 * `null` or `undefined` when running against an in-memory `SyncStoreTx`.
 */
function createPrLoaders(db: SqlDatabase | null | undefined): {
  loadPriorBest?: LoadPriorExercisePrBests;
  loadExerciseWorkoutsFrom?: LoadExerciseWorkoutsFrom;
} {
  if (!db) return {};
  return {
    loadPriorBest: (_tx, query) => readPriorExercisePrBests(db, query),
    loadExerciseWorkoutsFrom: (_tx, query) =>
      readExerciseWorkoutsFrom(db, query),
  };
}

export interface UpdateWorkoutMetaOptions {
  ownerId: Uuid;
  workoutId: Uuid;
  title?: string | undefined;
  notes?: string | null | undefined;
}

export interface UpdateWorkoutMetaResult {
  updated: boolean;
}

/**
 * Updates editable metadata (`title`, `notes`) on an active or finished workout
 * owned by `ownerId`. Only changed fields are sent in the outbox patch; a no-op
 * call writes nothing.
 */
export async function updateWorkoutMeta(
  tx: SyncStoreTx,
  writer: LocalWriter,
  options: UpdateWorkoutMetaOptions,
): Promise<UpdateWorkoutMetaResult> {
  const { ownerId, workoutId, title, notes } = options;
  const workout = await tx.getWorkout(workoutId);
  if (!workout) {
    throw new Error(`Workout ${workoutId} not found locally`);
  }
  assertOwned("workout", workout.ownerId, ownerId);

  const patch: WorkoutPatch = {};
  if (title !== undefined && title !== workout.title) {
    patch.title = title;
  }
  if (notes !== undefined && notes !== workout.notes) {
    patch.notes = notes;
  }
  if (Object.keys(patch).length === 0) {
    return { updated: false };
  }

  await writer.patchWorkout(tx, workoutId, patch);
  return { updated: true };
}

export interface DiscardWorkoutOptions {
  ownerId: Uuid;
  workoutId: Uuid;
}

export interface DiscardWorkoutResult {
  deleted: boolean;
  recomputedExerciseIds: Uuid[];
  patchedPrSetCount: number;
}

/**
 * Deletes an active or finished workout owned by `ownerId` (cascading its
 * entries and sets via `writer.deleteRow`) and recomputes PRs in strictly later
 * workouts for every exercise that had a completed non-warmup set in the
 * deleted workout. Idempotent when the workout is already gone.
 */
export async function discardWorkout(
  tx: SyncStoreTx,
  writer: LocalWriter,
  db: SqlDatabase | null | undefined,
  options: DiscardWorkoutOptions,
): Promise<DiscardWorkoutResult> {
  const { ownerId, workoutId } = options;
  const workout = await tx.getWorkout(workoutId);
  if (!workout) {
    return {
      deleted: false,
      recomputedExerciseIds: [],
      patchedPrSetCount: 0,
    };
  }
  assertOwned("workout", workout.ownerId, ownerId);

  const [entries, sets] = await Promise.all([
    tx.listEntriesByWorkout(workoutId),
    tx.listSetsByWorkout(workoutId),
  ]);
  const exerciseByEntry = new Map<Uuid, Uuid>();
  for (const entry of entries) {
    if (entry.ownerId === ownerId) {
      exerciseByEntry.set(entry.id, entry.exerciseId);
    }
  }

  const affectedExerciseIds = new Set<Uuid>();
  for (const set of sets) {
    if (set.ownerId !== ownerId) continue;
    if (!isAnySideLogged(set) || set.type === "warmup") continue;
    const exerciseId = exerciseByEntry.get(set.entryId);
    if (exerciseId !== undefined) {
      affectedExerciseIds.add(exerciseId);
    }
  }

  await writer.deleteRow(tx, "workout", workoutId);

  const loaders = createPrLoaders(db);
  const recomputedExerciseIds = Array.from(affectedExerciseIds);
  let patchedPrSetCount = 0;
  for (const exerciseId of recomputedExerciseIds) {
    patchedPrSetCount += await recomputeExercisePrsAfterDeletion(tx, writer, {
      ownerId,
      deletedWorkoutStartedAt: workout.startedAt,
      deletedWorkoutId: workout.id,
      exerciseId,
      ...loaders,
    });
  }

  return {
    deleted: true,
    recomputedExerciseIds,
    patchedPrSetCount,
  };
}

export interface RemoveExerciseEntryOptions {
  ownerId: Uuid;
  entryId: Uuid;
}

export interface RemoveExerciseEntryResult {
  deleted: boolean;
  recompactedEntryIds: Uuid[];
  recomputedPrs: boolean;
  patchedPrSetCount: number;
}

/**
 * Deletes an exercise entry and its sets via `writer.deleteRow`, recompacts
 * remaining sibling entries' `position` values to `0..n-1`, and recomputes PRs
 * for that `exerciseId` (in the same workout and strictly later workouts) if
 * the removed entry had any completed non-warmup sets. Idempotent when the
 * entry is already gone.
 */
export async function removeExerciseEntry(
  tx: SyncStoreTx,
  writer: LocalWriter,
  db: SqlDatabase | null | undefined,
  options: RemoveExerciseEntryOptions,
): Promise<RemoveExerciseEntryResult> {
  const { ownerId, entryId } = options;
  const entry = await tx.getEntry(entryId);
  if (!entry) {
    return {
      deleted: false,
      recompactedEntryIds: [],
      recomputedPrs: false,
      patchedPrSetCount: 0,
    };
  }
  assertOwned("exerciseEntry", entry.ownerId, ownerId);

  const workout = await tx.getWorkout(entry.workoutId);
  if (workout) {
    assertOwned("workout", workout.ownerId, ownerId);
  }

  const entrySets = await tx.listSetsByEntry(entryId);
  const hadPrEligibleSet = entrySets.some(
    (set) =>
      set.ownerId === ownerId && isAnySideLogged(set) && set.type !== "warmup",
  );

  await writer.deleteRow(tx, "exerciseEntry", entryId);

  const remainingSiblings = (await tx.listEntriesByWorkout(entry.workoutId))
    .filter((sibling) => sibling.ownerId === ownerId)
    .sort(compareByPosition);

  const recompactedEntryIds: Uuid[] = [];
  for (let i = 0; i < remainingSiblings.length; i++) {
    const sibling = remainingSiblings[i];
    if (sibling && sibling.position !== i) {
      await writer.patchEntry(tx, sibling.id, { position: i });
      recompactedEntryIds.push(sibling.id);
    }
  }

  let patchedPrSetCount = 0;
  if (hadPrEligibleSet) {
    patchedPrSetCount = await recomputeExercisePrsFromWorkout(tx, writer, {
      ownerId,
      workoutId: entry.workoutId,
      exerciseId: entry.exerciseId,
      ...createPrLoaders(db),
    });
  }

  return {
    deleted: true,
    recompactedEntryIds,
    recomputedPrs: hadPrEligibleSet,
    patchedPrSetCount,
  };
}

export interface ReorderExerciseEntriesOptions {
  ownerId: Uuid;
  workoutId: Uuid;
  orderedEntryIds: readonly Uuid[];
  /**
   * Optional SQLite connection backing `tx`. Used only when the workout
   * contains multiple entries of the same `exerciseId` and one moved, so
   * same-workout PR recomputation (for tied `completedAt` timestamps) can load
   * prior bests via index.
   */
  db?: SqlDatabase | null | undefined;
}

export interface ReorderExerciseEntriesResult {
  updatedEntryIds: Uuid[];
}

/**
 * Atomically updates `position` values for the entries of `workoutId` to match
 * `orderedEntryIds` (`0..n-1`), sending one `patchEntry` per entry whose
 * position actually changed. Rejects duplicate, missing, or foreign entry IDs.
 *
 * When a moved entry shares an `exerciseId` with another entry in the same
 * workout, recomputes same-workout PRs for that exercise because tied
 * `completedAt` timestamps tie-break by entry position.
 */
export async function reorderExerciseEntries(
  tx: SyncStoreTx,
  writer: LocalWriter,
  options: ReorderExerciseEntriesOptions,
): Promise<ReorderExerciseEntriesResult> {
  const { ownerId, workoutId, orderedEntryIds, db } = options;
  const workout = await tx.getWorkout(workoutId);
  if (!workout) {
    throw new Error(`Workout ${workoutId} not found locally`);
  }
  assertOwned("workout", workout.ownerId, ownerId);

  const entries = (await tx.listEntriesByWorkout(workoutId)).filter(
    (entry) => entry.ownerId === ownerId,
  );
  const entryById = new Map(entries.map((entry) => [entry.id, entry]));

  const seen = new Set<Uuid>();
  for (const id of orderedEntryIds) {
    if (seen.has(id)) {
      throw new Error(`Duplicate entry ID in orderedEntryIds: ${id}`);
    }
    if (!entryById.has(id)) {
      throw new Error(
        `Entry ${id} does not belong to workout ${workoutId} for owner ${ownerId}`,
      );
    }
    seen.add(id);
  }
  if (seen.size !== entryById.size) {
    throw new Error(
      `orderedEntryIds must include all ${entryById.size} entries of workout ${workoutId} (got ${seen.size})`,
    );
  }

  const exerciseCounts = new Map<Uuid, number>();
  for (const entry of entries) {
    exerciseCounts.set(
      entry.exerciseId,
      (exerciseCounts.get(entry.exerciseId) ?? 0) + 1,
    );
  }

  const updatedEntryIds: Uuid[] = [];
  const movedDuplicateExerciseIds = new Set<Uuid>();
  for (let i = 0; i < orderedEntryIds.length; i++) {
    const id = orderedEntryIds[i] as Uuid;
    const entry = entryById.get(id);
    if (entry && entry.position !== i) {
      await writer.patchEntry(tx, id, { position: i });
      updatedEntryIds.push(id);
      if ((exerciseCounts.get(entry.exerciseId) ?? 0) > 1) {
        movedDuplicateExerciseIds.add(entry.exerciseId);
      }
    }
  }

  if (movedDuplicateExerciseIds.size > 0) {
    const { loadPriorBest } = createPrLoaders(db);
    for (const exerciseId of movedDuplicateExerciseIds) {
      await recomputeWorkoutExercisePrs(tx, writer, {
        ownerId,
        workoutId,
        exerciseId,
        ...(loadPriorBest ? { loadPriorBest } : {}),
      });
    }
  }

  return { updatedEntryIds };
}

export interface UpdateExerciseEntryMetaOptions {
  ownerId: Uuid;
  entryId: Uuid;
  notes?: string | null | undefined;
  restSeconds?: number | null | undefined;
  supersetGroup?: number | null | undefined;
  /** 1 or 2 to override the exercise's default for this entry, null to go back to it. */
  sides?: Sides | null | undefined;
  /**
   * SQLite connection backing `tx`, so the PR recompute after a `sides` change
   * reads history through indexes. Without it the recompute walks `tx`.
   */
  db?: SqlDatabase | null | undefined;
}

export interface UpdateExerciseEntryMetaResult {
  updated: boolean;
  /** Sets whose `prKinds` changed because `sides` did. */
  patchedPrSetCount: number;
}

/**
 * Updates editable metadata (`notes`, `restSeconds`, `supersetGroup`, `sides`)
 * on an exercise entry owned by `ownerId`. Only changed fields are sent in the
 * outbox patch; a no-op call writes nothing.
 *
 * When `sides` changes what the entry's completed sets count for, recomputes
 * PRs for the exercise in this workout and every later one.
 */
export async function updateExerciseEntryMeta(
  tx: SyncStoreTx,
  writer: LocalWriter,
  options: UpdateExerciseEntryMetaOptions,
): Promise<UpdateExerciseEntryMetaResult> {
  const { ownerId, entryId, notes, restSeconds, supersetGroup, sides, db } =
    options;
  const entry = await tx.getEntry(entryId);
  if (!entry) {
    throw new Error(`ExerciseEntry ${entryId} not found locally`);
  }
  assertOwned("exerciseEntry", entry.ownerId, ownerId);

  const patch: ExerciseEntryPatch = {};
  if (notes !== undefined && notes !== entry.notes) {
    patch.notes = notes;
  }
  if (restSeconds !== undefined && restSeconds !== entry.restSeconds) {
    patch.restSeconds = restSeconds;
  }
  if (supersetGroup !== undefined && supersetGroup !== entry.supersetGroup) {
    patch.supersetGroup = supersetGroup;
  }
  if (sides !== undefined && sides !== entry.sides) {
    patch.sides = sides;
  }
  if (Object.keys(patch).length === 0) {
    return { updated: false, patchedPrSetCount: 0 };
  }

  await writer.patchEntry(tx, entryId, patch);

  let patchedPrSetCount = 0;
  if (patch.sides !== undefined) {
    const custom = await tx.getCustomExercise(entry.exerciseId);
    const customExercises = custom ? [custom] : [];
    const before = resolveEffectiveSides(entry, customExercises);
    const after = resolveEffectiveSides(
      { ...entry, sides: patch.sides },
      customExercises,
    );
    if (before !== after) {
      patchedPrSetCount = await recomputeExercisePrsFromWorkout(tx, writer, {
        ownerId,
        workoutId: entry.workoutId,
        exerciseId: entry.exerciseId,
        ...createPrLoaders(db),
      });
    }
  }
  return { updated: true, patchedPrSetCount };
}

export interface UpdateCustomExerciseOptions {
  ownerId: Uuid;
  exerciseId: Uuid;
  /** `kind` can't change after creation, so it isn't here. */
  patch: Omit<CustomExercisePatch, "kind">;
}

export interface UpdateCustomExerciseResult {
  updated: boolean;
  /** Sets whose `prKinds` changed because `sides` did. */
  patchedPrSetCount: number;
}

function sameStrings(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value, i) => value === b[i]);
}

/**
 * Updates a custom exercise owned by `ownerId`. Only changed fields are sent in
 * the outbox patch; a no-op call writes nothing.
 *
 * Use this rather than `writer.patchCustomExercise` when `sides` may change:
 * it recomputes the exercise's PRs across the owner's whole history, because
 * entries that override `sides` now compare differently with those that don't.
 */
export async function updateCustomExercise(
  tx: SyncStoreTx,
  writer: LocalWriter,
  db: SqlDatabase | null | undefined,
  options: UpdateCustomExerciseOptions,
): Promise<UpdateCustomExerciseResult> {
  const { ownerId, exerciseId } = options;
  const { name, equipment, primaryMuscles, secondaryMuscles, archived, sides } =
    options.patch;
  const existing = await tx.getCustomExercise(exerciseId);
  if (!existing) {
    throw new Error(`CustomExercise ${exerciseId} not found locally`);
  }
  assertOwned("customExercise", existing.ownerId, ownerId);

  const patch: CustomExercisePatch = {
    ...(name !== undefined && name !== existing.name ? { name } : {}),
    ...(equipment !== undefined && equipment !== existing.equipment
      ? { equipment }
      : {}),
    ...(primaryMuscles !== undefined &&
    !sameStrings(primaryMuscles, existing.primaryMuscles)
      ? { primaryMuscles }
      : {}),
    ...(secondaryMuscles !== undefined &&
    !sameStrings(secondaryMuscles, existing.secondaryMuscles)
      ? { secondaryMuscles }
      : {}),
    ...(archived !== undefined && archived !== existing.archived
      ? { archived }
      : {}),
    ...(sides !== undefined && sides !== existing.sides ? { sides } : {}),
  };
  if (Object.keys(patch).length === 0) {
    return { updated: false, patchedPrSetCount: 0 };
  }

  await writer.patchCustomExercise(tx, exerciseId, patch);
  const { loadExerciseWorkoutsFrom } = createPrLoaders(db);
  const patchedPrSetCount =
    patch.sides === undefined
      ? 0
      : await recomputeExercisePrs(tx, writer, {
          ownerId,
          exerciseId,
          ...(loadExerciseWorkoutsFrom ? { loadExerciseWorkoutsFrom } : {}),
        });
  return { updated: true, patchedPrSetCount };
}

export interface DeleteSetOptions {
  ownerId: Uuid;
  setId: Uuid;
}

export interface DeleteSetResult {
  deleted: boolean;
  recomputedPrs: boolean;
  patchedPrSetCount: number;
}

/**
 * Deletes a set owned by `ownerId` via `writer.deleteRow` and recomputes PRs
 * for that `exerciseId` (same workout and strictly later workouts) if the
 * deleted set was a completed non-warmup set. Idempotent when the set is
 * already gone.
 *
 * Sibling set `position` values are intentionally not recompacted (gaps are
 * preserved cleanly by `compareByPosition`, keeping outbox writes minimal).
 * Pass the same `SqlDatabase` connection backing `tx` (or `null`/`undefined`
 * for an in-memory store).
 */
export async function deleteSet(
  tx: SyncStoreTx,
  writer: LocalWriter,
  db: SqlDatabase | null | undefined,
  options: DeleteSetOptions,
): Promise<DeleteSetResult> {
  const { ownerId, setId } = options;
  const set = await tx.getSet(setId);
  if (!set) {
    return {
      deleted: false,
      recomputedPrs: false,
      patchedPrSetCount: 0,
    };
  }
  assertOwned("set", set.ownerId, ownerId);

  const entry = await tx.getEntry(set.entryId);
  const wasPrEligible =
    isAnySideLogged(set) && set.type !== "warmup" && entry !== null;

  await writer.deleteRow(tx, "set", setId);

  let patchedPrSetCount = 0;
  if (wasPrEligible && entry) {
    patchedPrSetCount = await recomputeExercisePrsFromWorkout(tx, writer, {
      ownerId,
      workoutId: set.workoutId,
      exerciseId: entry.exerciseId,
      ...createPrLoaders(db),
    });
  }

  return {
    deleted: true,
    recomputedPrs: wasPrEligible,
    patchedPrSetCount,
  };
}

export interface SetSetTypeOptions {
  ownerId: Uuid;
  setId: Uuid;
  type: SetType;
}

export interface SetSetTypeResult {
  updated: boolean;
  prKinds: PrKind[];
}

/**
 * Switches a set's `type` (`"normal" | "warmup" | "drop" | "failure"`) and
 * maintains PR correctness:
 * - Transitions to or from `"warmup"` recompute PRs via
 *   `patchSetAndRecomputeExercisePrs`.
 * - Transitions between working types (`"normal"`, `"drop"`, `"failure"`)
 *   cannot change PR eligibility and short-circuit to a single `patchSet`.
 * - A warmup set that already has `type === "warmup"` with stale non-empty
 *   `prKinds` clears only `prKinds` without resending `type`.
 */
export async function setSetType(
  tx: SyncStoreTx,
  writer: LocalWriter,
  db: SqlDatabase | null | undefined,
  options: SetSetTypeOptions,
): Promise<SetSetTypeResult> {
  const { ownerId, setId, type } = options;
  if (!VALID_SET_TYPES.has(type)) {
    throw new RangeError(`Invalid set type: ${String(type)}`);
  }

  const set = await tx.getSet(setId);
  if (!set) {
    throw new Error(`Set ${setId} not found locally`);
  }
  assertOwned("set", set.ownerId, ownerId);

  if (set.type === type) {
    if (type === "warmup" && set.prKinds.length > 0) {
      await writer.patchSet(tx, setId, { prKinds: [] });
      return { updated: true, prKinds: [] };
    }
    return {
      updated: false,
      prKinds: filterValidPrKinds(set.prKinds),
    };
  }

  // Drops are even, so an open set loses its sides. One with a logged side keeps
  // them, as joining would throw a lift away.
  if (type === "drop" && isSplit(set) && !isAnySideLogged(set)) {
    await writer.patchSet(tx, setId, { type, ...chooseSides(set, "even") });
    await recountAfterJoin(tx, writer, db, set);
    return { updated: true, prKinds: filterValidPrKinds(set.prKinds) };
  }

  // Switching between non-warmup working types ("normal", "drop", "failure")
  // cannot alter PR eligibility or any PR metric; avoid walking history.
  if (set.type !== "warmup" && type !== "warmup") {
    await writer.patchSet(tx, setId, { type });
    return {
      updated: true,
      prKinds: filterValidPrKinds(set.prKinds),
    };
  }

  const prKinds = await patchSetAndRecomputeExercisePrs(tx, writer, set, {
    patch: { type },
    alwaysIncludePrKinds: false,
    ...createPrLoaders(db),
  });

  return {
    updated: true,
    prKinds,
  };
}

/**
 * Recounts the exercise's records after `set` lost its sides, since volume may
 * compare as entered again. An entry at x2 is left alone: the split may have
 * turned it, and then its even sets would earn records for the turn.
 */
async function recountAfterJoin(
  tx: SyncStoreTx,
  writer: LocalWriter,
  db: SqlDatabase | null | undefined,
  set: StoredWorkoutSet,
): Promise<void> {
  const entry = await tx.getEntry(set.entryId);
  if (!entry) return;
  const custom = await tx.getCustomExercise(entry.exerciseId);
  if (resolveEffectiveSides(entry, custom ? [custom] : []) === 2) return;
  await recomputeExercisePrsFromWorkout(tx, writer, {
    ownerId: set.ownerId,
    workoutId: set.workoutId,
    exerciseId: entry.exerciseId,
    ...createPrLoaders(db),
  });
}

export interface ChooseSetSidesOptions {
  ownerId: Uuid;
  setId: Uuid;
  choice: SideChoice;
}

export interface ChooseSetSidesResult {
  /** The sets that changed, this one first. */
  updatedSetIds: Uuid[];
  /** True when this split also turned the entry to x2. */
  turnedToBothSides: boolean;
}

/**
 * What an entry's `sides` becomes when its first set is split: x2, since the
 * work is on both sides. Undefined leaves it alone. This earns no record, as
 * volume compares both sides while the exercise has a split set (see
 * `computePrKindsFromMetrics`).
 */
function sidesAfterFirstSplit(
  entry: StoredExerciseEntry,
  sets: readonly StoredWorkoutSet[],
  customExercises: readonly StoredCustomExercise[],
): Sides | null | undefined {
  if (sets.some(hasTwoSides)) return undefined;
  if (resolveEffectiveSides(entry, customExercises) === 2) return undefined;
  // Null when the exercise's own default is x2, so a later change to it counts.
  const byDefault = resolveEffectiveSides(
    { ...entry, sides: null },
    customExercises,
  );
  return byDefault === 2 ? null : 2;
}

/**
 * Splits a set into left and right, joins it, or makes it left only or right
 * only. Splitting and joining also change the entry's later sets that have
 * nothing logged, so the exercise keeps alternating or stops. Later sets with
 * only one side stay as they are, and splitting leaves later drops even.
 *
 * The first split on a x1 entry turns it to x2 (see `sidesAfterFirstSplit`).
 * Joining leaves it at x2, so a caller that wants x1 back sets it in the same
 * transaction.
 *
 * Throws and writes nothing when the change would lose a logged side
 * (`SideLoggedError`), or give sides to a drop, timed or distance set
 * (`SetStaysEvenError`).
 */
export async function chooseSetSides(
  tx: SyncStoreTx,
  writer: LocalWriter,
  db: SqlDatabase | null | undefined,
  options: ChooseSetSidesOptions,
): Promise<ChooseSetSidesResult> {
  const { ownerId, setId, choice } = options;
  const set = await tx.getSet(setId);
  if (!set) {
    throw new Error(`Set ${setId} not found locally`);
  }
  assertOwned("set", set.ownerId, ownerId);
  const entry = await tx.getEntry(set.entryId);
  if (!entry) {
    throw new Error(`ExerciseEntry ${set.entryId} not found locally`);
  }
  if (
    choice !== "even" &&
    (set.type === "drop" || !(await canHaveSides(tx, entry.exerciseId)))
  )
    throw new SetStaysEvenError();
  const sets = (await tx.listSetsByEntry(entry.id)).sort(compareByPosition);

  const targets = [set];
  if (choice === "both" || choice === "even") {
    const later = sets.slice(sets.findIndex((s) => s.id === setId) + 1);
    targets.push(
      ...later.filter(
        (s) =>
          !isAnySideLogged(s) &&
          (choice === "both"
            ? !isSplit(s) && s.type !== "drop"
            : hasTwoSides(s)),
      ),
    );
  }

  // Works out every patch first, so a refused one leaves nothing written.
  const patches = targets.map((target) => ({
    target,
    patch: chooseSides(target, choice),
  }));
  const updatedSetIds: Uuid[] = [];
  for (const { target, patch } of patches) {
    if (Object.keys(patch).length === 0) continue;
    await patchSetAndRecomputeExercisePrs(tx, writer, target, {
      patch,
      ...createPrLoaders(db),
    });
    updatedSetIds.push(target.id);
  }

  let turnedToBothSides = false;
  if (choice === "both") {
    const custom = await tx.getCustomExercise(entry.exerciseId);
    const sides = sidesAfterFirstSplit(entry, sets, custom ? [custom] : []);
    if (sides !== undefined) {
      await updateExerciseEntryMeta(tx, writer, {
        ownerId,
        entryId: entry.id,
        sides,
        db,
      });
      turnedToBothSides = true;
    }
  }
  // Splitting an open set changes how the logged ones compare. Turning the entry
  // to x2 has already recounted them.
  if (choice === "even" && updatedSetIds.length > 0) {
    await recountAfterJoin(tx, writer, db, set);
  } else if (updatedSetIds.length > 0 && !turnedToBothSides) {
    await recomputeExercisePrsFromWorkout(tx, writer, {
      ownerId,
      workoutId: set.workoutId,
      exerciseId: entry.exerciseId,
      ...createPrLoaders(db),
    });
  }
  return { updatedSetIds, turnedToBothSides };
}

export interface CompleteSetReturningPrsOptions {
  ownerId: Uuid;
  setId: Uuid;
  /** The side to log. A split set needs one, and `weightG` and `reps` are that side's. */
  side?: SideName | null | undefined;
  completedAt: Timestamp;
  /** Optional field overrides written atomically with `completedAt` (e.g., filled previous-performance hints). */
  weightG?: number | null | undefined;
  reps?: number | null | undefined;
  durationS?: number | null | undefined;
  distanceM?: number | null | undefined;
  rpe?: number | null | undefined;
  /**
   * Optional previous-performance lookup matching `SetActions.completeSet`.
   * When provided and the set is not yet completed, any still-null `weightG`
   * or `reps`, or a timed set's missing time (after applying explicit overrides
   * above), is filled from the previous workout's matching set before PR
   * detection.
   */
  lookupPreviousPerformance?: LookupPreviousPerformance | undefined;
}

export interface CompleteSetReturningPrsResult {
  completed: true;
  earnedPrKinds: PrKind[];
}

/**
 * Completes a set (optionally filling empty weight, reps or time from
 * `lookupPreviousPerformance` or explicit field overrides in the same outbox
 * op) via `patchSetAndRecomputeExercisePrs` and immediately returns the newly
 * earned `PrKind[]` so the mobile UI can trigger the PR moment banner and
 * `Haptic.success()` without an extra read.
 *
 * Idempotent on already-completed sets: preserves the existing `completedAt`
 * (so retries/double-taps never shift same-workout PR order) and writes no
 * outbox op when no override fields changed. On a split set that holds for the
 * side it logs.
 */
export async function completeSetReturningPrs(
  tx: SyncStoreTx,
  writer: LocalWriter,
  db: SqlDatabase | null | undefined,
  options: CompleteSetReturningPrsOptions,
): Promise<CompleteSetReturningPrsResult> {
  const { ownerId, setId, completedAt, lookupPreviousPerformance } = options;
  const side = options.side ?? null;
  const set = await tx.getSet(setId);
  if (!set) {
    throw new Error(`Set ${setId} not found locally`);
  }
  assertOwned("set", set.ownerId, ownerId);
  assertSideOf(set, side);
  const own = (side === null ? null : readSide(set, side)) ?? set;

  let values: FillableValues = {
    weightG: options.weightG !== undefined ? options.weightG : own.weightG,
    reps: options.reps !== undefined ? options.reps : own.reps,
    durationS:
      options.durationS !== undefined ? options.durationS : set.durationS,
  };
  if (own.completedAt === null && lookupPreviousPerformance !== undefined) {
    values = await planSetCompletion(
      lookupPreviousPerformance,
      tx,
      set,
      side,
      values,
    );
  }
  const { weightG, reps, durationS } = values;

  const lift = {
    ...(weightG !== own.weightG ? { weightG } : {}),
    ...(reps !== own.reps ? { reps } : {}),
  };
  const otherFields: SetPatch = {
    ...(durationS !== set.durationS ? { durationS } : {}),
    ...(options.distanceM !== undefined && options.distanceM !== set.distanceM
      ? { distanceM: options.distanceM }
      : {}),
    ...(options.rpe !== undefined && options.rpe !== set.rpe
      ? { rpe: options.rpe }
      : {}),
  };

  if (own.completedAt !== null) {
    const fieldPatch: SetPatch = {
      ...(side === null || Object.keys(lift).length === 0
        ? lift
        : editSide(set, side, lift)),
      ...otherFields,
    };
    if (Object.keys(fieldPatch).length === 0) {
      return {
        completed: true,
        earnedPrKinds: filterValidPrKinds(set.prKinds),
      };
    }
    const earnedPrKinds = await patchSetAndRecomputeExercisePrs(
      tx,
      writer,
      set,
      {
        patch: fieldPatch,
        alwaysIncludePrKinds: false,
        ...createPrLoaders(db),
      },
    );
    return {
      completed: true,
      earnedPrKinds,
    };
  }

  const patch: SetPatch = {
    ...(side === null
      ? { completedAt, ...lift }
      : logSide(set, side, { weightG, reps, completedAt })),
    ...otherFields,
  };

  const earnedPrKinds = await patchSetAndRecomputeExercisePrs(tx, writer, set, {
    patch,
    alwaysIncludePrKinds: true,
    ...createPrLoaders(db),
  });

  return {
    completed: true,
    earnedPrKinds,
  };
}
