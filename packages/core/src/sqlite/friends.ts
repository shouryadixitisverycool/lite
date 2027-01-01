import { TRAINING_NOW_WINDOW_MS } from "../protocol/constants.ts";
import type { PullOwner, Uuid } from "../protocol/types.ts";
import {
  type FriendActivityStatus,
  type FriendWorkoutWithDetails,
  isTrainingNow,
  selectFriendActivity,
} from "../sync/activity.ts";
import type {
  StoredExerciseEntry,
  StoredReaction,
  StoredWorkout,
  StoredWorkoutSet,
} from "../sync/store.ts";
import { countLoggedSets } from "../workout/drops.ts";
import type { SqlDatabase } from "./driver.ts";
import {
  addAuthorNames,
  buildSummaryFromParts,
  computePrimaryMuscles,
  computeTotalVolumeG,
  decodeOwnerRow,
  type EntrySides,
  emptyWorkoutSocial,
  entrySides,
  loadLiveWorkoutDetails,
  loadWorkoutDetails,
  type OwnerRow,
  readActiveReactionsBySet,
  readAllOwners,
  readCustomExerciseInfo,
  readLatestFinishedWorkout,
  readPrSetsForDetails,
  readServerClockOffsetMs,
  readSocialByWorkout,
  shownReactions,
  type WorkoutSocial,
} from "./friends-internal.ts";
import { entryCodec, selectSql, setCodec, workoutCodec } from "./rows.ts";

/** Friends' display names by user ID. */
export async function readFriendNames(
  db: SqlDatabase,
): Promise<Record<Uuid, string>> {
  const { friends } = await readAllOwners(db);
  return Object.fromEntries(friends.map((f) => [f.userId, f.displayName]));
}

/** Friends' names, and those of anyone else who commented where you can see it. */
export async function readPeopleNames(
  db: SqlDatabase,
): Promise<Record<Uuid, string>> {
  const people = await db.all<{ user_id: string; display_name: string }>(
    "SELECT user_id, display_name FROM people",
  );
  return {
    ...Object.fromEntries(people.map((p) => [p.user_id, p.display_name])),
    ...(await readFriendNames(db)),
  };
}

export interface FriendsOverviewOptions {
  /** Device clock. The store adds `serverClockOffsetMs` for the live check. */
  nowMs: number;
  /**
   * Ascending boundaries for the week strip: n + 1 values give n days, and
   * day i covers `[b[i], b[i + 1])`. Defaults to
   * `localDayBoundaries(nowMs + serverClockOffsetMs)`, so the days line up
   * with friends' server-time timestamps.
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

export interface FriendBestSet {
  set: StoredWorkoutSet;
  exerciseId: Uuid;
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
  exercises: (EntrySides & {
    entryId: Uuid;
    exerciseId: Uuid;
    completedSetCount: number;
  })[];
  completedSetCount: number;
  /**
   * Sum of `weightG * reps * sides` across completed sets where `weightG > 0` and
   * `reps > 0` (integer gram-reps).
   */
  totalVolumeG: number;
  /**
   * Deduplicated canonical primary muscles worked by completed entries,
   * ordered by entry frequency descending and tie-broken by first appearance.
   */
  primaryMuscles: string[];
  prSets: FriendPrSet[];
  /** The set the workout is remembered by: its best record, or else its best set. Null when nothing but warm-ups was logged. */
  bestSet: FriendBestSet | null;
  /** Active reactions on the workout and its completed sets, yours included. */
  reactionCount: number;
  /**
   * Reactions to the whole workout, oldest first, yours included. Names are in
   * `ownerNames`, also for people who aren't your friends.
   */
  workoutReactions: StoredReaction[];
  commentCount: number;
}

