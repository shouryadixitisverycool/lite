import { getLibraryExercise } from "../library/catalog.ts";
import { epley1RM } from "../one-rep-max.ts";
import type {
  OpenString,
  PullOwner,
  SetType,
  Timestamp,
  Uuid,
} from "../protocol/types.ts";
import type { SqlDatabase, SqlRow } from "./driver.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
const LOOKUP_CHUNK_SIZE = 500;

/**
 * Time window for friend comparisons and exercise leaderboards.
 * - `"30d"`: trailing 30 days
 * - `"3m"`: trailing 90 days
 * - `"1y"`: trailing 365 days
 * - `"all"`: all recorded history
 */
export type CompareRange = "30d" | "3m" | "1y" | "all";

const RANGE_DAYS: Readonly<Record<Exclude<CompareRange, "all">, number>> = {
  "30d": 30,
  "3m": 90,
  "1y": 365,
};

export interface ExerciseBestSet {
  setId: Uuid;
  workoutId: Uuid;
  type: OpenString<SetType>;
  weightG: number | null;
  reps: number | null;
  durationS: number | null;
  distanceM: number | null;
  rpe: number | null;
  completedAt: Timestamp;
}

export interface FriendCompareOptions {
  selfId: Uuid;
  friendId: Uuid;
  /** Device clock in ms. `serverClockOffsetMs` is added before computing bounded ranges. */
  nowMs: number;
  range: CompareRange;
}

export interface FriendCompareSide {
  ownerId: Uuid;
  owner: PullOwner | null;
  workoutCount: number;
  /** Total duration across finished workouts with valid non-negative spans, in ms. */
  durationMs: number;
  /**
   * Total completed volume (`sum(weightG * reps)` for all completed sets with
   * positive weight and reps, including warmups), in grams.
   */
  totalVolumeG: number;
  /** Total completed sets across finished workouts in range (including warmups). */
  totalCompletedSets: number;
  /** Completed set count per primary muscle (via library + custom exercises, including warmups). */
  muscleDistribution: Record<string, number>;
}

export interface SharedExerciseLifterStats {
  /** Best positive weight in grams (excluding warmups), or `null`. */
  bestWeightG: number | null;
  /** Best estimated 1RM in grams (`Math.round(epley1RM(weightG, reps))`, excluding warmups), or `null`. */
  bestOneRmG: number | null;
  /** Working set achieving the highest estimated 1RM (falling back to weight/reps/duration/distance), or `null` if only warmups exist. */
  bestSet: ExerciseBestSet | null;
  /** Total completed sets for this exercise in range (including warmups). */
  completedSetCount: number;
  /** Timestamp of the most recent completed set (or workout start) in range. */
  lastPerformedAt: Timestamp;
}

export interface SharedExerciseComparison {
  exerciseId: Uuid;
  /** Resolved name from the seeded library or custom_exercises, or `null` if unknown. */
  exerciseName: string | null;
  self: SharedExerciseLifterStats;
  friend: SharedExerciseLifterStats;
}

export interface FriendCompareResult {
  range: CompareRange;
  /** Lower bound on `started_at_ms` for bounded ranges, or `null` for `"all"`. */
  sinceMs: number | null;
  serverClockOffsetMs: number;
  self: FriendCompareSide;
  friend: FriendCompareSide;
  /** Exercises both lifters completed in `range`, sorted by combined frequency then recency. */
  sharedExercises: SharedExerciseComparison[];
}

export interface GroupExerciseLeaderboardOptions {
  exerciseId: Uuid;
  /** Device clock in ms. `serverClockOffsetMs` is added before computing bounded ranges. */
  nowMs: number;
  /** Time range to consider. Defaults to `"all"`. */
  range?: CompareRange;
}

export interface GroupExerciseLeaderboardEntry {
  /**
   * 1-based competition rank. Weighted lifters tie on `(bestOneRmG, bestWeightG)`;
   * non-weighted lifters (reps-only, duration, distance) rank and tie by their
   * best working set score.
   */
  rank: number;
  owner: PullOwner;
  /** Best estimated 1RM in grams (`Math.round(epley1RM(weightG, reps))`, excluding warmups), or `null`. */
  bestOneRmG: number | null;
  /** Best positive weight in grams (excluding warmups), or `null`. */
  bestWeightG: number | null;
  /** Working set producing `bestOneRmG` (or best non-warmup set), or `null` if only warmups exist. */
  bestSet: ExerciseBestSet | null;
  /** Total completed sets for this exercise in finished workouts in range (including warmups). */
  completedSetCount: number;
  /** Timestamp of the most recent completed set (or workout start) in range. */
  lastPerformedAt: Timestamp;
}

export interface GroupExerciseLeaderboard {
  exerciseId: Uuid;
  range: CompareRange;
  sinceMs: number | null;
  serverClockOffsetMs: number;
  entries: GroupExerciseLeaderboardEntry[];
}

