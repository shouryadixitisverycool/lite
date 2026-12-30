import { getLibraryExercise } from "../library/catalog.ts";
import { isExerciseKind } from "../library/taxonomy.ts";
import {
  MAX_OP_FIELDS_BYTES,
  MAX_ROUTINE_EXERCISES,
  MAX_ROUTINE_SETS_PER_EXERCISE,
} from "../protocol/constants.ts";
import type {
  ExerciseKind,
  RoutineCreateFields,
  RoutineExerciseTemplate,
  SetType,
  Timestamp,
  Uuid,
} from "../protocol/types.ts";
import { utf8ByteLength } from "../protocol/utf8.ts";
import type { SqlDatabase } from "../sqlite/driver.ts";
import { readExerciseSetting } from "../sqlite/exercise-settings.ts";
import { readCustomExercises } from "../sqlite/exercises.ts";
import {
  type LocalWriter,
  newWorkoutPrivacy,
  type StoredCustomExercise,
  type StoredExerciseEntry,
  type StoredWorkout,
  type StoredWorkoutSet,
  type SyncStoreTx,
} from "../sync/store.ts";
import { groupSets } from "./drops.ts";
import { readStartingSides } from "./exercise-settings.ts";
import { compareByPosition } from "./order.ts";
import {
  buildRightSides,
  planEven,
  planFromLogged,
  routineLeftLift,
  routineRightLift,
} from "./planned-sides.ts";
import { computeNextRoutinePosition } from "./routines.ts";
import { canHaveSides } from "./set-actions.ts";
import {
  applySidePatch,
  chooseSides,
  hasTwoSides,
  isAnySideLogged,
  type SplitFields,
} from "./split-sets.ts";

const VALID_SET_TYPES: ReadonlySet<string> = new Set<SetType>([
  "normal",
  "warmup",
  "drop",
  "failure",
]);

function normalizeSetType(type: string): SetType {
  return VALID_SET_TYPES.has(type) ? (type as SetType) : "normal";
}

function normalizeExerciseKind(kind: string): ExerciseKind {
  return isExerciseKind(kind) ? kind : "weightReps";
}

function normalizeCustomExerciseKey(name: string, kind: string): string {
  return `${kind}\0${name.trim().replace(/\s+/g, " ").toLowerCase()}`;
}

/**
 * Thrown when starting or copying into a new active workout while `ownerId`
 * already has an active (unfinished) workout.
 */
export class ActiveWorkoutExistsError extends Error {
  readonly code = "ACTIVE_WORKOUT_EXISTS" as const;
  readonly existingWorkoutId: Uuid;

  constructor(existingWorkoutId: Uuid, message?: string) {
    super(
      message ??
        `Cannot copy workout: an active workout (${existingWorkoutId}) is already in progress`,
    );
    this.name = "ActiveWorkoutExistsError";
    this.existingWorkoutId = existingWorkoutId;
  }
}

/**
 * Thrown when the source workout to copy or save as a routine does not exist.
 */
export class SourceWorkoutNotFoundError extends Error {
  readonly code = "SOURCE_WORKOUT_NOT_FOUND" as const;
  readonly sourceWorkoutId: Uuid;

  constructor(sourceWorkoutId: Uuid) {
    super(`Source workout ${sourceWorkoutId} not found`);
    this.name = "SourceWorkoutNotFoundError";
    this.sourceWorkoutId = sourceWorkoutId;
  }
}

/**
 * Thrown when the source workout has no entries with at least one completed set.
 */
export class EmptySourceWorkoutError extends Error {
  readonly code = "EMPTY_SOURCE_WORKOUT" as const;
  readonly sourceWorkoutId: Uuid;

  constructor(sourceWorkoutId: Uuid) {
    super(`Source workout ${sourceWorkoutId} has no completed sets`);
    this.name = "EmptySourceWorkoutError";
    this.sourceWorkoutId = sourceWorkoutId;
  }
}

export interface CopyFriendWorkoutOptions {
  /** Owner starting the new active workout (must match `writer`'s owner). */
  ownerId: Uuid;
  sourceWorkoutId: Uuid;
  /** ID for the newly created active workout. */
  workoutId: Uuid;
  startedAt: Timestamp;
  /** Optional override for the new workout's title; defaults to source title. */
  title?: string;
  /** ID generator for created entries, sets, and any cloned custom exercises. */
  nextId: () => Uuid;
  /** Hide the workout from friends from the start. Defaults to the owner's setting. */
  private?: boolean | undefined;
}

