import { getLibraryExercise } from "../library/catalog.ts";
import { defaultSidesFrom, setVolumeG } from "../library/sides.ts";
import type {
  PrKind,
  SetPatch,
  Sides,
  Timestamp,
  Uuid,
} from "../protocol/types.ts";
import type {
  LocalWriter,
  StoredExerciseEntry,
  StoredWorkout,
  StoredWorkoutSet,
  SyncStoreTx,
} from "../sync/store.ts";
import { compareByPosition } from "./order.ts";
import type { DetectPrKinds } from "./set-actions.ts";

/**
 * Canonical deterministic order for `prKinds` returned by PR detection and
 * recompute.
 */
export const PR_KIND_ORDER = [
  "weight",
  "oneRm",
  "volume",
  "reps",
  "duration",
  "distance",
] as const satisfies readonly PrKind[];

/**
 * Best recorded values per PR metric across a set of completed non-warmup sets.
 * `null` means no prior positive value exists for that metric.
 *
 * `oneRm` is stored in exact `30_000x` scaled Epley units
 * (`reps === 1 ? weightG * 30 : weightG * (30 + reps)`) so integer gram/rep
 * comparisons avoid IEEE-754 float noise on ties.
 */
export type ExercisePrBests = Record<PrKind, number | null>;

export interface PriorExercisePrQuery {
  ownerId: Uuid;
  exerciseId: Uuid;
  beforeStartedAt: Timestamp;
  excludeWorkoutId: Uuid;
}

/**
 * Loads the best metrics for `(ownerId, exerciseId)` across all completed
 * non-warmup sets in workouts with `startedAt < beforeStartedAt` (excluding
 * `excludeWorkoutId`). Backed by a single indexed SQL query in SQLite, or by
 * `SyncStoreTx` traversal in in-memory stores.
 */
export type LoadPriorExercisePrBests = (
  tx: SyncStoreTx,
  query: PriorExercisePrQuery,
) => Promise<ExercisePrBests>;

export interface ExerciseWorkoutsFromQuery {
  ownerId: Uuid;
  exerciseId: Uuid;
  fromStartedAt: Timestamp;
  excludeWorkoutId: Uuid;
}

/**
 * Loads all workouts of `ownerId` containing `exerciseId` with
 * `startedAt >= fromStartedAt` (excluding `excludeWorkoutId`). Backed by a
 * single indexed SQL query in SQLite, or by `SyncStoreTx` traversal in
 * in-memory stores.
 */
export type LoadExerciseWorkoutsFrom = (
  tx: SyncStoreTx,
  query: ExerciseWorkoutsFromQuery,
) => Promise<StoredWorkout[]>;

export interface CreatePrDetectorOptions {
  loadPriorBest?: LoadPriorExercisePrBests;
}

export interface RecomputeWorkoutExercisePrsOptions {
  ownerId: Uuid;
  workoutId: Uuid;
  exerciseId: Uuid;
  loadPriorBest?: LoadPriorExercisePrBests;
  /**
   * Optional preloaded prior-workout bests for `(ownerId, exerciseId)` before
   * this workout's `startedAt`, avoiding a duplicate history query when the
   * caller already fetched it in the same transaction.
   */
  priorBest?: ExercisePrBests;
}

export interface RecomputeExercisePrsFromWorkoutOptions
  extends RecomputeWorkoutExercisePrsOptions {
  loadExerciseWorkoutsFrom?: LoadExerciseWorkoutsFrom;
}

export interface RecomputeExercisePrsAfterDeletionOptions {
  ownerId: Uuid;
  /** The `startedAt` timestamp of the deleted workout. */
  deletedWorkoutStartedAt: Timestamp;
  /** ID of the deleted workout. */
  deletedWorkoutId: Uuid;
  exerciseId: Uuid;
  loadPriorBest?: LoadPriorExercisePrBests;
  loadExerciseWorkoutsFrom?: LoadExerciseWorkoutsFrom;
}

export interface PatchSetAndRecomputeExercisePrsOptions {
  /** Fields to patch onto `set` (excluding `prKinds`, which is computed). */
  patch: Omit<SetPatch, "prKinds">;
  /**
   * When `true` (e.g., `completeSet` / `uncompleteSet`), `prKinds` is always
   * written in the edited set's patch op even if equal to the stored value.
   * When `false` (e.g., `setWeight` / `addReps`), `prKinds` is included only
   * when it actually changed.
   */
  alwaysIncludePrKinds?: boolean;
  loadPriorBest?: LoadPriorExercisePrBests;
  loadExerciseWorkoutsFrom?: LoadExerciseWorkoutsFrom;
}

type SetMetricInput = Pick<
  StoredWorkoutSet,
  "weightG" | "reps" | "durationS" | "distanceM"
>;

