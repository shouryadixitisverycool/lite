import { getLibraryExercise } from "../library/catalog.ts";
import type { Uuid } from "../protocol/types.ts";
import {
  EVEN_SET,
  type StoredWorkoutSet,
  type SyncStoreTx,
} from "../sync/store.ts";
import { compareByPosition } from "./order.ts";
import {
  applySidePatch,
  closeOpenSide,
  fillSide,
  readSide,
  type SideLift,
  type SideName,
  type SplitFields,
} from "./split-sets.ts";

/** A set from an earlier workout, used to fill a set the user left empty. */
export type PreviousPerformance = SplitFields &
  Pick<StoredWorkoutSet, "durationS">;

/**
 * What an earlier workout's set gives `side`. A side that was never logged was
 * only a plan, so it gives the numbers of the one that was.
 */
export function previousLift(
  previous: SplitFields,
  side: SideName | null,
): SideLift {
  return fillSide(
    applySidePatch(previous, closeOpenSide(previous) ?? {}),
    side,
  );
}

/** The values a fill reads and writes. */
export type FillableValues = Pick<
  StoredWorkoutSet,
  "weightG" | "reps" | "durationS"
>;

/**
 * True for an exercise logged as one time (kind `duration`, like Plank). The kinds with a
 * distance, or with weight and time, are not timed, and neither is a kind this device doesn't know.
 */
export async function isTimedExercise(
  tx: SyncStoreTx,
  exerciseId: Uuid,
): Promise<boolean> {
  const exercise =
    getLibraryExercise(exerciseId) ?? (await tx.getCustomExercise(exerciseId));
  return exercise?.kind === "duration";
}

/** 0 seconds isn't a time, so it counts as none. */
export function hasTime(durationS: number | null): durationS is number {
  return durationS !== null && durationS > 0;
}

/** One set of the running workout that needs its previous performance. */
export interface PreviousPerformanceQuery {
  /** The set in the running workout. The result map is keyed by it. */
  setId: Uuid;
  exerciseId: Uuid;
  /**
   * The set's 1-based place among all sets of its entry in `position` order, warm-ups included.
   * The same number as `WatchUpcomingSet.setNumber`.
   */
  setNumber: number;
}

/**
 * Finds the previous performance of a batch of sets. Belongs to the workout-math module; set
 * actions and the watch relay receive it injected, like `DetectPrKinds`.
 *
 * Contract, for each query:
 *
 * - Look at the user's finished workouts that started before `workoutId`, newest first, and
 *   take the first one that has an entry for `exerciseId`. "Before" and "newest" compare
 *   `startedAt` as a time (not as a string), then `id`, where the greater `id` counts as newer
 *   (the same rule the watch relay uses to pick the running workout). An unparsable
 *   `startedAt` sorts before every real one. So editing an old workout fills from the workout before it, not last week.
 * - If that workout has several entries for the exercise, use the first in `compareByPosition`
 *   order (lower `position`, then the smaller `id`). Every entry for the exercise in the running workout gets that one.
 * - Return that entry's set number `setNumber`, counting its sets in `compareByPosition` order
 *   (1-based, warm-ups included, the same counting as the running workout). Its
 *   numbers and side fields are returned as stored, nulls included. The caller
 *   picks the side.
 * - Leave the key out when there is no such workout, or that entry has fewer sets. Don't fall
 *   back to an older workout or another set number: the hint must match what the phone UI shows.
 *
 * Callers send every query of one state build in a single call, so do one walk over history
 * for the whole batch, not one per query. It runs inside the caller's store transaction on the
 * tap path and the watch-state path (budget: well under 1 ms for 10 queries on three years of
 * history). It must not write.
 */
export type LookupPreviousPerformance = (
  tx: SyncStoreTx,
  workoutId: Uuid,
  queries: readonly PreviousPerformanceQuery[],
) => Promise<ReadonlyMap<Uuid, PreviousPerformance>>;

/** What `completeSet` logs for a set, and which fields came from the previous performance. */
export interface PlannedSetValues {
  weightG: number | null;
  reps: number | null;
  durationS: number | null;
  weightFromPrevious: boolean;
  repsFromPrevious: boolean;
  durationFromPrevious: boolean;
}

