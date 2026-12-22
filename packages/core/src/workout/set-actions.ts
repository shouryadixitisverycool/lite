import { getLibraryExercise } from "../library/catalog.ts";
import type {
  ExerciseKind,
  PrKind,
  Timestamp,
  Uuid,
} from "../protocol/types.ts";
import type {
  LocalWriter,
  StoredWorkoutSet,
  SyncStoreTx,
} from "../sync/store.ts";
import { finishWorkout } from "./finish-workout.ts";
import {
  type CompletionTarget,
  hasTime,
  type LookupPreviousPerformance,
  type PlannedSetValues,
  planCompletions,
  planSetCompletion,
} from "./previous-performance.ts";

/**
 * Decides which PR kinds a set earns at the moment it is completed. Belongs to the workout-math
 * module; the relay and the phone UI receive it injected. `set` already carries the new
 * `completedAt` and any values filled from the previous performance; the stored row has
 * none of them yet, so judge `set`, not a fresh read. Return an empty array for "no PR".
 */
export type DetectPrKinds = (
  tx: SyncStoreTx,
  set: StoredWorkoutSet,
) => Promise<PrKind[]>;

/** Thrown by `completeSet` when a set of an exercise counted in reps still has no reps after the fill. */
export class RepsMissingError extends Error {
  constructor() {
    super("Add reps before marking the set done");
    this.name = "RepsMissingError";
  }
}

/** Thrown by `completeSet` when a set of a timed exercise still has no time after the fill. */
export class TimeMissingError extends Error {
  constructor() {
    super("Add a time before marking the set done");
    this.name = "TimeMissingError";
  }
}

const REP_KINDS: ReadonlySet<string> = new Set<ExerciseKind>([
  "weightReps",
  "repsOnly",
  "weightedBodyweight",
  "assistedBodyweight",
]);

/**
 * The one rule for refusing an empty set, for the phone and the watch. Throws `RepsMissingError`
 * when `reps` is null and the entry's exercise is counted in reps, and `TimeMissingError` when it
 * is timed (kind `duration`) and `durationS` is null or 0. 0 reps passes: it's an entered value.
 * Other kinds pass, and so does an exercise or kind this device doesn't know, so a set is never
 * stuck undone.
 */
export async function assertSetLogged(
  tx: SyncStoreTx,
  entryId: Uuid,
  { reps, durationS }: Pick<StoredWorkoutSet, "reps" | "durationS">,
): Promise<void> {
  if (reps !== null && hasTime(durationS)) return;
  const entry = await tx.getEntry(entryId);
  if (!entry) return;
  const kind =
    getLibraryExercise(entry.exerciseId)?.kind ??
    (await tx.getCustomExercise(entry.exerciseId))?.kind;
  if (kind === undefined) return;
  if (reps === null && REP_KINDS.has(kind)) throw new RepsMissingError();
  if (kind === "duration" && !hasTime(durationS)) throw new TimeMissingError();
}

export interface SetActionsOptions {
  writer: LocalWriter;
  detectPrKinds: DetectPrKinds;
  /** Fills empty weight and reps, or a timed set's empty time, on "set done", and the watch's `upcoming` hints. */
  lookupPreviousPerformance: LookupPreviousPerformance;
}

/**
 * The set actions a phone tap runs. The watch relay calls the same functions, so a watch tap and
 * a phone tap write identical rows and identical outbox ops. Each call must run inside the
 * caller's store transaction.
 */
export interface SetActions {
  /**
   * "Set done". Writes `completedAt` and `prKinds`. A null `weightG` or `reps` is filled from the
   * set's previous performance (see `LookupPreviousPerformance`), each field on its own. A set of
   * a timed exercise takes only a time (see `fillFromPrevious`). Values the user entered are never
   * changed. PR detection sees the filled values. Throws `RepsMissingError` or `TimeMissingError`
   * and writes nothing when the reps or the time are still empty (see `assertSetLogged`).
   */
  completeSet(
    tx: SyncStoreTx,
    setId: Uuid,
    completedAt: Timestamp,
  ): Promise<void>;
  /**
   * What `completeSet` would log for each of these incomplete sets, keyed by set ID. One lookup
   * call for the whole batch, none when no set has anything to fill. The watch state uses it
   * for `upcoming`, so the watch shows what a tap logs.
   */
  planCompletions(
    tx: SyncStoreTx,
    workoutId: Uuid,
    targets: readonly CompletionTarget[],
  ): Promise<Map<Uuid, PlannedSetValues>>;
  /**
   * Unticks a set: clears `completedAt` and `prKinds`. Weight, reps and time stay, including values
   * `completeSet` filled: after done and undone they are the set's own values, not hints.
   */
  uncompleteSet(tx: SyncStoreTx, setId: Uuid): Promise<void>;
  /**
   * Finishes a workout (decision 11): deletes every incomplete set, then writes `finishedAt`.
   * On the phone, call this through `WatchRelay.finishWorkout` so pending watch taps count first.
   */
  finishWorkout(
    tx: SyncStoreTx,
    workoutId: Uuid,
    finishedAt: Timestamp,
  ): Promise<void>;
}

export function createSetActions(options: SetActionsOptions): SetActions {
  const { writer, detectPrKinds, lookupPreviousPerformance } = options;

  return {
    async completeSet(tx, setId, completedAt) {
      const existing = await tx.getSet(setId);
      if (!existing) throw new Error(`Set ${setId} not found locally`);
      const { weightG, reps, durationS } = await planSetCompletion(
        lookupPreviousPerformance,
        tx,
        existing,
      );
      await assertSetLogged(tx, existing.entryId, { reps, durationS });
      const prKinds = await detectPrKinds(tx, {
        ...existing,
        weightG,
        reps,
        durationS,
        completedAt,
      });
      await writer.patchSet(tx, setId, {
        completedAt,
        prKinds: [...prKinds],
        // Only fields that changed, so a set with nothing to fill writes the same op as before.
        ...(weightG !== existing.weightG ? { weightG } : {}),
        ...(reps !== existing.reps ? { reps } : {}),
        ...(durationS !== existing.durationS ? { durationS } : {}),
      });
    },

    planCompletions(tx, workoutId, targets) {
      return planCompletions(lookupPreviousPerformance, tx, workoutId, targets);
    },

    async uncompleteSet(tx, setId) {
      await writer.patchSet(tx, setId, { completedAt: null, prKinds: [] });
    },

    async finishWorkout(tx, workoutId, finishedAt) {
      await finishWorkout(tx, writer, workoutId, finishedAt);
    },
  };
}
