import { getLibraryExercise } from "../library/catalog.ts";
import { defaultSidesFrom, setVolumeG } from "../library/sides.ts";
import type {
  ExerciseKind,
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
import {
  applySidePatch,
  isAnySideLogged,
  isSplit,
  lastLoggedAt,
  liftsOf,
  type SplitFields,
} from "./split-sets.ts";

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

/** Reps done with help. `weightG` is below zero. */
export interface HelpedReps {
  weightG: number;
  reps: number;
}

/**
 * Best recorded values per PR metric across a set of completed non-warmup sets.
 * `null` means no prior value exists for that metric.
 *
 * `weight` is positive, except on an assisted exercise. There it's a place on
 * one line, with help below zero, no help at zero and added weight above it.
 *
 * `oneRm` is stored in exact `30_000x` scaled Epley units
 * (`reps === 1 ? weightG * 30 : weightG * (30 + reps)`) so integer gram/rep
 * comparisons avoid IEEE-754 float noise on ties.
 */
export interface ExercisePrBests extends Record<PrKind, number | null> {
  /**
   * The best volume with every even set counted on both sides, whatever its
   * entry's `sides` says. It replaces `volume` once a split set is involved,
   * because a split 20 x 8 is 320 kg and the same work even can be stored as
   * 160.
   */
  bothSidesVolume: number | null;
  hasSplitSet: boolean;
  /**
   * Reps done with help on an assisted exercise, which `reps` leaves out. More
   * reps with more help are no record, so each amount of help has its own best.
   */
  helpedReps: readonly HelpedReps[];
}

/** What an exercise's records depend on besides its sets. */
export interface ExerciseRules {
  /** For entries that don't override it. */
  defaultSides: Sides;
  /** A weight below zero is help. */
  assisted: boolean;
}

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

export interface ExerciseWorkoutSetEntry {
  set: StoredWorkoutSet;
  entry: Pick<StoredExerciseEntry, "id" | "position" | "sides">;
}

export interface ExerciseWorkoutWithSets {
  workout: Pick<StoredWorkout, "id" | "startedAt">;
  sets: ExerciseWorkoutSetEntry[];
}

/**
 * Loads all sets (eligible and ineligible, including unlogged split sets) of
 * `ownerId` for `exerciseId` in workouts with `startedAt >= fromStartedAt`
 * (excluding `excludeWorkoutId`), grouped by workout. Backed by a single
 * indexed SQL join in SQLite so later-workout PR recomputes avoid per-workout
 * N+1 entry/set lookups.
 */
export type LoadExerciseWorkoutSetsFrom = (
  tx: SyncStoreTx,
  query: ExerciseWorkoutsFromQuery,
) => Promise<ExerciseWorkoutWithSets[]>;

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
  /** Leaves sets at x2 without a volume record they don't already have. */
  noNewVolumeAtBothSides?: boolean;
}

export interface RecomputeExercisePrsFromWorkoutOptions
  extends Omit<RecomputeWorkoutExercisePrsOptions, "noNewVolumeAtBothSides"> {
  loadExerciseWorkoutsFrom?: LoadExerciseWorkoutsFrom;
  loadExerciseWorkoutSetsFrom?: LoadExerciseWorkoutSetsFrom;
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
  loadExerciseWorkoutSetsFrom?: LoadExerciseWorkoutSetsFrom;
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
  loadExerciseWorkoutSetsFrom?: LoadExerciseWorkoutSetsFrom;
}

type SetMetricInput = SplitFields &
  Pick<StoredWorkoutSet, "durationS" | "distanceM">;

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
    bothSidesVolume: null,
    hasSplitSet: false,
    helpedReps: [],
  };
}

function cloneBestMetrics(best: ExercisePrBests | undefined): ExercisePrBests {
  return best ? { ...best } : emptyExercisePrBests();
}

/** The rules for `exerciseId`, given its custom exercise row if it has one. */
export function exerciseRulesFrom(
  exerciseId: Uuid,
  custom:
    | { kind?: string | null | undefined; sides?: Sides | null | undefined }
    | null
    | undefined,
): ExerciseRules {
  const kind = getLibraryExercise(exerciseId)?.kind ?? custom?.kind;
  return {
    defaultSides: defaultSidesFrom(exerciseId, custom?.sides),
    assisted: kind === ("assistedBodyweight" satisfies ExerciseKind),
  };
}

