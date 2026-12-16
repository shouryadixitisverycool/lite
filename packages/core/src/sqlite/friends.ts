import { TRAINING_NOW_WINDOW_MS } from "../protocol/constants.ts";
import type { PullOwner, Uuid } from "../protocol/types.ts";
import {
  type FriendActivityStatus,
  type FriendWorkoutWithDetails,
  isTrainingNow,
  selectFriendActivity,
} from "../sync/activity.ts";
import type {
  StoredReaction,
  StoredWorkout,
  StoredWorkoutSet,
} from "../sync/store.ts";
import type { SqlDatabase } from "./driver.ts";
import {
  entryCodec,
  reactionCodec,
  selectSql,
  setCodec,
  workoutCodec,
} from "./rows.ts";

export interface FriendsOverviewOptions {
  /** Device clock. The store adds `serverClockOffsetMs` for the live check. */
  nowMs: number;
  /**
   * Ascending boundaries for the week strip: n + 1 values give n days, and
   * day i covers `[b[i], b[i + 1])`. Defaults to `localDayBoundaries(nowMs)`.
   */
  dayBoundariesMs?: readonly number[];
  /** Training-now window. Defaults to 3 hours. */
  windowMs?: number;
}

export interface FriendPrSet {
  set: StoredWorkoutSet;
  exerciseId: Uuid | null;
  /**
   * Reactions on this set that aren't removed, oldest first. Reactions not
   * yet confirmed by the server (no `updatedAt`) come last.
   */
  reactions: StoredReaction[];
}

export interface FriendWorkoutSummary {
  workout: StoredWorkout;
  /** finishedAt - startedAt, or null when either doesn't parse. */
  durationMs: number | null;
  /** Exercise ids in entry order. Map to muscles with the exercise library. */
  exerciseIds: Uuid[];
  /**
   * Completed sets per entry, in entry order, skipping entries with none. For
   * "3 sets Bench Press". An exercise can appear twice, so key rows by `entryId`.
   */
  exercises: { entryId: Uuid; exerciseId: Uuid; completedSetCount: number }[];
  completedSetCount: number;
  prSets: FriendPrSet[];
}

export interface FriendOverview {
  owner: PullOwner;
  /** Same result as `selectFriendActivity` over this friend's workouts. */
  activity: FriendActivityStatus;
  /** Latest finished workout, whether or not the friend is training now. */
  lastWorkout: FriendWorkoutSummary | null;
  /** One flag per week-strip day: did a workout start that day. */
  trainedDays: boolean[];
}

export interface FriendsOverview {
  serverClockOffsetMs: number;
  dayBoundariesMs: number[];
  /** Friends in the order of the last pull's `owners` list. */
  friends: FriendOverview[];
}

/**
 * Local-midnight boundaries for the `days` calendar days ending today, in
 * the device time zone. Built with `Date` field math, so days that cross a
 * DST change come out 23 or 25 hours long.
 */
export function localDayBoundaries(nowMs: number, days = 7): number[] {
  const today = new Date(nowMs);
  const boundaries: number[] = [];
  for (let i = days - 1; i >= -1; i--) {
    boundaries.push(
      new Date(
        today.getFullYear(),
        today.getMonth(),
        today.getDate() - i,
      ).getTime(),
    );
  }
  return boundaries;
}

interface OwnerRow {
  user_id: string;
  self: number;
  display_name: string;
  friends_since: string | null;
  [column: string]: unknown;
}

async function loadDetails(
  db: SqlDatabase,
  workout: StoredWorkout,
): Promise<FriendWorkoutWithDetails> {
  const entries = await db.all(
    `${selectSql(entryCodec)} WHERE workout_id = ? ORDER BY position, id`,
    [workout.id],
  );
  const sets = await db.all(
    `${selectSql(setCodec)} WHERE workout_id = ? ORDER BY position, id`,
    [workout.id],
  );
  return {
    workout,
    entries: entries.map(entryCodec.decode),
    sets: sets.map(setCodec.decode),
  };
}

