import {
  getLibraryExerciseName,
  getTimedLibraryExerciseIds,
  resolveExerciseName,
} from "../library/catalog.ts";
import { epley1RM } from "../one-rep-max.ts";
import { TRAINING_NOW_WINDOW_MS } from "../protocol/constants.ts";
import type {
  OpenString,
  PrKind,
  PullOwner,
  Timestamp,
  Uuid,
} from "../protocol/types.ts";
import {
  type FriendActivityStatus,
  selectFriendActivity,
} from "../sync/activity.ts";
import type { StoredWorkout } from "../sync/store.ts";
import { betterLift, lastLoggedAt } from "../workout/split-sets.ts";
import type { SqlDatabase, SqlRow } from "./driver.ts";
import {
  type FriendPrSet,
  type FriendWorkoutSummary,
  localDayBoundaries,
} from "./friends.ts";
import {
  addAuthorNames,
  loadLiveWorkoutDetails,
  readAllOwners,
  readCustomExerciseInfo,
  readLatestFinishedWorkout,
  readPrSetsForDetails,
  readServerClockOffsetMs,
  shownReactions,
  summarizeWorkoutsBatch,
} from "./friends-internal.ts";
import {
  SPLIT_COLUMNS_SQL,
  selectSql,
  splitFieldsOf,
  workoutCodec,
} from "./rows.ts";
import {
  BEST_LIFT_KEY_SQL,
  LAST_LOGGED_MS_SQL,
  OTHER_SIDE_DONE_SQL,
  readFinishedSetTotals,
} from "./volume.ts";

/** When a set was last logged, in ms, or NULL when an even set's time can't be parsed. */
const SET_DONE_MS_SQL = `(CASE WHEN ${OTHER_SIDE_DONE_SQL}
  THEN ${LAST_LOGGED_MS_SQL} ELSE s.completed_at_ms END)`;

const DAY_MS = 24 * 60 * 60 * 1000;
// 1970-01-05 (UTC day index 4) was a Monday, so subtracting 4 aligns every
// local Monday to an exact multiple of 7.
const EPOCH_MONDAY_DAY_INDEX = 4;

const DEFAULT_FRIEND_WORKOUTS_LIMIT = 20;
const DEFAULT_CALENDAR_DAYS = 90;
const DEFAULT_TOP_PR_LIMIT = 10;
const DEFAULT_RECENT_ACTIVITY_DAYS = 14;
const DEFAULT_RECENT_ACTIVITY_LIMIT = 20;
const DEFAULT_INCOMING_REACTIONS_LIMIT = 30;

export interface WeeklyStreak {
  /**
   * Consecutive Monday-to-Sunday calendar weeks (in the viewer's device time
   * zone) with at least one finished workout, anchored on the current week if
   * trained this week or on the previous week otherwise (so Monday morning
   * never breaks an active streak).
   */
  currentStreakWeeks: number;
  /** Longest run of consecutive viewer-local calendar weeks with >= 1 finished workout. */
  longestStreakWeeks: number;
}

export interface FriendWorkoutCursor {
  startedAtMs: number;
  id: Uuid;
}

export interface ReadFriendWorkoutsOptions {
  friendId: Uuid;
  /** Page size. Defaults to 20. */
  limit?: number | undefined;
  /** Keyset cursor from a previous `readFriendWorkouts` or `readFriendProfile` call. */
  cursor?: FriendWorkoutCursor | null | undefined;
}

export interface FriendWorkoutsPage {
  /**
   * Finished workouts with parseable `startedAt` (`started_at_ms IS NOT NULL`),
   * ordered by `(started_at_ms DESC, id DESC)`. Finished workouts with an
   * unparseable `startedAt` are skipped by keyset pagination.
   */
  workouts: FriendWorkoutSummary[];
  nextCursor: FriendWorkoutCursor | null;
  customExerciseNames: Record<Uuid, string>;
}

export interface FriendProfileStats {
  /** Total finished workouts for this friend (including any with unparseable `startedAt`). */
  totalWorkouts: number;
  /** Finished workouts started in `[adjustedNowMs - 30d, adjustedNowMs]`. */
  workoutsLast30Days: number;
  /** Sum of `weightG * reps * sides` across completed sets in finished workouts where `weightG > 0 && reps > 0`. */
  totalVolumeG: number;
  /** Count of completed sets across finished workouts. */
  totalCompletedSets: number;
}