/** An incomplete set plus the context needed to look up its previous performance. */
export interface CompletionTarget {
  set: Pick<StoredWorkoutSet, "id" | "durationS"> & SplitFields;
  /** The side to plan. Null plans an even set. */
  side: SideName | null;
  exerciseId: Uuid;
  setNumber: number;
}

/**
 * The one rule for filling. A timed exercise's set takes only a time, when it has none and the
 * previous set has one. Any other set takes each of `weightG` and `reps` on its own, when its value
 * is null and the previous one isn't. Values the user entered always win.
 */
export function fillFromPrevious(
  set: FillableValues,
  previous: FillableValues | undefined,
  timed: boolean,
): PlannedSetValues {
  const plan: PlannedSetValues = {
    weightG: set.weightG,
    reps: set.reps,
    durationS: set.durationS,
    weightFromPrevious: false,
    repsFromPrevious: false,
    durationFromPrevious: false,
  };
  if (previous === undefined) return plan;
  if (timed) {
    if (!hasTime(set.durationS) && hasTime(previous.durationS)) {
      plan.durationS = previous.durationS;
      plan.durationFromPrevious = true;
    }
    return plan;
  }
  if (set.weightG === null && previous.weightG !== null) {
    plan.weightG = previous.weightG;
    plan.weightFromPrevious = true;
  }
  if (set.reps === null && previous.reps !== null) {
    plan.reps = previous.reps;
    plan.repsFromPrevious = true;
  }
  return plan;
}

function needsPrevious(set: FillableValues, timed: boolean): boolean {
  return timed
    ? !hasTime(set.durationS)
    : set.weightG === null || set.reps === null;
}

/**
 * Plans a batch with one lookup call. Sets with nothing to fill skip the lookup, and a batch of
 * only those makes no call at all.
 */
export async function planCompletions(
  lookup: LookupPreviousPerformance,
  tx: SyncStoreTx,
  workoutId: Uuid,
  targets: readonly CompletionTarget[],
): Promise<Map<Uuid, PlannedSetValues>> {
  const timed = new Map<Uuid, boolean>();
  const queries: PreviousPerformanceQuery[] = [];
  const ownValues = ({ set, side }: CompletionTarget): FillableValues => ({
    ...((side === null ? null : readSide(set, side)) ?? set),
    durationS: set.durationS,
  });
  for (const t of targets) {
    let isTimed = timed.get(t.exerciseId);
    if (isTimed === undefined) {
      isTimed = await isTimedExercise(tx, t.exerciseId);
      timed.set(t.exerciseId, isTimed);
    }
    if (needsPrevious(ownValues(t), isTimed)) {
      queries.push({
        setId: t.set.id,
        exerciseId: t.exerciseId,
        setNumber: t.setNumber,
      });
    }
  }
  const previous =
    queries.length > 0 ? await lookup(tx, workoutId, queries) : null;
  const planned = new Map<Uuid, PlannedSetValues>();
  for (const t of targets) {
    const source = previous?.get(t.set.id);
    planned.set(
      t.set.id,
      fillFromPrevious(
        ownValues(t),
        source && {
          ...previousLift(source, t.side),
          durationS: source.durationS,
        },
        timed.get(t.exerciseId) ?? false,
      ),
    );
  }
  return planned;
}

/**
 * Plans one side of a stored set, or an even set with `side` null, finding its exercise and set
 * number itself. `values` are the set's or the side's own numbers, with any the caller changes in
 * the same op.
 */
export async function planSetCompletion(
  lookup: LookupPreviousPerformance,
  tx: SyncStoreTx,
  set: StoredWorkoutSet,
  side: SideName | null,
  values: FillableValues,
): Promise<FillableValues> {
  const [entry, siblings] = await Promise.all([
    tx.getEntry(set.entryId),
    tx.listSetsByEntry(set.entryId),
  ]);
  if (!entry) return values;
  // 1-based place in position order, counted without sorting or copying the list.
  let setNumber = 1;
  for (const s of siblings) {
    if (s.id !== set.id && compareByPosition(s, set) < 0) setNumber++;
  }
  const { weightG, reps, durationS } = values;
  const plan = await planCompletions(lookup, tx, set.workoutId, [
    {
      // The values already belong to `side`, so the set goes in as an even one.
      set: { ...set, ...EVEN_SET, weightG, reps, durationS },
      side,
      exerciseId: entry.exerciseId,
      setNumber,
    },
  ]);
  return plan.get(set.id) ?? values;
}