export interface GroupActivityLeaderboardOptions {
  /** Device clock in ms. `serverClockOffsetMs` is added before computing the trailing window. */
  nowMs: number;
  /** Trailing day window. Defaults to `30`. */
  days?: number;
}

export interface GroupActivityLeaderboardEntry {
  /** 1-based competition rank (ties on workoutCount and totalVolumeG share a rank). */
  rank: number;
  owner: PullOwner;
  workoutCount: number;
  /** Total completed sets across finished workouts in range (including warmups). */
  totalSets: number;
  /** Total completed volume (`sum(weightG * reps)` for sets with positive weight and reps, including warmups), in grams. */
  totalVolumeG: number;
  durationMs: number;
}

export interface GroupActivityLeaderboard {
  days: number;
  sinceMs: number;
  serverClockOffsetMs: number;
  entries: GroupActivityLeaderboardEntry[];
}

interface OwnerRow extends SqlRow {
  user_id: string;
  self: number;
  display_name: string;
  friends_since: string | null;
}

interface WorkoutSpanRow extends SqlRow {
  started_at: string;
  finished_at: string | null;
}

interface OwnerExerciseAggRow extends SqlRow {
  exercise_id: string;
  completed_set_count: number;
  total_volume_g: number;
  best_weight_g: number | null;
  best_scaled_one_rm: number | null;
  best_set_key: string | null;
  last_performed_ms: number | null;
  fallback_last_performed_at: string | null;
}

interface LeaderboardOwnerAggRow extends SqlRow {
  completed_set_count: number;
  best_weight_g: number | null;
  best_scaled_one_rm: number | null;
  best_set_key: string | null;
  last_performed_ms: number | null;
  fallback_last_performed_at: string | null;
}

interface BestSetRow extends SqlRow {
  id: string;
  workout_id: string;
  type: string;
  weight_g: number | null;
  reps: number | null;
  duration_s: number | null;
  distance_m: number | null;
  rpe: number | null;
  completed_at: string;
}

interface CustomExerciseMeta {
  name: string;
  primaryMuscles: string[];
}

const SCALED_ONE_RM_MAX_SQL = `
  MAX(
    CASE
      WHEN s.type != 'warmup' AND s.weight_g > 0 AND s.reps > 0 THEN
        CASE WHEN s.reps = 1 THEN s.weight_g * 30 ELSE s.weight_g * (30 + s.reps) END
    END
  ) AS best_scaled_one_rm`;

// Packed 63-bit positive SQLite integer strictly within [1<<60, (6<<60)-1] =
// [1_152_921_504_606_846_976, 6_917_529_027_641_081_855], so CAST(... AS TEXT)
// is ALWAYS exactly 19 ASCII digits and sorts identically to numeric order when
// concatenated with `':' || s.id` — avoiding printf overhead and N+1 queries:
//   category 5 (weightG > 0 & reps > 0):        (5<<60) | (scaledOneRm<<30) | (weightG<<10) | reps
//   category 4 (weightG > 0 only):              (4<<60) | weightG
//   category 3 (unassisted weight<=null/0 & reps): (3<<60) | reps
//   category 2 (assisted weightG < 0 & reps):   (2<<60) | ((500000 + weightG)<<10) | reps
//   category 1 (duration / distance):           (1<<60) | (durationS<<30) | distanceM
const BEST_SET_SCORE_EXPR = `CASE
  WHEN s.weight_g > 0 AND s.reps > 0 THEN
    (5 << 60)
    | (MIN(CASE WHEN s.reps = 1 THEN s.weight_g * 30 ELSE s.weight_g * (30 + s.reps) END, 1073741823) << 30)
    | (MIN(s.weight_g, 1048575) << 10)
    | MIN(s.reps, 1023)
  WHEN s.weight_g > 0 THEN
    (4 << 60) | MIN(s.weight_g, 1073741823)
  WHEN (s.weight_g IS NULL OR s.weight_g = 0) AND s.reps > 0 THEN
    (3 << 60) | MIN(s.reps, 1073741823)
  WHEN s.weight_g < 0 AND s.reps > 0 THEN
    (2 << 60)
    | (MIN(MAX(0, 500000 + s.weight_g), 1048575) << 10)
    | MIN(s.reps, 1023)
  ELSE
    (1 << 60)
    | (MIN(CASE WHEN s.duration_s > 0 THEN s.duration_s ELSE 0 END, 1073741823) << 30)
    | MIN(CASE WHEN s.distance_m > 0 THEN s.distance_m ELSE 0 END, 1073741823)
END`;

const BEST_SET_KEY_SQL = `
  MAX(
    CASE
      WHEN s.type != 'warmup' THEN
        CAST((${BEST_SET_SCORE_EXPR}) AS TEXT) || ':' || s.id
    END
  ) AS best_set_key`;

