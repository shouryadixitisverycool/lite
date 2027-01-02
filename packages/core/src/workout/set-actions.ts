import { getLibraryExercise } from "../library/catalog.ts";
import { isExerciseKind } from "../library/taxonomy.ts";
import type {
  ExerciseKind,
  PrKind,
  SetPatch,
  Timestamp,
  Uuid,
} from "../protocol/types.ts";
import type { SqlDatabase } from "../sqlite/driver.ts";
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
import {
  applySidePatch,
  assertSideOf,
  isAnySideLogged,
  logSide,
  readSide,
  type SideName,
  unlogSide,
} from "./split-sets.ts";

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

/** The kind of an exercise, or undefined when this device doesn't know the exercise. */
async function kindOf(
  tx: SyncStoreTx,
  exerciseId: Uuid,
): Promise<string | undefined> {
  return (
    getLibraryExercise(exerciseId)?.kind ??
    (await tx.getCustomExercise(exerciseId))?.kind
  );
}

/** False for an exercise known to be timed or measured in distance. Its sets stay even. */
export async function canHaveSides(
  tx: SyncStoreTx,
  exerciseId: Uuid,
): Promise<boolean> {
  const kind = await kindOf(tx, exerciseId);
  return kind === undefined || REP_KINDS.has(kind);
}

/** False for an exercise known to have no volume, like reps-only. `sides` changes nothing there. */
export async function hasVolume(
  tx: SyncStoreTx,
  exerciseId: Uuid,
): Promise<boolean> {
  const kind = await kindOf(tx, exerciseId);
  return (
    kind === undefined ||
    kind === "weightReps" ||
    kind === "weightedBodyweight" ||
    !isExerciseKind(kind)
  );
}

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
  const kind = await kindOf(tx, entry.exerciseId);
  if (kind === undefined) return;
  if (reps === null && REP_KINDS.has(kind)) throw new RepsMissingError();
  if (kind === "duration" && !hasTime(durationS)) throw new TimeMissingError();
}

export interface SetActionsOptions {
  writer: LocalWriter;
  detectPrKinds: DetectPrKinds;
  /** Fills empty weight and reps, or a timed set's empty time, on "set done", and the watch's `upcoming` hints. */
  lookupPreviousPerformance: LookupPreviousPerformance;
  /** Optional SQLite connection backing `tx`, so `finishWorkout` recounts records through indexes. */
  db?: SqlDatabase | null | undefined;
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
   *
   * A split set needs `side`, and logs only that side. Without it, it throws
   * `SideMissingError`, and `SideNotFoundError` for a side the set doesn't have.
   */
  completeSet(
    tx: SyncStoreTx,
    setId: Uuid,
    completedAt: Timestamp,
    side?: SideName | null,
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
   * `side` works as in `completeSet`. A side that stays logged keeps its records.
   */
  uncompleteSet(
    tx: SyncStoreTx,
    setId: Uuid,
    side?: SideName | null,
  ): Promise<void>;
  /**
   * Finishes a workout (decision 11): deletes every set with nothing logged, drops the open side
   * of a half-done one, then writes `finishedAt`.
   * On the phone, call this through `WatchRelay.finishWorkout` so pending watch taps count first.
   */
  finishWorkout(
    tx: SyncStoreTx,
    workoutId: Uuid,
    finishedAt: Timestamp,
  ): Promise<void>;
}

export function createSetActions(options: SetActionsOptions): SetActions {
  const { writer, detectPrKinds, lookupPreviousPerformance, db } = options;

  return {
    async completeSet(tx, setId, completedAt, side = null) {
      const existing = await tx.getSet(setId);
      if (!existing) throw new Error(`Set ${setId} not found locally`);
      assertSideOf(existing, side);
      const own = {
        ...((side === null ? null : readSide(existing, side)) ?? existing),
        durationS: existing.durationS,
      };
      const { weightG, reps, durationS } = await planSetCompletion(
        lookupPreviousPerformance,
        tx,
        existing,
        side,
        own,
      );
      await assertSetLogged(tx, existing.entryId, { reps, durationS });
      const patch: SetPatch = {
        ...(side === null
          ? {
              completedAt,
              // Only fields that changed, so a set with nothing to fill writes the same op as before.
              ...(weightG !== existing.weightG ? { weightG } : {}),
              ...(reps !== existing.reps ? { reps } : {}),
            }
          : logSide(existing, side, { weightG, reps, completedAt })),
        ...(durationS !== existing.durationS ? { durationS } : {}),
      };
      const prKinds = await detectPrKinds(tx, {
        ...applySidePatch(existing, patch),
        durationS,
      });
      await writer.patchSet(tx, setId, { ...patch, prKinds: [...prKinds] });
    },

    planCompletions(tx, workoutId, targets) {
      return planCompletions(lookupPreviousPerformance, tx, workoutId, targets);
    },

    async uncompleteSet(tx, setId, side = null) {
      const existing = await tx.getSet(setId);
      if (!existing) throw new Error(`Set ${setId} not found locally`);
      assertSideOf(existing, side);
      const patch: SetPatch =
        side === null ? { completedAt: null } : unlogSide(existing, side);
      const after = applySidePatch(existing, patch);
      const prKinds = isAnySideLogged(after)
        ? await detectPrKinds(tx, after)
        : [];
      await writer.patchSet(tx, setId, { ...patch, prKinds: [...prKinds] });
    },

    async finishWorkout(tx, workoutId, finishedAt) {
      await finishWorkout(tx, writer, workoutId, finishedAt, db);
    },
  };
}
