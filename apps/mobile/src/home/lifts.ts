// One line-up of lifts for a routine, a workout that runs and one that's done.
// Free of React Native so vitest runs it in Node.
import {
  createRightSideReader,
  type ExerciseItem,
  formatWeight,
  groupSets,
  type RoutineDetail,
  resolveExercise,
  type SelfWorkoutDetail,
  type SplitFields,
  type StoredCustomExercise,
  type Uuid,
  type WeightUnit,
} from "@lite/core";
import { clockLabel, distanceLabel } from "../friends/logic";
import { countLabel } from "../friends/stats";
import type { LastSet } from "../workout/last-time";
import { countDone, countLogged } from "../workout/logic";
import { isLogged } from "../workout/parts";
import type { SetRow } from "../workout/read-workout";

export interface RunningEntry {
  id: Uuid;
  exerciseId: Uuid;
  sets: readonly SetRow[];
  lastTime: readonly LastSet[];
}

export interface RunningWorkout {
  entries: readonly RunningEntry[];
}

export interface LiftView {
  key: string;
  exerciseId: Uuid;
  name: string;
  /** Null for an exercise this phone doesn't know. */
  item: ExerciseItem | null;
  /** The most weight in it, in grams. Null when it's logged without one. */
  weightG: number | null;
  /** "4 sets of 5 to 6". */
  sets: string;
  /** Every set of it is done. */
  done: boolean;
  record: boolean;
}

export type Customs = ReadonlyMap<Uuid, StoredCustomExercise>;

type AnySet = Partial<SplitFields> & {
  type: string;
  weightG: number | null;
  reps: number | null;
  durationS: number | null;
  distanceM?: number | null;
};

/** Warm-ups say little about the lift, so they only show when there's nothing else. */
function working<S extends { type: string }>(sets: readonly S[]): readonly S[] {
  const rest = sets.filter((s) => s.type !== "warmup");
  return rest.length > 0 ? rest : sets;
}

const span = (
  numbers: readonly (number | null | undefined)[],
  show: (n: number) => string = String,
): string | null => {
  const all = numbers.filter((n) => typeof n === "number" && n > 0) as number[];
  if (all.length === 0) return null;
  const [low, high] = [show(Math.min(...all)), show(Math.max(...all))];
  return low === high ? low : `${low} to ${high}`;
};

/** "4 sets of 5 to 6", "3 sets of 45 s to 1:15". A drop belongs to the set above it. */
function setsText(all: readonly AnySet[]): string {
  const groups = groupSets(working(all));
  const count = countLabel(groups.length, "set");
  const first = groups.flatMap((g) => g[0] ?? []);
  const each =
    span(first.flatMap((s) => [s.reps, s.otherReps])) ??
    span(
      first.map((s) => s.durationS),
      clockLabel,
    ) ??
    span(
      first.map((s) => s.distanceM),
      distanceLabel,
    );
  return each ? `${count} of ${each}` : count;
}

function heaviest(sets: readonly AnySet[]): number | null {
  const all = working(sets)
    .flatMap((s) => [s.weightG, s.otherWeightG])
    .filter((g) => typeof g === "number");
  return all.length > 0 ? Math.max(...all) : null;
}

export function plannedLifts(r: RoutineDetail, customs: Customs): LiftView[] {
  const rightOf = createRightSideReader(r.rightSides);
  return r.exercises.map((e, i) => {
    const item = resolveExercise(e.exerciseId, customs) ?? null;
    const sets = e.sets.map((s) => {
      const right = rightOf(e.exerciseId, s);
      return right
        ? { ...s, otherWeightG: right.weightG, otherReps: right.reps }
        : s;
    });
    return {
      key: `${r.id}-${i}`,
      exerciseId: e.exerciseId,
      name: item?.name ?? "Unknown exercise",
      item,
      weightG: heaviest(sets),
      sets: setsText(sets),
      done: false,
      record: false,
    };
  });
}

/** True when `runningLifts` will fall back to `lastTime` for this entry's weight. */
export function entryNeedsLastTime(sets: readonly SetRow[]): boolean {
  const logged = sets.filter(isLogged);
  return heaviest(logged) === null && heaviest(sets) === null;
}

export function runningLifts(w: RunningWorkout, customs: Customs): LiftView[] {
  return w.entries.map((e) => {
    const item = resolveExercise(e.exerciseId, customs) ?? null;
    const groups = groupSets(e.sets);
    const done = countDone(groups);
    const logged = e.sets.filter(isLogged);
    return {
      key: e.id,
      exerciseId: e.exerciseId,
      name: item?.name ?? "Unknown exercise",
      item,
      // Nothing logged yet shows what's planned, then what you lifted last time, as the workout does.
      weightG: heaviest(logged) ?? heaviest(e.sets) ?? heaviest(e.lastTime),
      sets: `${done} of ${countLabel(groups.length, "set")} done`,
      done: groups.length > 0 && done === groups.length,
      record: logged.some((s) => s.prKinds.length > 0),
    };
  });
}

/** Leaves out exercises with nothing logged. */
export function doneLifts(d: SelfWorkoutDetail, customs: Customs): LiftView[] {
  return d.entries.flatMap((e) => {
    if (countLogged(groupSets(e.sets)) === 0) return [];
    const logged = e.sets.filter(isLogged);
    return {
      key: e.id,
      exerciseId: e.exerciseId,
      name: e.exerciseName ?? "Unknown exercise",
      item: resolveExercise(e.exerciseId, customs) ?? null,
      weightG: heaviest(logged),
      sets: setsText(logged),
      done: true,
      record: logged.some((s) => s.prKinds.length > 0),
    };
  });
}

/** "115 kg", "20 kg help", or null for a lift without a weight. */
export function weightText(lift: LiftView, unit: WeightUnit): string | null {
  if (lift.weightG === null || lift.weightG === 0) return null;
  const size = formatWeight(Math.abs(lift.weightG), unit);
  return lift.weightG < 0 ? `${size} help` : size;
}