export interface CopyFriendWorkoutResult {
  workoutId: Uuid;
  entryCount: number;
  setCount: number;
  /**
   * Map from foreign source custom exercise IDs to the resolved `ownerId`
   * custom exercise IDs (either freshly cloned or matched to an existing
   * unarchived custom exercise with identical normalized name and kind).
   */
  exerciseIdMap: Record<Uuid, Uuid>;
  /** IDs of newly cloned custom exercises created under `ownerId`. */
  clonedCustomExerciseIds: Uuid[];
  /**
   * IDs of pre-existing unarchived `ownerId` custom exercises reused instead of
   * cloning (strictly disjoint from `clonedCustomExerciseIds`).
   */
  reusedCustomExerciseIds: Uuid[];
  /**
   * Source exercise IDs found in neither the seeded library nor local
   * `custom_exercises` (e.g. a library exercise added in a newer app version,
   * or an unsynced foreign custom exercise), preserved as-is.
   */
  unresolvedExerciseIds: Uuid[];
}

export interface SaveFriendWorkoutAsRoutineOptions {
  /** Owner creating the routine (must match `writer`'s owner). */
  ownerId: Uuid;
  sourceWorkoutId: Uuid;
  /** ID for the newly created routine. */
  routineId: Uuid;
  /** Optional override for the routine name; defaults to source workout title. */
  name?: string;
  /** Target routine folder ID, or `null` / omitted for unfiled routines. */
  folderId?: Uuid | null;
  /** ID generator for any cloned custom exercises. */
  nextId: () => Uuid;
}

export interface SaveFriendWorkoutAsRoutineResult {
  routineId: Uuid;
  position: number;
  exerciseCount: number;
  setCount: number;
  /** Number of completed source entries omitted due to `MAX_ROUTINE_EXERCISES` or `MAX_OP_FIELDS_BYTES`. */
  truncatedExerciseCount: number;
  /** Number of completed sets omitted across kept/trimmed entries due to `MAX_ROUTINE_SETS_PER_EXERCISE` or `MAX_OP_FIELDS_BYTES`. */
  truncatedSetCount: number;
  /**
   * Map from foreign source custom exercise IDs to the resolved `ownerId`
   * custom exercise IDs (either freshly cloned or matched to an existing
   * unarchived custom exercise with identical normalized name and kind).
   */
  exerciseIdMap: Record<Uuid, Uuid>;
  /** IDs of newly cloned custom exercises created under `ownerId`. */
  clonedCustomExerciseIds: Uuid[];
  /**
   * IDs of pre-existing unarchived `ownerId` custom exercises reused instead of
   * cloning (strictly disjoint from `clonedCustomExerciseIds`).
   */
  reusedCustomExerciseIds: Uuid[];
  /**
   * Source exercise IDs found in neither the seeded library nor local
   * `custom_exercises`, preserved as-is.
   */
  unresolvedExerciseIds: Uuid[];
}

interface CompletedSourceEntry {
  entry: StoredExerciseEntry;
  sets: StoredWorkoutSet[];
}

interface LoadedSourceWorkout {
  workout: StoredWorkout;
  entries: CompletedSourceEntry[];
}

async function loadCompletedSourceWorkout(
  tx: SyncStoreTx,
  sourceWorkoutId: Uuid,
): Promise<LoadedSourceWorkout> {
  const workout = await tx.getWorkout(sourceWorkoutId);
  if (!workout) {
    throw new SourceWorkoutNotFoundError(sourceWorkoutId);
  }

  const [rawEntries, rawSets] = await Promise.all([
    tx.listEntriesByWorkout(sourceWorkoutId),
    tx.listSetsByWorkout(sourceWorkoutId),
  ]);

  const completedSetsByEntry = new Map<Uuid, StoredWorkoutSet[]>();
  for (const set of rawSets) {
    if (!isAnySideLogged(set)) continue;
    const list = completedSetsByEntry.get(set.entryId);
    if (list) {
      list.push(set);
    } else {
      completedSetsByEntry.set(set.entryId, [set]);
    }
  }

  const sortedEntries = [...rawEntries].sort(compareByPosition);
  const entries: CompletedSourceEntry[] = [];
  for (const entry of sortedEntries) {
    const sets = completedSetsByEntry.get(entry.id);
    if (!sets || sets.length === 0) continue;
    sets.sort(compareByPosition);
    entries.push({ entry, sets });
  }

  if (entries.length === 0) {
    throw new EmptySourceWorkoutError(sourceWorkoutId);
  }

  return { workout, entries };
}