export interface FriendExercisePr {
  exerciseId: Uuid;
  exerciseName: string | null;
  weightG: number;
  reps: number;
  /** Estimated 1RM in grams via Epley formula, rounded to nearest integer. */
  estimated1RmG: number;
  workoutId: Uuid;
  setId: Uuid;
  achievedAt: Timestamp;
}

/** A friend's longest set of one timed exercise (kind `duration`, like Plank). */
export interface FriendExerciseTime {
  exerciseId: Uuid;
  exerciseName: string | null;
  durationS: number;
  workoutId: Uuid;
  setId: Uuid;
  achievedAt: Timestamp;
}

export interface ReadFriendProfileOptions {
  friendId: Uuid;
  /** Device clock. The store adds `serverClockOffsetMs` for live & time-window checks. */
  nowMs: number;
  /** Finished workout page size. Defaults to 20. */
  limit?: number | undefined;
  /** Optional keyset cursor for paginating finished workouts. */
  cursor?: FriendWorkoutCursor | null | undefined;
  /** Number of viewer-local calendar days ending today for `trainedDays`. Defaults to 90. */
  calendarDays?: number | undefined;
  /** Training-now window. Defaults to 3 hours. */
  windowMs?: number | undefined;
  /** Maximum length of `topExercisePrs`, and of `topExerciseTimes`. Defaults to 10. */
  topPrLimit?: number | undefined;
}

export interface FriendProfile {
  owner: PullOwner;
  serverClockOffsetMs: number;
  activity: FriendActivityStatus;
  liveWorkoutTitle: string | null;
  livePrSets: FriendPrSet[];
  streak: WeeklyStreak;
  /**
   * Deduplicated `YYYY-MM-DD` dates (ascending, in the viewer's device time
   * zone) within the last `calendarDays` local days ending today on which the
   * friend started a finished workout or is currently `training_now`. Abandoned
   * unfinished workouts outside the live window are excluded.
   */
  trainedDays: string[];
  calendarDays: number;
  stats: FriendProfileStats;
  /**
   * Best non-warmup weighted set per exercise across finished workouts, ranked
   * by Epley e1RM desc, then `weightG` desc, tie-breaking deterministically by
   * earliest `completedAt` (`completed_at_ms ASC, id DESC`).
   */
  topExercisePrs: FriendExercisePr[];
  /**
   * Longest non-warmup set per timed exercise across finished workouts, longest
   * first. Its own list, since a time and a weight can't be ranked together.
   * Ties go to the earliest `completedAt`, as in `topExercisePrs`.
   */
  topExerciseTimes: FriendExerciseTime[];
  /**
   * Cursor-paginated finished workouts with parseable `startedAt`
   * (`started_at_ms IS NOT NULL`).
   */
  workouts: FriendWorkoutSummary[];
  nextCursor: FriendWorkoutCursor | null;
  customExerciseNames: Record<Uuid, string>;
  ownerNames: Record<Uuid, string>;
}

export interface ReadRecentFriendActivityOptions {
  /** Device clock. The store adds `serverClockOffsetMs` to compute the cutoff. */
  nowMs: number;
  /** Number of days back to include. Defaults to 14. */
  days?: number | undefined;
  /** Maximum number of recent finished workouts to return. Defaults to 20. */
  limit?: number | undefined;
}

export interface RecentFriendActivityItem {
  owner: PullOwner;
  summary: FriendWorkoutSummary;
}

export interface RecentFriendActivity {
  serverClockOffsetMs: number;
  items: RecentFriendActivityItem[];
  customExerciseNames: Record<Uuid, string>;
  ownerNames: Record<Uuid, string>;
}

export interface ReadIncomingReactionsOptions {
  /** Signed-in user ID whose workouts received the reactions. */
  ownerId: Uuid;
  /** Maximum number of incoming reactions to return. Defaults to 30. */
  limit?: number | undefined;
}

