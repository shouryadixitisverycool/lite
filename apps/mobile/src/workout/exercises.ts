import { libraryExerciseId, type Uuid } from "@lite/core";

export interface Exercise {
  id: Uuid;
  name: string;
  equipment: string;
}

// shortcut: a hardcoded handful until core ships the seeded library (packages/core/library/exercises.json, docs/sync/data-model.md). IDs use the library's formula, so sets logged now point at the right exercise later.
export const EXERCISES: readonly Exercise[] = (
  [
    ["Barbell_Squat", "Squat", "barbell"],
    ["Barbell_Bench_Press_-_Medium_Grip", "Bench press", "barbell"],
    ["Barbell_Deadlift", "Deadlift", "barbell"],
    ["Standing_Military_Press", "Overhead press", "barbell"],
    ["Bent_Over_Barbell_Row", "Barbell row", "barbell"],
    ["Pullups", "Pull-up", "body only"],
    ["Dumbbell_Bicep_Curl", "Dumbbell curl", "dumbbell"],
    ["Leg_Press", "Leg press", "machine"],
  ] as const
).map(([source, name, equipment]) => ({
  id: libraryExerciseId(source),
  name,
  equipment,
}));

export function exerciseById(id: Uuid): Exercise | undefined {
  return EXERCISES.find((e) => e.id === id);
}
