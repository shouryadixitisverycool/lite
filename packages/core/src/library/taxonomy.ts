import type { ExerciseKind, OpenString } from "../protocol/types.ts";

/**
 * Canonical muscle groups used across the seeded library and custom exercises.
 */
export const MUSCLES = [
  "abdominals",
  "abductors",
  "adductors",
  "biceps",
  "calves",
  "chest",
  "forearms",
  "glutes",
  "hamstrings",
  "lats",
  "lower_back",
  "middle_back",
  "neck",
  "quadriceps",
  "shoulders",
  "traps",
  "triceps",
] as const;

export type Muscle = (typeof MUSCLES)[number];

/**
 * Canonical equipment identifiers. `"barbell"`, `"dumbbell"`, and `"machine"`
 * match the keys expected by `stepSizes()` in `packages/core/src/weight.ts`.
 */
export const EQUIPMENT = [
  "barbell",
  "dumbbell",
  "machine",
  "cable",
  "kettlebell",
  "ez_bar",
  "bodyweight",
  "bands",
  "medicine_ball",
  "exercise_ball",
  "foam_roll",
  "other",
] as const;

export type Equipment = (typeof EQUIPMENT)[number];

/**
 * Canonical exercise kinds matching `ExerciseKind` in `packages/core/src/protocol/types.ts`.
 */
export const EXERCISE_KINDS = [
  "weightReps",
  "repsOnly",
  "weightedBodyweight",
  "assistedBodyweight",
  "duration",
  "weightDuration",
  "distanceDuration",
] as const satisfies readonly ExerciseKind[];

export const MUSCLE_LABELS: Readonly<Record<Muscle, string>> = {
  abdominals: "Abdominals",
  abductors: "Abductors",
  adductors: "Adductors",
  biceps: "Biceps",
  calves: "Calves",
  chest: "Chest",
  forearms: "Forearms",
  glutes: "Glutes",
  hamstrings: "Hamstrings",
  lats: "Lats",
  lower_back: "Lower Back",
  middle_back: "Middle Back",
  neck: "Neck",
  quadriceps: "Quadriceps",
  shoulders: "Shoulders",
  traps: "Traps",
  triceps: "Triceps",
};

export const EQUIPMENT_LABELS: Readonly<Record<Equipment, string>> = {
  barbell: "Barbell",
  dumbbell: "Dumbbell",
  machine: "Machine",
  cable: "Cable",
  kettlebell: "Kettlebell",
  ez_bar: "EZ Bar",
  bodyweight: "Bodyweight",
  bands: "Bands",
  medicine_ball: "Medicine Ball",
  exercise_ball: "Exercise Ball",
  foam_roll: "Foam Roller",
  other: "Other",
};

export const EXERCISE_KIND_LABELS: Readonly<Record<ExerciseKind, string>> = {
  weightReps: "Weight & Reps",
  repsOnly: "Bodyweight Reps",
  weightedBodyweight: "Weighted Bodyweight",
  assistedBodyweight: "Assisted Bodyweight",
  duration: "Duration",
  weightDuration: "Weighted Duration",
  distanceDuration: "Distance & Duration",
};

const MUSCLE_SET: ReadonlySet<string> = new Set(MUSCLES);
const EQUIPMENT_SET: ReadonlySet<string> = new Set(EQUIPMENT);
const EXERCISE_KIND_SET: ReadonlySet<string> = new Set(EXERCISE_KINDS);

export function isMuscle(value: string): value is Muscle {
  return MUSCLE_SET.has(value);
}

export function isEquipment(value: string): value is Equipment {
  return EQUIPMENT_SET.has(value);
}

export function isExerciseKind(value: string): value is ExerciseKind {
  return EXERCISE_KIND_SET.has(value);
}

function fallbackTitleCase(raw: string): string {
  const spaced = raw
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .trim();
  if (spaced.length === 0) return raw;
  return spaced
    .split(/\s+/)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
    .join(" ");
}

/** Human-readable display label for a canonical or open muscle string. */
export function muscleLabel(muscle: OpenString<Muscle>): string {
  if (isMuscle(muscle)) return MUSCLE_LABELS[muscle];
  return fallbackTitleCase(muscle);
}

/** Human-readable display label for an equipment string (or `"None"` for `null`). */
export function equipmentLabel(
  equipment: OpenString<Equipment> | null,
): string {
  if (equipment === null) return "None";
  if (isEquipment(equipment)) return EQUIPMENT_LABELS[equipment];
  return fallbackTitleCase(equipment);
}

/** Human-readable display label for an exercise kind. */
export function exerciseKindLabel(kind: OpenString<ExerciseKind>): string {
  if (isExerciseKind(kind)) return EXERCISE_KIND_LABELS[kind];
  return fallbackTitleCase(kind);
}