export interface FriendOverview {
  owner: PullOwner;
  /** Same result as `selectFriendActivity` over this friend's workouts. */
  activity: FriendActivityStatus;
  /** Title of the active live workout when `activity.kind === "training_now"`, else null. */
  liveWorkoutTitle: string | null;
  /** Completed PR sets (with active reactions) from the live workout, or `[]` when not training now. */
  livePrSets: FriendPrSet[];
  /** Reactions to the whole live workout, oldest first, or `[]` when not training now. */
  liveReactions: StoredReaction[];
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
  /** Custom exercise names keyed by exercise id for all referenced exercises. */
  customExerciseNames: Record<Uuid, string>;
  /**
   * Display names keyed by user id: everyone in `owners` (including self), and
   * anyone else whose reactions are in this result.
   */
  ownerNames: Record<Uuid, string>;
}

export interface FriendWorkoutDetailOptions {
  workoutId: Uuid;
  /** Device clock. The store adds `serverClockOffsetMs` for the live check. */
  nowMs: number;
  /** Training-now window. Defaults to 3 hours. */
  windowMs?: number;
}

export interface FriendWorkoutDetailSet {
  set: StoredWorkoutSet;
  /**
   * Active reactions on this set, oldest first. Reactions not yet confirmed
   * by the server (no `updatedAt`) come last.
   */
  reactions: StoredReaction[];
}

export interface FriendWorkoutDetailEntry extends EntrySides {
  entry: StoredExerciseEntry;
  customExerciseName: string | null;
  sets: FriendWorkoutDetailSet[];
}

