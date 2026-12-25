import { DEFAULT_WORKOUT_TITLE } from "../import/group.ts";
import { resolveExerciseName } from "../library/catalog.ts";
import { setVolumeG } from "../library/sides.ts";
import { epley1RM } from "../one-rep-max.ts";
import { displayReactionEmoji } from "../protocol/reactions.ts";
import { normalizeSides } from "../protocol/sides.ts";
import type {
  OpenString,
  PrKind,
  SetType,
  Timestamp,
  Uuid,
} from "../protocol/types.ts";
import type {
  StoredExerciseEntry,
  StoredReaction,
  StoredWorkout,
  StoredWorkoutSet,
} from "../sync/store.ts";
import {
  countLogged,
  countLoggedByEntry,
  countLoggedSets,
  groupSets,
} from "../workout/drops.ts";
import { compareByPosition } from "../workout/order.ts";
import { exerciseRulesFrom, setPrMetrics } from "../workout/pr-detection.ts";
import { liftsOf, type SplitFields, setReps } from "../workout/split-sets.ts";
import type { SqlDatabase, SqlRow } from "./driver.ts";
import {
  computeWeeklyStreak,
  type IncomingReaction,
  readIncomingReactions,
  type WeeklyStreak,
} from "./friend-profile.ts";
import { localDayBoundaries } from "./friends.ts";
import {
  addAuthorNames,
  computePrimaryMuscles,
  computeTotalVolumeG,
  type EntrySides,
  emptyWorkoutSocial,
  entrySides,
  LOOKUP_CHUNK_SIZE,
  readActiveReactionsBySet,
  readAllOwners,
  readCustomExerciseInfo,
  readServerClockOffsetMs,
  readSocialByWorkout,
} from "./friends-internal.ts";
import {
  entryCodec,
  SPLIT_COLUMNS_SQL,
  selectSql,
  setCodec,
  splitFieldsOf,
  workoutCodec,
} from "./rows.ts";
import {
  readExerciseRules,
  readFinishedSetTotals,
  readWorkoutSetTotals,
  SET_DONE_SQL,
  SET_GROUP_SQL,
} from "./volume.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_SELF_WORKOUTS_LIMIT = 20;
const DEFAULT_CALENDAR_DAYS = 90;
const DEFAULT_RECENT_WORKOUTS_LIMIT = 5;

export type ExerciseProgressRange = "3m" | "6m" | "1y" | "all";

const PROGRESS_RANGE_DAYS: Readonly<
  Record<Exclude<ExerciseProgressRange, "all">, number>
> = {
  "3m": 90,
  "6m": 180,
  "1y": 365,
};

export interface SelfWorkoutCursor {
  startedAtMs: number;
  id: Uuid;
}

export interface SelfActiveWorkoutSummary {
  id: Uuid;
  title: string;
  startedAt: Timestamp;
  doneSets: number;
  totalSets: number;
  exerciseCount: number;
}

export interface SelfHomeStats {
  /** Total finished workouts for `ownerId` (including any with unparseable `startedAt`). */
  totalWorkouts: number;
  /** Finished workouts started in `[adjustedNowMs - 30d, adjustedNowMs]`. */
  workoutsLast30Days: number;
  /** Sum of `weightG * reps * sides` across completed sets in finished workouts where `weightG > 0 && reps > 0`. */
  totalVolumeG: number;
  /** Count of completed sets across finished workouts, each with its drops as one. */
  totalCompletedSets: number;
}

export interface SelfWorkoutExercisePreview extends EntrySides {
  entryId: Uuid;
  exerciseId: Uuid;
  exerciseName: string | null;
  completedSetCount: number;
}

export interface SelfWorkoutSummary {
  id: Uuid;
  title: string;
  notes: string | null;
  startedAt: Timestamp;
  finishedAt: Timestamp;
  /** `finishedAt - startedAt` in ms, or `null` when either timestamp does not parse. */
  durationMs: number | null;
  routineId: Uuid | null;
  /** Count of completed sets in this workout, each with its drops as one. */
  totalSets: number;
  /** Sum of `weightG * reps * sides` across completed sets where `weightG > 0 && reps > 0`. */
  totalVolumeG: number;
  /** Count of completed sets with at least one PR (`prKinds.length > 0`). */
  prCount: number;
  /** Deduplicated canonical primary muscles across completed entries, by frequency desc then first appearance. */
  primaryMuscles: string[];
  /** Entries with at least one completed set in entry order, with resolved exercise name and completed set count. */
  exercisesPreview: SelfWorkoutExercisePreview[];
  /** Active reactions by others on the workout and its completed sets. */
  reactionCount: number;
  /** Comments on this workout, yours included. */
  commentCount: number;
  /** Only you can see it. */
  private: boolean;
  syncError: boolean;
}

export interface ReadSelfHomeOptions {
  ownerId: Uuid;
  /** Device clock in ms. `serverClockOffsetMs` is added for streaks, calendar, and 30-day window. */
  nowMs: number;
  /** Number of viewer-local calendar days ending today for `trainedDays`. Defaults to 90. */
  calendarDays?: number | undefined;
  /** Maximum number of recent finished workouts to return. Defaults to 5. */
  recentWorkoutsLimit?: number | undefined;
  /** Maximum number of incoming reactions to return. Defaults to `readIncomingReactions`'s default (30). */
  incomingReactionsLimit?: number | undefined;
}