interface CustomExerciseResolution {
  resolve: (exerciseId: Uuid) => Promise<Uuid>;
  exerciseIdMap: Record<Uuid, Uuid>;
  clonedCustomExerciseIds: Uuid[];
  reusedCustomExerciseIds: Uuid[];
  unresolvedExerciseIds: Uuid[];
}

/**
 * Resolves exercise IDs for `ownerId` during a workout copy or routine save.
 *
 * - Seeded library exercises (`getLibraryExercise(id) !== null`) are kept as-is.
 * - Custom exercises already owned by `ownerId` are kept as-is.
 * - Unknown IDs with no `custom_exercises` row (e.g. a future library exercise)
 *   are kept as-is and recorded in `unresolvedExerciseIds`.
 * - Foreign custom exercises are mapped to an existing unarchived `ownerId`
 *   custom exercise with matching normalized `(name, raw kind)` when present;
 *   otherwise cloned into `ownerId`'s catalog via `writer.createCustomExercise`
 *   (falling back to `"weightReps"` only if the source `kind` is an unrecognized
 *   future string) so the copied workout or routine survives even if the friend
 *   later unfriends.
 * - Repeated references within the same copy are deduplicated.
 */
function createCustomExerciseResolver(
  tx: SyncStoreTx,
  writer: LocalWriter,
  db: SqlDatabase,
  ownerId: Uuid,
  nextId: () => Uuid,
): CustomExerciseResolution {
  const resolvedBySourceId = new Map<Uuid, Uuid>();
  const exerciseIdMap: Record<Uuid, Uuid> = {};
  const clonedCustomExerciseIds: Uuid[] = [];
  const reusedCustomExerciseIds: Uuid[] = [];
  const unresolvedExerciseIds: Uuid[] = [];
  const clonedSet = new Set<Uuid>();
  const reusedSet = new Set<Uuid>();
  const unresolvedSet = new Set<Uuid>();

  let ownerCustomByKey: Map<string, StoredCustomExercise> | null = null;

  async function ensureOwnerCustomIndex(): Promise<
    Map<string, StoredCustomExercise>
  > {
    if (ownerCustomByKey !== null) return ownerCustomByKey;
    const existing = await readCustomExercises(db, ownerId, {
      includeArchived: false,
    });
    const map = new Map<string, StoredCustomExercise>();
    for (const ex of existing) {
      const key = normalizeCustomExerciseKey(ex.name, ex.kind);
      if (!map.has(key)) {
        map.set(key, ex);
      }
    }
    ownerCustomByKey = map;
    return map;
  }

  async function resolve(exerciseId: Uuid): Promise<Uuid> {
    if (getLibraryExercise(exerciseId) !== null) {
      return exerciseId;
    }

    const cached = resolvedBySourceId.get(exerciseId);
    if (cached !== undefined) {
      return cached;
    }

    const sourceCustom = await tx.getCustomExercise(exerciseId);
    if (!sourceCustom) {
      resolvedBySourceId.set(exerciseId, exerciseId);
      if (!unresolvedSet.has(exerciseId)) {
        unresolvedSet.add(exerciseId);
        unresolvedExerciseIds.push(exerciseId);
      }
      return exerciseId;
    }
    if (sourceCustom.ownerId === ownerId) {
      resolvedBySourceId.set(exerciseId, exerciseId);
      return exerciseId;
    }

    // Match against raw kind so an unknown future kind never falsely matches an
    // existing exercise of a different kind.
    const lookupKey = normalizeCustomExerciseKey(
      sourceCustom.name,
      sourceCustom.kind,
    );
    const ownerIndex = await ensureOwnerCustomIndex();
    const reusable = ownerIndex.get(lookupKey);
    if (reusable) {
      resolvedBySourceId.set(exerciseId, reusable.id);
      exerciseIdMap[exerciseId] = reusable.id;
      if (!clonedSet.has(reusable.id) && !reusedSet.has(reusable.id)) {
        reusedSet.add(reusable.id);
        reusedCustomExerciseIds.push(reusable.id);
      }
      return reusable.id;
    }

    const normalizedKind = normalizeExerciseKind(sourceCustom.kind);
    const clonedId = nextId();
    await writer.createCustomExercise(tx, clonedId, {
      name: sourceCustom.name,
      kind: normalizedKind,
      equipment: sourceCustom.equipment,
      primaryMuscles: [...sourceCustom.primaryMuscles],
      secondaryMuscles: [...sourceCustom.secondaryMuscles],
      archived: false,
      sides: sourceCustom.sides,
    });
    const written = await tx.getCustomExercise(clonedId);
    if (written && written.ownerId !== ownerId) {
      throw new Error(
        `writer owner (${written.ownerId}) does not match options.ownerId (${ownerId})`,
      );
    }

    const clonedRow: StoredCustomExercise = {
      id: clonedId,
      ownerId,
      updatedAt: null,
      name: sourceCustom.name,
      kind: normalizedKind,
      equipment: sourceCustom.equipment,
      primaryMuscles: [...sourceCustom.primaryMuscles],
      secondaryMuscles: [...sourceCustom.secondaryMuscles],
      archived: false,
      sides: sourceCustom.sides,
      syncError: false,
    };
    ownerIndex.set(lookupKey, clonedRow);
    const normalizedKey = normalizeCustomExerciseKey(
      sourceCustom.name,
      normalizedKind,
    );
    if (!ownerIndex.has(normalizedKey)) {
      ownerIndex.set(normalizedKey, clonedRow);
    }
    resolvedBySourceId.set(exerciseId, clonedId);
    exerciseIdMap[exerciseId] = clonedId;
    clonedSet.add(clonedId);
    clonedCustomExerciseIds.push(clonedId);
    return clonedId;
  }

  return {
    resolve,
    exerciseIdMap,
    clonedCustomExerciseIds,
    reusedCustomExerciseIds,
    unresolvedExerciseIds,
  };
}

