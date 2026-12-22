import rawLibrary from "../../library/exercises.json" with { type: "json" };
import type {
  ExerciseKind,
  OpenString,
  Sides,
  Uuid,
} from "../protocol/types.ts";
import type { StoredCustomExercise } from "../sync/store.ts";
import type { Equipment, Muscle } from "./taxonomy.ts";

export interface LibraryExercise {
  readonly id: Uuid;
  readonly name: string;
  readonly kind: ExerciseKind;
  readonly equipment: Equipment | null;
  readonly primaryMuscles: readonly Muscle[];
  readonly secondaryMuscles: readonly Muscle[];
  readonly instructions: readonly string[];
  readonly hidden?: boolean;
  /** Present only when it is 2. Missing means 1. */
  readonly sides?: 2;
}

export interface ExerciseLibraryFile {
  readonly libraryVersion: number;
  readonly exercises: readonly LibraryExercise[];
}

export type ExerciseSource = "library" | "custom";

/**
 * Unified representation of either a seeded library exercise or a user's
 * custom exercise, suitable for exercise pickers, detail sheets, and search.
 */
export interface ExerciseItem {
  readonly id: Uuid;
  readonly name: string;
  readonly kind: OpenString<ExerciseKind>;
  readonly equipment: OpenString<Equipment> | null;
  readonly primaryMuscles: readonly OpenString<Muscle>[];
  readonly secondaryMuscles: readonly OpenString<Muscle>[];
  readonly instructions: readonly string[];
  readonly source: ExerciseSource;
  readonly archived: boolean;
  readonly hidden: boolean;
  /** The exercise's default. An entry can override it. */
  readonly sides: Sides;
}

/** Alias for {@link ExerciseItem}. */
export type ExerciseSummary = ExerciseItem;

export interface MergeExerciseCatalogOptions {
  /** Include archived custom exercises. Defaults to `false`. */
  includeArchived?: boolean | undefined;
  /** Include hidden library exercises. Defaults to `false`. */
  includeHidden?: boolean | undefined;
}

export type CustomExerciseLookup =
  readonly StoredCustomExercise[] | ReadonlyMap<Uuid, StoredCustomExercise>;

const libraryFile = rawLibrary as unknown as ExerciseLibraryFile;

export const EXERCISE_LIBRARY_VERSION: number = libraryFile.libraryVersion;

/** Every exercise in the seeded library, including entries marked `hidden`. */
export const ALL_LIBRARY_EXERCISES: readonly LibraryExercise[] =
  libraryFile.exercises;

/** Visible seeded library exercises (excludes entries marked `hidden: true`). */
export const LIBRARY_EXERCISES: readonly LibraryExercise[] =
  ALL_LIBRARY_EXERCISES.filter((exercise) => exercise.hidden !== true);

let libraryByIdCache: ReadonlyMap<Uuid, LibraryExercise> | null = null;
let libraryItemsAllCache: readonly ExerciseItem[] | null = null;
let libraryItemsVisibleCache: readonly ExerciseItem[] | null = null;
let libraryItemByIdCache: ReadonlyMap<Uuid, ExerciseItem> | null = null;

function getLibraryById(): ReadonlyMap<Uuid, LibraryExercise> {
  if (libraryByIdCache === null) {
    libraryByIdCache = new Map(
      ALL_LIBRARY_EXERCISES.map((exercise) => [exercise.id, exercise]),
    );
  }
  return libraryByIdCache;
}

function getLibraryItemsAll(): readonly ExerciseItem[] {
  if (libraryItemsAllCache === null) {
    libraryItemsAllCache = ALL_LIBRARY_EXERCISES.map(libraryExerciseToItem);
  }
  return libraryItemsAllCache;
}

function getLibraryItemsVisible(): readonly ExerciseItem[] {
  if (libraryItemsVisibleCache === null) {
    libraryItemsVisibleCache = getLibraryItemsAll().filter(
      (item) => !item.hidden,
    );
  }
  return libraryItemsVisibleCache;
}

function getLibraryItemById(): ReadonlyMap<Uuid, ExerciseItem> {
  if (libraryItemByIdCache === null) {
    libraryItemByIdCache = new Map(
      getLibraryItemsAll().map((item) => [item.id, item]),
    );
  }
  return libraryItemByIdCache;
}

/**
 * Looks up a seeded library exercise by UUID in O(1), including hidden entries
 * so historical workouts continue to resolve.
 */
export function getLibraryExercise(id: Uuid): LibraryExercise | null {
  return getLibraryById().get(id) ?? null;
}

let timedLibraryIdsCache: readonly Uuid[] | null = null;