function extractBestSetId(key: string | null): Uuid | null {
  if (!key) return null;
  const idx = key.indexOf(":");
  return idx === -1 ? null : key.slice(idx + 1);
}

function extractBestSetScore(key: string | null): string | null {
  if (!key) return null;
  const idx = key.indexOf(":");
  return idx === -1 ? null : key.slice(0, idx);
}

function numOrNull(v: number | null | undefined): number | null {
  return v === null || v === undefined ? null : Number(v);
}

function assertFiniteNowMs(nowMs: number): void {
  if (!Number.isFinite(nowMs)) {
    throw new RangeError(`nowMs must be a finite number (got ${nowMs})`);
  }
}

function decodeOwnerRow(row: OwnerRow): PullOwner {
  return {
    userId: String(row.user_id),
    self: Number(row.self) === 1,
    displayName: String(row.display_name),
    friendsSince: row.friends_since === null ? null : String(row.friends_since),
  };
}

function resolveLastPerformedAt(
  lastPerformedMs: number | null,
  fallback: string | null,
): Timestamp {
  if (lastPerformedMs !== null && Number.isFinite(lastPerformedMs)) {
    return new Date(lastPerformedMs).toISOString();
  }
  return fallback ?? "";
}

function computeSinceMs(
  range: CompareRange,
  nowMs: number,
  serverClockOffsetMs: number,
): number | null {
  assertFiniteNowMs(nowMs);
  if (range === "all") return null;
  if (!Object.hasOwn(RANGE_DAYS, range)) {
    throw new RangeError(`Invalid CompareRange: ${String(range)}`);
  }
  const days = RANGE_DAYS[range];
  return nowMs + serverClockOffsetMs - days * DAY_MS;
}

async function readServerClockOffsetMs(db: SqlDatabase): Promise<number> {
  const meta = await db.get<{ server_clock_offset_ms: number }>(
    "SELECT server_clock_offset_ms FROM sync_meta WHERE id = 1",
  );
  return Number(meta?.server_clock_offset_ms ?? 0);
}

async function readAllOwners(db: SqlDatabase): Promise<PullOwner[]> {
  const rows = await db.all<OwnerRow>(
    "SELECT user_id, self, display_name, friends_since FROM owners ORDER BY position",
  );
  return rows.map(decodeOwnerRow);
}

async function readOwnersByIds(
  db: SqlDatabase,
  ownerIds: readonly Uuid[],
): Promise<Map<Uuid, PullOwner>> {
  const uniqueIds = Array.from(new Set(ownerIds));
  const map = new Map<Uuid, PullOwner>();
  if (uniqueIds.length === 0) return map;
  const placeholders = uniqueIds.map(() => "?").join(", ");
  const rows = await db.all<OwnerRow>(
    `SELECT user_id, self, display_name, friends_since FROM owners WHERE user_id IN (${placeholders})`,
    uniqueIds,
  );
  for (const row of rows) {
    const owner = decodeOwnerRow(row);
    map.set(owner.userId, owner);
  }
  return map;
}

async function readBestSetsByIds(
  db: SqlDatabase,
  setIds: Iterable<Uuid>,
): Promise<Map<Uuid, ExerciseBestSet>> {
  const uniqueIds = Array.from(new Set(setIds));
  const result = new Map<Uuid, ExerciseBestSet>();
  for (let i = 0; i < uniqueIds.length; i += LOOKUP_CHUNK_SIZE) {
    const chunk = uniqueIds.slice(i, i + LOOKUP_CHUNK_SIZE);
    const placeholders = chunk.map(() => "?").join(", ");
    const rows = await db.all<BestSetRow>(
      `SELECT id, workout_id, type, weight_g, reps, duration_s, distance_m, rpe, completed_at FROM sets WHERE id IN (${placeholders})`,
      chunk,
    );
    for (const row of rows) {
      const id = String(row.id);
      result.set(id, {
        setId: id,
        workoutId: String(row.workout_id),
        type: String(row.type),
        weightG: numOrNull(row.weight_g),
        reps: numOrNull(row.reps),
        durationS: numOrNull(row.duration_s),
        distanceM: numOrNull(row.distance_m),
        rpe: numOrNull(row.rpe),
        completedAt: String(row.completed_at),
      });
    }
  }
  return result;
}

function parsePrimaryMuscles(raw: unknown): string[] {
  if (typeof raw !== "string") return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((m): m is string => typeof m === "string");
  } catch {
    return [];
  }
}