export interface SelfHome {
  serverClockOffsetMs: number;
  activeWorkout: SelfActiveWorkoutSummary | null;
  streak: WeeklyStreak;
  /**
   * Deduplicated `YYYY-MM-DD` dates (ascending, in the viewer's device time
   * zone) within the last `calendarDays` local days ending today on which
   * `ownerId` started a finished workout.
   */
  trainedDays: string[];
  stats: SelfHomeStats;
  recentWorkouts: SelfWorkoutSummary[];
  incomingReactions: IncomingReaction[];
}

export interface ReadSelfWorkoutsOptions {
  ownerId: Uuid;
  /** Page size. Defaults to 20. */
  limit?: number | undefined;
  /** Keyset cursor from a previous `readSelfWorkouts` call. */
  cursor?: SelfWorkoutCursor | null | undefined;
}

export interface SelfWorkoutsPage {
  /**
   * Finished workouts with parseable `startedAt` (`started_at_ms IS NOT NULL`),
   * ordered by `(started_at_ms DESC, id DESC)`.
   */
  workouts: SelfWorkoutSummary[];
  nextCursor: SelfWorkoutCursor | null;
  customExerciseNames: Record<Uuid, string>;
}

export interface ReadSelfWorkoutDetailOptions {
  ownerId: Uuid;
  workoutId: Uuid;
}

export interface SelfWorkoutDetailReaction {
  id: Uuid;
  reactorId: Uuid;
  /** Display name of the friend who reacted, or `null` if missing from `owners`. */
  displayName: string | null;
  /** Safe to draw as it is. */
  emoji: string;
  updatedAt: Timestamp | null;
}

export interface SelfWorkoutDetailSet extends SplitFields {
  id: Uuid;
  workoutId: Uuid;
  entryId: Uuid;
  position: number;
  type: OpenString<SetType>;
  durationS: number | null;
  distanceM: number | null;
  rpe: number | null;
  prKinds: Array<OpenString<PrKind>>;
  syncError: boolean;
  /** Active (`removed = 0`) non-self reactions on this set (always empty for incomplete sets), oldest first. */
  reactions: SelfWorkoutDetailReaction[];
}

export interface SelfWorkoutDetailEntry extends EntrySides {
  id: Uuid;
  workoutId: Uuid;
  exerciseId: Uuid;
  exerciseName: string | null;
  /** A weight below 0 is help from a band or a machine, and less of it is better. */
  assisted: boolean;
  position: number;
  supersetGroup: number | null;
  restSeconds: number | null;
  notes: string | null;
  syncError: boolean;
  sets: SelfWorkoutDetailSet[];
}

export interface SelfWorkoutVsLastTime {
  previousWorkoutId: Uuid;
  previousTitle: string;
  previousStartedAt: Timestamp;
  matchedBy: "routine" | "title";
  previousSets: number;
  previousReps: number;
  previousVolumeG: number;
  setsDelta: number;
  repsDelta: number;
  volumeDeltaG: number;
  /** Percentage change in volume vs the previous workout, or `null` when `previousVolumeG === 0`. */
  volumePercentChange: number | null;
}

export interface SelfWorkoutDetail {
  workout: StoredWorkout;
  /** `finishedAt - startedAt` in ms, or `null` when in progress or unparseable. */
  durationMs: number | null;
  completedSetCount: number;
  totalSetCount: number;
  totalCompletedReps: number;
  totalVolumeG: number;
  prCount: number;
  primaryMuscles: string[];
  entries: SelfWorkoutDetailEntry[];
  customExerciseNames: Record<Uuid, string>;
  ownerNames: Record<Uuid, string>;
  vsLastTime: SelfWorkoutVsLastTime | null;
}

export interface ReadExerciseProgressOptions {
  ownerId: Uuid;
  exerciseId: Uuid;
  /** Device clock in ms. `serverClockOffsetMs` is added before computing bounded ranges. */
  nowMs: number;
  range: ExerciseProgressRange;
}

export interface ExerciseProgressPoint {
  workoutId: Uuid;
  startedAt: Timestamp;
  /**
   * Best non-warmup positive weight in grams for this session, or `null`. On an
   * assisted exercise the least help counts, below 0, and 0 is none.
   */
  bestWeightG: number | null;
  /** Best non-warmup Epley estimated 1RM in grams (`Math.round(epley1RM(weightG, reps))`), or `null`. */
  bestOneRmG: number | null;
  /** Total completed volume (`sum(weightG * reps * sides)` where `weightG > 0 && reps > 0`) for this exercise in this session. */
  totalVolumeG: number;
  /** Best non-warmup positive reps for this session, or `null`. */
  bestReps: number | null;
  /** Best non-warmup positive duration in seconds for this session, or `null`. */
  bestDurationS: number | null;
  /** Best non-warmup positive distance in meters for this session, or `null`. */
  bestDistanceM: number | null;
}

export interface ExerciseAllTimeSummary {
  /** All-time best non-warmup weight in grams across finished sessions, by the rule of a point's, or `null`. */
  bestWeightG: number | null;
  /** All-time best non-warmup Epley e1RM in grams across finished sessions, or `null`. */
  bestOneRmG: number | null;
  /** All-time best single non-warmup set volume (`weightG * reps * sides`) in grams across finished sessions, or `null`. */
  bestSetVolumeG: number | null;
  /** All-time best non-warmup positive duration in seconds across finished sessions, or `null`. */
  bestDurationS: number | null;
  /** All-time best non-warmup positive distance in meters across finished sessions, or `null`. */
  bestDistanceM: number | null;
  /** Total number of finished workouts where `ownerId` completed at least one set of `exerciseId`. */
  totalSessions: number;
}