export interface FriendWorkoutDetail {
  workout: StoredWorkout;
  owner: PullOwner;
  isTrainingNow: boolean;
  serverClockOffsetMs: number;
  /** finishedAt - startedAt, or null when in progress or either doesn't parse. */
  durationMs: number | null;
  completedSetCount: number;
  /**
   * Sum of `weightG * reps * sides` across visible completed sets where
   * `weightG > 0` and `reps > 0` (integer gram-reps).
   */
  totalVolumeG: number;
  /**
   * Deduplicated canonical primary muscles worked by visible completed entries,
   * ordered by entry frequency descending and tie-broken by first appearance.
   */
  primaryMuscles: string[];
  entries: FriendWorkoutDetailEntry[];
  customExerciseNames: Record<Uuid, string>;
  /**
   * Display names keyed by user id: everyone in `owners` (including self), and
   * anyone else whose reactions are in this result.
   */
  ownerNames: Record<Uuid, string>;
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

interface FriendReadDraft {
  owner: PullOwner;
  activity: FriendActivityStatus;
  liveWorkoutTitle: string | null;
  livePrSets: FriendPrSet[];
  liveReactions: StoredReaction[];
  lastDetails: FriendWorkoutWithDetails | null;
  lastSocial: WorkoutSocial;
  trainedDays: boolean[];
}

async function readFriendDraft(
  db: SqlDatabase,
  owner: PullOwner,
  nowMs: number,
  serverClockOffsetMs: number,
  windowMs: number,
  boundaries: readonly number[],
): Promise<FriendReadDraft> {
  const liveDetails = await loadLiveWorkoutDetails(
    db,
    owner.userId,
    nowMs,
    serverClockOffsetMs,
    windowMs,
  );

  const lastFinished = await readLatestFinishedWorkout(
    db,
    owner.userId,
    nowMs,
    serverClockOffsetMs,
    windowMs,
  );
  const lastDetails = lastFinished
    ? await loadWorkoutDetails(db, lastFinished)
    : null;

  const candidates: FriendWorkoutWithDetails[] = [];
  if (liveDetails) candidates.push(liveDetails);
  if (lastDetails) candidates.push(lastDetails);

  const trainedDays = new Array<boolean>(
    Math.max(0, boundaries.length - 1),
  ).fill(false);
  const first = boundaries[0];
  const last = boundaries[boundaries.length - 1];
  if (first !== undefined && last !== undefined && boundaries.length > 1) {
    const starts = await db.all<{ started_at_ms: number }>(
      "SELECT started_at_ms FROM workouts WHERE owner_id = ? AND private = 0 AND started_at_ms >= ? AND started_at_ms < ?",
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

  const activity = selectFriendActivity(
    candidates,
    nowMs,
    serverClockOffsetMs,
    windowMs,
  );
  const shownLive =
    activity.kind === "training_now" &&
    activity.workout.id === liveDetails?.workout.id
      ? liveDetails
      : null;
  const livePrSets = shownLive ? await readPrSetsForDetails(db, shownLive) : [];
  const social = await readSocialByWorkout(
    db,
    [shownLive, lastDetails].flatMap((d) => (d ? [d.workout.id] : [])),
  );
  const socialOf = (d: FriendWorkoutWithDetails | null) =>
    (d && social.get(d.workout.id)) || emptyWorkoutSocial();

  return {
    owner,
    activity,
    liveWorkoutTitle:
      activity.kind === "training_now" ? activity.workout.title : null,
    livePrSets,
    liveReactions: socialOf(shownLive).workoutReactions,
    lastDetails,
    lastSocial: socialOf(lastDetails),
    trainedDays,
  };
}

function assertAscending(boundaries: readonly number[]): void {
  for (let i = 1; i < boundaries.length; i++) {
    if ((boundaries[i] ?? 0) <= (boundaries[i - 1] ?? 0)) {
      throw new Error("dayBoundariesMs must be strictly ascending");
    }
  }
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
  if (options.dayBoundariesMs) assertAscending(options.dayBoundariesMs);

  const serverClockOffsetMs = await readServerClockOffsetMs(db);
  const dayBoundariesMs = [
    ...(options.dayBoundariesMs ??
      localDayBoundaries(nowMs + serverClockOffsetMs)),
  ];
  const { ownerNames, friends: friendOwners } = await readAllOwners(db);

  const drafts: FriendReadDraft[] = [];
  const referencedExerciseIds = new Set<Uuid>();
  for (const owner of friendOwners) {
    const draft = await readFriendDraft(
      db,
      owner,
      nowMs,
      serverClockOffsetMs,
      windowMs,
      dayBoundariesMs,
    );
    if (
      draft.activity.kind === "training_now" &&
      draft.activity.currentExerciseId !== null
    ) {
      referencedExerciseIds.add(draft.activity.currentExerciseId);
    }
    for (const prSet of draft.livePrSets) {
      if (prSet.exerciseId !== null) {
        referencedExerciseIds.add(prSet.exerciseId);
      }
    }
    if (draft.lastDetails) {
      const exerciseByEntry = new Map(
        draft.lastDetails.entries.map((e) => [e.id, e.exerciseId]),
      );
      for (const set of draft.lastDetails.sets) {
        if (set.completedAt === null) continue;
        const exId = exerciseByEntry.get(set.entryId);
        if (exId !== undefined) referencedExerciseIds.add(exId);
      }
    }
    drafts.push(draft);
  }

  const customInfo = await readCustomExerciseInfo(db, referencedExerciseIds);
  const friends: FriendOverview[] = drafts.map((draft) => ({
    owner: draft.owner,
    activity: draft.activity,
    liveWorkoutTitle: draft.liveWorkoutTitle,
    livePrSets: draft.livePrSets,
    liveReactions: draft.liveReactions,
    lastWorkout: draft.lastDetails
      ? buildSummaryFromParts(draft.lastDetails, draft.lastSocial, customInfo)
      : null,
    trainedDays: draft.trainedDays,
  }));
  await addAuthorNames(
    db,
    ownerNames,
    shownReactions(
      friends.map((f) => f.lastWorkout),
      friends.flatMap((f) => [...f.livePrSets, { reactions: f.liveReactions }]),
    ),
  );

  return {
    serverClockOffsetMs,
    dayBoundariesMs,
    friends,
    customExerciseNames: customInfo.names,
    ownerNames,
  };
}

/**
 * Loads one friend's workout (live or finished) with its visible completed
 * sets, active reactions, custom exercise names and owner display names.
 * Returns `null` when the workout does not exist or does not belong to a
 * friend (`owners.self = 0`).
 */
export async function readFriendWorkoutDetail(
  db: SqlDatabase,
  options: FriendWorkoutDetailOptions,
): Promise<FriendWorkoutDetail | null> {
  const { workoutId, nowMs } = options;
  const windowMs = options.windowMs ?? TRAINING_NOW_WINDOW_MS;

  const workoutRow = await db.get(`${selectSql(workoutCodec)} WHERE id = ?`, [
    workoutId,
  ]);
  if (!workoutRow) return null;
  const workout = workoutCodec.decode(workoutRow);

  const ownerRow = await db.get<OwnerRow>(
    "SELECT user_id, self, display_name, friends_since FROM owners WHERE user_id = ? AND self = 0",
    [workout.ownerId],
  );
  if (!ownerRow) return null;
  const owner = decodeOwnerRow(ownerRow);

  const serverClockOffsetMs = await readServerClockOffsetMs(db);
  const { ownerNames } = await readAllOwners(db);

  const entryRows = await db.all(
    `${selectSql(entryCodec)} WHERE workout_id = ? ORDER BY position, id`,
    [workout.id],
  );
  const setRows = await db.all(
    `${selectSql(setCodec)} WHERE workout_id = ? ORDER BY position, id`,
    [workout.id],
  );

  const allEntries = entryRows.map(entryCodec.decode);
  const setsByEntry = new Map<Uuid, StoredWorkoutSet[]>();
  for (const row of setRows) {
    const set = setCodec.decode(row);
    if (set.completedAt === null) continue;
    const list = setsByEntry.get(set.entryId) ?? [];
    list.push(set);
    setsByEntry.set(set.entryId, list);
  }

  const visibleEntries = allEntries.filter(
    (entry) => (setsByEntry.get(entry.id)?.length ?? 0) > 0,
  );

  const reactionsBySet =
    visibleEntries.length > 0
      ? await readActiveReactionsBySet(db, workout.id)
      : new Map<Uuid, StoredReaction[]>();

  const customInfo = await readCustomExerciseInfo(
    db,
    visibleEntries.map((entry) => entry.exerciseId),
  );
  const customExerciseNames = customInfo.names;

  const entries: FriendWorkoutDetailEntry[] = visibleEntries.map((entry) => {
    const entrySets = setsByEntry.get(entry.id) ?? [];
    return {
      entry,
      ...entrySides(entry, customInfo),
      customExerciseName: customExerciseNames[entry.exerciseId] ?? null,
      sets: entrySets.map((set) => ({
        set,
        reactions: reactionsBySet.get(set.id) ?? [],
      })),
    };
  });
  await addAuthorNames(
    db,
    ownerNames,
    Array.from(reactionsBySet.values()).flat(),
  );

  const totalVolumeG = computeTotalVolumeG(
    visibleEntries,
    visibleEntries.flatMap((entry) => setsByEntry.get(entry.id) ?? []),
    customInfo,
  );
  const primaryMuscles = computePrimaryMuscles(
    visibleEntries.map((entry) => entry.exerciseId),
    customInfo.primaryMuscles,
  );

  const startedMs = Date.parse(workout.startedAt);
  const finishedMs =
    workout.finishedAt === null ? Number.NaN : Date.parse(workout.finishedAt);
  const rawDurationMs = finishedMs - startedMs;

  return {
    workout,
    owner,
    isTrainingNow: isTrainingNow(workout, nowMs, serverClockOffsetMs, windowMs),
    serverClockOffsetMs,
    durationMs: Number.isNaN(rawDurationMs) ? null : rawDurationMs,
    completedSetCount: countLoggedSets(
      visibleEntries.flatMap((entry) => setsByEntry.get(entry.id) ?? []),
    ),
    totalVolumeG,
    primaryMuscles,
    entries,
    customExerciseNames,
    ownerNames,
  };
}
