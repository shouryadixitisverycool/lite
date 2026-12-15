import type { HevyCsvRow } from "./types.ts";

/**
 * Test support, not exported from the package: builds Hevy rows with
 * defaults so a test only spells out the columns it cares about.
 */
export function hevyRow(overrides: Partial<HevyCsvRow> = {}): HevyCsvRow {
  return {
    title: "Push Day",
    start_time: "2024-01-15 07:30:00",
    end_time: "2024-01-15 08:30:00",
    description: "",
    exercise_title: "Bench Press (Barbell)",
    superset_id: "",
    exercise_notes: "",
    set_index: "0",
    set_type: "normal",
    weight_kg: "100",
    reps: "5",
    distance_km: "",
    duration_seconds: "",
    rpe: "",
    ...overrides,
  };
}

export interface SyntheticHevyFileOptions {
  workouts: number;
  /** First workout's start, local wall time. */
  firstDay?: Date;
  daysBetween?: number;
  exercisesPerWorkout?: number;
  setsPerExercise?: number;
}

const EXERCISES = [
  "Bench Press (Barbell)",
  "Squat (Barbell)",
  "Deadlift (Barbell)",
  "Overhead Press (Barbell)",
  "Lat Pulldown (Cable)",
  "Seated Row (Cable)",
  "Bicep Curl (Dumbbell)",
  "Triceps Pushdown (Cable)",
  "Leg Press (Machine)",
  "Weird Custom Thing",
];

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

/**
 * A deterministic Hevy file: `workouts` workouts, one every `daysBetween`
 * days, each with `exercisesPerWorkout` exercises of `setsPerExercise`
 * sets. Defaults give 5 entries and 25 sets per workout, so 400 workouts is
 * 10,000 sets, the "two years" size in docs/sync/import.md.
 */
export function syntheticHevyFile(
  options: SyntheticHevyFileOptions,
): HevyCsvRow[] {
  const rows: HevyCsvRow[] = [];
  const first = options.firstDay ?? new Date(Date.UTC(2023, 0, 2));
  const daysBetween = options.daysBetween ?? 1;
  const perWorkout = options.exercisesPerWorkout ?? 5;
  const perExercise = options.setsPerExercise ?? 5;
  for (let w = 0; w < options.workouts; w++) {
    const day = new Date(first.getTime() + w * daysBetween * 86_400_000);
    const date = `${day.getUTCFullYear()}-${pad(day.getUTCMonth() + 1)}-${pad(day.getUTCDate())}`;
    const title = ["Push", "Pull", "Legs", "Upper"][w % 4] as string;
    for (let e = 0; e < perWorkout; e++) {
      const exercise = EXERCISES[(w + e) % EXERCISES.length] as string;
      for (let s = 0; s < perExercise; s++) {
        rows.push({
          title,
          start_time: `${date} 07:${pad(w % 60)}:00`,
          end_time: `${date} 08:${pad(w % 60)}:00`,
          description: w % 7 === 0 ? "Felt good" : "",
          exercise_title: exercise,
          superset_id: e === 3 || e === 4 ? "1" : "",
          exercise_notes: "",
          set_index: String(s),
          set_type: s === 0 ? "warmup" : "normal",
          weight_kg: String(40 + ((w + s) % 30) * 2.5),
          reps: String(5 + (s % 4)),
          distance_km: "",
          duration_seconds: "",
          rpe: s === perExercise - 1 ? "8.5" : "",
        });
      }
    }
  }
  return rows;
}