/**
 * Reads a row only for custom exercises. Load the rules once per recompute and
 * pass them down.
 */
async function loadExerciseRules(
  tx: SyncStoreTx,
  exerciseId: Uuid,
): Promise<ExerciseRules> {
  const custom =
    getLibraryExercise(exerciseId) === null
      ? await tx.getCustomExercise(exerciseId)
      : null;
  return exerciseRulesFrom(exerciseId, custom);
}

/**
 * What one logged set can hold a record for. Only volume uses `sides`. Weight,
 * reps and e1RM compare as entered, each from the better side of a split set.
 */
export function setPrMetrics(
  set: SetMetricInput,
  sides: Sides,
  assisted: boolean,
): ExercisePrBests {
  const best = emptyExercisePrBests();
  const helpedReps: HelpedReps[] = [];
  const raise = (kind: "weight" | "oneRm" | "reps", value: number) => {
    best[kind] = Math.max(best[kind] ?? value, value);
  };
  for (const { weightG, reps } of liftsOf(set)) {
    const hasWeight = weightG !== null && weightG > 0;
    const hasReps = reps !== null && reps > 0;
    if (hasWeight) raise("weight", weightG);
    else if (assisted && hasReps) raise("weight", weightG ?? 0);
    if (hasReps) {
      if (assisted && weightG !== null && weightG < 0)
        helpedReps.push({ weightG, reps });
      else raise("reps", reps);
    }
    if (hasWeight && hasReps) raise("oneRm", scaledEpley1RM(weightG, reps));
  }
  best.volume = setVolumeG(set, sides) || null;
  best.bothSidesVolume = setVolumeG(set, 2) || null;
  best.hasSplitSet = isSplit(set);
  best.helpedReps = helpedReps;
  if (set.durationS !== null && set.durationS > 0)
    best.duration = set.durationS;
  if (set.distanceM !== null && set.distanceM > 0)
    best.distance = set.distanceM;
  return best;
}

function entryPrMetrics(
  set: SetMetricInput,
  entry: Pick<StoredExerciseEntry, "sides">,
  { defaultSides, assisted }: ExerciseRules,
): ExercisePrBests {
  return setPrMetrics(set, entry.sides ?? defaultSides, assisted);
}

export function hasAnyPositiveMetric(metrics: ExercisePrBests): boolean {
  for (const kind of PR_KIND_ORDER) {
    if (metrics[kind] !== null) return true;
  }
  return metrics.helpedReps.length > 0;
}

/** The most reps with each amount of help. */
function mergeHelpedReps(
  best: readonly HelpedReps[],
  more: readonly HelpedReps[],
): readonly HelpedReps[] {
  if (more.length === 0) return best;
  const byWeight = new Map(best.map((lift) => [lift.weightG, lift]));
  for (const lift of more)
    if (lift.reps > (byWeight.get(lift.weightG)?.reps ?? 0))
      byWeight.set(lift.weightG, lift);
  return [...byWeight.values()];
}

/** The most reps done with no more help than `weightG`, or null without any. */
function mostRepsWithin(best: ExercisePrBests, weightG: number): number | null {
  let most = best.reps;
  for (const lift of best.helpedReps)
    if (lift.weightG >= weightG) most = Math.max(most ?? 0, lift.reps);
  return most;
}

export interface RepsRecord {
  /** Below zero for help. Zero stands for any set without it. */
  weightG: number;
  reps: number;
  /** The reps it beat, done with the same or less help. */
  before: number;
}

/**
 * The reps in `metrics` that beat every set in `prior` with the same or less
 * help, or null. Like the other records it needs such a set to beat. Reps with
 * help also need an earlier set with at least that much, or taking a thicker
 * band to do more reps would be a record.
 */
export function repsRecord(
  metrics: ExercisePrBests,
  prior: ExercisePrBests,
): RepsRecord | null {
  // The least help first, then the side with more reps.
  const lifts = [...metrics.helpedReps].sort(
    (a, b) => b.weightG - a.weightG || b.reps - a.reps,
  );
  if (metrics.reps !== null) lifts.unshift({ weightG: 0, reps: metrics.reps });
  for (const { weightG, reps } of lifts) {
    if (
      weightG < 0 &&
      !prior.helpedReps.some((lift) => lift.weightG <= weightG)
    )
      continue;
    const before = mostRepsWithin(prior, weightG);
    if (before !== null && reps > before) return { weightG, reps, before };
  }
  return null;
}