/** IDs of the seeded exercises logged as one time (kind `duration`), hidden ones included. */
export function getTimedLibraryExerciseIds(): readonly Uuid[] {
  timedLibraryIdsCache ??= Array.from(getLibraryById().values())
    .filter((e) => e.kind === "duration")
    .map((e) => e.id);
  return timedLibraryIdsCache;
}

/**
 * Looks up a seeded library exercise's name by UUID in O(1), including hidden
 * entries. Returns `null` when `id` is not in the library.
 */
export function getLibraryExerciseName(id: Uuid): string | null {
  return getLibraryById().get(id)?.name ?? null;
}

export function libraryExerciseToItem(exercise: LibraryExercise): ExerciseItem {
  return {
    id: exercise.id,
    name: exercise.name,
    kind: exercise.kind,
    equipment: exercise.equipment,
    primaryMuscles: exercise.primaryMuscles,
    secondaryMuscles: exercise.secondaryMuscles,
    instructions: exercise.instructions,
    source: "library",
    archived: false,
    hidden: exercise.hidden === true,
    sides: exercise.sides ?? 1,
  };
}

export function customExerciseToItem(
  exercise: StoredCustomExercise,
): ExerciseItem {
  return {
    id: exercise.id,
    name: exercise.name,
    kind: exercise.kind,
    equipment: exercise.equipment,
    primaryMuscles: exercise.primaryMuscles,
    secondaryMuscles: exercise.secondaryMuscles,
    instructions: [],
    source: "custom",
    archived: exercise.archived,
    hidden: false,
    sides: exercise.sides,
  };
}

function compareByName(a: ExerciseItem, b: ExerciseItem): number {
  const aLower = a.name.toLowerCase();
  const bLower = b.name.toLowerCase();
  if (aLower !== bLower) return aLower < bLower ? -1 : 1;
  if (a.name !== b.name) return a.name < b.name ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * Merges the seeded library with a user's custom exercises into a single
 * alphabetically sorted list. Excludes hidden library exercises and archived
 * custom exercises by default. Library entries take precedence if an ID
 * collides.
 */
export function mergeExerciseCatalog(
  customExercises: readonly StoredCustomExercise[] = [],
  options: MergeExerciseCatalogOptions = {},
): ExerciseItem[] {
  const includeArchived = options.includeArchived === true;
  const includeHidden = options.includeHidden === true;

  const base = includeHidden ? getLibraryItemsAll() : getLibraryItemsVisible();
  const libraryById = getLibraryById();
  const customItems: ExerciseItem[] = [];
  for (const custom of customExercises) {
    if (!includeArchived && custom.archived) continue;
    if (libraryById.has(custom.id)) continue;
    customItems.push(customExerciseToItem(custom));
  }

  if (customItems.length === 0) {
    return [...base];
  }
  return [...base, ...customItems].sort(compareByName);
}

function isCustomExerciseMap(
  value: CustomExerciseLookup | Readonly<Record<Uuid, string>>,
): value is ReadonlyMap<Uuid, StoredCustomExercise> {
  return value instanceof Map;
}

export function findCustomExercise(
  id: Uuid,
  customExercises: CustomExerciseLookup | undefined,
): StoredCustomExercise | null {
  if (!customExercises) return null;
  if (!Array.isArray(customExercises)) {
    return (
      (customExercises as ReadonlyMap<Uuid, StoredCustomExercise>).get(id) ??
      null
    );
  }
  for (const custom of customExercises) {
    if (custom.id === id) return custom;
  }
  return null;
}

/**
 * Resolves any exercise by ID: checks the seeded library first (including
 * hidden entries), then the provided custom exercises (including archived
 * entries), then returns `null`.
 */
export function resolveExercise(
  id: Uuid,
  customExercises?: CustomExerciseLookup,
): ExerciseItem | null {
  const libraryItem = getLibraryItemById().get(id);
  if (libraryItem) return libraryItem;
  const custom = findCustomExercise(id, customExercises);
  return custom ? customExerciseToItem(custom) : null;
}

/**
 * Resolves any exercise's display name by ID: checks the seeded library first
 * (including hidden entries), then custom exercises or a custom-name map
 * (such as `FriendsOverview.customExerciseNames`), then returns `null`.
 */
export function resolveExerciseName(
  id: Uuid,
  customExercises?: CustomExerciseLookup | Readonly<Record<Uuid, string>>,
): string | null {
  const libraryName = getLibraryExerciseName(id);
  if (libraryName !== null) return libraryName;
  if (!customExercises) return null;
  if (isCustomExerciseMap(customExercises)) {
    return customExercises.get(id)?.name ?? null;
  }
  if (Array.isArray(customExercises)) {
    return findCustomExercise(id, customExercises)?.name ?? null;
  }
  const map = customExercises as Readonly<Record<Uuid, string>>;
  return Object.hasOwn(map, id) ? (map[id] ?? null) : null;
}