async function readCustomExerciseMeta(
  db: SqlDatabase,
  exerciseIds: Iterable<Uuid>,
): Promise<Map<Uuid, CustomExerciseMeta>> {
  const missingIds: Uuid[] = [];
  const seen = new Set<Uuid>();
  for (const id of exerciseIds) {
    if (seen.has(id)) continue;
    seen.add(id);
    if (getLibraryExercise(id) === null) {
      missingIds.push(id);
    }
  }
  const result = new Map<Uuid, CustomExerciseMeta>();
  for (let i = 0; i < missingIds.length; i += LOOKUP_CHUNK_SIZE) {
    const chunk = missingIds.slice(i, i + LOOKUP_CHUNK_SIZE);
    const placeholders = chunk.map(() => "?").join(", ");
    const rows = await db.all<{
      id: string;
      name: string;
      primary_muscles_json: string;
    }>(
      `SELECT id, name, primary_muscles_json FROM custom_exercises WHERE id IN (${placeholders})`,
      chunk,
    );
    for (const row of rows) {
      result.set(String(row.id), {
        name: String(row.name),
        primaryMuscles: parsePrimaryMuscles(row.primary_muscles_json),
      });
    }
  }
  return result;
}

function sumWorkoutDurationsMs(rows: readonly WorkoutSpanRow[]): number {
  let total = 0;
  for (const row of rows) {
    if (row.finished_at === null) continue;
    const startedMs = Date.parse(String(row.started_at));
    const finishedMs = Date.parse(String(row.finished_at));
    if (
      Number.isFinite(startedMs) &&
      Number.isFinite(finishedMs) &&
      finishedMs > startedMs
    ) {
      total += finishedMs - startedMs;
    }
  }
  return total;
}

function computeOneRmG(
  bestSet: ExerciseBestSet | null,
  bestScaledOneRm: number | null,
): number | null {
  if (bestScaledOneRm === null) return null;
  if (
    bestSet &&
    bestSet.weightG !== null &&
    bestSet.weightG > 0 &&
    bestSet.reps !== null &&
    bestSet.reps > 0
  ) {
    return Math.round(epley1RM(bestSet.weightG, bestSet.reps));
  }
  return Math.round(bestScaledOneRm / 30);
}

interface OwnerCompareData {
  workoutCount: number;
  durationMs: number;
  totalVolumeG: number;
  totalCompletedSets: number;
  byExercise: Map<
    Uuid,
    {
      completedSetCount: number;
      bestWeightG: number | null;
      bestScaledOneRm: number | null;
      bestSetId: Uuid | null;
      lastPerformedMs: number | null;
      lastPerformedAt: Timestamp;
    }
  >;
}

const COMPARE_WORKOUTS_ALL_SQL = `
SELECT started_at, finished_at
FROM workouts INDEXED BY workouts_owner_finished
WHERE owner_id = ?
  AND finished_at IS NOT NULL`;

const COMPARE_WORKOUTS_BOUNDED_SQL = `${COMPARE_WORKOUTS_ALL_SQL}
  AND started_at_ms >= ?
  AND started_at_ms <= ?`;

// Single-pass per-owner exercise aggregation driving chronologically from
// `workouts_owner_finished` for high B-tree page locality across entries/sets.
const COMPARE_EXERCISE_AGG_SELECT = `
SELECT
  e.exercise_id,
  COUNT(*) AS completed_set_count,
  COALESCE(
    SUM(CASE WHEN s.weight_g > 0 AND s.reps > 0 THEN s.weight_g * s.reps ELSE 0 END),
    0
  ) AS total_volume_g,
  MAX(CASE WHEN s.type != 'warmup' AND s.weight_g > 0 THEN s.weight_g END) AS best_weight_g,
  ${SCALED_ONE_RM_MAX_SQL},
  ${BEST_SET_KEY_SQL},
  MAX(COALESCE(s.completed_at_ms, w.started_at_ms)) AS last_performed_ms,
  MAX(
    CASE
      WHEN COALESCE(s.completed_at_ms, w.started_at_ms) IS NULL THEN
        COALESCE(s.completed_at, w.started_at)
    END
  ) AS fallback_last_performed_at
FROM workouts w INDEXED BY workouts_owner_finished
JOIN exercise_entries e INDEXED BY exercise_entries_workout ON e.workout_id = w.id
JOIN sets s INDEXED BY sets_entry ON s.entry_id = e.id
WHERE w.owner_id = ?
  AND w.finished_at IS NOT NULL`;

const COMPARE_EXERCISE_AGG_ALL_SQL = `${COMPARE_EXERCISE_AGG_SELECT}
  AND +e.owner_id = ?
  AND +s.owner_id = ?
  AND s.completed_at IS NOT NULL
GROUP BY e.exercise_id`;

const COMPARE_EXERCISE_AGG_BOUNDED_SQL = `${COMPARE_EXERCISE_AGG_SELECT}
  AND w.started_at_ms >= ?
  AND w.started_at_ms <= ?
  AND +e.owner_id = ?
  AND +s.owner_id = ?
  AND s.completed_at IS NOT NULL
GROUP BY e.exercise_id`;