/**
 * Copies completed entries and sets from `sourceWorkoutId` into a brand-new
 * active (unfinished) workout for `ownerId`.
 *
 * Refuses with {@link ActiveWorkoutExistsError} if `ownerId` already has an
 * unfinished workout. All copied sets start as planned/uncompleted
 * (`completedAt: null`, `prKinds: []`). Any foreign custom exercises are cloned
 * (or matched to an existing unarchived custom exercise with identical
 * normalized name + kind) under `ownerId` so the workout survives an unfriend.
 * Entries count volume the way `ownerId` does the exercise, not the source's.
 * Sets keep the source's left and right unless `ownerId` has set how they do it.
 */
export async function copyFriendWorkoutToActiveWorkout(
  tx: SyncStoreTx,
  writer: LocalWriter,
  db: SqlDatabase,
  options: CopyFriendWorkoutOptions,
): Promise<CopyFriendWorkoutResult> {
  const { ownerId, sourceWorkoutId, workoutId, startedAt, nextId } = options;

  const activeRow = await db.get<{ id: string }>(
    "SELECT id FROM workouts INDEXED BY workouts_owner_in_progress WHERE owner_id = ? AND finished_at IS NULL ORDER BY started_at_ms DESC, id DESC LIMIT 1",
    [ownerId],
  );
  if (activeRow) {
    throw new ActiveWorkoutExistsError(String(activeRow.id));
  }

  const { workout: sourceWorkout, entries } = await loadCompletedSourceWorkout(
    tx,
    sourceWorkoutId,
  );

  const resolver = createCustomExerciseResolver(
    tx,
    writer,
    db,
    ownerId,
    nextId,
  );
  const resolvedExercises: Array<{
    exerciseId: Uuid;
    source: CompletedSourceEntry;
  }> = [];
  for (const source of entries) {
    const exerciseId = await resolver.resolve(source.entry.exerciseId);
    resolvedExercises.push({ exerciseId, source });
  }

  await writer.createWorkout(tx, workoutId, {
    title: options.title ?? sourceWorkout.title,
    notes: null,
    startedAt,
    finishedAt: null,
    routineId: null,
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
  for (let entryPos = 0; entryPos < resolvedExercises.length; entryPos++) {
    const item = resolvedExercises[entryPos];
    if (!item) continue;
    // The owner's own way, never the friend's: `sides` says how the person
    // logging counts their sets.
    const start = await readStartingSides(tx, db, {
      ownerId,
      exerciseId: item.exerciseId,
    });
    const { sides } = start;
    const entryId = nextId();
    await writer.createEntry(tx, entryId, {
      workoutId,
      exerciseId: item.exerciseId,
      position: entryPos,
      supersetGroup: item.source.entry.supersetGroup,
      restSeconds: item.source.entry.restSeconds,
      notes: null,
      ...(sides !== null ? { sides } : {}),
    });

    const splittable = await canHaveSides(tx, item.exerciseId);
    const plan = (set: StoredWorkoutSet, type: string): SplitFields => {
      // A logged drop can have sides. Its plan is even, as from a routine.
      if (!splittable || type === "drop") return planEven(set);
      const copied = planFromLogged(set);
      // What the owner set on the exercise beats the friend's layout.
      return start.saved
        ? applySidePatch(copied, chooseSides(copied, start.layout))
        : copied;
    };
    for (let setPos = 0; setPos < item.source.sets.length; setPos++) {
      const sourceSet = item.source.sets[setPos];
      if (!sourceSet) continue;
      const type = normalizeSetType(sourceSet.type);
      await writer.createSet(tx, nextId(), {
        workoutId,
        entryId,
        position: setPos,
        type,
        ...plan(sourceSet, type),
        durationS: sourceSet.durationS,
        distanceM: sourceSet.distanceM,
        rpe: null,
        prKinds: [],
      });
      setCount++;
    }
  }

  return {
    workoutId,
    entryCount: resolvedExercises.length,
    setCount,
    exerciseIdMap: resolver.exerciseIdMap,
    clonedCustomExerciseIds: resolver.clonedCustomExerciseIds,
    reusedCustomExerciseIds: resolver.reusedCustomExerciseIds,
    unresolvedExerciseIds: resolver.unresolvedExerciseIds,
  };
}

// Placeholder 36-char UUID matching the exact JSON byte length of any cloned
// UUID so `MAX_OP_FIELDS_BYTES` truncation runs before cloning custom exercises.
const PLACEHOLDER_UUID: Uuid = "00000000-0000-0000-0000-000000000000";

function trimRoutineExercisesToByteBudget(
  baseFields: Omit<RoutineCreateFields, "exercises">,
  exercises: RoutineExerciseTemplate[],
): void {
  // Measure using placeholder UUIDs of standard 36-char length (or actual ID if
  // longer) so cloning a custom exercise cannot grow the payload past the cap.
  const measureAll = (): number =>
    utf8ByteLength(
      JSON.stringify({
        ...baseFields,
        exercises: exercises.map((ex) => ({
          ...ex,
          exerciseId:
            ex.exerciseId.length >= PLACEHOLDER_UUID.length
              ? ex.exerciseId
              : PLACEHOLDER_UUID,
        })),
      }),
    );

  let currentBytes = measureAll();
  while (exercises.length > 0 && currentBytes > MAX_OP_FIELDS_BYTES) {
    const last = exercises[exercises.length - 1];
    if (!last) break;
    if (last.sets.length > 1) {
      const removedSet = last.sets.pop();
      // Removing a non-first set removes `,<setJson>` from the JSON array.
      currentBytes -= utf8ByteLength(JSON.stringify(removedSet)) + 1;
    } else {
      const removedExercise = exercises.pop();
      if (removedExercise) {
        const placeholderEx = {
          ...removedExercise,
          exerciseId:
            removedExercise.exerciseId.length >= PLACEHOLDER_UUID.length
              ? removedExercise.exerciseId
              : PLACEHOLDER_UUID,
        };
        const commaBytes = exercises.length > 0 ? 1 : 0;
        currentBytes -=
          utf8ByteLength(JSON.stringify(placeholderEx)) + commaBytes;
      }
    }
  }
}

/**
 * Saves completed entries and sets from `sourceWorkoutId` as a new routine
 * owned by `ownerId`.
 *
 * Respects all protocol limits (`MAX_ROUTINE_EXERCISES` exercises,
 * `MAX_ROUTINE_SETS_PER_EXERCISE` sets per exercise, and `MAX_OP_FIELDS_BYTES`
 * serialized payload size) by truncating excess trailing items before cloning
 * custom exercises and returning the truncated counts. Any foreign custom
 * exercises referenced by kept entries are cloned (or reused by normalized
 * name + kind) under `ownerId` so the routine survives an unfriend.
 */
export async function saveFriendWorkoutAsRoutine(
  tx: SyncStoreTx,
  writer: LocalWriter,
  db: SqlDatabase,
  options: SaveFriendWorkoutAsRoutineOptions,
): Promise<SaveFriendWorkoutAsRoutineResult> {
  const { ownerId, sourceWorkoutId, routineId, nextId } = options;
  const folderId = options.folderId ?? null;

  const { workout: sourceWorkout, entries } = await loadCompletedSourceWorkout(
    tx,
    sourceWorkoutId,
  );

  const position = await computeNextRoutinePosition(db, ownerId, folderId);

  const routineName = options.name ?? sourceWorkout.title;
  const keptEntries = entries.slice(0, MAX_ROUTINE_EXERCISES);

  const draftExercises: RoutineExerciseTemplate[] = [];
  for (const item of keptEntries) {
    const keptSets = item.sets.slice(0, MAX_ROUTINE_SETS_PER_EXERCISE);
    draftExercises.push({
      exerciseId: item.entry.exerciseId,
      supersetGroup: item.entry.supersetGroup,
      restSeconds: item.entry.restSeconds,
      notes: null,
      sets: keptSets.map((set) => ({
        type: normalizeSetType(set.type),
        ...routineLeftLift(set),
        durationS: set.durationS,
        distanceM: set.distanceM,
      })),
    });
  }

  trimRoutineExercisesToByteBudget(
    {
      name: routineName,
      folderId,
      position,
      notes: null,
    },
    draftExercises,
  );

  const truncatedExerciseCount = entries.length - draftExercises.length;
  let truncatedSetCount = 0;
  for (let i = 0; i < draftExercises.length; i++) {
    truncatedSetCount +=
      (keptEntries[i]?.sets.length ?? 0) -
      (draftExercises[i]?.sets.length ?? 0);
  }

  const resolver = createCustomExerciseResolver(
    tx,
    writer,
    db,
    ownerId,
    nextId,
  );

  const exercises: RoutineExerciseTemplate[] = [];
  let setCount = 0;
  // The exercises to plan left and right, under their resolved IDs. A planned
  // split wins over the setting, so one that disagrees stays out. So does an
  // exercise with only one-sided sets, because a routine can't plan those. Next
  // to a set with both sides, a one-sided one is a skipped side.
  const split = new Set<Uuid>();
  for (const [i, draft] of draftExercises.entries()) {
    const exerciseId = await resolver.resolve(draft.exerciseId);
    setCount += groupSets(draft.sets).length;
    if ((keptEntries[i]?.sets ?? []).some(hasTwoSides)) {
      const doneAs = await readExerciseSetting(db, { ownerId, exerciseId });
      if (doneAs === null || doneAs === "leftRight") split.add(exerciseId);
    }
    exercises.push({
      ...draft,
      exerciseId,
    });
  }

  await writer.createRoutine(tx, routineId, {
    name: routineName,
    folderId,
    position,
    notes: null,
    exercises,
    rightSides: buildRightSides(
      exercises.map(({ exerciseId, sets }, i) => ({
        exerciseId,
        sets,
        // Only the sets that weren't cut.
        rights: split.has(exerciseId)
          ? (keptEntries[i]?.sets ?? []).map(routineRightLift)
          : [],
      })),
    ),
  });
  const createdRoutine = await tx.getRoutine(routineId);
  if (createdRoutine && createdRoutine.ownerId !== ownerId) {
    throw new Error(
      `writer owner (${createdRoutine.ownerId}) does not match options.ownerId (${ownerId})`,
    );
  }

  return {
    routineId,
    position,
    exerciseCount: exercises.length,
    setCount,
    truncatedExerciseCount,
    truncatedSetCount,
    exerciseIdMap: resolver.exerciseIdMap,
    clonedCustomExerciseIds: resolver.clonedCustomExerciseIds,
    reusedCustomExerciseIds: resolver.reusedCustomExerciseIds,
    unresolvedExerciseIds: resolver.unresolvedExerciseIds,
  };
}
