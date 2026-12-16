import type { Uuid } from "../protocol/types.ts";
import type { StoredWorkoutSet, SyncStoreTx } from "../sync/store.ts";

/** Weight and reps from an earlier workout, used to fill a set the user left empty. */
export interface PreviousPerformance {
  weightG: number | null;
  reps: number | null;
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
 *   `weightG` and `reps` are returned as stored, nulls included.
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
  weightFromPrevious: boolean;
  repsFromPrevious: boolean;
}

/** An incomplete set plus the context needed to look up its previous performance. */
export interface CompletionTarget {
  set: Pick<StoredWorkoutSet, "id" | "weightG" | "reps">;
  exerciseId: Uuid;
  setNumber: number;
}

/**
 * The one rule for filling: each of `weightG` and `reps` is taken from `previous` only when the
 * set's own value is null and the previous value isn't. Values the user entered always win.
 */
export function fillFromPrevious(
  set: Pick<StoredWorkoutSet, "weightG" | "reps">,
  previous: PreviousPerformance | undefined,
): PlannedSetValues {
  const weightFromPrevious =
    set.weightG === null && previous != null && previous.weightG !== null;
  const repsFromPrevious =
    set.reps === null && previous != null && previous.reps !== null;
  return {
    weightG: weightFromPrevious ? (previous?.weightG ?? null) : set.weightG,
    reps: repsFromPrevious ? (previous?.reps ?? null) : set.reps,
    weightFromPrevious,
    repsFromPrevious,
  };
}

export function needsPrevious(
  set: Pick<StoredWorkoutSet, "weightG" | "reps">,
): boolean {
  return set.weightG === null || set.reps === null;
}

/**
 * Plans a batch with one lookup call. Sets with both values entered skip the lookup, and a
 * batch where every set has both makes no call at all.
 */
export async function planCompletions(
  lookup: LookupPreviousPerformance,
  tx: SyncStoreTx,
  workoutId: Uuid,
  targets: readonly CompletionTarget[],
): Promise<Map<Uuid, PlannedSetValues>> {
  const queries: PreviousPerformanceQuery[] = [];
  for (const t of targets) {
    if (needsPrevious(t.set)) {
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
    planned.set(t.set.id, fillFromPrevious(t.set, previous?.get(t.set.id)));
  }
  return planned;
}