async function readOwnerCompareData(
  db: SqlDatabase,
  ownerId: Uuid,
  sinceMs: number | null,
  untilMs: number,
): Promise<OwnerCompareData> {
  const workoutRows =
    sinceMs === null
      ? await db.all<WorkoutSpanRow>(COMPARE_WORKOUTS_ALL_SQL, [ownerId])
      : await db.all<WorkoutSpanRow>(COMPARE_WORKOUTS_BOUNDED_SQL, [
          ownerId,
          sinceMs,
          untilMs,
        ]);

  if (workoutRows.length === 0) {
    return {
      workoutCount: 0,
      durationMs: 0,
      totalVolumeG: 0,
      totalCompletedSets: 0,
      byExercise: new Map(),
    };
  }

  const aggRows =
    sinceMs === null
      ? await db.all<OwnerExerciseAggRow>(COMPARE_EXERCISE_AGG_ALL_SQL, [
          ownerId,
          ownerId,
          ownerId,
        ])
      : await db.all<OwnerExerciseAggRow>(COMPARE_EXERCISE_AGG_BOUNDED_SQL, [
          ownerId,
          sinceMs,
          untilMs,
          ownerId,
          ownerId,
        ]);

  let totalVolumeG = 0;
  let totalCompletedSets = 0;
  const byExercise: OwnerCompareData["byExercise"] = new Map();

  for (const row of aggRows) {
    const exerciseId = String(row.exercise_id);
    const completedSetCount = Number(row.completed_set_count);
    const lastPerformedMs = numOrNull(row.last_performed_ms);
    totalCompletedSets += completedSetCount;
    totalVolumeG += Number(row.total_volume_g);
    byExercise.set(exerciseId, {
      completedSetCount,
      bestWeightG: numOrNull(row.best_weight_g),
      bestScaledOneRm: numOrNull(row.best_scaled_one_rm),
      bestSetId: extractBestSetId(
        row.best_set_key === null ? null : String(row.best_set_key),
      ),
      lastPerformedMs,
      lastPerformedAt: resolveLastPerformedAt(
        lastPerformedMs,
        row.fallback_last_performed_at === null
          ? null
          : String(row.fallback_last_performed_at),
      ),
    });
  }

  return {
    workoutCount: workoutRows.length,
    durationMs: sumWorkoutDurationsMs(workoutRows),
    totalVolumeG,
    totalCompletedSets,
    byExercise,
  };
}

function buildMuscleDistribution(
  byExercise: OwnerCompareData["byExercise"],
  customMeta: ReadonlyMap<Uuid, CustomExerciseMeta>,
): Record<string, number> {
  const dist: Record<string, number> = {};
  for (const [exerciseId, stats] of byExercise) {
    const lib = getLibraryExercise(exerciseId);
    const primaryMuscles =
      lib !== null
        ? lib.primaryMuscles
        : (customMeta.get(exerciseId)?.primaryMuscles ?? []);
    for (const muscle of primaryMuscles) {
      dist[muscle] = (dist[muscle] ?? 0) + stats.completedSetCount;
    }
  }
  return dist;
}

/**
 * Computes a side-by-side comparison between `selfId` and `friendId` across
 * finished workouts in `range` (respecting `serverClockOffsetMs`).
 *
 * Uses `workouts_owner_finished`, `exercise_entries_workout`, and `sets_entry`
 * indexes with zero full table scans.
 */