export interface IncomingReaction {
  id: Uuid;
  reactorId: Uuid;
  /** Display name of the friend who reacted, or null if missing from `owners`. */
  displayName: string | null;
  workoutId: Uuid;
  workoutTitle: string;
  workoutStartedAt: Timestamp;
  setId: Uuid;
  exerciseId: Uuid;
  exerciseName: string | null;
  weightG: number | null;
  reps: number | null;
  durationS: number | null;
  distanceM: number | null;
  prKinds: OpenString<PrKind>[];
  updatedAt: Timestamp | null;
}

function localWeekIndex(ms: number): number {
  const date = new Date(ms);
  const localDayIndex = Math.floor(
    Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / DAY_MS,
  );
  const mondayOffset = (date.getDay() + 6) % 7;
  return (localDayIndex - mondayOffset - EPOCH_MONDAY_DAY_INDEX) / 7;
}

function formatLocalDate(ms: number): string {
  const date = new Date(ms);
  const year = String(date.getFullYear()).padStart(4, "0");
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function compareBinaryDesc(a: string, b: string): number {
  return a < b ? 1 : a > b ? -1 : 0;
}

/**
 * Computes Monday-to-Sunday calendar weekly streaks (in the viewer's local time
 * zone) from finished workout start timestamps. Counts weeks rather than days
 * so rest days never break a streak, and keeps the streak alive on the previous
 * week if no workout has been logged yet in the current week.
 */
export function computeWeeklyStreak(
  workoutStartedAtMs: readonly number[],
  nowMs: number,
): WeeklyStreak {
  const weekSet = new Set<number>();
  for (const ms of workoutStartedAtMs) {
    if (Number.isFinite(ms)) {
      weekSet.add(localWeekIndex(ms));
    }
  }
  if (weekSet.size === 0) {
    return { currentStreakWeeks: 0, longestStreakWeeks: 0 };
  }

  const sortedWeeks = Array.from(weekSet).sort((a, b) => a - b);
  let longestStreakWeeks = 1;
  let run = 1;
  for (let i = 1; i < sortedWeeks.length; i++) {
    const prev = sortedWeeks[i - 1];
    const curr = sortedWeeks[i];
    if (prev !== undefined && curr !== undefined && curr === prev + 1) {
      run++;
      if (run > longestStreakWeeks) longestStreakWeeks = run;
    } else {
      run = 1;
    }
  }

  let currentStreakWeeks = 0;
  if (Number.isFinite(nowMs)) {
    const currentWeek = localWeekIndex(nowMs);
    let anchor: number | null = null;
    if (weekSet.has(currentWeek)) {
      anchor = currentWeek;
    } else if (weekSet.has(currentWeek - 1)) {
      anchor = currentWeek - 1;
    }
    while (anchor !== null && weekSet.has(anchor)) {
      currentStreakWeeks++;
      anchor--;
    }
  }

  return { currentStreakWeeks, longestStreakWeeks };
}

function validateCursor(cursor: FriendWorkoutCursor): void {
  if (!Number.isFinite(cursor.startedAtMs)) {
    throw new Error("cursor.startedAtMs must be a finite number");
  }
  if (typeof cursor.id !== "string" || cursor.id.length === 0) {
    throw new Error("cursor.id must be a non-empty string");
  }
}

async function readFriendWorkoutsUnchecked(
  db: SqlDatabase,
  options: ReadFriendWorkoutsOptions,
): Promise<FriendWorkoutsPage> {
  const { friendId, cursor } = options;
  const safeLimit = Math.floor(options.limit ?? DEFAULT_FRIEND_WORKOUTS_LIMIT);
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
          [friendId, cursor.startedAtMs, cursor.id, fetchLimit],
        )
      : await db.all(
          `${selectSql(workoutCodec)} INDEXED BY workouts_owner_finished
           WHERE owner_id = ?
             AND finished_at IS NOT NULL
             AND started_at_ms IS NOT NULL
           ORDER BY started_at_ms DESC, id DESC
           LIMIT ?`,
          [friendId, fetchLimit],
        );

  const hasMore = rows.length > safeLimit;
  const pageRows = hasMore ? rows.slice(0, safeLimit) : rows;
  const pageWorkouts = pageRows.map(workoutCodec.decode);
  const lastRow = pageRows[pageRows.length - 1];
  const nextCursor: FriendWorkoutCursor | null =
    hasMore && lastRow
      ? {
          startedAtMs: Number(lastRow.started_at_ms),
          id: String(lastRow.id),
        }
      : null;

  const { summaries, customExerciseNames } = await summarizeWorkoutsBatch(
    db,
    pageWorkouts,
  );

  return {
    workouts: summaries,
    nextCursor,
    customExerciseNames,
  };
}

