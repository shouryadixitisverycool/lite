import { setVolumeG } from "../library/sides.ts";
import { normalizeSides } from "../protocol/sides.ts";
import type { PrKind, Sides, Timestamp, Uuid } from "../protocol/types.ts";
import type { SqlDatabase, SqlRow } from "../sqlite/driver.ts";
import { readPriorExercisePrBests } from "../sqlite/pr-history.ts";
import { readDefaultSides } from "../sqlite/volume.ts";
import type {
  StoredWorkoutSet,
  SyncStore,
  SyncStoreTx,
} from "../sync/store.ts";
import { EVEN_SET } from "../sync/store.ts";
import {
  detectPrKindsWithPriorBest,
  type ExercisePrBests,
  emptyExercisePrBests,
  PR_KIND_ORDER,
  samePrKinds,
} from "../workout/pr-detection.ts";
import { type HevyCsvFormatError, parseHevyCsv } from "./csv.ts";
import {
  type HevyImportOptions,
  type HevyImportRunOptions,
  type PreparedHevyImport,
  prepareHevyImport,
} from "./ingest.ts";
import { createHevyLibraryMapper } from "./library-mapper.ts";
import type {
  HevyExerciseMapper,
  HevyImportCounts,
  HevyImportResult,
  ImportedSetForPr,
  PrKindsUpdate,
} from "./types.ts";

interface SetHistoryRow extends SqlRow {
  workout_id: string;
  workout_started_at: string;
  entry_id: string;
  exercise_id: string;
  entry_position: number;
  entry_sides: number | null;
  set_id: string;
  set_position: number;
  set_type: string;
  weight_g: number | null;
  reps: number | null;
  duration_s: number | null;
  distance_m: number | null;
  completed_at: string | null;
  pr_kinds_json: string;
}

interface ParsedSetHistoryItem {
  workoutId: Uuid;
  workoutStartedAt: Timestamp;
  entryId: Uuid;
  exerciseId: Uuid;
  entryPosition: number;
  /** The entry's override, or null for the exercise's default. */
  entrySides: Sides | null;
  setId: Uuid;
  setPosition: number;
  type: string;
  weightG: number | null;
  reps: number | null;
  durationS: number | null;
  distanceM: number | null;
  completedAt: Timestamp | null;
  prKinds: string[];
}

const SELECT_HISTORY_COLUMNS = `
SELECT
  w.id AS workout_id,
  w.started_at AS workout_started_at,
  e.id AS entry_id,
  e.exercise_id AS exercise_id,
  e.position AS entry_position,
  e.sides AS entry_sides,
  s.id AS set_id,
  s.position AS set_position,
  s.type AS set_type,
  s.weight_g AS weight_g,
  s.reps AS reps,
  s.duration_s AS duration_s,
  s.distance_m AS distance_m,
  s.completed_at AS completed_at,
  s.pr_kinds_json AS pr_kinds_json
FROM workouts w
JOIN exercise_entries e ON e.workout_id = w.id
JOIN sets s ON s.entry_id = e.id`;

// Unary `+` on `e.owner_id` and `s.owner_id` keeps the defensive owner check
// while guiding SQLite's planner (without hard-coding `INDEXED BY`) to drive
// from `workouts_owner_started` -> `exercise_entries_workout` -> `sets_entry`
// with exact B-tree range/equality seeks and zero table scans.
const SETS_FROM_BY_MS_SQL = `${SELECT_HISTORY_COLUMNS}
WHERE w.owner_id = ?
  AND w.started_at_ms >= ?
  AND +e.owner_id = ?
  AND +s.owner_id = ?
UNION ALL
${SELECT_HISTORY_COLUMNS}
WHERE w.owner_id = ?
  AND w.started_at_ms IS NULL
  AND +e.owner_id = ?
  AND +s.owner_id = ?`;

const SETS_FROM_BY_FALLBACK_SQL = `${SELECT_HISTORY_COLUMNS}
WHERE w.owner_id = ?
  AND w.started_at_ms IS NULL
  AND w.started_at >= ?
  AND +e.owner_id = ?
  AND +s.owner_id = ?`;

function numOrNull(v: unknown): number | null {
  return v === null || v === undefined ? null : Number(v);
}

// The pure PR helpers below intentionally mirror
// `packages/core/src/workout/pr-detection.ts` (kept local here so import
// recompute stays disjoint from `workout/**`). Keep in sync with
// `pr-detection.ts` if PR rules ever change.
function scaledEpley1RM(weightG: number, reps: number): number {
  return reps === 1 ? weightG * 30 : weightG * (30 + reps);
}