export async function readFriendCompare(
  db: SqlDatabase,
  options: FriendCompareOptions,
): Promise<FriendCompareResult> {
  const { selfId, friendId, nowMs, range } = options;
  assertFiniteNowMs(nowMs);
  const serverClockOffsetMs = await readServerClockOffsetMs(db);
  const adjustedNowMs = nowMs + serverClockOffsetMs;
  const sinceMs = computeSinceMs(range, nowMs, serverClockOffsetMs);

  const ownersById = await readOwnersByIds(db, [selfId, friendId]);
  const selfData = await readOwnerCompareData(
    db,
    selfId,
    sinceMs,
    adjustedNowMs,
  );
  const friendData =
    friendId === selfId
      ? selfData
      : await readOwnerCompareData(db, friendId, sinceMs, adjustedNowMs);

  const allExerciseIds: Uuid[] = [];
  for (const id of selfData.byExercise.keys()) allExerciseIds.push(id);
  for (const id of friendData.byExercise.keys()) allExerciseIds.push(id);
  const customMeta = await readCustomExerciseMeta(db, allExerciseIds);

  const sharedIds: Uuid[] = [];
  const neededBestSetIds: Uuid[] = [];
  for (const [exerciseId, selfEx] of selfData.byExercise) {
    const friendEx = friendData.byExercise.get(exerciseId);
    if (!friendEx) continue;
    sharedIds.push(exerciseId);
    if (selfEx.bestSetId) neededBestSetIds.push(selfEx.bestSetId);
    if (friendEx.bestSetId) neededBestSetIds.push(friendEx.bestSetId);
  }

  const bestSets = await readBestSetsByIds(db, neededBestSetIds);

  interface RankedShared {
    comparison: SharedExerciseComparison;
    combinedSets: number;
    maxLastMs: number;
    minLastMs: number;
  }

  const rankedShared: RankedShared[] = [];
  for (const exerciseId of sharedIds) {
    const selfEx = selfData.byExercise.get(exerciseId);
    const friendEx = friendData.byExercise.get(exerciseId);
    if (!selfEx || !friendEx) continue;

    const selfBestSet = selfEx.bestSetId
      ? (bestSets.get(selfEx.bestSetId) ?? null)
      : null;
    const friendBestSet = friendEx.bestSetId
      ? (bestSets.get(friendEx.bestSetId) ?? null)
      : null;

    const lib = getLibraryExercise(exerciseId);
    const exerciseName =
      lib !== null ? lib.name : (customMeta.get(exerciseId)?.name ?? null);

    const selfLastMs = selfEx.lastPerformedMs ?? Number.NEGATIVE_INFINITY;
    const friendLastMs = friendEx.lastPerformedMs ?? Number.NEGATIVE_INFINITY;

    rankedShared.push({
      comparison: {
        exerciseId,
        exerciseName,
        self: {
          bestWeightG: selfEx.bestWeightG,
          bestOneRmG: computeOneRmG(selfBestSet, selfEx.bestScaledOneRm),
          bestSet: selfBestSet,
          completedSetCount: selfEx.completedSetCount,
          lastPerformedAt: selfEx.lastPerformedAt,
        },
        friend: {
          bestWeightG: friendEx.bestWeightG,
          bestOneRmG: computeOneRmG(friendBestSet, friendEx.bestScaledOneRm),
          bestSet: friendBestSet,
          completedSetCount: friendEx.completedSetCount,
          lastPerformedAt: friendEx.lastPerformedAt,
        },
      },
      combinedSets: selfEx.completedSetCount + friendEx.completedSetCount,
      maxLastMs: Math.max(selfLastMs, friendLastMs),
      minLastMs: Math.min(selfLastMs, friendLastMs),
    });
  }

  rankedShared.sort((a, b) => {
    if (a.combinedSets !== b.combinedSets) {
      return b.combinedSets - a.combinedSets;
    }
    if (a.maxLastMs !== b.maxLastMs) {
      return b.maxLastMs - a.maxLastMs;
    }
    if (a.minLastMs !== b.minLastMs) {
      return b.minLastMs - a.minLastMs;
    }
    return a.comparison.exerciseId < b.comparison.exerciseId
      ? -1
      : a.comparison.exerciseId > b.comparison.exerciseId
        ? 1
        : 0;
  });

  return {
    range,
    sinceMs,
    serverClockOffsetMs,
    self: {
      ownerId: selfId,
      owner: ownersById.get(selfId) ?? null,
      workoutCount: selfData.workoutCount,
      durationMs: selfData.durationMs,
      totalVolumeG: selfData.totalVolumeG,
      totalCompletedSets: selfData.totalCompletedSets,
      muscleDistribution: buildMuscleDistribution(
        selfData.byExercise,
        customMeta,
      ),
    },
    friend: {
      ownerId: friendId,
      owner: ownersById.get(friendId) ?? null,
      workoutCount: friendData.workoutCount,
      durationMs: friendData.durationMs,
      totalVolumeG: friendData.totalVolumeG,
      totalCompletedSets: friendData.totalCompletedSets,
      muscleDistribution: buildMuscleDistribution(
        friendData.byExercise,
        customMeta,
      ),
    },
    sharedExercises: rankedShared.map((r) => r.comparison),
  };
}

const EXERCISE_LEADERBOARD_BASE_SQL = `
SELECT
  COUNT(*) AS completed_set_count,
  MAX(CASE WHEN s.type != 'warmup' AND s.weight_g > 0 THEN s.weight_g END) AS best_weight_g,
  ${SCALED_ONE_RM_MAX_SQL},
  ${BEST_SET_KEY_SQL},
  MAX(COALESCE(s.completed_at_ms, w.started_at_ms)) AS last_performed_ms,
  MAX(
    CASE
      WHEN COALESCE(s.completed_at_ms, w.started_at_ms) IS NULL THEN
        COALESCE(s.completed_at, w.started_at)
    END
  ) AS fallback_last_performed_at
FROM exercise_entries e INDEXED BY exercise_entries_owner_exercise
JOIN workouts w ON w.id = e.workout_id
JOIN sets s INDEXED BY sets_entry ON s.entry_id = e.id
WHERE e.owner_id = ?
  AND e.exercise_id = ?
  AND +w.owner_id = ?
  AND w.finished_at IS NOT NULL
  AND +s.owner_id = ?
  AND s.completed_at IS NOT NULL`;

const EXERCISE_LEADERBOARD_BOUNDED_SQL = `${EXERCISE_LEADERBOARD_BASE_SQL}
  AND w.started_at_ms >= ?
  AND w.started_at_ms <= ?`;