export function mergeMetricsIntoBest(
  best: ExercisePrBests,
  metrics: ExercisePrBests,
): void {
  for (const kind of [...PR_KIND_ORDER, "bothSidesVolume"] as const) {
    const value = metrics[kind];
    if (value === null) continue;
    const prev = best[kind];
    if (prev === null || value > prev) {
      best[kind] = value;
    }
  }
  best.hasSplitSet ||= metrics.hasSplitSet;
  best.helpedReps = mergeHelpedReps(best.helpedReps, metrics.helpedReps);
}

/**
 * The records `metrics` sets over `bestPrior`, in canonical order. Volume
 * compares both sides with both sides once either has a split set, or when
 * `splitWorkout` says the workout has one for this exercise, logged or not. The
 * first split turns a x1 entry to x2, and without that rule the even sets
 * before it would count double against last time and earn a record.
 */
export function computePrKindsFromMetrics(
  metrics: ExercisePrBests,
  bestPrior: ExercisePrBests,
  splitWorkout: boolean,
): PrKind[] {
  const volume =
    splitWorkout || metrics.hasSplitSet || bestPrior.hasSplitSet
      ? "bothSidesVolume"
      : "volume";
  const prs: PrKind[] = [];
  for (const kind of PR_KIND_ORDER) {
    if (kind === "reps") {
      if (repsRecord(metrics, bestPrior) !== null) prs.push(kind);
      continue;
    }
    const measure = kind === "volume" ? volume : kind;
    const value = metrics[measure];
    const prior = bestPrior[measure];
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
export function compareTimestamps(a: Timestamp, b: Timestamp): number {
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
  a: Pick<StoredWorkout, "id" | "startedAt">,
  b: Pick<StoredWorkout, "id" | "startedAt">,
): number {
  return (
    compareTimestamps(a.startedAt, b.startedAt) ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  );
}

function compareSameWorkoutSets(
  aSet: StoredWorkoutSet,
  aEntry: Pick<StoredExerciseEntry, "id" | "position">,
  bSet: StoredWorkoutSet,
  bEntry: Pick<StoredExerciseEntry, "id" | "position">,
): number {
  const timeCmp = compareTimestamps(
    lastLoggedAt(aSet) as Timestamp,
    lastLoggedAt(bSet) as Timestamp,
  );
  if (timeCmp !== 0) return timeCmp;
  const entryCmp = compareByPosition(aEntry, bEntry);
  if (entryCmp !== 0) return entryCmp;
  return compareByPosition(aSet, bSet);
}

function isPrEligible(set: StoredWorkoutSet): boolean {
  return isAnySideLogged(set) && set.type !== "warmup";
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
  const rules = await loadExerciseRules(tx, query.exerciseId);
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
          entryPrMetrics(candidate, matchingEntry, rules),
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

interface LoadedWorkoutExerciseSets {
  eligible: ExerciseWorkoutSetEntry[];
  ineligible: StoredWorkoutSet[];
  /** True when any of the sets is split, logged or not. */
  splitWorkout: boolean;
}

interface RecomputeTargetWorkout {
  id: Uuid;
  startedAt: Timestamp;
  sets?: readonly ExerciseWorkoutSetEntry[];
}

function partitionWorkoutExerciseSets(
  items: readonly ExerciseWorkoutSetEntry[],
  ownerId: Uuid,
): LoadedWorkoutExerciseSets {
  const eligible: ExerciseWorkoutSetEntry[] = [];
  const ineligible: StoredWorkoutSet[] = [];
  let splitWorkout = false;

  for (const { set, entry } of items) {
    if (set.ownerId !== ownerId) continue;
    splitWorkout ||= isSplit(set);
    if (!isPrEligible(set)) {
      ineligible.push(set);
    } else {
      eligible.push({ set, entry });
    }
  }

  return { eligible, ineligible, splitWorkout };
}

async function loadOtherExerciseWorkouts(
  tx: SyncStoreTx,
  query: ExerciseWorkoutsFromQuery,
  options: {
    loadExerciseWorkoutsFrom?: LoadExerciseWorkoutsFrom;
    loadExerciseWorkoutSetsFrom?: LoadExerciseWorkoutSetsFrom;
  },
): Promise<RecomputeTargetWorkout[]> {
  if (options.loadExerciseWorkoutSetsFrom) {
    const items = await options.loadExerciseWorkoutSetsFrom(tx, query);
    return items.map(({ workout, sets }) => ({
      id: workout.id,
      startedAt: workout.startedAt,
      sets,
    }));
  }
  const loadFrom =
    options.loadExerciseWorkoutsFrom ?? loadExerciseWorkoutsFromTx;
  return loadFrom(tx, query);
}

async function loadWorkoutExerciseSets(
  tx: SyncStoreTx,
  ownerId: Uuid,
  workoutId: Uuid,
  exerciseId: Uuid,
  overrideSet?: StoredWorkoutSet,
): Promise<LoadedWorkoutExerciseSets> {
  const entries = await tx.listEntriesByWorkout(workoutId);
  const matchingEntries = entries.filter((e) => e.exerciseId === exerciseId);
  const eligible: ExerciseWorkoutSetEntry[] = [];
  const ineligible: StoredWorkoutSet[] = [];
  let splitWorkout = false;

  for (const entry of matchingEntries) {
    const sets = await tx.listSetsByEntry(entry.id);
    for (const rawSet of sets) {
      const set =
        overrideSet && rawSet.id === overrideSet.id ? overrideSet : rawSet;
      if (set.ownerId !== ownerId) continue;
      splitWorkout ||= isSplit(set);
      if (!isPrEligible(set)) {
        ineligible.push(set);
      } else {
        eligible.push({ set, entry });
      }
    }
  }

  return { eligible, ineligible, splitWorkout };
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
  rules: ExerciseRules,
  committedBest: ExercisePrBests,
  sameStartSiblings: readonly RecomputeTargetWorkout[],
  laterWorkouts: RecomputeTargetWorkout[],
): Promise<number> {
  if (laterWorkouts.length === 0) return 0;

  // Same-startedAt sibling workouts do not see each other, but strictly later
  // workouts see all of them.
  for (const sibling of sameStartSiblings) {
    const { eligible } =
      sibling.sets !== undefined
        ? partitionWorkoutExerciseSets(sibling.sets, ownerId)
        : await loadWorkoutExerciseSets(tx, ownerId, sibling.id, exerciseId);
    for (const { set, entry } of eligible) {
      mergeMetricsIntoBest(committedBest, entryPrMetrics(set, entry, rules));
    }
  }

  laterWorkouts.sort(compareWorkoutsChronologically);
  let patched = 0;

  let index = 0;
  while (index < laterWorkouts.length) {
    const groupStart = (laterWorkouts[index] as RecomputeTargetWorkout)
      .startedAt;
    const group: RecomputeTargetWorkout[] = [];
    while (
      index < laterWorkouts.length &&
      compareTimestamps(
        (laterWorkouts[index] as RecomputeTargetWorkout).startedAt,
        groupStart,
      ) === 0
    ) {
      group.push(laterWorkouts[index] as RecomputeTargetWorkout);
      index += 1;
    }

    const groupBest = emptyExercisePrBests();

    for (const workout of group) {
      const { eligible, ineligible, splitWorkout } =
        workout.sets !== undefined
          ? partitionWorkoutExerciseSets(workout.sets, ownerId)
          : await loadWorkoutExerciseSets(tx, ownerId, workout.id, exerciseId);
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
        const metrics = entryPrMetrics(set, entry, rules);
        const expected = computePrKindsFromMetrics(
          metrics,
          runningBest,
          splitWorkout,
        );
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
  if (!hasAnyPositiveMetric(setPrMetrics(set, 1, false))) return [];

  const entry = await tx.getEntry(set.entryId);
  if (!entry) return [];
  const rules = await loadExerciseRules(tx, entry.exerciseId);
  const targetMetrics = entryPrMetrics(set, entry, rules);

  const bestPrior = cloneBestMetrics(priorWorkoutBest);
  let splitWorkout = isSplit(set);
  const workoutEntries = await tx.listEntriesByWorkout(set.workoutId);
  const matchingEntries = workoutEntries.filter(
    (e) => e.exerciseId === entry.exerciseId,
  );

  for (const matchingEntry of matchingEntries) {
    const sets = await tx.listSetsByEntry(matchingEntry.id);
    for (const candidate of sets) {
      if (candidate.id === set.id) continue;
      if (candidate.ownerId !== set.ownerId) continue;
      splitWorkout ||= isSplit(candidate);
      if (!isPrEligible(candidate)) continue;
      if (compareSameWorkoutSets(candidate, matchingEntry, set, entry) >= 0) {
        continue;
      }
      mergeMetricsIntoBest(
        bestPrior,
        entryPrMetrics(candidate, matchingEntry, rules),
      );
    }
  }

  return computePrKindsFromMetrics(targetMetrics, bestPrior, splitWorkout);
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
    if (!hasAnyPositiveMetric(setPrMetrics(set, 1, false))) return [];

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
 * - Warm-up (`type === "warmup"`) and unlogged (see `isAnySideLogged`) sets
 *   never earn PRs and never count as prior history.
 * - A metric is evaluated only when its required field(s) are strictly `> 0`:
 *   - `"weight"`: `weightG`. On an assisted exercise a set with reps also counts
 *     at zero and below, so less help beats more, and none beats any.
 *   - `"oneRm"`: Epley estimated 1RM from `weightG` and `reps`
 *   - `"volume"`: `weightG * reps * sides` (see `resolveEffectiveSides`), or
 *     left plus right for a split set (see `ExercisePrBests.bothSidesVolume`)
 *   - `"reps"`: `reps`. On an assisted exercise only earlier sets with the same
 *     or less help count, see {@link repsRecord}.
 *   - `"duration"`: `durationS`
 *   - `"distance"`: `distanceM`
 * - A split set counts the better side for weight, reps and 1RM. With one side
 *   open, only the logged one counts.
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
 *      workout, ordered by when they were last logged, then `(entry.position, entry.id)`,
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

  const { eligible, ineligible, splitWorkout } = await loadWorkoutExerciseSets(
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

  const rules = await loadExerciseRules(tx, exerciseId);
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
    const sides = entry.sides ?? rules.defaultSides;
    const metrics = setPrMetrics(set, sides, rules.assisted);
    let expected = computePrKindsFromMetrics(metrics, priorBest, splitWorkout);
    if (
      options.noNewVolumeAtBothSides &&
      sides === 2 &&
      !set.prKinds.includes("volume")
    )
      expected = expected.filter((kind) => kind !== "volume");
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

  const { eligible, ineligible, splitWorkout } = await loadWorkoutExerciseSets(
    tx,
    ownerId,
    workoutId,
    exerciseId,
  );
  const otherWorkouts = await loadOtherExerciseWorkouts(
    tx,
    {
      ownerId,
      exerciseId,
      fromStartedAt: workout.startedAt,
      excludeWorkoutId: workout.id,
    },
    options,
  );
  const sameStartSiblings: RecomputeTargetWorkout[] = [];
  const laterWorkouts: RecomputeTargetWorkout[] = [];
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

  const rules = await loadExerciseRules(tx, exerciseId);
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
    const metrics = entryPrMetrics(set, entry, rules);
    const expected = computePrKindsFromMetrics(
      metrics,
      runningBest,
      splitWorkout,
    );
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
    rules,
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
  const otherWorkouts = await loadOtherExerciseWorkouts(
    tx,
    {
      ownerId,
      exerciseId,
      fromStartedAt: deletedWorkoutStartedAt,
      excludeWorkoutId: deletedWorkoutId,
    },
    options,
  );
  const sameStartSiblings: RecomputeTargetWorkout[] = [];
  const laterWorkouts: RecomputeTargetWorkout[] = [];
  for (const other of otherWorkouts) {
    const cmp = compareTimestamps(other.startedAt, deletedWorkoutStartedAt);
    if (cmp === 0) sameStartSiblings.push(other);
    else if (cmp > 0) laterWorkouts.push(other);
  }

  if (laterWorkouts.length === 0) return 0;

  const rules = await loadExerciseRules(tx, exerciseId);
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
    rules,
    runningBest,
    sameStartSiblings,
    laterWorkouts,
  );
}

export interface RecomputeExercisePrsOptions {
  ownerId: Uuid;
  exerciseId: Uuid;
  loadExerciseWorkoutsFrom?: LoadExerciseWorkoutsFrom;
  loadExerciseWorkoutSetsFrom?: LoadExerciseWorkoutSetsFrom;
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
  const workouts = await loadOtherExerciseWorkouts(
    tx,
    {
      ownerId,
      exerciseId,
      fromStartedAt: EARLIEST_TIMESTAMP,
      excludeWorkoutId: "",
    },
    options,
  );
  if (workouts.length === 0) return 0;
  return recomputeLaterExerciseWorkouts(
    tx,
    writer,
    ownerId,
    exerciseId,
    await loadExerciseRules(tx, exerciseId),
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
    ...applySidePatch(set, patch),
    ...(patch.position !== undefined ? { position: patch.position } : {}),
    ...(patch.type !== undefined ? { type: patch.type } : {}),
    ...(patch.durationS !== undefined ? { durationS: patch.durationS } : {}),
    ...(patch.distanceM !== undefined ? { distanceM: patch.distanceM } : {}),
    ...(patch.rpe !== undefined ? { rpe: patch.rpe } : {}),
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

  const [{ eligible, ineligible, splitWorkout }, otherWorkouts] =
    await Promise.all([
      loadWorkoutExerciseSets(
        tx,
        set.ownerId,
        workout.id,
        entry.exerciseId,
        updatedSet,
      ),
      loadOtherExerciseWorkouts(
        tx,
        {
          ownerId: set.ownerId,
          exerciseId: entry.exerciseId,
          fromStartedAt: workout.startedAt,
          excludeWorkoutId: workout.id,
        },
        options,
      ),
    ]);

  const sameStartSiblings: RecomputeTargetWorkout[] = [];
  const laterWorkouts: RecomputeTargetWorkout[] = [];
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

  const rules = await loadExerciseRules(tx, entry.exerciseId);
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
    const metrics = entryPrMetrics(current, currentEntry, rules);
    const expected = computePrKindsFromMetrics(
      metrics,
      runningBest,
      splitWorkout,
    );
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
    rules,
    runningBest,
    sameStartSiblings,
    laterWorkouts,
  );

  return updatedSetPrKinds;
}

/** Workouts `recomputeAllPrs` reads at a time, to bound its memory on a long history. */
const RECOMPUTE_READ_AHEAD = 100;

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
  const rulesByExercise = new Map<Uuid, ExerciseRules>();
  let patched = 0;

  const recomputeGroup = async (
    tx: SyncStoreTx,
    group: readonly StoredWorkout[],
  ): Promise<void> => {
    const groupBestByExercise = new Map<Uuid, ExercisePrBests>();

    for (const workout of group) {
      const [entries, sets] = await Promise.all([
        tx.listEntriesByWorkout(workout.id),
        tx.listSetsByWorkout(workout.id),
      ]);
      const entryById = new Map<Uuid, StoredExerciseEntry>(
        entries.map((e) => [e.id, e]),
      );

      const splitExercises = new Set<Uuid>();
      const eligibleByExercise = new Map<
        Uuid,
        Array<{ set: StoredWorkoutSet; entry: StoredExerciseEntry }>
      >();

      for (const set of sets) {
        if (set.ownerId !== ownerId) continue;
        const entry = entryById.get(set.entryId);
        if (entry && isSplit(set)) splitExercises.add(entry.exerciseId);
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
        const splitWorkout = splitExercises.has(exerciseId);
        let rules = rulesByExercise.get(exerciseId);
        if (rules === undefined) {
          rules = await loadExerciseRules(tx, exerciseId);
          rulesByExercise.set(exerciseId, rules);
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
          const metrics = entryPrMetrics(set, entry, rules);
          const expected = computePrKindsFromMetrics(
            metrics,
            runningBest,
            splitWorkout,
          );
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
  };

  let index = 0;
  while (index < workouts.length) {
    // Whole groups only, since workouts with one `startedAt` are judged together.
    const groups: StoredWorkout[][] = [];
    const workoutIds: Uuid[] = [];
    while (
      index < workouts.length &&
      workoutIds.length < RECOMPUTE_READ_AHEAD
    ) {
      const group: StoredWorkout[] = [];
      const { startedAt } = workouts[index] as StoredWorkout;
      while (
        index < workouts.length &&
        compareTimestamps(
          (workouts[index] as StoredWorkout).startedAt,
          startedAt,
        ) === 0
      ) {
        const workout = workouts[index] as StoredWorkout;
        group.push(workout);
        workoutIds.push(workout.id);
        index += 1;
      }
      groups.push(group);
    }
    await tx.withWorkoutRows(
      { workoutIds, entryIds: [], setIds: [] },
      async (batch) => {
        for (const group of groups) await recomputeGroup(batch, group);
      },
    );
  }

  return patched;
}