async function summarize(
  db: SqlDatabase,
  details: FriendWorkoutWithDetails,
): Promise<FriendWorkoutSummary> {
  const { workout, entries, sets } = details;
  const exerciseByEntry = new Map(entries.map((e) => [e.id, e.exerciseId]));
  const completed = sets.filter((s) => s.completedAt !== null);
  // Set positions restart in every entry, so order by entry first.
  const entryIndex = new Map(entries.map((e, i) => [e.id, i]));
  const prSets = completed
    .filter((s) => s.prKinds.length > 0)
    .sort(
      (a, b) =>
        (entryIndex.get(a.entryId) ?? entries.length) -
          (entryIndex.get(b.entryId) ?? entries.length) ||
        a.position - b.position ||
        a.id.localeCompare(b.id),
    );

  const reactionsBySet = new Map<Uuid, StoredReaction[]>();
  if (prSets.length > 0) {
    const rows = await db.all(
      `${selectSql(reactionCodec)} WHERE workout_id = ? AND removed = 0 ORDER BY updated_at_ms IS NULL, updated_at_ms, id`,
      [workout.id],
    );
    for (const row of rows) {
      const reaction = reactionCodec.decode(row);
      const list = reactionsBySet.get(reaction.setId) ?? [];
      list.push(reaction);
      reactionsBySet.set(reaction.setId, list);
    }
  }

  const startedMs = Date.parse(workout.startedAt);
  const finishedMs =
    workout.finishedAt === null ? Number.NaN : Date.parse(workout.finishedAt);
  const durationMs = finishedMs - startedMs;

  return {
    workout,
    durationMs: Number.isNaN(durationMs) ? null : durationMs,
    exerciseIds: entries.map((e) => e.exerciseId),
    exercises: entries
      .map((e) => ({
        entryId: e.id,
        exerciseId: e.exerciseId,
        completedSetCount: completed.filter((s) => s.entryId === e.id).length,
      }))
      .filter((e) => e.completedSetCount > 0),
    completedSetCount: completed.length,
    prSets: prSets.map((set) => ({
      set,
      exerciseId: exerciseByEntry.get(set.entryId) ?? null,
      reactions: reactionsBySet.get(set.id) ?? [],
    })),
  };
}