/**
 * Cursor-paginated finished workout summaries for one friend (`owners.self = 0`),
 * ordered newest first by `(started_at_ms DESC, id DESC)` via the
 * `workouts_owner_finished` partial index with zero table scans. Returns an
 * empty page when `friendId` is not a friend in `owners`.
 */
export async function readFriendWorkouts(
  db: SqlDatabase,
  options: ReadFriendWorkoutsOptions,
): Promise<FriendWorkoutsPage> {
  if (options.cursor !== undefined && options.cursor !== null) {
    validateCursor(options.cursor);
  }
  const safeLimit = Math.floor(options.limit ?? DEFAULT_FRIEND_WORKOUTS_LIMIT);
  if (!Number.isFinite(safeLimit) || safeLimit <= 0) {
    return { workouts: [], nextCursor: null, customExerciseNames: {} };
  }
  const friendRow = await db.get<{ user_id: string }>(
    "SELECT user_id FROM owners WHERE user_id = ? AND self = 0",
    [options.friendId],
  );
  if (!friendRow) {
    return { workouts: [], nextCursor: null, customExerciseNames: {} };
  }
  return readFriendWorkoutsUnchecked(db, options);
}

interface TopExercisePrRow extends SqlRow {
  exercise_id: string;
  set_id: string;
  workout_id: string;
  completed_at: string;
}

interface TopExerciseTimeRow {
  exercise_id: string;
  set_id: string;
  workout_id: string;
  duration_s: number;
  completed_at: string;
  [column: string]: unknown;
}

/**
 * Seeks the friend's entries of timed exercises only, so a friend who never
 * logs a time costs next to nothing.
 */
async function readTopExerciseTimes(
  db: SqlDatabase,
  friendId: Uuid,
  limit: number,
): Promise<TopExerciseTimeRow[]> {
  if (limit <= 0) return [];
  const custom = await db.all<{ id: string }>(
    "SELECT id FROM custom_exercises INDEXED BY custom_exercises_owner WHERE owner_id = ? AND kind = 'duration'",
    [friendId],
  );
  const timedIds = [
    ...getTimedLibraryExerciseIds(),
    ...custom.map((row) => String(row.id)),
  ];
  // The rank key works like the one for topExercisePrs in readFriendProfile.
  return db.all<TopExerciseTimeRow>(
    `SELECT
       e.exercise_id,
       s.id AS set_id,
       w.id AS workout_id,
       s.duration_s,
       s.completed_at,
       MAX(
         printf(
           '%012d:%d:%013d:%s',
           s.duration_s,
           CASE WHEN s.completed_at_ms IS NULL THEN 0 ELSE 1 END,
           CASE
             WHEN s.completed_at_ms IS NULL THEN 0
             ELSE 9999999999999 - MAX(0, MIN(9999999999999, s.completed_at_ms))
           END,
           s.id
         )
       ) AS rank_key
     FROM exercise_entries e INDEXED BY exercise_entries_owner_exercise
     JOIN workouts w ON w.id = e.workout_id
     JOIN sets s INDEXED BY sets_entry ON s.entry_id = e.id
     WHERE e.owner_id = ?
       AND e.exercise_id IN (${timedIds.map(() => "?").join(", ")})
       AND +w.owner_id = ?
       AND w.finished_at IS NOT NULL
       AND w.private = 0
       AND +s.owner_id = ?
       AND +s.workout_id = w.id
       AND s.completed_at IS NOT NULL
       AND s.type != 'warmup'
       AND s.duration_s > 0
     GROUP BY e.exercise_id
     ORDER BY rank_key DESC, e.exercise_id ASC
     LIMIT ?`,
    [friendId, ...timedIds, friendId, friendId, limit],
  );
}

