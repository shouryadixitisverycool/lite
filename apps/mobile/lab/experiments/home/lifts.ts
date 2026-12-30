// One line-up of lifts for a routine, a workout that runs and one that's done.
import {
  type ExerciseItem,
  type RoutineDetail,
  resolveExercise,
  type SelfWorkoutDetail,
  type StoredCustomExercise,
  type Uuid,
} from "@lite/core";
import type { WorkoutView } from "@/workout/read-workout";

export interface LiftView {
  key: string;
  exerciseId: Uuid;
  name: string;
  /** Null for an exercise this phone doesn't know. */
  item: ExerciseItem | null;
  /** Grams, or null when it's logged without a weight. */
  weightG: number | null;
  /** "4 sets of 5 to 6". */
  sets: string;
  /** Every set of it is logged. */
  done: boolean;
  record: boolean;
}

export type Customs = ReadonlyMap<Uuid, StoredCustomExercise>;

interface AnySet {
  weightG: number | null;
  reps: number | null;
  durationS: number | null;
}

const range = (numbers: readonly number[]): string | null => {
  if (numbers.length === 0) return null;
  const [low, high] = [Math.min(...numbers), Math.max(...numbers)];
  return low === high ? `${low}` : `${low} to ${high}`;
};

function setsText(sets: readonly AnySet[]): string {
  const count = `${sets.length} ${sets.length === 1 ? "set" : "sets"}`;
  const reps = range(sets.flatMap((s) => s.reps ?? []));
  if (reps) return `${count} of ${reps}`;
  const time = range(sets.flatMap((s) => s.durationS ?? []));
  return time ? `${count} of ${time} s` : count;
}

const heaviest = (sets: readonly AnySet[]): number | null => {
  const all = sets.flatMap((s) => s.weightG ?? []);
  return all.length > 0 ? Math.max(...all) : null;
};

export function plannedLifts(r: RoutineDetail, customs: Customs): LiftView[] {
  return r.exercises.map((e, i) => {
    const item = resolveExercise(e.exerciseId, customs) ?? null;
    return {
      key: `${r.id}-${i}`,
      exerciseId: e.exerciseId,
      name: item?.name ?? "Unknown exercise",
      item,
      weightG: heaviest(e.sets),
      sets: setsText(e.sets),
      done: false,
      record: false,
    };
  });
}

export function runningLifts(w: WorkoutView, customs: Customs): LiftView[] {
  return w.entries.map((e) => {
    const item = resolveExercise(e.exerciseId, customs) ?? null;
    const logged = e.sets.filter((s) => s.completedAt !== null);
    return {
      key: e.id,
      exerciseId: e.exerciseId,
      name: item?.name ?? "Unknown exercise",
      item,
      // Nothing logged yet shows what you lifted last time.
      weightG: heaviest(logged) ?? heaviest(e.lastTime),
      sets: `${logged.length} of ${e.sets.length} sets done`,
      done: e.sets.length > 0 && logged.length === e.sets.length,
      record: logged.some((s) => s.prKinds.length > 0),
    };
  });
}

export function doneLifts(d: SelfWorkoutDetail, customs: Customs): LiftView[] {
  return d.entries.flatMap((e) => {
    const logged = e.sets.filter((s) => s.completedAt !== null);
    if (logged.length === 0) return [];
    const item = resolveExercise(e.exerciseId, customs) ?? null;
    return {
      key: e.id,
      exerciseId: e.exerciseId,
      name: e.exerciseName ?? "Unknown exercise",
      item,
      weightG: heaviest(logged),
      sets: setsText(logged),
      done: true,
      record: logged.some((s) => s.prKinds.length > 0),
    };
  });
}
