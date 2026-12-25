import type {
  ExerciseKind,
  PrKind,
  SetType,
  Timestamp,
  Uuid,
} from "../protocol/types.ts";

/**
 * One CSV data row from a Hevy export, already split into raw string fields
 * by the CSV tokenizer. Values are exactly as they appear in the file:
 * untrimmed, unparsed, and `""` for an empty cell. The deterministic IDs hash
 * these raw strings, so the tokenizer must not trim or normalize them.
 *
 * `weight_lbs` and `distance_miles` are only present in exports from
 * imperial accounts (to be checked against a real export). Leave them out,
 * or set them to `""`, when the file doesn't have those columns.
 */
export interface HevyCsvRow {
  title: string;
  start_time: string;
  end_time: string;
  description: string;
  exercise_title: string;
  superset_id: string;
  exercise_notes: string;
  set_index: string;
  set_type: string;
  weight_kg: string;
  weight_lbs?: string;
  reps: string;
  distance_km: string;
  distance_miles?: string;
  duration_seconds: string;
  rpe: string;
}

/**
 * Maps a raw Hevy `exercise_title` to a library exercise ID, or `null` when
 * it has no match. `null` makes the importer use a deterministic custom
 * exercise for that title. Called once per distinct title.
 */
export type HevyExerciseMapper = (exerciseTitle: string) => Uuid | null;

/** What the PR hooks see for one imported set. */
export interface ImportedSetForPr {
  setId: Uuid;
  workoutId: Uuid;
  entryId: Uuid;
  exerciseId: Uuid;
  /** Kind of the custom exercise, or `null` for a library exercise (look it up in the library). */
  customExerciseKind: ExerciseKind | null;
  workoutStartedAt: Timestamp;
  completedAt: Timestamp;
  type: SetType;
  weightG: number | null;
  reps: number | null;
  durationS: number | null;
  distanceM: number | null;
  rpe: number | null;
}

/** A PR flag change for an existing set, returned by the recompute hook. */
export interface PrKindsUpdate {
  setId: Uuid;
  prKinds: readonly PrKind[];
}

export type HevyImportPhase = "writing" | "recomputing" | "done";

export interface HevyImportProgress {
  phase: HevyImportPhase;
  /** Workouts this run will try to write (after the skip rules). */
  workoutsTotal: number;
  /** Workouts handled so far: written, or skipped because they appeared locally mid-run. */
  workoutsDone: number;
  workoutsImported: number;
  setsImported: number;
}

/** Counts the import screen shows before the user starts the import. */
export interface HevyImportCounts {
  /** Distinct workouts found in the file. */
  workoutsInFile: number;
  /**
   * Workouts that can't be imported: `start_time` doesn't parse, or the
   * workout's ID collides with an earlier workout in the file (the name joins
   * fields with colons; see docs/sync/import.md).
   */
  unreadable: number;
  /** Already on this device (imported before, from this file or another one). */
  alreadyImported: number;
  /**
   * Workouts the server reported deleted on an earlier import
   * (`hevyDeletedSkippedIds`). Never re-sent.
   */
  deletedBefore: number;
  /**
   * Workouts that start at or after the first workout logged in lite.
   * Skipped unless the user turns on the include switch.
   */
  afterFirstLiteWorkout: number;
  /** Workouts that will be written with the include switch off. */
  toImport: number;
  /** Workouts that will be written with the include switch on. */
  toImportIncludingAfterFirstLiteWorkout: number;
  /** `startedAt` of the user's first lite workout, or `null` if there is none. */
  firstLiteWorkoutStartedAt: Timestamp | null;
}

/** An assisted exercise with added weight in the file. Hevy has no sign for help, so only the person knows. */
export interface HevyMaybeHelp {
  exerciseId: Uuid;
  /** The raw `exercise_title`. */
  title: string;
  /** Its newest such set, as an example. One that needs the include switch only when they all do. */
  weightG: number;
  reps: number | null;
  /** All its workouts are after the first lite one, so they need the include switch. */
  onlyAfterFirstLiteWorkout: boolean;
}

export interface HevyImportResult {
  includedAfterFirstLiteWorkout: boolean;
  workoutsImported: number;
  entriesImported: number;
  setsImported: number;
  customExercisesCreated: number;
  /** Custom exercises that already existed locally and were reused with no op sent. */
  customExercisesReused: number;
  skippedAlreadyImported: number;
  skippedDeletedBefore: number;
  skippedAfterFirstLiteWorkout: number;
  skippedUnreadable: number;
  /** Outbox ops appended by this run, including PR patches. */
  opsAppended: number;
  /** PR patches appended by the recompute pass. */
  prPatches: number;
  transactions: number;
}