async function readFriend(
  db: SqlDatabase,
  owner: PullOwner,
  nowMs: number,
  serverClockOffsetMs: number,
  windowMs: number,
  boundaries: readonly number[],
): Promise<FriendOverview> {
  // SQL narrows each choice to a few rows; selectFriendActivity makes the
  // final pick so ties and odd timestamps resolve exactly as it does.
  const pick = (workouts: StoredWorkout[]): StoredWorkout | null => {
    const result = selectFriendActivity(
      workouts.map((workout) => ({ workout, entries: [], sets: [] })),
      nowMs,
      serverClockOffsetMs,
      windowMs,
    );
    return result.kind === "none" ? null : result.workout;
  };

  // INDEXED BY pins the partial indexes. Left alone, the planner can pick
  // workouts_owner_started and walk the friend's whole history.
  // The updated_at_ms range is the SQL side of isTrainingNow, so abandoned
  // unfinished workouts are never read. isTrainingNow still has the last word.
  const inProgress = (
    await db.all(
      `${selectSql(workoutCodec)} INDEXED BY workouts_owner_in_progress WHERE owner_id = ? AND finished_at IS NULL AND updated_at_ms > ?`,
      [owner.userId, nowMs + serverClockOffsetMs - windowMs],
    )
  ).map(workoutCodec.decode);
  const live = pick(
    inProgress.filter((w) =>
      isTrainingNow(w, nowMs, serverClockOffsetMs, windowMs),
    ),
  );

  // Finished candidates: every workout tied at the newest start time, plus
  // any whose start time didn't parse. Two lookups rather than one OR, so
  // each one seeks (owner_id, started_at_ms) instead of reading every row.
  const finishedSql = `${selectSql(workoutCodec)} INDEXED BY workouts_owner_finished WHERE owner_id = ? AND finished_at IS NOT NULL`;
  const newest = await db.get<{ started_at_ms: number }>(
    "SELECT started_at_ms FROM workouts INDEXED BY workouts_owner_finished WHERE owner_id = ? AND finished_at IS NOT NULL AND started_at_ms IS NOT NULL ORDER BY started_at_ms DESC LIMIT 1",
    [owner.userId],
  );
  const finishedRows = [
    ...(newest
      ? await db.all(`${finishedSql} AND started_at_ms = ?`, [
          owner.userId,
          Number(newest.started_at_ms),
        ])
      : []),
    ...(await db.all(`${finishedSql} AND started_at_ms IS NULL`, [
      owner.userId,
    ])),
  ];
  const finishedCandidates = finishedRows.map(workoutCodec.decode);
  const lastFinished = pick(finishedCandidates);
  const lastDetails = lastFinished ? await loadDetails(db, lastFinished) : null;

  const candidates: FriendWorkoutWithDetails[] = [];
  if (live) candidates.push(await loadDetails(db, live));
  if (lastDetails) candidates.push(lastDetails);

  const trainedDays = new Array<boolean>(
    Math.max(0, boundaries.length - 1),
  ).fill(false);
  const first = boundaries[0];
  const last = boundaries[boundaries.length - 1];
  if (first !== undefined && last !== undefined && boundaries.length > 1) {
    const starts = await db.all<{ started_at_ms: number }>(
      "SELECT started_at_ms FROM workouts WHERE owner_id = ? AND started_at_ms >= ? AND started_at_ms < ?",
      [owner.userId, first, last],
    );
    for (const { started_at_ms } of starts) {
      const ms = Number(started_at_ms);
      for (let day = 0; day < trainedDays.length; day++) {
        const end = boundaries[day + 1];
        if (end !== undefined && ms < end) {
          trainedDays[day] = true;
          break;
        }
      }
    }
  }

  return {
    owner,
    activity: selectFriendActivity(
      candidates,
      nowMs,
      serverClockOffsetMs,
      windowMs,
    ),
    lastWorkout: lastDetails ? await summarize(db, lastDetails) : null,
    trainedDays,
  };
}

/**
 * Builds the friends screen from local rows. Every query is an index lookup
 * by owner or workout, so the cost grows with the number of friends, not with
 * how much history they have.
 */
export async function readFriendsOverview(
  db: SqlDatabase,
  options: FriendsOverviewOptions,
): Promise<FriendsOverview> {
  const { nowMs } = options;
  const windowMs = options.windowMs ?? TRAINING_NOW_WINDOW_MS;
  const dayBoundariesMs = [
    ...(options.dayBoundariesMs ?? localDayBoundaries(nowMs)),
  ];
  for (let i = 1; i < dayBoundariesMs.length; i++) {
    if ((dayBoundariesMs[i] ?? 0) <= (dayBoundariesMs[i - 1] ?? 0)) {
      throw new Error("dayBoundariesMs must be strictly ascending");
    }
  }

  const meta = await db.get<{ server_clock_offset_ms: number }>(
    "SELECT server_clock_offset_ms FROM sync_meta WHERE id = 1",
  );
  const serverClockOffsetMs = Number(meta?.server_clock_offset_ms ?? 0);
  const ownerRows = await db.all<OwnerRow>(
    "SELECT user_id, self, display_name, friends_since FROM owners WHERE self = 0 ORDER BY position",
  );

  const friends: FriendOverview[] = [];
  for (const row of ownerRows) {
    const owner: PullOwner = {
      userId: String(row.user_id),
      self: false,
      displayName: String(row.display_name),
      friendsSince:
        row.friends_since === null ? null : String(row.friends_since),
    };
    friends.push(
      await readFriend(
        db,
        owner,
        nowMs,
        serverClockOffsetMs,
        windowMs,
        dayBoundariesMs,
      ),
    );
  }
  return { serverClockOffsetMs, dayBoundariesMs, friends };
}