/**
 * Loads one friend's full profile summary: owner info, live activity & live PR
 * metadata, weekly streaks, viewer-local calendar trained days, aggregate
 * stats, top exercise PRs and times, and a cursor-paginated page of finished workouts.
 * Returns `null` when `friendId` is not a friend in `owners` (`self = 0`).
 */
export async function readFriendProfile(
  db: SqlDatabase,
  options: ReadFriendProfileOptions,
): Promise<FriendProfile | null> {
  const { friendId, nowMs, cursor } = options;
  if (cursor !== undefined && cursor !== null) {
    validateCursor(cursor);
  }
  const windowMs = options.windowMs ?? TRAINING_NOW_WINDOW_MS;
  const rawCalendarDays = Math.floor(
    options.calendarDays ?? DEFAULT_CALENDAR_DAYS,
  );
  const calendarDays = Number.isFinite(rawCalendarDays)
    ? Math.max(0, rawCalendarDays)
    : DEFAULT_CALENDAR_DAYS;
  const rawTopPrLimit = Math.floor(options.topPrLimit ?? DEFAULT_TOP_PR_LIMIT);
  const topPrLimit = Number.isFinite(rawTopPrLimit)
    ? Math.max(0, rawTopPrLimit)
    : DEFAULT_TOP_PR_LIMIT;

  const { ownerNames, friends } = await readAllOwners(db);
  const owner = friends.find((f) => f.userId === friendId) ?? null;
  if (!owner) return null;

  const serverClockOffsetMs = await readServerClockOffsetMs(db);
  const adjustedNowMs = nowMs + serverClockOffsetMs;

  // 1. Live activity (uses workouts_owner_in_progress with updated_at_ms range).
  const liveDetails = await loadLiveWorkoutDetails(
    db,
    friendId,
    nowMs,
    serverClockOffsetMs,
    windowMs,
  );

  // 2. All finished workout start timestamps via covering index workouts_owner_finished.
  const finishedStartRows = await db.all<{ started_at_ms: number | null }>(
    "SELECT started_at_ms FROM workouts INDEXED BY workouts_owner_finished WHERE owner_id = ? AND finished_at IS NOT NULL",
    [friendId],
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

  // Keep calendar consistent with the overview week strip for a friend who is
  // actively training right now, while still excluding abandoned workouts.
  if (liveDetails && calStartMs !== undefined && calEndMs !== undefined) {
    const liveStartMs = Date.parse(liveDetails.workout.startedAt);
    if (
      Number.isFinite(liveStartMs) &&
      liveStartMs >= calStartMs &&
      liveStartMs < calEndMs
    ) {
      trainedDaySet.add(formatLocalDate(liveStartMs));
    }
  }

  const streak = computeWeeklyStreak(startedAtMsList, adjustedNowMs);
  const trainedDays = Array.from(trainedDaySet).sort((a, b) =>
    a < b ? -1 : a > b ? 1 : 0,
  );

  // 3. Aggregate volume & completed set count across finished workouts.
  const totals = await readFinishedSetTotals(db, friendId);
  const stats: FriendProfileStats = {
    totalWorkouts,
    workoutsLast30Days,
    totalVolumeG: totals.volumeG,
    totalCompletedSets: totals.completedSets,
  };

  // 4. Top exercise PRs: best non-warmup weighted set per exercise ranked by
  // Epley e1RM DESC, weightG DESC, earliest completion (SET_DONE_MS_SQL ASC, id DESC).
  // Uses a single GROUP BY + fixed-width zero-padded MAX(printf(...)) key so
  // SQLite streams ~30 exercise buckets without sorting all sets, avoids
  // numeric packing limits, and guarantees bare columns match the winning row.
  const topPrRows =
    topPrLimit > 0
      ? await db.all<TopExercisePrRow>(
          `SELECT
             e.exercise_id,
             s.id AS set_id,
             w.id AS workout_id,
             ${SPLIT_COLUMNS_SQL},
             MAX(
               printf(
                 '%019d:%d:%013d:%s',
                 ${BEST_LIFT_KEY_SQL},
                 CASE WHEN ${SET_DONE_MS_SQL} IS NULL THEN 0 ELSE 1 END,
                 CASE
                   WHEN ${SET_DONE_MS_SQL} IS NULL THEN 0
                   ELSE 9999999999999 - MAX(0, MIN(9999999999999, ${SET_DONE_MS_SQL}))
                 END,
                 s.id
               )
             ) AS rank_key
           FROM workouts w INDEXED BY workouts_owner_finished
           JOIN exercise_entries e INDEXED BY exercise_entries_workout ON e.workout_id = w.id
           JOIN sets s INDEXED BY sets_entry ON s.entry_id = e.id
           WHERE w.owner_id = ?
             AND w.finished_at IS NOT NULL
             AND w.private = 0
             AND +e.owner_id = ?
             AND +s.owner_id = ?
             AND +s.workout_id = w.id
             AND s.completed_at IS NOT NULL
             AND s.type != 'warmup'
             AND ${BEST_LIFT_KEY_SQL} IS NOT NULL
           GROUP BY e.exercise_id
           ORDER BY rank_key DESC, e.exercise_id ASC
           LIMIT ?`,
          [friendId, friendId, friendId, topPrLimit],
        )
      : [];
  const topTimeRows = await readTopExerciseTimes(db, friendId, topPrLimit);

  // 5. Cursor-paginated finished workouts (friend ownership already verified above).
  const workoutsPage = await readFriendWorkoutsUnchecked(db, {
    friendId,
    ...(options.limit !== undefined ? { limit: options.limit } : {}),
    ...(cursor !== undefined ? { cursor } : {}),
  });

  // 6. Resolve activity with exact `selectFriendActivity` parity (matching
  // `readFriendsOverview` even when timestamps tie with differing precision).
  let activity: FriendActivityStatus;
  if (liveDetails) {
    activity = selectFriendActivity(
      [liveDetails],
      nowMs,
      serverClockOffsetMs,
      windowMs,
    );
  } else if (totalWorkouts > 0) {
    const latestFinished = await readLatestFinishedWorkout(
      db,
      friendId,
      nowMs,
      serverClockOffsetMs,
      windowMs,
    );
    activity = latestFinished
      ? { kind: "last_workout", workout: latestFinished }
      : { kind: "none" };
  } else {
    activity = { kind: "none" };
  }

  const livePrSets =
    activity.kind === "training_now" &&
    liveDetails &&
    activity.workout.id === liveDetails.workout.id
      ? await readPrSetsForDetails(db, liveDetails)
      : [];

  // 7. Resolve any remaining custom exercise names from live workout, top PRs & times.
  const customExerciseNames: Record<Uuid, string> = {
    ...workoutsPage.customExerciseNames,
  };
  const extraExerciseIds = new Set<Uuid>();
  if (
    activity.kind === "training_now" &&
    activity.currentExerciseId !== null &&
    !Object.hasOwn(customExerciseNames, activity.currentExerciseId)
  ) {
    extraExerciseIds.add(activity.currentExerciseId);
  }
  for (const prSet of livePrSets) {
    if (
      prSet.exerciseId !== null &&
      !Object.hasOwn(customExerciseNames, prSet.exerciseId)
    ) {
      extraExerciseIds.add(prSet.exerciseId);
    }
  }
  for (const row of [...topPrRows, ...topTimeRows]) {
    const exId = String(row.exercise_id);
    if (!Object.hasOwn(customExerciseNames, exId)) {
      extraExerciseIds.add(exId);
    }
  }
  if (extraExerciseIds.size > 0) {
    const extraCustom = await readCustomExerciseInfo(db, extraExerciseIds);
    Object.assign(customExerciseNames, extraCustom.names);
  }

  const topExercisePrs: FriendExercisePr[] = topPrRows.map((row) => {
    const exerciseId = String(row.exercise_id);
    const set = splitFieldsOf(row);
    const lift = betterLift(set);
    const weightG = Number(lift.weightG);
    const reps = Number(lift.reps);
    return {
      exerciseId,
      exerciseName: resolveExerciseName(exerciseId, customExerciseNames),
      weightG,
      reps,
      estimated1RmG: Math.round(epley1RM(weightG, reps)),
      workoutId: String(row.workout_id),
      setId: String(row.set_id),
      achievedAt: String(lastLoggedAt(set)),
    };
  });
  const topExerciseTimes: FriendExerciseTime[] = topTimeRows.map((row) => {
    const exerciseId = String(row.exercise_id);
    return {
      exerciseId,
      exerciseName: resolveExerciseName(exerciseId, customExerciseNames),
      durationS: Number(row.duration_s),
      workoutId: String(row.workout_id),
      setId: String(row.set_id),
      achievedAt: String(row.completed_at),
    };
  });
  await addAuthorNames(
    db,
    ownerNames,
    shownReactions(workoutsPage.workouts, livePrSets),
  );

  return {
    owner,
    serverClockOffsetMs,
    activity,
    liveWorkoutTitle:
      activity.kind === "training_now" ? activity.workout.title : null,
    livePrSets,
    streak,
    trainedDays,
    calendarDays,
    stats,
    topExercisePrs,
    topExerciseTimes,
    workouts: workoutsPage.workouts,
    nextCursor: workoutsPage.nextCursor,
    customExerciseNames,
    ownerNames,
  };
}

/**
 * Bounded chronological list of recent finished workouts across all friends,
 * ordered newest first by `(started_at_ms DESC, id DESC)`. Every per-friend
 * query seeks `workouts_owner_finished` with a `started_at_ms >= cutoff` bound
 * and `LIMIT`.
 */
export async function readRecentFriendActivity(
  db: SqlDatabase,
  options: ReadRecentFriendActivityOptions,
): Promise<RecentFriendActivity> {
  const { nowMs } = options;
  const safeDays = options.days ?? DEFAULT_RECENT_ACTIVITY_DAYS;
  const safeLimit = Math.floor(options.limit ?? DEFAULT_RECENT_ACTIVITY_LIMIT);

  const serverClockOffsetMs = await readServerClockOffsetMs(db);
  const { ownerNames, friends } = await readAllOwners(db);

  if (
    !Number.isFinite(safeDays) ||
    safeDays <= 0 ||
    !Number.isFinite(safeLimit) ||
    safeLimit <= 0 ||
    friends.length === 0
  ) {
    return {
      serverClockOffsetMs,
      items: [],
      customExerciseNames: {},
      ownerNames,
    };
  }

  const adjustedNowMs = nowMs + serverClockOffsetMs;
  const cutoffMs = adjustedNowMs - safeDays * DAY_MS;
  const candidates: {
    owner: PullOwner;
    workout: StoredWorkout;
    startedAtMs: number;
  }[] = [];

  for (const owner of friends) {
    const rows = await db.all(
      `${selectSql(workoutCodec)} INDEXED BY workouts_owner_finished
       WHERE owner_id = ?
         AND finished_at IS NOT NULL
         AND started_at_ms >= ?
         AND started_at_ms <= ?
       ORDER BY started_at_ms DESC, id DESC
       LIMIT ?`,
      [owner.userId, cutoffMs, adjustedNowMs, safeLimit],
    );
    for (const row of rows) {
      candidates.push({
        owner,
        workout: workoutCodec.decode(row),
        startedAtMs: Number(row.started_at_ms),
      });
    }
  }

  candidates.sort(
    (a, b) =>
      b.startedAtMs - a.startedAtMs ||
      compareBinaryDesc(a.workout.id, b.workout.id),
  );
  const selected = candidates.slice(0, safeLimit);

  const { summaries, customExerciseNames } = await summarizeWorkoutsBatch(
    db,
    selected.map((c) => c.workout),
  );

  const items: RecentFriendActivityItem[] = [];
  for (let i = 0; i < selected.length; i++) {
    const candidate = selected[i];
    const summary = summaries[i];
    if (candidate && summary) {
      items.push({ owner: candidate.owner, summary });
    }
  }
  await addAuthorNames(db, ownerNames, shownReactions(summaries));

  return {
    serverClockOffsetMs,
    items,
    customExerciseNames,
    ownerNames,
  };
}

interface IncomingReactionRow extends SqlRow {
  reaction_id: string;
  reactor_id: string;
  reaction_updated_at: string | null;
  reactor_display_name: string | null;
  workout_id: string;
  workout_title: string;
  workout_started_at: string;
  set_id: string;
  exercise_id: string;
  custom_exercise_name: string | null;
  duration_s: number | null;
  distance_m: number | null;
  pr_kinds_json: string;
}

function parsePrKinds(raw: unknown): OpenString<PrKind>[] {
  if (typeof raw !== "string") return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is string => typeof item === "string");
  } catch {
    return [];
  }
}