/**
 * Ranks every owner in `owners` (self + friends) who has completed sets for
 * `exerciseId` in finished workouts within `range` (default `"all"`) by best
 * estimated 1RM (`epley1RM`, excluding warmups), falling back to best working
 * set score (reps, duration, distance) for non-weighted exercises.
 *
 * Uses `exercise_entries_owner_exercise`, `workouts` PK, and `sets_entry` with
 * zero full table scans.
 */
export async function readGroupExerciseLeaderboard(
  db: SqlDatabase,
  options: GroupExerciseLeaderboardOptions,
): Promise<GroupExerciseLeaderboard> {
  const { exerciseId, nowMs } = options;
  assertFiniteNowMs(nowMs);
  const range: CompareRange = options.range ?? "all";
  const serverClockOffsetMs = await readServerClockOffsetMs(db);
  const adjustedNowMs = nowMs + serverClockOffsetMs;
  const sinceMs = computeSinceMs(range, nowMs, serverClockOffsetMs);
  const owners = await readAllOwners(db);

  interface RawLeaderboardRow {
    owner: PullOwner;
    completedSetCount: number;
    bestWeightG: number | null;
    bestScaledOneRm: number | null;
    bestSetScore: string | null;
    bestSetId: Uuid | null;
    lastPerformedMs: number;
    lastPerformedAt: Timestamp;
  }

  const rawRows: RawLeaderboardRow[] = [];
  const neededBestSetIds: Uuid[] = [];

  for (const owner of owners) {
    const row =
      sinceMs === null
        ? await db.get<LeaderboardOwnerAggRow>(EXERCISE_LEADERBOARD_BASE_SQL, [
            owner.userId,
            exerciseId,
            owner.userId,
            owner.userId,
          ])
        : await db.get<LeaderboardOwnerAggRow>(
            EXERCISE_LEADERBOARD_BOUNDED_SQL,
            [
              owner.userId,
              exerciseId,
              owner.userId,
              owner.userId,
              sinceMs,
              adjustedNowMs,
            ],
          );

    const completedSetCount = Number(row?.completed_set_count ?? 0);
    if (!row || completedSetCount === 0) continue;

    const lastPerformedMs = numOrNull(row.last_performed_ms);
    const rawKey = row.best_set_key === null ? null : String(row.best_set_key);
    const bestSetId = extractBestSetId(rawKey);
    const bestSetScore = extractBestSetScore(rawKey);
    if (bestSetId) neededBestSetIds.push(bestSetId);

    rawRows.push({
      owner,
      completedSetCount,
      bestWeightG: numOrNull(row.best_weight_g),
      bestScaledOneRm: numOrNull(row.best_scaled_one_rm),
      bestSetScore,
      bestSetId,
      lastPerformedMs: lastPerformedMs ?? Number.NEGATIVE_INFINITY,
      lastPerformedAt: resolveLastPerformedAt(
        lastPerformedMs,
        row.fallback_last_performed_at === null
          ? null
          : String(row.fallback_last_performed_at),
      ),
    });
  }

  const bestSets = await readBestSetsByIds(db, neededBestSetIds);

  rawRows.sort((a, b) => {
    const aRm = a.bestScaledOneRm ?? -1;
    const bRm = b.bestScaledOneRm ?? -1;
    if (aRm !== bRm) return bRm - aRm;

    const aW = a.bestWeightG ?? -1;
    const bW = b.bestWeightG ?? -1;
    if (aW !== bW) return bW - aW;

    // For non-weighted exercises (unassisted/assisted bodyweight, duration,
    // distance) or warmup-only entries, order by the packed 19-digit best
    // working set score.
    if (a.bestScaledOneRm === null && a.bestWeightG === null) {
      const aScore = a.bestSetScore ?? "";
      const bScore = b.bestSetScore ?? "";
      if (aScore !== bScore) return aScore < bScore ? 1 : -1;
    }

    if (a.completedSetCount !== b.completedSetCount) {
      return b.completedSetCount - a.completedSetCount;
    }
    if (a.lastPerformedMs !== b.lastPerformedMs) {
      return b.lastPerformedMs - a.lastPerformedMs;
    }
    return a.owner.userId < b.owner.userId
      ? -1
      : a.owner.userId > b.owner.userId
        ? 1
        : 0;
  });

  const entries: GroupExerciseLeaderboardEntry[] = [];
  for (let i = 0; i < rawRows.length; i++) {
    const item = rawRows[i];
    if (!item) continue;
    const prev = i > 0 ? rawRows[i - 1] : undefined;
    const prevEntry = i > 0 ? entries[i - 1] : undefined;
    const tied =
      prev !== undefined &&
      prevEntry !== undefined &&
      prev.bestScaledOneRm === item.bestScaledOneRm &&
      prev.bestWeightG === item.bestWeightG &&
      (item.bestScaledOneRm !== null ||
        item.bestWeightG !== null ||
        prev.bestSetScore === item.bestSetScore);
    const rank = tied ? prevEntry.rank : i + 1;
    const bestSet = item.bestSetId
      ? (bestSets.get(item.bestSetId) ?? null)
      : null;

    entries.push({
      rank,
      owner: item.owner,
      bestOneRmG: computeOneRmG(bestSet, item.bestScaledOneRm),
      bestWeightG: item.bestWeightG,
      bestSet,
      completedSetCount: item.completedSetCount,
      lastPerformedAt: item.lastPerformedAt,
    });
  }

  return {
    exerciseId,
    range,
    sinceMs,
    serverClockOffsetMs,
    entries,
  };
}