/**
 * Exact `30_000 * epley1RM(weightG / 1000, reps)` scaling of
 * `epley1RM` (`packages/core/src/one-rep-max.ts`). Keeping integer gram/rep
 * comparisons in scaled integer space avoids IEEE-754 float noise on ties
 * (e.g., 50 kg x 3 reps vs 55 kg x 1 rep both yield `1_650_000`, whereas
 * floating-point `50 * (1 + 3 / 30)` is `55.00000000000001 > 55`).
 */
function scaledEpley1RM(weightG: number, reps: number): number {
  return reps === 1 ? weightG * 30 : weightG * (30 + reps);
}

export function emptyExercisePrBests(): ExercisePrBests {
  return {
    weight: null,
    oneRm: null,
    volume: null,
    reps: null,
    duration: null,
    distance: null,
  };
}

function cloneBestMetrics(best: ExercisePrBests | undefined): ExercisePrBests {
  return best ? { ...best } : emptyExercisePrBests();
}

/**
 * The default sides of `exerciseId`, for entries that don't override it. Reads
 * a row only for custom exercises. Load it once per recompute and pass it down.
 */
async function loadDefaultSides(
  tx: SyncStoreTx,
  exerciseId: Uuid,
): Promise<Sides> {
  const custom =
    getLibraryExercise(exerciseId) === null
      ? await tx.getCustomExercise(exerciseId)
      : null;
  return defaultSidesFrom(exerciseId, custom?.sides);
}

/** Only volume uses `sides`. Weight, reps and e1RM compare as entered. */
function extractMetrics(set: SetMetricInput, sides: Sides): ExercisePrBests {
  const weight = set.weightG !== null && set.weightG > 0 ? set.weightG : null;
  const reps = set.reps !== null && set.reps > 0 ? set.reps : null;
  const volume = setVolumeG(set, sides) || null;
  const oneRm =
    weight !== null && reps !== null ? scaledEpley1RM(weight, reps) : null;
  const duration =
    set.durationS !== null && set.durationS > 0 ? set.durationS : null;
  const distance =
    set.distanceM !== null && set.distanceM > 0 ? set.distanceM : null;
  return { weight, oneRm, volume, reps, duration, distance };
}

function hasAnyPositiveMetric(metrics: ExercisePrBests): boolean {
  for (const kind of PR_KIND_ORDER) {
    if (metrics[kind] !== null) return true;
  }
  return false;
}

function mergeMetricsIntoBest(
  best: ExercisePrBests,
  metrics: ExercisePrBests,
): void {
  for (const kind of PR_KIND_ORDER) {
    const value = metrics[kind];
    if (value === null) continue;
    const prev = best[kind];
    if (prev === null || value > prev) {
      best[kind] = value;
    }
  }
}

function computePrKindsFromMetrics(
  metrics: ExercisePrBests,
  bestPrior: ExercisePrBests,
): PrKind[] {
  const prs: PrKind[] = [];
  for (const kind of PR_KIND_ORDER) {
    const value = metrics[kind];
    const prior = bestPrior[kind];
    if (value !== null && prior !== null && value - prior > 1e-9) {
      prs.push(kind);
    }
  }
  return prs;
}

/**
 * Compares two ISO timestamps by parsed epoch milliseconds so different
 * representations of the same instant compare equal (`0`). Unparseable
 * timestamps sort after valid ones and fall back to string comparison.
 */