/**
 * Reads active (`removed = 0`) incoming reactions from friends on `ownerId`'s
 * own completed sets, ordered newest first (`updated_at_ms DESC, id DESC`) via
 * `reactions_target_active`. Filters out self-reactions and reactions whose
 * set is missing/uncompleted (per docs/sync/data-model.md) or whose parent
 * exercise entry / workout is missing locally.
 */
export async function readIncomingReactions(
  db: SqlDatabase,
  options: ReadIncomingReactionsOptions,
): Promise<IncomingReaction[]> {
  const { ownerId } = options;
  const safeLimit = Math.floor(
    options.limit ?? DEFAULT_INCOMING_REACTIONS_LIMIT,
  );
  if (!Number.isFinite(safeLimit) || safeLimit <= 0) {
    return [];
  }

  const rows = await db.all<IncomingReactionRow>(
    `SELECT
       r.id AS reaction_id,
       r.owner_id AS reactor_id,
       r.updated_at AS reaction_updated_at,
       o.display_name AS reactor_display_name,
       w.id AS workout_id,
       w.title AS workout_title,
       w.started_at AS workout_started_at,
       s.id AS set_id,
       e.exercise_id AS exercise_id,
       ce.name AS custom_exercise_name,
       ${SPLIT_COLUMNS_SQL},
       s.duration_s AS duration_s,
       s.distance_m AS distance_m,
       s.pr_kinds_json AS pr_kinds_json
     FROM reactions r INDEXED BY reactions_target_active
     JOIN sets s ON s.id = r.set_id
     JOIN exercise_entries e ON e.id = s.entry_id
     JOIN workouts w ON w.id = r.workout_id
     LEFT JOIN owners o ON o.user_id = r.owner_id
     LEFT JOIN custom_exercises ce ON ce.id = e.exercise_id
     WHERE r.target_owner_id = ?
       AND r.removed = 0
       AND LOWER(r.owner_id) != LOWER(?)
       AND +w.owner_id = ?
       AND +s.workout_id = r.workout_id
       AND +e.workout_id = r.workout_id
       AND s.completed_at IS NOT NULL
     ORDER BY r.updated_at_ms DESC, r.id DESC
     LIMIT ?`,
    [ownerId, ownerId, ownerId, safeLimit],
  );

  return rows.map((row) => {
    const exerciseId = String(row.exercise_id);
    const customName =
      row.custom_exercise_name === null ||
      row.custom_exercise_name === undefined
        ? null
        : String(row.custom_exercise_name);
    return {
      id: String(row.reaction_id),
      reactorId: String(row.reactor_id),
      displayName:
        row.reactor_display_name === null ||
        row.reactor_display_name === undefined
          ? null
          : String(row.reactor_display_name),
      workoutId: String(row.workout_id),
      workoutTitle: String(row.workout_title),
      workoutStartedAt: String(row.workout_started_at),
      setId: String(row.set_id),
      exerciseId,
      exerciseName: getLibraryExerciseName(exerciseId) ?? customName,
      ...betterLift(splitFieldsOf(row)),
      durationS:
        row.duration_s === null || row.duration_s === undefined
          ? null
          : Number(row.duration_s),
      distanceM:
        row.distance_m === null || row.distance_m === undefined
          ? null
          : Number(row.distance_m),
      prKinds: parsePrKinds(row.pr_kinds_json),
      updatedAt:
        row.reaction_updated_at === null ||
        row.reaction_updated_at === undefined
          ? null
          : String(row.reaction_updated_at),
    };
  });
}