// Joins through `exercise_entries` (matching `readFriendCompare`) so orphan
// sets whose parent entry is missing are never counted inconsistently.
const ACTIVITY_SETS_SQL = `
SELECT
  COUNT(*) AS total_sets,
  COALESCE(
    SUM(CASE WHEN s.weight_g > 0 AND s.reps > 0 THEN s.weight_g * s.reps ELSE 0 END),
    0
  ) AS total_volume_g
FROM workouts w INDEXED BY workouts_owner_finished
JOIN exercise_entries e INDEXED BY exercise_entries_workout ON e.workout_id = w.id
JOIN sets s INDEXED BY sets_entry ON s.entry_id = e.id
WHERE w.owner_id = ?
  AND w.finished_at IS NOT NULL
  AND w.started_at_ms >= ?
  AND w.started_at_ms <= ?
  AND +e.owner_id = ?
  AND +s.owner_id = ?
  AND s.completed_at IS NOT NULL`;

/**
 * Ranks all owners (self + friends) over finished workouts in the last `days`
 * days (default 30, respecting `serverClockOffsetMs`), ordered by workout count
 * then total volume.
 *
 * Uses `workouts_owner_finished`, `exercise_entries_workout`, and `sets_entry`
 * with zero full table scans.
 */
export async function readGroupActivityLeaderboard(
  db: SqlDatabase,
  options: GroupActivityLeaderboardOptions,
): Promise<GroupActivityLeaderboard> {
  const { nowMs } = options;
  assertFiniteNowMs(nowMs);
  const days = options.days ?? 30;
  if (!Number.isFinite(days) || days <= 0) {
    throw new RangeError(`days must be a positive finite number (got ${days})`);
  }

  const serverClockOffsetMs = await readServerClockOffsetMs(db);
  const adjustedNowMs = nowMs + serverClockOffsetMs;
  const sinceMs = adjustedNowMs - days * DAY_MS;
  const owners = await readAllOwners(db);

  const rawEntries: Array<Omit<GroupActivityLeaderboardEntry, "rank">> = [];

  for (const owner of owners) {
    const workoutRows = await db.all<WorkoutSpanRow>(
      COMPARE_WORKOUTS_BOUNDED_SQL,
      [owner.userId, sinceMs, adjustedNowMs],
    );
    if (workoutRows.length === 0) {
      rawEntries.push({
        owner,
        workoutCount: 0,
        totalSets: 0,
        totalVolumeG: 0,
        durationMs: 0,
      });
      continue;
    }

    const setAgg = await db.get<{
      total_sets: number;
      total_volume_g: number;
    }>(ACTIVITY_SETS_SQL, [
      owner.userId,
      sinceMs,
      adjustedNowMs,
      owner.userId,
      owner.userId,
    ]);

    rawEntries.push({
      owner,
      workoutCount: workoutRows.length,
      totalSets: Number(setAgg?.total_sets ?? 0),
      totalVolumeG: Number(setAgg?.total_volume_g ?? 0),
      durationMs: sumWorkoutDurationsMs(workoutRows),
    });
  }

  rawEntries.sort(
    (a, b) =>
      b.workoutCount - a.workoutCount ||
      b.totalVolumeG - a.totalVolumeG ||
      b.totalSets - a.totalSets ||
      b.durationMs - a.durationMs ||
      (a.owner.userId < b.owner.userId
        ? -1
        : a.owner.userId > b.owner.userId
          ? 1
          : 0),
  );

  const entries: GroupActivityLeaderboardEntry[] = [];
  for (let i = 0; i < rawEntries.length; i++) {
    const item = rawEntries[i];
    if (!item) continue;
    const prev = i > 0 ? rawEntries[i - 1] : undefined;
    const prevEntry = i > 0 ? entries[i - 1] : undefined;
    const tied =
      prev !== undefined &&
      prevEntry !== undefined &&
      prev.workoutCount === item.workoutCount &&
      prev.totalVolumeG === item.totalVolumeG;
    entries.push({
      rank: tied ? prevEntry.rank : i + 1,
      ...item,
    });
  }

  return {
    days,
    sinceMs,
    serverClockOffsetMs,
    entries,
  };
}