function extractMetrics(
  set: {
    weightG: number | null;
    reps: number | null;
    durationS: number | null;
    distanceM: number | null;
  },
  sides: Sides,
): ExercisePrBests {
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

function compareSameWorkoutItems(
  a: ParsedSetHistoryItem,
  b: ParsedSetHistoryItem,
): number {
  const timeCmp = compareTimestamps(
    a.completedAt as Timestamp,
    b.completedAt as Timestamp,
  );
  if (timeCmp !== 0) return timeCmp;
  if (a.entryPosition !== b.entryPosition) {
    return a.entryPosition < b.entryPosition ? -1 : 1;
  }
  if (a.entryId !== b.entryId) {
    return a.entryId < b.entryId ? -1 : 1;
  }
  if (a.setPosition !== b.setPosition) {
    return a.setPosition < b.setPosition ? -1 : 1;
  }
  return a.setId < b.setId ? -1 : a.setId > b.setId ? 1 : 0;
}

function decodeHistoryRow(row: SetHistoryRow): ParsedSetHistoryItem {
  return {
    workoutId: String(row.workout_id),
    workoutStartedAt: String(row.workout_started_at),
    entryId: String(row.entry_id),
    exerciseId: String(row.exercise_id),
    entryPosition: Number(row.entry_position),
    entrySides: normalizeSides(numOrNull(row.entry_sides)),
    setId: String(row.set_id),
    setPosition: Number(row.set_position),
    type: String(row.set_type),
    weightG: numOrNull(row.weight_g),
    reps: numOrNull(row.reps),
    durationS: numOrNull(row.duration_s),
    distanceM: numOrNull(row.distance_m),
    completedAt: row.completed_at === null ? null : String(row.completed_at),
    prKinds: JSON.parse(String(row.pr_kinds_json)) as string[],
  };
}

/**
 * Builds the `computePrKinds` hook for `prepareHevyImport` / `importHevyRows`
 * backed by SQLite's indexed `readPriorExercisePrBests` query and
 * `detectPrKindsWithPriorBest`.
 *
 * `db` MUST be the same `SqlDatabase` connection backing the `SqliteSyncStore`
 * passed to `prepareHevyImport` so queries run inside the active chunk
 * transaction and see earlier workouts written in the same chunk.
 *
 * Prior-workout bests are cached per `(tx, workoutId, exerciseId)` using a
 * transaction-scoped `WeakMap`, so repeated sets of the same exercise in one
 * workout avoid duplicate SQL queries without ever leaking stale state across
 * transactions or retries.
 */
export function createSqliteHevyPrCompute(
  db: SqlDatabase,
  ownerId: Uuid,
): HevyImportOptions["computePrKinds"] {
  const normalizedOwnerId = ownerId.toLowerCase();
  const txCache = new WeakMap<SyncStoreTx, Map<string, ExercisePrBests>>();

  return async (
    tx: SyncStoreTx,
    set: ImportedSetForPr,
  ): Promise<readonly PrKind[]> => {
    if (set.type === "warmup") return [];
    if (!hasAnyPositiveMetric(extractMetrics(set, 1))) return [];

    let cache = txCache.get(tx);
    if (!cache) {
      cache = new Map();
      txCache.set(tx, cache);
    }

    const cacheKey = `${set.workoutId}\0${set.exerciseId}`;
    let priorWorkoutBest = cache.get(cacheKey);
    if (!priorWorkoutBest) {
      priorWorkoutBest = await readPriorExercisePrBests(db, {
        ownerId: normalizedOwnerId,
        exerciseId: set.exerciseId,
        beforeStartedAt: set.workoutStartedAt,
        excludeWorkoutId: set.workoutId,
      });
      cache.set(cacheKey, priorWorkoutBest);
    }

    // `computePrKinds` runs right before `writer.createSet` inserts this set.
    // Assign the next position in `entryId` so `detectPrKindsWithPriorBest`
    // orders every already-inserted set of this entry strictly before `set`.
    const existingEntrySets = await tx.listSetsByEntry(set.entryId);
    let nextPosition = 0;
    for (const existing of existingEntrySets) {
      if (existing.position >= nextPosition) {
        nextPosition = existing.position + 1;
      }
    }

    const candidate: StoredWorkoutSet = {
      id: set.setId,
      ownerId: normalizedOwnerId,
      workoutId: set.workoutId,
      entryId: set.entryId,
      position: nextPosition,
      type: set.type,
      weightG: set.weightG,
      reps: set.reps,
      durationS: set.durationS,
      distanceM: set.distanceM,
      rpe: set.rpe,
      completedAt: set.completedAt,
      ...EVEN_SET,
      prKinds: [],
      syncError: false,
    };

    return detectPrKindsWithPriorBest(tx, candidate, priorWorkoutBest);
  };
}

/**
 * Builds the post-import `recomputePrKinds` hook for `prepareHevyImport` /
 * `importHevyRows` backed by indexed SQLite queries.
 *
 * `db` MUST be the same `SqlDatabase` connection backing the `SqliteSyncStore`
 * passed to `prepareHevyImport` so reads execute inside the importer's
 * recompute transaction.
 *
 * Scans all sets of `ownerId` in workouts with
 * `startedAt >= earliestImportedStartedAt` in one indexed query, seeds each
 * exercise's prior baseline from `readPriorExercisePrBests` strictly before
 * `earliestImportedStartedAt`, replays workouts in chronological `startedAt`
 * order (preserving same-`startedAt` sibling isolation), and returns only the
 * sets whose `prKinds` actually changed.
 */
export function createSqliteHevyPrRecompute(
  db: SqlDatabase,
  ownerId: Uuid,
): HevyImportOptions["recomputePrKinds"] {
  const normalizedOwnerId = ownerId.toLowerCase();

  return async (
    _tx: SyncStoreTx,
    context: { earliestImportedStartedAt: string | null },
  ): Promise<PrKindsUpdate[]> => {
    const fromStartedAt = context.earliestImportedStartedAt;
    if (fromStartedAt === null) return [];

    const fromMs = Date.parse(fromStartedAt);
    const rawRows = Number.isFinite(fromMs)
      ? await db.all<SetHistoryRow>(SETS_FROM_BY_MS_SQL, [
          normalizedOwnerId,
          fromMs,
          normalizedOwnerId,
          normalizedOwnerId,
          normalizedOwnerId,
          normalizedOwnerId,
          normalizedOwnerId,
        ])
      : await db.all<SetHistoryRow>(SETS_FROM_BY_FALLBACK_SQL, [
          normalizedOwnerId,
          fromStartedAt,
          normalizedOwnerId,
          normalizedOwnerId,
        ]);

    if (rawRows.length === 0) return [];

    // Group rows by exerciseId -> workoutId.
    const byExercise = new Map<
      Uuid,
      Map<
        Uuid,
        {
          workoutId: Uuid;
          startedAt: Timestamp;
          eligible: ParsedSetHistoryItem[];
          ineligible: ParsedSetHistoryItem[];
        }
      >
    >();

    for (const raw of rawRows) {
      const item = decodeHistoryRow(raw);
      let workoutsById = byExercise.get(item.exerciseId);
      if (!workoutsById) {
        workoutsById = new Map();
        byExercise.set(item.exerciseId, workoutsById);
      }
      let bucket = workoutsById.get(item.workoutId);
      if (!bucket) {
        bucket = {
          workoutId: item.workoutId,
          startedAt: item.workoutStartedAt,
          eligible: [],
          ineligible: [],
        };
        workoutsById.set(item.workoutId, bucket);
      }
      if (item.completedAt !== null && item.type !== "warmup") {
        bucket.eligible.push(item);
      } else {
        bucket.ineligible.push(item);
      }
    }

    const updates: PrKindsUpdate[] = [];
    const defaultSidesOf = await readDefaultSides(db, byExercise.keys());

    for (const [exerciseId, workoutsById] of byExercise) {
      const defaultSides = defaultSidesOf(exerciseId);
      const workouts = Array.from(workoutsById.values());
      workouts.sort(
        (a, b) =>
          compareTimestamps(a.startedAt, b.startedAt) ||
          (a.workoutId < b.workoutId ? -1 : a.workoutId > b.workoutId ? 1 : 0),
      );

      const committedBest = await readPriorExercisePrBests(db, {
        ownerId: normalizedOwnerId,
        exerciseId,
        beforeStartedAt: fromStartedAt,
        excludeWorkoutId: "",
      });

      let index = 0;
      while (index < workouts.length) {
        const groupStart = (workouts[index] as (typeof workouts)[number])
          .startedAt;
        const group: typeof workouts = [];
        while (
          index < workouts.length &&
          compareTimestamps(
            (workouts[index] as (typeof workouts)[number]).startedAt,
            groupStart,
          ) === 0
        ) {
          group.push(workouts[index] as (typeof workouts)[number]);
          index += 1;
        }

        const groupBest = emptyExercisePrBests();

        for (const workout of group) {
          for (const set of workout.ineligible) {
            if (!samePrKinds(set.prKinds, [])) {
              updates.push({ setId: set.setId, prKinds: [] });
            }
          }
          if (workout.eligible.length === 0) continue;

          workout.eligible.sort(compareSameWorkoutItems);
          const runningBest: ExercisePrBests = { ...committedBest };

          for (const set of workout.eligible) {
            const metrics = extractMetrics(set, set.entrySides ?? defaultSides);
            const expected = computePrKindsFromMetrics(metrics, runningBest);
            mergeMetricsIntoBest(runningBest, metrics);
            mergeMetricsIntoBest(groupBest, metrics);
            if (!samePrKinds(set.prKinds, expected)) {
              updates.push({ setId: set.setId, prKinds: expected });
            }
          }
        }

        mergeMetricsIntoBest(committedBest, groupBest);
      }
    }

    return updates;
  };
}

/**
 * Convenience pair returning both `computePrKinds` and `recomputePrKinds`
 * hooks wired to `db` for `ownerId`.
 */
export function createSqliteHevyPrHooks(
  db: SqlDatabase,
  ownerId: Uuid,
): Pick<HevyImportOptions, "computePrKinds" | "recomputePrKinds"> {
  return {
    computePrKinds: createSqliteHevyPrCompute(db, ownerId),
    recomputePrKinds: createSqliteHevyPrRecompute(db, ownerId),
  };
}

export interface HevyCsvImportOptions {
  /** Must be the exact `SqlDatabase` connection backing `store`. */
  db: SqlDatabase;
  store: SyncStore;
  /** Signed-in user ID (any case; normalized lowercase internally). */
  userId: Uuid;
  /** Phone's current IANA time zone, e.g. `"America/New_York"`. */
  timeZone: string;
  /** Defaults to {@link createHevyLibraryMapper}. */
  mapExercise?: HevyExerciseMapper;
  generateId?: () => Uuid;
  now?: () => number;
  maxRowsPerTransaction?: number;
  yieldToUi?: () => Promise<void>;
}

export type PreviewHevyCsvImportResult =
  | {
      ok: true;
      counts: HevyImportCounts;
      prepared: PreparedHevyImport;
      hasImperialWeight: boolean;
      hasImperialDistance: boolean;
    }
  | { ok: false; error: HevyCsvFormatError };

export type RunHevyCsvImportResult =
  | {
      ok: true;
      counts: HevyImportCounts;
      result: HevyImportResult;
      hasImperialWeight: boolean;
      hasImperialDistance: boolean;
    }
  | { ok: false; error: HevyCsvFormatError };

/**
 * Parses a Hevy CSV string, maps exercises against the seeded library, wires
 * SQLite PR detection + post-import PR recompute, and returns preview counts
 * plus a `prepared` handle ready for `prepared.run(runOptions)`.
 *
 * Returns `{ ok: false, error }` for malformed/non-Hevy CSV files. Throws
 * `HevyImportNotReadyError` if `firstSyncDone` is `false`.
 */
export async function previewHevyCsvImport(
  csvText: string,
  options: HevyCsvImportOptions,
): Promise<PreviewHevyCsvImportResult> {
  const parsed = parseHevyCsv(csvText);
  if (!parsed.ok) return parsed;

  const userId = options.userId.toLowerCase();
  const prHooks = createSqliteHevyPrHooks(options.db, userId);
  const prepared = await prepareHevyImport(parsed.rows, {
    store: options.store,
    userId,
    timeZone: options.timeZone,
    mapExercise: options.mapExercise ?? createHevyLibraryMapper(),
    ...prHooks,
    ...(options.generateId ? { generateId: options.generateId } : {}),
    ...(options.now ? { now: options.now } : {}),
    ...(options.maxRowsPerTransaction !== undefined
      ? { maxRowsPerTransaction: options.maxRowsPerTransaction }
      : {}),
    ...(options.yieldToUi ? { yieldToUi: options.yieldToUi } : {}),
  });

  return {
    ok: true,
    counts: prepared.counts,
    prepared,
    hasImperialWeight: parsed.hasImperialWeight,
    hasImperialDistance: parsed.hasImperialDistance,
  };
}

/**
 * One-shot helper that parses a Hevy CSV string, previews counts, imports all
 * eligible workouts in chunked SQLite transactions, and recomputes affected
 * PR flags across existing and imported workouts.
 */
export async function runHevyCsvImport(
  csvText: string,
  options: HevyCsvImportOptions,
  runOptions?: HevyImportRunOptions,
): Promise<RunHevyCsvImportResult> {
  const preview = await previewHevyCsvImport(csvText, options);
  if (!preview.ok) return preview;

  const result = await preview.prepared.run(runOptions);
  return {
    ok: true,
    counts: preview.counts,
    result,
    hasImperialWeight: preview.hasImperialWeight,
    hasImperialDistance: preview.hasImperialDistance,
  };
}