export interface ExerciseProgressResult {
  exerciseId: Uuid;
  range: ExerciseProgressRange;
  sinceMs: number | null;
  serverClockOffsetMs: number;
  /** Chronological (`startedAt` ascending, tie-broken by `workoutId` ascending) finished-session points in `range`. */
  points: ExerciseProgressPoint[];
  /** All-time PR summary across all finished sessions regardless of `range`. */
  summary: ExerciseAllTimeSummary;
}

function formatLocalDate(ms: number): string {
  const date = new Date(ms);
  const year = String(date.getFullYear()).padStart(4, "0");
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function assertFiniteNowMs(nowMs: number): void {
  if (!Number.isFinite(nowMs)) {
    throw new RangeError(`nowMs must be a finite number (got ${nowMs})`);
  }
}

function validateCursor(cursor: SelfWorkoutCursor): void {
  if (!Number.isFinite(cursor.startedAtMs)) {
    throw new Error("cursor.startedAtMs must be a finite number");
  }
  if (typeof cursor.id !== "string" || cursor.id.length === 0) {
    throw new Error("cursor.id must be a non-empty string");
  }
}

function compareBinaryAsc(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareBinaryDesc(a: string, b: string): number {
  return a < b ? 1 : a > b ? -1 : 0;
}

function scaledEpley1RM(weightG: number, reps: number): number {
  return reps === 1 ? weightG * 30 : weightG * (30 + reps);
}

function computeDurationMs(
  startedAt: Timestamp,
  finishedAt: Timestamp | null,
): number | null {
  if (finishedAt === null) return null;
  const startedMs = Date.parse(startedAt);
  const finishedMs = Date.parse(finishedAt);
  const diff = finishedMs - startedMs;
  return Number.isNaN(diff) ? null : diff;
}

interface ActiveWorkoutRow {
  id: string;
  title: string;
  started_at: string;
  started_at_ms: number | null;
  [column: string]: unknown;
}

interface ActiveEntryCountRow {
  exercise_count: number;
  [column: string]: unknown;
}

interface ActiveSetCountRow {
  total_sets: number;
  done_sets: number;
  [column: string]: unknown;
}

interface PreviousWorkoutRow {
  id: string;
  title: string;
  started_at: string;
  [column: string]: unknown;
}

interface ExerciseProgressSetRow extends SqlRow {
  workout_id: string;
  started_at: string;
  started_at_ms: number | null;
  entry_sides: number | null;
  set_type: string;
  duration_s: number | null;
  distance_m: number | null;
}

function pickMostRecentActiveWorkout(
  rows: readonly ActiveWorkoutRow[],
): ActiveWorkoutRow | null {
  if (rows.length === 0) return null;
  let best = rows[0] as ActiveWorkoutRow;
  for (let i = 1; i < rows.length; i++) {
    const candidate = rows[i] as ActiveWorkoutRow;
    const bestMs =
      best.started_at_ms === null || best.started_at_ms === undefined
        ? null
        : Number(best.started_at_ms);
    const candMs =
      candidate.started_at_ms === null || candidate.started_at_ms === undefined
        ? null
        : Number(candidate.started_at_ms);

    let candidateWins = false;
    if (bestMs !== null && candMs !== null) {
      if (candMs > bestMs) {
        candidateWins = true;
      } else if (
        candMs === bestMs &&
        compareBinaryDesc(String(candidate.id), String(best.id)) < 0
      ) {
        candidateWins = true;
      }
    } else if (candMs !== null) {
      candidateWins = true;
    } else if (bestMs === null) {
      const strCmp = compareBinaryDesc(
        String(candidate.started_at),
        String(best.started_at),
      );
      if (
        strCmp < 0 ||
        (strCmp === 0 &&
          compareBinaryDesc(String(candidate.id), String(best.id)) < 0)
      ) {
        candidateWins = true;
      }
    }
    if (candidateWins) best = candidate;
  }
  return best;
}

async function summarizeSelfWorkoutsBatch(
  db: SqlDatabase,
  ownerId: Uuid,
  workouts: readonly StoredWorkout[],
): Promise<{
  summaries: SelfWorkoutSummary[];
  customExerciseNames: Record<Uuid, string>;
}> {
  if (workouts.length === 0) {
    return { summaries: [], customExerciseNames: {} };
  }

  const workoutIds = workouts.map((w) => w.id);
  const entriesByWorkout = new Map<Uuid, StoredExerciseEntry[]>();
  const setsByWorkout = new Map<Uuid, StoredWorkoutSet[]>();

  for (let i = 0; i < workoutIds.length; i += LOOKUP_CHUNK_SIZE) {
    const chunk = workoutIds.slice(i, i + LOOKUP_CHUNK_SIZE);
    const placeholders = chunk.map(() => "?").join(", ");

    const entryRows = await db.all(
      `${selectSql(entryCodec)} WHERE workout_id IN (${placeholders})`,
      chunk,
    );
    for (const row of entryRows) {
      const entry = entryCodec.decode(row);
      if (entry.ownerId !== ownerId) continue;
      const list = entriesByWorkout.get(entry.workoutId) ?? [];
      list.push(entry);
      entriesByWorkout.set(entry.workoutId, list);
    }

    const setRows = await db.all(
      `${selectSql(setCodec)} WHERE workout_id IN (${placeholders})`,
      chunk,
    );
    for (const row of setRows) {
      const set = setCodec.decode(row);
      if (set.ownerId !== ownerId) continue;
      const list = setsByWorkout.get(set.workoutId) ?? [];
      list.push(set);
      setsByWorkout.set(set.workoutId, list);
    }
  }
  const social = await readSocialByWorkout(db, workoutIds);

  const referencedExerciseIds = new Set<Uuid>();
  const prepared = workouts.map((workout) => {
    const entries = (entriesByWorkout.get(workout.id) ?? []).sort(
      compareByPosition,
    );
    const sets = (setsByWorkout.get(workout.id) ?? []).sort(compareByPosition);
    const completed = sets.filter((s) => s.completedAt !== null);
    const completedSetIds = new Set<Uuid>();
    const completedCountByEntry = countLoggedByEntry(sets);
    let prCount = 0;

    for (const set of completed) {
      completedSetIds.add(set.id);
      if (set.prKinds.length > 0) prCount++;
    }

    const completedEntries = entries
      .map((entry) => ({
        entry,
        completedSetCount: completedCountByEntry.get(entry.id) ?? 0,
      }))
      .filter((item) => item.completedSetCount > 0);

    for (const { entry } of completedEntries) {
      referencedExerciseIds.add(entry.exerciseId);
    }

    const ownerIdLower = ownerId.toLowerCase();
    let reactionCount = 0;
    const { reactionsBySet, workoutReactions } =
      social.get(workout.id) ?? emptyWorkoutSocial();
    const countOthers = (list: readonly StoredReaction[]) => {
      for (const r of list) {
        if (r.ownerId.toLowerCase() !== ownerIdLower) reactionCount++;
      }
    };
    countOthers(workoutReactions);
    for (const [setId, list] of reactionsBySet) {
      if (completedSetIds.has(setId)) countOthers(list);
    }

    return {
      workout,
      entries,
      totalSets: countLoggedSets(sets),
      completed,
      completedEntries,
      prCount,
      reactionCount,
    };
  });

  const customInfo = await readCustomExerciseInfo(db, referencedExerciseIds);
  const summaries: SelfWorkoutSummary[] = prepared.map(
    ({
      workout,
      entries,
      totalSets,
      completed,
      completedEntries,
      prCount,
      reactionCount,
    }) => ({
      id: workout.id,
      title: workout.title,
      notes: workout.notes,
      startedAt: workout.startedAt,
      finishedAt: workout.finishedAt as Timestamp,
      durationMs: computeDurationMs(workout.startedAt, workout.finishedAt),
      routineId: workout.routineId,
      totalSets,
      totalVolumeG: computeTotalVolumeG(entries, completed, customInfo),
      prCount,
      primaryMuscles: computePrimaryMuscles(
        completedEntries.map(({ entry }) => entry.exerciseId),
        customInfo.primaryMuscles,
      ),
      exercisesPreview: completedEntries.map(
        ({ entry, completedSetCount }) => ({
          entryId: entry.id,
          exerciseId: entry.exerciseId,
          exerciseName: resolveExerciseName(entry.exerciseId, customInfo.names),
          ...entrySides(entry, customInfo),
          completedSetCount,
        }),
      ),
      reactionCount,
      commentCount: social.get(workout.id)?.commentCount ?? 0,
      private: workout.private,
      syncError: workout.syncError,
    }),
  );

  return {
    summaries,
    customExerciseNames: customInfo.names,
  };
}

/**
 * Keyset-paginated finished workouts for `ownerId`, ordered newest first by
 * `(started_at_ms DESC, id DESC)` via the `workouts_owner_finished` partial
 * index with zero table scans.
 */
export async function readSelfWorkouts(
  db: SqlDatabase,
  options: ReadSelfWorkoutsOptions,
): Promise<SelfWorkoutsPage> {
  const { ownerId, cursor } = options;
  if (cursor !== undefined && cursor !== null) {
    validateCursor(cursor);
  }
  const safeLimit = Math.floor(options.limit ?? DEFAULT_SELF_WORKOUTS_LIMIT);
  if (!Number.isFinite(safeLimit) || safeLimit <= 0) {
    return { workouts: [], nextCursor: null, customExerciseNames: {} };
  }

  const fetchLimit = safeLimit + 1;
  const rows =
    cursor !== undefined && cursor !== null
      ? await db.all(
          `${selectSql(workoutCodec)} INDEXED BY workouts_owner_finished
           WHERE owner_id = ?
             AND finished_at IS NOT NULL
             AND started_at_ms IS NOT NULL
             AND (started_at_ms, id) < (?, ?)
           ORDER BY started_at_ms DESC, id DESC
           LIMIT ?`,
          [ownerId, cursor.startedAtMs, cursor.id, fetchLimit],
        )
      : await db.all(
          `${selectSql(workoutCodec)} INDEXED BY workouts_owner_finished
           WHERE owner_id = ?
             AND finished_at IS NOT NULL
             AND started_at_ms IS NOT NULL
           ORDER BY started_at_ms DESC, id DESC
           LIMIT ?`,
          [ownerId, fetchLimit],
        );

  const hasMore = rows.length > safeLimit;
  const pageRows = hasMore ? rows.slice(0, safeLimit) : rows;
  const pageWorkouts = pageRows.map(workoutCodec.decode);
  const lastRow = pageRows[pageRows.length - 1];
  const nextCursor: SelfWorkoutCursor | null =
    hasMore && lastRow
      ? {
          startedAtMs: Number(lastRow.started_at_ms),
          id: String(lastRow.id),
        }
      : null;

  const { summaries, customExerciseNames } = await summarizeSelfWorkoutsBatch(
    db,
    ownerId,
    pageWorkouts,
  );

  return {
    workouts: summaries,
    nextCursor,
    customExerciseNames,
  };
}

/**
 * Loads the signed-in user's Home screen snapshot: active in-progress workout,
 * viewer-local Mon-Sun weekly streak, calendar trained days, aggregate stats,
 * recent finished workouts, and incoming friend reactions.
 */
export async function readSelfHome(
  db: SqlDatabase,
  options: ReadSelfHomeOptions,
): Promise<SelfHome> {
  const { ownerId, nowMs } = options;
  assertFiniteNowMs(nowMs);

  const rawCalendarDays = Math.floor(
    options.calendarDays ?? DEFAULT_CALENDAR_DAYS,
  );
  const calendarDays = Number.isFinite(rawCalendarDays)
    ? Math.max(0, rawCalendarDays)
    : DEFAULT_CALENDAR_DAYS;
  const recentWorkoutsLimit =
    options.recentWorkoutsLimit ?? DEFAULT_RECENT_WORKOUTS_LIMIT;

  const serverClockOffsetMs = await readServerClockOffsetMs(db);
  const adjustedNowMs = nowMs + serverClockOffsetMs;

  // 1. Active in-progress workout (most recently started if multiple exist).
  const inProgressRows = await db.all<ActiveWorkoutRow>(
    `SELECT id, title, started_at, started_at_ms
     FROM workouts INDEXED BY workouts_owner_in_progress
     WHERE owner_id = ?
       AND finished_at IS NULL`,
    [ownerId],
  );
  const pickedActive = pickMostRecentActiveWorkout(inProgressRows);
  let activeWorkout: SelfActiveWorkoutSummary | null = null;
  if (pickedActive) {
    const activeId = String(pickedActive.id);
    const [entryCountRow, setCountRow] = await Promise.all([
      db.get<ActiveEntryCountRow>(
        `SELECT COUNT(*) AS exercise_count
         FROM exercise_entries INDEXED BY exercise_entries_workout
         WHERE workout_id = ?
           AND +owner_id = ?`,
        [activeId, ownerId],
      ),
      db.get<ActiveSetCountRow>(
        // As the workout's header counts them: with drops, one that's done is enough, but a
        // split set needs its own sides too. So groups with an open split set are taken off.
        // The rule is `countDone` in the app's workout/logic.ts.
        `SELECT
           COUNT(DISTINCT ${SET_GROUP_SQL}) AS total_sets,
           COUNT(DISTINCT CASE WHEN ${SET_DONE_SQL} OR s.side IS NOT NULL THEN ${SET_GROUP_SQL} END)
             - COUNT(DISTINCT CASE WHEN s.side IS NOT NULL AND NOT ${SET_DONE_SQL} THEN ${SET_GROUP_SQL} END)
             AS done_sets
         FROM sets s INDEXED BY sets_workout
         WHERE s.workout_id = ?
           AND +s.owner_id = ?`,
        [activeId, ownerId],
      ),
    ]);
    activeWorkout = {
      id: activeId,
      title: String(pickedActive.title),
      startedAt: String(pickedActive.started_at),
      doneSets: Number(setCountRow?.done_sets ?? 0),
      totalSets: Number(setCountRow?.total_sets ?? 0),
      exerciseCount: Number(entryCountRow?.exercise_count ?? 0),
    };
  }

  // 2. All finished workout start timestamps via covering index workouts_owner_finished.
  const finishedStartRows = await db.all<{ started_at_ms: number | null }>(
    `SELECT started_at_ms
     FROM workouts INDEXED BY workouts_owner_finished
     WHERE owner_id = ?
       AND finished_at IS NOT NULL`,
    [ownerId],
  );
  const totalWorkouts = finishedStartRows.length;
  const cutoff30DaysMs = adjustedNowMs - 30 * DAY_MS;
  let workoutsLast30Days = 0;
  const startedAtMsList: number[] = [];

  const calBoundaries =
    calendarDays > 0 ? localDayBoundaries(adjustedNowMs, calendarDays) : [];
  const calStartMs = calBoundaries[0];
  const calEndMs = calBoundaries[calBoundaries.length - 1];
  const trainedDaySet = new Set<string>();

  for (const row of finishedStartRows) {
    if (row.started_at_ms === null || row.started_at_ms === undefined) {
      continue;
    }
    const ms = Number(row.started_at_ms);
    startedAtMsList.push(ms);
    if (ms >= cutoff30DaysMs && ms <= adjustedNowMs) {
      workoutsLast30Days++;
    }
    if (
      calStartMs !== undefined &&
      calEndMs !== undefined &&
      ms >= calStartMs &&
      ms < calEndMs
    ) {
      trainedDaySet.add(formatLocalDate(ms));
    }
  }

  const streak = computeWeeklyStreak(startedAtMsList, adjustedNowMs);
  const trainedDays = Array.from(trainedDaySet).sort(compareBinaryAsc);

  // 3. Aggregate completed sets & volume across finished workouts.
  const totals = await readFinishedSetTotals(db, ownerId);
  const stats: SelfHomeStats = {
    totalWorkouts,
    workoutsLast30Days,
    totalVolumeG: totals.volumeG,
    totalCompletedSets: totals.completedSets,
  };

  // 4. Recent finished workouts & incoming reactions.
  const [recentPage, incomingReactions] = await Promise.all([
    readSelfWorkouts(db, { ownerId, limit: recentWorkoutsLimit }),
    readIncomingReactions(db, {
      ownerId,
      ...(options.incomingReactionsLimit !== undefined
        ? { limit: options.incomingReactionsLimit }
        : {}),
    }),
  ]);

  return {
    serverClockOffsetMs,
    activeWorkout,
    streak,
    trainedDays,
    stats,
    recentWorkouts: recentPage.workouts,
    incomingReactions,
  };
}

async function computeVsLastTime(
  db: SqlDatabase,
  ownerId: Uuid,
  workout: StoredWorkout,
  currentSets: number,
  currentReps: number,
  currentVolumeG: number,
): Promise<SelfWorkoutVsLastTime | null> {
  const startedAtMs = Date.parse(workout.startedAt);
  if (!Number.isFinite(startedAtMs)) return null;

  // Another kind of workout says nothing about this one, and the default title
  // says nothing about what was trained.
  const matchedBy = workout.routineId !== null ? "routine" : "title";
  const title = workout.title.trim();
  if (
    matchedBy === "title" &&
    (title === "" || title === DEFAULT_WORKOUT_TITLE)
  )
    return null;

  const prevRow = await db.get<PreviousWorkoutRow>(
    `SELECT id, title, started_at
     FROM workouts INDEXED BY workouts_owner_finished
     WHERE owner_id = ?
       AND finished_at IS NOT NULL
       AND started_at_ms IS NOT NULL
       AND (started_at_ms, id) < (?, ?)
       AND ${matchedBy === "routine" ? "routine_id" : "TRIM(title)"} = ?
     ORDER BY started_at_ms DESC, id DESC
     LIMIT 1`,
    [ownerId, startedAtMs, workout.id, workout.routineId ?? title],
  );
  if (!prevRow) return null;

  const previousWorkoutId = String(prevRow.id);
  const {
    completedSets: previousSets,
    reps: previousReps,
    volumeG: previousVolumeG,
  } = await readWorkoutSetTotals(db, ownerId, previousWorkoutId);
  const volumeDeltaG = currentVolumeG - previousVolumeG;

  return {
    previousWorkoutId,
    previousTitle: String(prevRow.title),
    previousStartedAt: String(prevRow.started_at),
    matchedBy,
    previousSets,
    previousReps,
    previousVolumeG,
    setsDelta: currentSets - previousSets,
    repsDelta: currentReps - previousReps,
    volumeDeltaG,
    volumePercentChange:
      previousVolumeG > 0 ? (volumeDeltaG / previousVolumeG) * 100 : null,
  };
}

/**
 * Loads the full detail of one workout owned by `ownerId` (active or finished),
 * including all entries and sets (planned and completed), active non-self
 * reactions with reactor display names, custom exercise names, owner names, and
 * a `vsLastTime` comparison against the previous finished workout of the same
 * routine, or with the same title when it has no routine.
 *
 * Returns `null` if the workout does not exist or is not owned by `ownerId`.
 */
export async function readSelfWorkoutDetail(
  db: SqlDatabase,
  options: ReadSelfWorkoutDetailOptions,
): Promise<SelfWorkoutDetail | null> {
  const { ownerId, workoutId } = options;

  const workoutRow = await db.get(`${selectSql(workoutCodec)} WHERE id = ?`, [
    workoutId,
  ]);
  if (!workoutRow) return null;
  const workout = workoutCodec.decode(workoutRow);
  if (workout.ownerId !== ownerId) return null;

  const [entryRows, setRows, reactionsBySet, ownersResult] = await Promise.all([
    db.all(`${selectSql(entryCodec)} WHERE workout_id = ?`, [workout.id]),
    db.all(`${selectSql(setCodec)} WHERE workout_id = ?`, [workout.id]),
    readActiveReactionsBySet(db, workout.id),
    readAllOwners(db),
  ]);

  const rawEntries = entryRows
    .map(entryCodec.decode)
    .filter((entry) => entry.ownerId === ownerId)
    .sort(compareByPosition);

  const setsByEntry = new Map<Uuid, StoredWorkoutSet[]>();
  const allCompletedSets: StoredWorkoutSet[] = [];
  let totalCompletedReps = 0;
  let prCount = 0;

  for (const row of setRows) {
    const set = setCodec.decode(row);
    if (set.ownerId !== ownerId) continue;
    const list = setsByEntry.get(set.entryId) ?? [];
    list.push(set);
    setsByEntry.set(set.entryId, list);
    if (set.completedAt !== null) {
      allCompletedSets.push(set);
      totalCompletedReps += Math.max(0, setReps(set) ?? 0);
      if (set.prKinds.length > 0) {
        prCount++;
      }
    }
  }
  const groups = Array.from(setsByEntry.values()).flatMap((sets) =>
    groupSets(sets.sort(compareByPosition)),
  );
  const completedSetCount = countLogged(groups);

  const customInfo = await readCustomExerciseInfo(
    db,
    rawEntries.map((entry) => entry.exerciseId),
  );
  const { ownerNames } = ownersResult;
  await addAuthorNames(
    db,
    ownerNames,
    Array.from(reactionsBySet.values()).flat(),
  );
  const ownerIdLower = ownerId.toLowerCase();

  const completedEntryExerciseIds: Uuid[] = [];
  const entries: SelfWorkoutDetailEntry[] = rawEntries.map((entry) => {
    const entrySets = (setsByEntry.get(entry.id) ?? []).sort(compareByPosition);
    if (entrySets.some((s) => s.completedAt !== null)) {
      completedEntryExerciseIds.push(entry.exerciseId);
    }
    return {
      id: entry.id,
      workoutId: entry.workoutId,
      exerciseId: entry.exerciseId,
      exerciseName: resolveExerciseName(entry.exerciseId, customInfo.names),
      position: entry.position,
      supersetGroup: entry.supersetGroup,
      restSeconds: entry.restSeconds,
      notes: entry.notes,
      ...entrySides(entry, customInfo),
      assisted: exerciseRulesFrom(entry.exerciseId, {
        kind: customInfo.kinds.get(entry.exerciseId),
      }).assisted,
      syncError: entry.syncError,
      sets: entrySets.map((set) => {
        // Per docs/sync/data-model.md: reactions are shown only on completed sets.
        const rawReactions =
          set.completedAt !== null ? (reactionsBySet.get(set.id) ?? []) : [];
        const reactions: SelfWorkoutDetailReaction[] = [];
        for (const r of rawReactions) {
          if (r.ownerId.toLowerCase() === ownerIdLower) continue;
          reactions.push({
            id: r.id,
            reactorId: r.ownerId,
            displayName: ownerNames[r.ownerId] ?? null,
            emoji: displayReactionEmoji(r.emoji),
            updatedAt: r.updatedAt,
          });
        }
        return {
          id: set.id,
          workoutId: set.workoutId,
          entryId: set.entryId,
          position: set.position,
          type: set.type,
          weightG: set.weightG,
          reps: set.reps,
          durationS: set.durationS,
          distanceM: set.distanceM,
          rpe: set.rpe,
          completedAt: set.completedAt,
          side: set.side,
          otherWeightG: set.otherWeightG,
          otherReps: set.otherReps,
          otherCompletedAt: set.otherCompletedAt,
          prKinds: set.prKinds,
          syncError: set.syncError,
          reactions,
        };
      }),
    };
  });

  const totalVolumeG = computeTotalVolumeG(
    rawEntries,
    allCompletedSets,
    customInfo,
  );
  const primaryMuscles = computePrimaryMuscles(
    completedEntryExerciseIds,
    customInfo.primaryMuscles,
  );
  const vsLastTime = await computeVsLastTime(
    db,
    ownerId,
    workout,
    completedSetCount,
    totalCompletedReps,
    totalVolumeG,
  );

  return {
    workout,
    durationMs: computeDurationMs(workout.startedAt, workout.finishedAt),
    completedSetCount,
    totalSetCount: groups.length,
    totalCompletedReps,
    totalVolumeG,
    prCount,
    primaryMuscles,
    entries,
    customExerciseNames: customInfo.names,
    ownerNames,
    vsLastTime,
  };
}

interface SessionAccumulator {
  workoutId: Uuid;
  startedAt: Timestamp;
  startedAtMs: number | null;
  bestWeightG: number | null;
  bestOneRmScaled: number | null;
  bestOneRmG: number | null;
  totalVolumeG: number;
  bestReps: number | null;
  bestDurationS: number | null;
  bestDistanceM: number | null;
}

/**
 * Reads chronological finished-session progress points for one `(ownerId, exerciseId)`
 * over `range` (`"3m" | "6m" | "1y" | "all"`) along with the all-time PR summary,
 * driven by `exercise_entries_owner_exercise` with zero table scans.
 *
 * Semantics:
 * - Only finished workouts with at least one completed set of `exerciseId`
 *   count as sessions (`summary.totalSessions` and `points`). A warmup-only
 *   session still appears as a session with `null` non-warmup `best*` metrics.
 * - `totalVolumeG` sums `weightG * reps * sides` across all completed positive sets
 *   (matching `computeTotalVolumeG`), while `best*` metrics exclude warmups.
 * - Bounded ranges (`"3m"`, `"6m"`, `"1y"`) include sessions with parseable
 *   `startedAt` in `[adjustedNowMs - rangeDays, adjustedNowMs]`; `"all"` and
 *   `summary` include every finished session (including future-skewed or
 *   unparseable timestamps, sorted after valid timestamps).
 */
export async function readExerciseProgress(
  db: SqlDatabase,
  options: ReadExerciseProgressOptions,
): Promise<ExerciseProgressResult> {
  const { ownerId, exerciseId, nowMs, range } = options;
  assertFiniteNowMs(nowMs);
  if (range !== "all" && !Object.hasOwn(PROGRESS_RANGE_DAYS, range)) {
    throw new RangeError(`Invalid ExerciseProgressRange: ${String(range)}`);
  }

  const serverClockOffsetMs = await readServerClockOffsetMs(db);
  const adjustedNowMs = nowMs + serverClockOffsetMs;
  const sinceMs =
    range === "all"
      ? null
      : adjustedNowMs - PROGRESS_RANGE_DAYS[range] * DAY_MS;

  const rows = await db.all<ExerciseProgressSetRow>(
    `SELECT
       w.id AS workout_id,
       w.started_at AS started_at,
       w.started_at_ms AS started_at_ms,
       e.sides AS entry_sides,
       s.type AS set_type,
       ${SPLIT_COLUMNS_SQL},
       s.duration_s AS duration_s,
       s.distance_m AS distance_m
     FROM exercise_entries e INDEXED BY exercise_entries_owner_exercise
     JOIN workouts w ON w.id = e.workout_id
     JOIN sets s INDEXED BY sets_entry ON s.entry_id = e.id
     WHERE e.owner_id = ?
       AND e.exercise_id = ?
       AND +w.owner_id = ?
       AND w.finished_at IS NOT NULL
       AND +s.owner_id = ?
       AND +s.workout_id = w.id
       AND s.completed_at IS NOT NULL`,
    [ownerId, exerciseId, ownerId, ownerId],
  );

  const { defaultSides, assisted } = (
    await readExerciseRules(db, [exerciseId])
  )(exerciseId);
  const sessions = new Map<Uuid, SessionAccumulator>();
  let allTimeBestWeightG: number | null = null;
  let allTimeBestOneRmScaled: number | null = null;
  let allTimeBestOneRmG: number | null = null;
  let allTimeBestSetVolumeG: number | null = null;
  let allTimeBestDurationS: number | null = null;
  let allTimeBestDistanceM: number | null = null;

  for (const row of rows) {
    const workoutId = String(row.workout_id);
    let session = sessions.get(workoutId);
    if (!session) {
      session = {
        workoutId,
        startedAt: String(row.started_at),
        startedAtMs:
          row.started_at_ms === null || row.started_at_ms === undefined
            ? null
            : Number(row.started_at_ms),
        bestWeightG: null,
        bestOneRmScaled: null,
        bestOneRmG: null,
        totalVolumeG: 0,
        bestReps: null,
        bestDurationS: null,
        bestDistanceM: null,
      };
      sessions.set(workoutId, session);
    }

    const set = splitFieldsOf(row);
    const durationS =
      row.duration_s === null || row.duration_s === undefined
        ? null
        : Number(row.duration_s);
    const distanceM =
      row.distance_m === null || row.distance_m === undefined
        ? null
        : Number(row.distance_m);

    const setVolume = setVolumeG(
      set,
      normalizeSides(row.entry_sides) ?? defaultSides,
    );
    session.totalVolumeG += setVolume;

    if (String(row.set_type) === "warmup") {
      continue;
    }

    if (
      setVolume > 0 &&
      (allTimeBestSetVolumeG === null || setVolume > allTimeBestSetVolumeG)
    ) {
      allTimeBestSetVolumeG = setVolume;
    }

    const best = setPrMetrics(
      { ...set, durationS, distanceM },
      defaultSides,
      assisted,
    ).weight;
    if (best !== null) {
      session.bestWeightG = Math.max(session.bestWeightG ?? best, best);
      allTimeBestWeightG = Math.max(allTimeBestWeightG ?? best, best);
    }

    for (const { weightG, reps } of liftsOf(set)) {
      if (weightG !== null && weightG > 0 && reps !== null && reps > 0) {
        const scaled = scaledEpley1RM(weightG, reps);
        if (
          session.bestOneRmScaled === null ||
          scaled > session.bestOneRmScaled
        ) {
          session.bestOneRmScaled = scaled;
          session.bestOneRmG = Math.round(epley1RM(weightG, reps));
        }
        if (
          allTimeBestOneRmScaled === null ||
          scaled > allTimeBestOneRmScaled
        ) {
          allTimeBestOneRmScaled = scaled;
          allTimeBestOneRmG = Math.round(epley1RM(weightG, reps));
        }
      }

      if (reps !== null && reps > 0) {
        if (session.bestReps === null || reps > session.bestReps) {
          session.bestReps = reps;
        }
      }
    }

    if (durationS !== null && durationS > 0) {
      if (session.bestDurationS === null || durationS > session.bestDurationS) {
        session.bestDurationS = durationS;
      }
      if (allTimeBestDurationS === null || durationS > allTimeBestDurationS) {
        allTimeBestDurationS = durationS;
      }
    }

    if (distanceM !== null && distanceM > 0) {
      if (session.bestDistanceM === null || distanceM > session.bestDistanceM) {
        session.bestDistanceM = distanceM;
      }
      if (allTimeBestDistanceM === null || distanceM > allTimeBestDistanceM) {
        allTimeBestDistanceM = distanceM;
      }
    }
  }

  const filteredSessions: SessionAccumulator[] = [];
  for (const session of sessions.values()) {
    if (sinceMs !== null) {
      if (
        session.startedAtMs === null ||
        session.startedAtMs < sinceMs ||
        session.startedAtMs > adjustedNowMs
      ) {
        continue;
      }
    }
    filteredSessions.push(session);
  }

  filteredSessions.sort((a, b) => {
    if (a.startedAtMs !== null && b.startedAtMs !== null) {
      if (a.startedAtMs !== b.startedAtMs) return a.startedAtMs - b.startedAtMs;
      return compareBinaryAsc(a.workoutId, b.workoutId);
    }
    if (a.startedAtMs !== null) return -1;
    if (b.startedAtMs !== null) return 1;
    return (
      compareBinaryAsc(a.startedAt, b.startedAt) ||
      compareBinaryAsc(a.workoutId, b.workoutId)
    );
  });

  const points: ExerciseProgressPoint[] = filteredSessions.map((s) => ({
    workoutId: s.workoutId,
    startedAt: s.startedAt,
    bestWeightG: s.bestWeightG,
    bestOneRmG: s.bestOneRmG,
    totalVolumeG: s.totalVolumeG,
    bestReps: s.bestReps,
    bestDurationS: s.bestDurationS,
    bestDistanceM: s.bestDistanceM,
  }));

  return {
    exerciseId,
    range,
    sinceMs,
    serverClockOffsetMs,
    points,
    summary: {
      bestWeightG: allTimeBestWeightG,
      bestOneRmG: allTimeBestOneRmG,
      bestSetVolumeG: allTimeBestSetVolumeG,
      bestDurationS: allTimeBestDurationS,
      bestDistanceM: allTimeBestDistanceM,
      totalSessions: sessions.size,
    },
  };
}