function compareTimestamps(a: Timestamp, b: Timestamp): number {
  const msA = Date.parse(a);
  const msB = Date.parse(b);
  const validA = Number.isFinite(msA);
  const validB = Number.isFinite(msB);
  if (validA && validB) {
    return msA < msB ? -1 : msA > msB ? 1 : 0;
  }
  if (validA !== validB) {
    return validA ? -1 : 1;
  }
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareWorkoutsChronologically(
  a: StoredWorkout,
  b: StoredWorkout,
): number {
  return (
    compareTimestamps(a.startedAt, b.startedAt) ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  );
}

function compareSameWorkoutSets(
  aSet: StoredWorkoutSet,
  aEntry: StoredExerciseEntry,
  bSet: StoredWorkoutSet,
  bEntry: StoredExerciseEntry,
): number {
  const timeCmp = compareTimestamps(
    aSet.completedAt as Timestamp,
    bSet.completedAt as Timestamp,
  );
  if (timeCmp !== 0) return timeCmp;
  const entryCmp = compareByPosition(aEntry, bEntry);
  if (entryCmp !== 0) return entryCmp;
  return compareByPosition(aSet, bSet);
}

function isPrEligible(set: StoredWorkoutSet): boolean {
  return set.completedAt !== null && set.type !== "warmup";
}

/**
 * True when two `prKinds` arrays contain the exact same set of unique kinds
 * (symmetric, ignoring ordering differences, while rejecting duplicates in
 * either array).
 */
export function samePrKinds(
  a: readonly string[],
  b: readonly string[],
): boolean {
  if (a.length !== b.length) return false;
  if (a.length === 0) return true;
  const setA = new Set(a);
  if (setA.size !== a.length) return false;
  const setB = new Set(b);
  if (setB.size !== b.length) return false;
  for (const kind of setB) {
    if (!setA.has(kind)) return false;
  }
  return true;
}

async function loadPriorExercisePrBestsFromTx(
  tx: SyncStoreTx,
  query: PriorExercisePrQuery,
): Promise<ExercisePrBests> {
  const workouts = await tx.listWorkouts(query.ownerId);
  const defaultSides = await loadDefaultSides(tx, query.exerciseId);
  const bestPrior = emptyExercisePrBests();

  for (const otherWorkout of workouts) {
    if (otherWorkout.id === query.excludeWorkoutId) continue;
    if (compareTimestamps(otherWorkout.startedAt, query.beforeStartedAt) >= 0) {
      continue;
    }

    const entries = await tx.listEntriesByWorkout(otherWorkout.id);
    const matchingEntries = entries.filter(
      (e) => e.exerciseId === query.exerciseId,
    );
    if (matchingEntries.length === 0) continue;

    for (const matchingEntry of matchingEntries) {
      const sets = await tx.listSetsByEntry(matchingEntry.id);
      for (const candidate of sets) {
        if (candidate.ownerId !== query.ownerId) continue;
        if (!isPrEligible(candidate)) continue;
        mergeMetricsIntoBest(
          bestPrior,
          extractMetrics(candidate, matchingEntry.sides ?? defaultSides),
        );
      }
    }
  }

  return bestPrior;
}

async function loadExerciseWorkoutsFromTx(
  tx: SyncStoreTx,
  query: ExerciseWorkoutsFromQuery,
): Promise<StoredWorkout[]> {
  const workouts = await tx.listWorkouts(query.ownerId);
  const result: StoredWorkout[] = [];

  for (const otherWorkout of workouts) {
    if (otherWorkout.id === query.excludeWorkoutId) continue;
    if (compareTimestamps(otherWorkout.startedAt, query.fromStartedAt) < 0) {
      continue;
    }
    const entries = await tx.listEntriesByWorkout(otherWorkout.id);
    if (entries.some((e) => e.exerciseId === query.exerciseId)) {
      result.push(otherWorkout);
    }
  }

  return result;
}

async function loadWorkoutExerciseSets(
  tx: SyncStoreTx,
  ownerId: Uuid,
  workoutId: Uuid,
  exerciseId: Uuid,
  overrideSet?: StoredWorkoutSet,
): Promise<{
  eligible: Array<{ set: StoredWorkoutSet; entry: StoredExerciseEntry }>;
  ineligible: StoredWorkoutSet[];
}> {
  const entries = await tx.listEntriesByWorkout(workoutId);
  const matchingEntries = entries.filter((e) => e.exerciseId === exerciseId);
  const eligible: Array<{
    set: StoredWorkoutSet;
    entry: StoredExerciseEntry;
  }> = [];
  const ineligible: StoredWorkoutSet[] = [];

  for (const entry of matchingEntries) {
    const sets = await tx.listSetsByEntry(entry.id);
    for (const rawSet of sets) {
      const set =
        overrideSet && rawSet.id === overrideSet.id ? overrideSet : rawSet;
      if (set.ownerId !== ownerId) continue;
      if (!isPrEligible(set)) {
        ineligible.push(set);
      } else {
        eligible.push({ set, entry });
      }
    }
  }

  return { eligible, ineligible };
}

/**
 * Recomputes `prKinds` for one exercise across `laterWorkouts` (all strictly
 * later than `currentWorkout.startedAt`), after merging any `sameStartSiblings`
 * (workouts sharing `currentWorkout.startedAt`) into `committedBest`.
 */
async function recomputeLaterExerciseWorkouts(
  tx: SyncStoreTx,
  writer: LocalWriter,
  ownerId: Uuid,
  exerciseId: Uuid,
  defaultSides: Sides,
  committedBest: ExercisePrBests,
  sameStartSiblings: readonly StoredWorkout[],
  laterWorkouts: StoredWorkout[],
): Promise<number> {
  if (laterWorkouts.length === 0) return 0;

  // Same-startedAt sibling workouts do not see each other, but strictly later
  // workouts see all of them.
  for (const sibling of sameStartSiblings) {
    const { eligible } = await loadWorkoutExerciseSets(
      tx,
      ownerId,
      sibling.id,
      exerciseId,
    );
    for (const { set, entry } of eligible) {
      mergeMetricsIntoBest(
        committedBest,
        extractMetrics(set, entry.sides ?? defaultSides),
      );
    }
  }

  laterWorkouts.sort(compareWorkoutsChronologically);
  let patched = 0;

  let index = 0;
  while (index < laterWorkouts.length) {
    const groupStart = (laterWorkouts[index] as StoredWorkout).startedAt;
    const group: StoredWorkout[] = [];
    while (
      index < laterWorkouts.length &&
      compareTimestamps(
        (laterWorkouts[index] as StoredWorkout).startedAt,
        groupStart,
      ) === 0
    ) {
      group.push(laterWorkouts[index] as StoredWorkout);
      index += 1;
    }

    const groupBest = emptyExercisePrBests();

    for (const workout of group) {
      const { eligible, ineligible } = await loadWorkoutExerciseSets(
        tx,
        ownerId,
        workout.id,
        exerciseId,
      );
      for (const set of ineligible) {
        if (!samePrKinds(set.prKinds, [])) {
          await writer.patchSet(tx, set.id, { prKinds: [] });
          patched += 1;
        }
      }
      if (eligible.length === 0) continue;

      eligible.sort((a, b) =>
        compareSameWorkoutSets(a.set, a.entry, b.set, b.entry),
      );
      const runningBest = cloneBestMetrics(committedBest);
      for (const { set, entry } of eligible) {
        const metrics = extractMetrics(set, entry.sides ?? defaultSides);
        const expected = computePrKindsFromMetrics(metrics, runningBest);
        mergeMetricsIntoBest(runningBest, metrics);
        mergeMetricsIntoBest(groupBest, metrics);
        if (!samePrKinds(set.prKinds, expected)) {
          await writer.patchSet(tx, set.id, { prKinds: expected });
          patched += 1;
        }
      }
    }

    mergeMetricsIntoBest(committedBest, groupBest);
  }

  return patched;
}

/**
 * Detects which PR kinds `set` earns given preloaded `priorWorkoutBest` from
 * strictly earlier workouts, layering in earlier completed non-warmup sets of
 * the same exercise from `set.workoutId`.
 */
export async function detectPrKindsWithPriorBest(
  tx: SyncStoreTx,
  set: StoredWorkoutSet,
  priorWorkoutBest: ExercisePrBests,
): Promise<PrKind[]> {
  if (!isPrEligible(set)) return [];
  if (!hasAnyPositiveMetric(extractMetrics(set, 1))) return [];

  const entry = await tx.getEntry(set.entryId);
  if (!entry) return [];
  const defaultSides = await loadDefaultSides(tx, entry.exerciseId);
  const targetMetrics = extractMetrics(set, entry.sides ?? defaultSides);

  const bestPrior = cloneBestMetrics(priorWorkoutBest);
  const workoutEntries = await tx.listEntriesByWorkout(set.workoutId);
  const matchingEntries = workoutEntries.filter(
    (e) => e.exerciseId === entry.exerciseId,
  );

  for (const matchingEntry of matchingEntries) {
    const sets = await tx.listSetsByEntry(matchingEntry.id);
    for (const candidate of sets) {
      if (candidate.id === set.id) continue;
      if (candidate.ownerId !== set.ownerId) continue;
      if (!isPrEligible(candidate)) continue;
      if (compareSameWorkoutSets(candidate, matchingEntry, set, entry) >= 0) {
        continue;
      }
      mergeMetricsIntoBest(
        bestPrior,
        extractMetrics(candidate, matchingEntry.sides ?? defaultSides),
      );
    }
  }

  return computePrKindsFromMetrics(targetMetrics, bestPrior);
}

/**
 * Builds a {@link DetectPrKinds} function backed by a custom prior-workout
 * history loader (such as `readPriorExercisePrBests` on SQLite). Defaults to
 * scanning via `SyncStoreTx`.
 */
export function createPrDetector(
  options: CreatePrDetectorOptions = {},
): DetectPrKinds {
  const loadPriorBest = options.loadPriorBest ?? loadPriorExercisePrBestsFromTx;

  return async (tx: SyncStoreTx, set: StoredWorkoutSet): Promise<PrKind[]> => {
    if (!isPrEligible(set)) return [];
    if (!hasAnyPositiveMetric(extractMetrics(set, 1))) return [];

    const [entry, workout] = await Promise.all([
      tx.getEntry(set.entryId),
      tx.getWorkout(set.workoutId),
    ]);
    if (!entry || !workout) return [];

    const priorWorkoutBest = await loadPriorBest(tx, {
      ownerId: set.ownerId,
      exerciseId: entry.exerciseId,
      beforeStartedAt: workout.startedAt,
      excludeWorkoutId: workout.id,
    });
    return detectPrKindsWithPriorBest(tx, set, priorWorkoutBest);
  };
}

/**
 * Detects which personal-record kinds `set` earns against the owner's earlier
 * completed non-warmup sets for the same exercise.
 *
 * PR rules:
 * - Warm-up (`type === "warmup"`) and incomplete (`completedAt === null`) sets
 *   never earn PRs and never count as prior history.
 * - A metric is evaluated only when its required field(s) are strictly `> 0`:
 *   - `"weight"`: `weightG`
 *   - `"oneRm"`: Epley estimated 1RM from `weightG` and `reps`
 *   - `"volume"`: `weightG * reps * sides` (see `resolveEffectiveSides`)
 *   - `"reps"`: `reps`
 *   - `"duration"`: `durationS`
 *   - `"distance"`: `distanceM`
 * - First-ever baseline rule: a metric requires at least one prior completed
 *   non-warmup set for that exercise with a positive value for that metric
 *   (you must beat a previous record, not an empty history). Ties do not count;
 *   the new value must be strictly greater (`>`).
 * - Earlier history consists of:
 *   1. Completed non-warmup sets of the same exercise in the owner's strictly
 *      earlier workouts (`other.startedAt < workout.startedAt`; workouts with
 *      the same `startedAt` do not see each other's sets, per
 *      `docs/sync/import.md`).
 *   2. Earlier completed non-warmup sets of the same exercise in the same
 *      workout, ordered by `completedAt`, then `(entry.position, entry.id)`,
 *      then `(set.position, set.id)`, excluding `set.id` itself.
 *
 * Returned kinds are ordered canonically by {@link PR_KIND_ORDER}.
 */
export const detectPrKinds: DetectPrKinds = createPrDetector();

/**
 * Recomputes `prKinds` for every set of `exerciseId` within a single workout
 * (`workoutId`), patching only sets whose `prKinds` actually changed.
 *
 * Returns the number of sets patched.
 */
export async function recomputeWorkoutExercisePrs(
  tx: SyncStoreTx,
  writer: LocalWriter,
  options: RecomputeWorkoutExercisePrsOptions,
): Promise<number> {
  const { ownerId, workoutId, exerciseId } = options;
  const workout = await tx.getWorkout(workoutId);
  if (!workout || workout.ownerId !== ownerId) return 0;

  const { eligible, ineligible } = await loadWorkoutExerciseSets(
    tx,
    ownerId,
    workoutId,
    exerciseId,
  );
  let patched = 0;

  for (const set of ineligible) {
    if (!samePrKinds(set.prKinds, [])) {
      await writer.patchSet(tx, set.id, { prKinds: [] });
      patched += 1;
    }
  }

  if (eligible.length === 0) return patched;

  const defaultSides = await loadDefaultSides(tx, exerciseId);
  const loadPriorBest = options.loadPriorBest ?? loadPriorExercisePrBestsFromTx;
  const priorBest =
    options.priorBest !== undefined
      ? cloneBestMetrics(options.priorBest)
      : await loadPriorBest(tx, {
          ownerId,
          exerciseId,
          beforeStartedAt: workout.startedAt,
          excludeWorkoutId: workout.id,
        });

  eligible.sort((a, b) =>
    compareSameWorkoutSets(a.set, a.entry, b.set, b.entry),
  );

  for (const { set, entry } of eligible) {
    const metrics = extractMetrics(set, entry.sides ?? defaultSides);
    const expected = computePrKindsFromMetrics(metrics, priorBest);
    mergeMetricsIntoBest(priorBest, metrics);
    if (!samePrKinds(set.prKinds, expected)) {
      await writer.patchSet(tx, set.id, { prKinds: expected });
      patched += 1;
    }
  }

  return patched;
}

/**
 * Recomputes `prKinds` for `exerciseId` starting at `workoutId` and continuing
 * through every workout with a strictly later `startedAt`, preserving
 * same-`startedAt` sibling isolation.
 *
 * Returns the number of sets patched.
 */
export async function recomputeExercisePrsFromWorkout(
  tx: SyncStoreTx,
  writer: LocalWriter,
  options: RecomputeExercisePrsFromWorkoutOptions,
): Promise<number> {
  const { ownerId, workoutId, exerciseId } = options;
  const workout = await tx.getWorkout(workoutId);
  if (!workout || workout.ownerId !== ownerId) return 0;

  const { eligible, ineligible } = await loadWorkoutExerciseSets(
    tx,
    ownerId,
    workoutId,
    exerciseId,
  );
  const loadFrom =
    options.loadExerciseWorkoutsFrom ?? loadExerciseWorkoutsFromTx;
  const otherWorkouts = await loadFrom(tx, {
    ownerId,
    exerciseId,
    fromStartedAt: workout.startedAt,
    excludeWorkoutId: workout.id,
  });
  const sameStartSiblings: StoredWorkout[] = [];
  const laterWorkouts: StoredWorkout[] = [];
  for (const other of otherWorkouts) {
    const cmp = compareTimestamps(other.startedAt, workout.startedAt);
    if (cmp === 0) sameStartSiblings.push(other);
    else if (cmp > 0) laterWorkouts.push(other);
  }

  let patched = 0;
  for (const set of ineligible) {
    if (!samePrKinds(set.prKinds, [])) {
      await writer.patchSet(tx, set.id, { prKinds: [] });
      patched += 1;
    }
  }

  if (eligible.length === 0 && laterWorkouts.length === 0) return patched;

  const defaultSides = await loadDefaultSides(tx, exerciseId);
  const loadPriorBest = options.loadPriorBest ?? loadPriorExercisePrBestsFromTx;
  const runningBest =
    options.priorBest !== undefined
      ? cloneBestMetrics(options.priorBest)
      : await loadPriorBest(tx, {
          ownerId,
          exerciseId,
          beforeStartedAt: workout.startedAt,
          excludeWorkoutId: workout.id,
        });

  eligible.sort((a, b) =>
    compareSameWorkoutSets(a.set, a.entry, b.set, b.entry),
  );
  for (const { set, entry } of eligible) {
    const metrics = extractMetrics(set, entry.sides ?? defaultSides);
    const expected = computePrKindsFromMetrics(metrics, runningBest);
    mergeMetricsIntoBest(runningBest, metrics);
    if (!samePrKinds(set.prKinds, expected)) {
      await writer.patchSet(tx, set.id, { prKinds: expected });
      patched += 1;
    }
  }

  patched += await recomputeLaterExerciseWorkouts(
    tx,
    writer,
    ownerId,
    exerciseId,
    defaultSides,
    runningBest,
    sameStartSiblings,
    laterWorkouts,
  );

  return patched;
}

/**
 * Recomputes `prKinds` for `exerciseId` across all workouts strictly later than
 * a deleted workout's `startedAt`, preserving same-`startedAt` sibling isolation.
 *
 * Returns the number of sets patched.
 */
export async function recomputeExercisePrsAfterDeletion(
  tx: SyncStoreTx,
  writer: LocalWriter,
  options: RecomputeExercisePrsAfterDeletionOptions,
): Promise<number> {
  const { ownerId, deletedWorkoutStartedAt, deletedWorkoutId, exerciseId } =
    options;
  const loadFrom =
    options.loadExerciseWorkoutsFrom ?? loadExerciseWorkoutsFromTx;
  const otherWorkouts = await loadFrom(tx, {
    ownerId,
    exerciseId,
    fromStartedAt: deletedWorkoutStartedAt,
    excludeWorkoutId: deletedWorkoutId,
  });
  const sameStartSiblings: StoredWorkout[] = [];
  const laterWorkouts: StoredWorkout[] = [];
  for (const other of otherWorkouts) {
    const cmp = compareTimestamps(other.startedAt, deletedWorkoutStartedAt);
    if (cmp === 0) sameStartSiblings.push(other);
    else if (cmp > 0) laterWorkouts.push(other);
  }

  if (laterWorkouts.length === 0) return 0;

  const defaultSides = await loadDefaultSides(tx, exerciseId);
  const loadPriorBest = options.loadPriorBest ?? loadPriorExercisePrBestsFromTx;
  const runningBest = await loadPriorBest(tx, {
    ownerId,
    exerciseId,
    beforeStartedAt: deletedWorkoutStartedAt,
    excludeWorkoutId: deletedWorkoutId,
  });

  return recomputeLaterExerciseWorkouts(
    tx,
    writer,
    ownerId,
    exerciseId,
    defaultSides,
    runningBest,
    sameStartSiblings,
    laterWorkouts,
  );
}

export interface RecomputeExercisePrsOptions {
  ownerId: Uuid;
  exerciseId: Uuid;
  loadExerciseWorkoutsFrom?: LoadExerciseWorkoutsFrom;
}

/** The earliest instant a `Date` can hold, so a range from here is all history. */
const EARLIEST_TIMESTAMP: Timestamp = new Date(-8.64e15).toISOString();

/**
 * Recomputes `prKinds` for `exerciseId` across all of `ownerId`'s workouts, for
 * a change that touches every one of them, such as a custom exercise's `sides`.
 *
 * Returns the number of sets patched.
 */
export async function recomputeExercisePrs(
  tx: SyncStoreTx,
  writer: LocalWriter,
  options: RecomputeExercisePrsOptions,
): Promise<number> {
  const { ownerId, exerciseId } = options;
  const loadFrom =
    options.loadExerciseWorkoutsFrom ?? loadExerciseWorkoutsFromTx;
  const workouts = await loadFrom(tx, {
    ownerId,
    exerciseId,
    fromStartedAt: EARLIEST_TIMESTAMP,
    excludeWorkoutId: "",
  });
  return recomputeLaterExerciseWorkouts(
    tx,
    writer,
    ownerId,
    exerciseId,
    await loadDefaultSides(tx, exerciseId),
    emptyExercisePrBests(),
    [],
    workouts,
  );
}

/**
 * Applies `patch` to `set` together with its newly computed `prKinds` in a
 * single outbox op, reading the current workout's sets for that exercise once,
 * and then patches any affected sibling sets in the same workout and any
 * strictly later workouts for that exercise.
 *
 * Returns the newly computed `prKinds` for the edited set.
 */
export async function patchSetAndRecomputeExercisePrs(
  tx: SyncStoreTx,
  writer: LocalWriter,
  set: StoredWorkoutSet,
  options: PatchSetAndRecomputeExercisePrsOptions,
): Promise<PrKind[]> {
  const { patch } = options;
  const alwaysIncludePrKinds = options.alwaysIncludePrKinds ?? false;
  const updatedSet: StoredWorkoutSet = {
    ...set,
    ...(patch.position !== undefined ? { position: patch.position } : {}),
    ...(patch.type !== undefined ? { type: patch.type } : {}),
    ...(patch.weightG !== undefined ? { weightG: patch.weightG } : {}),
    ...(patch.reps !== undefined ? { reps: patch.reps } : {}),
    ...(patch.durationS !== undefined ? { durationS: patch.durationS } : {}),
    ...(patch.distanceM !== undefined ? { distanceM: patch.distanceM } : {}),
    ...(patch.rpe !== undefined ? { rpe: patch.rpe } : {}),
    ...(patch.completedAt !== undefined
      ? { completedAt: patch.completedAt }
      : {}),
  };

  // Editing an incomplete set that stays incomplete, or a warmup that stays a
  // warmup, cannot change PR history for this or any other set.
  if (
    (!isPrEligible(set) && !isPrEligible(updatedSet)) ||
    (set.type === "warmup" && updatedSet.type === "warmup")
  ) {
    const needsPrPatch = alwaysIncludePrKinds || !samePrKinds(set.prKinds, []);
    await writer.patchSet(tx, set.id, {
      ...patch,
      ...(needsPrPatch ? { prKinds: [] } : {}),
    });
    return [];
  }

  const [entry, workout] = await Promise.all([
    tx.getEntry(set.entryId),
    tx.getWorkout(set.workoutId),
  ]);
  if (!entry || !workout || workout.ownerId !== set.ownerId) {
    const needsPrPatch = alwaysIncludePrKinds || !samePrKinds(set.prKinds, []);
    await writer.patchSet(tx, set.id, {
      ...patch,
      ...(needsPrPatch ? { prKinds: [] } : {}),
    });
    return [];
  }

  const loadFrom =
    options.loadExerciseWorkoutsFrom ?? loadExerciseWorkoutsFromTx;
  const [{ eligible, ineligible }, otherWorkouts] = await Promise.all([
    loadWorkoutExerciseSets(
      tx,
      set.ownerId,
      workout.id,
      entry.exerciseId,
      updatedSet,
    ),
    loadFrom(tx, {
      ownerId: set.ownerId,
      exerciseId: entry.exerciseId,
      fromStartedAt: workout.startedAt,
      excludeWorkoutId: workout.id,
    }),
  ]);

  const sameStartSiblings: StoredWorkout[] = [];
  const laterWorkouts: StoredWorkout[] = [];
  for (const other of otherWorkouts) {
    const cmp = compareTimestamps(other.startedAt, workout.startedAt);
    if (cmp === 0) sameStartSiblings.push(other);
    else if (cmp > 0) laterWorkouts.push(other);
  }

  if (eligible.length === 0 && laterWorkouts.length === 0) {
    const needsPrPatch = alwaysIncludePrKinds || !samePrKinds(set.prKinds, []);
    await writer.patchSet(tx, set.id, {
      ...patch,
      ...(needsPrPatch ? { prKinds: [] } : {}),
    });
    for (const other of ineligible) {
      if (other.id !== set.id && !samePrKinds(other.prKinds, [])) {
        await writer.patchSet(tx, other.id, { prKinds: [] });
      }
    }
    return [];
  }

  const defaultSides = await loadDefaultSides(tx, entry.exerciseId);
  const loadPriorBest = options.loadPriorBest ?? loadPriorExercisePrBestsFromTx;
  const runningBest = await loadPriorBest(tx, {
    ownerId: set.ownerId,
    exerciseId: entry.exerciseId,
    beforeStartedAt: workout.startedAt,
    excludeWorkoutId: workout.id,
  });

  eligible.sort((a, b) =>
    compareSameWorkoutSets(a.set, a.entry, b.set, b.entry),
  );

  let updatedSetPrKinds: PrKind[] = [];
  const siblingPatches: Array<{ setId: Uuid; prKinds: PrKind[] }> = [];

  for (const other of ineligible) {
    if (other.id !== set.id && !samePrKinds(other.prKinds, [])) {
      siblingPatches.push({ setId: other.id, prKinds: [] });
    }
  }

  for (const { set: current, entry: currentEntry } of eligible) {
    const metrics = extractMetrics(current, currentEntry.sides ?? defaultSides);
    const expected = computePrKindsFromMetrics(metrics, runningBest);
    mergeMetricsIntoBest(runningBest, metrics);
    if (current.id === set.id) {
      updatedSetPrKinds = expected;
    } else if (!samePrKinds(current.prKinds, expected)) {
      siblingPatches.push({ setId: current.id, prKinds: expected });
    }
  }

  const needsPrPatch =
    alwaysIncludePrKinds || !samePrKinds(set.prKinds, updatedSetPrKinds);
  await writer.patchSet(tx, set.id, {
    ...patch,
    ...(needsPrPatch ? { prKinds: updatedSetPrKinds } : {}),
  });

  for (const sibling of siblingPatches) {
    await writer.patchSet(tx, sibling.setId, { prKinds: sibling.prKinds });
  }

  await recomputeLaterExerciseWorkouts(
    tx,
    writer,
    set.ownerId,
    entry.exerciseId,
    defaultSides,
    runningBest,
    sameStartSiblings,
    laterWorkouts,
  );

  return updatedSetPrKinds;
}

/**
 * Recomputes `prKinds` across all of `ownerId`'s workouts in chronological
 * `startedAt` order using the exact same rules as {@link detectPrKinds}.
 *
 * Workouts sharing an identical `startedAt` are evaluated against the history
 * from strictly earlier workouts only, then merged into history together before
 * advancing to later workouts. Only sets whose `prKinds` actually changed are
 * patched via `writer.patchSet`, keeping the operation idempotent.
 *
 * Returns the number of sets patched.
 */
export async function recomputeAllPrs(
  tx: SyncStoreTx,
  writer: LocalWriter,
  ownerId: Uuid,
): Promise<number> {
  const workouts = await tx.listWorkouts(ownerId);
  workouts.sort(compareWorkoutsChronologically);

  // Best metrics across all workouts with a strictly earlier `startedAt`.
  const committedBestByExercise = new Map<Uuid, ExercisePrBests>();
  const defaultSidesByExercise = new Map<Uuid, Sides>();
  let patched = 0;

  let index = 0;
  while (index < workouts.length) {
    const groupStart = (workouts[index] as StoredWorkout).startedAt;
    const group: StoredWorkout[] = [];
    while (
      index < workouts.length &&
      compareTimestamps(
        (workouts[index] as StoredWorkout).startedAt,
        groupStart,
      ) === 0
    ) {
      group.push(workouts[index] as StoredWorkout);
      index += 1;
    }

    const groupBestByExercise = new Map<Uuid, ExercisePrBests>();

    for (const workout of group) {
      const [entries, sets] = await Promise.all([
        tx.listEntriesByWorkout(workout.id),
        tx.listSetsByWorkout(workout.id),
      ]);
      const entryById = new Map<Uuid, StoredExerciseEntry>(
        entries.map((e) => [e.id, e]),
      );

      const eligibleByExercise = new Map<
        Uuid,
        Array<{ set: StoredWorkoutSet; entry: StoredExerciseEntry }>
      >();

      for (const set of sets) {
        if (set.ownerId !== ownerId) continue;
        const entry = entryById.get(set.entryId);
        if (!isPrEligible(set) || !entry) {
          if (!samePrKinds(set.prKinds, [])) {
            await writer.patchSet(tx, set.id, { prKinds: [] });
            patched += 1;
          }
          continue;
        }
        let bucket = eligibleByExercise.get(entry.exerciseId);
        if (!bucket) {
          bucket = [];
          eligibleByExercise.set(entry.exerciseId, bucket);
        }
        bucket.push({ set, entry });
      }

      for (const [exerciseId, items] of eligibleByExercise) {
        let defaultSides = defaultSidesByExercise.get(exerciseId);
        if (defaultSides === undefined) {
          defaultSides = await loadDefaultSides(tx, exerciseId);
          defaultSidesByExercise.set(exerciseId, defaultSides);
        }
        items.sort((a, b) =>
          compareSameWorkoutSets(a.set, a.entry, b.set, b.entry),
        );
        const runningBest = cloneBestMetrics(
          committedBestByExercise.get(exerciseId),
        );
        let groupBest = groupBestByExercise.get(exerciseId);
        if (!groupBest) {
          groupBest = emptyExercisePrBests();
          groupBestByExercise.set(exerciseId, groupBest);
        }

        for (const { set, entry } of items) {
          const metrics = extractMetrics(set, entry.sides ?? defaultSides);
          const expected = computePrKindsFromMetrics(metrics, runningBest);
          mergeMetricsIntoBest(runningBest, metrics);
          mergeMetricsIntoBest(groupBest, metrics);
          if (!samePrKinds(set.prKinds, expected)) {
            await writer.patchSet(tx, set.id, { prKinds: expected });
            patched += 1;
          }
        }
      }
    }

    for (const [exerciseId, groupBest] of groupBestByExercise) {
      let committed = committedBestByExercise.get(exerciseId);
      if (!committed) {
        committed = emptyExercisePrBests();
        committedBestByExercise.set(exerciseId, committed);
      }
      mergeMetricsIntoBest(committed, groupBest);
    }
  }

  return patched;
}
