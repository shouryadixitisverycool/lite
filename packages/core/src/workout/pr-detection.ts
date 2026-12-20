import type { PrKind, Timestamp, Uuid } from "../protocol/types.ts";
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

function extractMetrics(set: SetMetricInput): ExercisePrBests {
  const weight = set.weightG !== null && set.weightG > 0 ? set.weightG : null;
  const reps = set.reps !== null && set.reps > 0 ? set.reps : null;
  const volume = weight !== null && reps !== null ? weight * reps : null;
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
 * (ignoring ordering differences, while rejecting duplicates).
 */
export function samePrKinds(
  a: readonly string[],
  b: readonly string[],
): boolean {
  if (a.length !== b.length) return false;
  if (a.length === 0) return true;
  const setA = new Set(a);
  if (setA.size !== b.length) return false;
  for (const kind of b) {
    if (!setA.has(kind)) return false;
  }
  return true;
}

async function loadPriorExercisePrBestsFromTx(
  tx: SyncStoreTx,
  query: PriorExercisePrQuery,
): Promise<ExercisePrBests> {
  const workouts = await tx.listWorkouts(query.ownerId);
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
        mergeMetricsIntoBest(bestPrior, extractMetrics(candidate));
      }
    }
  }

  return bestPrior;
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
  const targetMetrics = extractMetrics(set);
  if (!hasAnyPositiveMetric(targetMetrics)) return [];

  const entry = await tx.getEntry(set.entryId);
  if (!entry) return [];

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
      mergeMetricsIntoBest(bestPrior, extractMetrics(candidate));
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
    const targetMetrics = extractMetrics(set);
    if (!hasAnyPositiveMetric(targetMetrics)) return [];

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
 *   - `"volume"`: `weightG * reps`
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
 * Used after editing a completed set (`setWeight`, `addReps`), unticking a set
 * (`uncompleteSet`), or completing a set out of order so earlier and later sets
 * of that exercise in the same workout never keep stale PR badges.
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

  const entries = await tx.listEntriesByWorkout(workoutId);
  const matchingEntries = entries.filter((e) => e.exerciseId === exerciseId);
  if (matchingEntries.length === 0) return 0;

  const eligible: Array<{
    set: StoredWorkoutSet;
    entry: StoredExerciseEntry;
  }> = [];
  let patched = 0;

  for (const entry of matchingEntries) {
    const sets = await tx.listSetsByEntry(entry.id);
    for (const set of sets) {
      if (set.ownerId !== ownerId) continue;
      if (!isPrEligible(set)) {
        if (!samePrKinds(set.prKinds, [])) {
          await writer.patchSet(tx, set.id, { prKinds: [] });
          patched += 1;
        }
        continue;
      }
      eligible.push({ set, entry });
    }
  }

  if (eligible.length === 0) return patched;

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

  for (const { set } of eligible) {
    const metrics = extractMetrics(set);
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
  workouts.sort(
    (a, b) =>
      compareTimestamps(a.startedAt, b.startedAt) ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );

  // Best metrics across all workouts with a strictly earlier `startedAt`.
  const committedBestByExercise = new Map<Uuid, ExercisePrBests>();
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

        for (const { set } of items) {
          const metrics = extractMetrics(set);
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
