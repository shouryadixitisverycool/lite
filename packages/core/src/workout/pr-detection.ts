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

type SetMetrics = Record<PrKind, number | null>;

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

function emptyBestMetrics(): SetMetrics {
  return {
    weight: null,
    oneRm: null,
    volume: null,
    reps: null,
    duration: null,
    distance: null,
  };
}

function cloneBestMetrics(best: SetMetrics | undefined): SetMetrics {
  return best ? { ...best } : emptyBestMetrics();
}

function extractMetrics(set: SetMetricInput): SetMetrics {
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

function hasAnyPositiveMetric(metrics: SetMetrics): boolean {
  for (const kind of PR_KIND_ORDER) {
    if (metrics[kind] !== null) return true;
  }
  return false;
}

function mergeMetricsIntoBest(best: SetMetrics, metrics: SetMetrics): void {
  for (const kind of PR_KIND_ORDER) {
    const value = metrics[kind];
    if (value === null) continue;
    const prev = best[kind];
    if (prev === null || value > prev) {
      best[kind] = value;
    }
  }
}

function mergeBestIntoBest(target: SetMetrics, source: SetMetrics): void {
  mergeMetricsIntoBest(target, source);
}

function computePrKindsFromMetrics(
  metrics: SetMetrics,
  bestPrior: SetMetrics,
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

function samePrKinds(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  if (a.length === 0) return true;
  const setA = new Set(a);
  if (setA.size !== b.length) return false;
  for (const kind of b) {
    if (!setA.has(kind)) return false;
  }
  return true;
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
export const detectPrKinds: DetectPrKinds = async (
  tx: SyncStoreTx,
  set: StoredWorkoutSet,
): Promise<PrKind[]> => {
  if (!isPrEligible(set)) return [];
  const targetMetrics = extractMetrics(set);
  if (!hasAnyPositiveMetric(targetMetrics)) return [];

  const [entry, workout] = await Promise.all([
    tx.getEntry(set.entryId),
    tx.getWorkout(set.workoutId),
  ]);
  if (!entry || !workout) return [];

  const workouts = await tx.listWorkouts(set.ownerId);
  const bestPrior = emptyBestMetrics();

  for (const otherWorkout of workouts) {
    const startCmp = compareTimestamps(
      otherWorkout.startedAt,
      workout.startedAt,
    );
    if (startCmp > 0) continue;
    if (startCmp === 0 && otherWorkout.id !== workout.id) continue;

    const entries = await tx.listEntriesByWorkout(otherWorkout.id);
    const matchingEntries = entries.filter(
      (e) => e.exerciseId === entry.exerciseId,
    );
    if (matchingEntries.length === 0) continue;

    const sameWorkout = otherWorkout.id === workout.id;
    for (const matchingEntry of matchingEntries) {
      const sets = await tx.listSetsByEntry(matchingEntry.id);
      for (const candidate of sets) {
        if (candidate.id === set.id) continue;
        if (!isPrEligible(candidate)) continue;
        if (
          sameWorkout &&
          compareSameWorkoutSets(candidate, matchingEntry, set, entry) >= 0
        ) {
          continue;
        }
        mergeMetricsIntoBest(bestPrior, extractMetrics(candidate));
      }
    }
  }

  return computePrKindsFromMetrics(targetMetrics, bestPrior);
};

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
  const committedBestByExercise = new Map<Uuid, SetMetrics>();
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

    const groupBestByExercise = new Map<Uuid, SetMetrics>();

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
          groupBest = emptyBestMetrics();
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
        committed = emptyBestMetrics();
        committedBestByExercise.set(exerciseId, committed);
      }
      mergeBestIntoBest(committed, groupBest);
    }
  }

  return patched;
}
