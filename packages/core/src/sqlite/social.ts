import { getLibraryExerciseName } from "../library/catalog.ts";
import { INBOX_ALL } from "../protocol/ids.ts";
import { displayReactionEmoji } from "../protocol/reactions.ts";
import type { Timestamp, Uuid } from "../protocol/types.ts";
import { betterLift } from "../workout/split-sets.ts";
import type { SqlDatabase, SqlRow, SqlValue } from "./driver.ts";
import {
  addAuthorNames,
  compareReactionsOldestFirst,
  readAllOwners,
  readSocialByWorkout,
} from "./friends-internal.ts";
import {
  commentCodec,
  SPLIT_COLUMNS_SQL,
  selectSql,
  splitFieldsOf,
  workoutCodec,
} from "./rows.ts";

const DEFAULT_ACTIVITY_LIMIT = 30;

export interface ReadWorkoutSocialOptions {
  workoutId: Uuid;
  /** The signed-in user. */
  viewerId: Uuid;
}

export interface WorkoutReactionView {
  id: Uuid;
  authorId: Uuid;
  /** Null only if the name hasn't arrived. The author may not be your friend. */
  displayName: string | null;
  isSelf: boolean;
  /** Null for a reaction to the whole workout. */
  setId: Uuid | null;
  /** Safe to draw as it is. */
  emoji: string;
  /** Null until the server has it. */
  updatedAt: Timestamp | null;
}

export interface WorkoutCommentView {
  id: Uuid;
  authorId: Uuid;
  /** Null only if the name hasn't arrived. The author may not be your friend. */
  displayName: string | null;
  isSelf: boolean;
  text: string;
  /** Null until the server has it. */
  createdAt: Timestamp | null;
  /** You wrote it, or it's on your workout. */
  canDelete: boolean;
}

export interface WorkoutSocialView {
  workoutId: Uuid;
  isOwnWorkout: boolean;
  /** You can't comment on a private workout, and nobody can react to it. */
  isPrivate: boolean;
  /** Oldest first, on the workout and its completed sets. Unsent ones last. */
  reactions: WorkoutReactionView[];
  /** Your emoji on the whole workout, or null. */
  myReaction: string | null;
  /** Oldest first. Unsent ones last. */
  comments: WorkoutCommentView[];
}

/**
 * Everyone's reactions and comments on one workout, with names. Null if the
 * workout isn't on this phone, which is also what happens when its owner makes
 * it private.
 */
export async function readWorkoutSocial(
  db: SqlDatabase,
  options: ReadWorkoutSocialOptions,
): Promise<WorkoutSocialView | null> {
  const { workoutId, viewerId } = options;
  const row = await db.get(`${selectSql(workoutCodec)} WHERE id = ?`, [
    workoutId,
  ]);
  if (!row) return null;
  const workout = workoutCodec.decode(row);
  const isOwnWorkout = workout.ownerId === viewerId;

  const { ownerNames } = await readAllOwners(db);
  const social = (await readSocialByWorkout(db, [workoutId])).get(workoutId);
  const doneSets = new Set(
    (
      await db.all<{ id: string }>(
        "SELECT id FROM sets WHERE workout_id = ? AND completed_at IS NOT NULL",
        [workoutId],
      )
    ).map((s) => String(s.id)),
  );
  const onSets = Array.from(social?.reactionsBySet ?? [])
    .filter(([setId]) => doneSets.has(setId))
    .flatMap(([, list]) => list);
  const storedReactions = [...(social?.workoutReactions ?? []), ...onSets].sort(
    compareReactionsOldestFirst,
  );
  const storedComments = (
    await db.all(
      `${selectSql(commentCodec)} WHERE workout_id = ? ORDER BY created_at_ms IS NULL, created_at_ms, id`,
      [workoutId],
    )
  ).map(commentCodec.decode);
  await addAuthorNames(db, ownerNames, [...storedReactions, ...storedComments]);

  const reactions = storedReactions.map(
    (r): WorkoutReactionView => ({
      id: r.id,
      authorId: r.ownerId,
      displayName: ownerNames[r.ownerId] ?? null,
      isSelf: r.ownerId === viewerId,
      setId: r.setId,
      emoji: displayReactionEmoji(r.emoji),
      updatedAt: r.updatedAt,
    }),
  );

  const comments = storedComments.map(
    (c): WorkoutCommentView => ({
      id: c.id,
      authorId: c.ownerId,
      displayName: ownerNames[c.ownerId] ?? null,
      isSelf: c.ownerId === viewerId,
      text: c.text,
      createdAt: c.createdAt,
      canDelete: isOwnWorkout || c.ownerId === viewerId,
    }),
  );

  return {
    workoutId,
    isOwnWorkout,
    isPrivate: workout.private,
    reactions,
    myReaction:
      reactions.find((r) => r.isSelf && r.setId === null)?.emoji ?? null,
    comments,
  };
}

export interface ReadIncomingActivityOptions {
  /** The signed-in user, whose workouts the reactions and comments are on. */
  ownerId: Uuid;
  /** Defaults to 30. */
  limit?: number | undefined;
  /** Leaves out anything up to this server time in ms. Defaults to nothing. */
  sinceMs?: number | undefined;
}

interface IncomingActivityBase {
  id: Uuid;
  authorId: Uuid;
  displayName: string | null;
  workoutId: Uuid;
  workoutTitle: string;
  workoutStartedAt: Timestamp;
  /** Server time. */
  at: Timestamp;
  unread: boolean;
}

export interface IncomingReactionActivity extends IncomingActivityBase {
  kind: "reaction";
  /** Safe to draw as it is. */
  emoji: string;
  /** The set it's on, or null for the whole workout. */
  set: {
    id: Uuid;
    exerciseId: Uuid;
    exerciseName: string | null;
    weightG: number | null;
    reps: number | null;
    durationS: number | null;
    distanceM: number | null;
  } | null;
}

export interface IncomingCommentActivity extends IncomingActivityBase {
  kind: "comment";
  text: string;
}

export type IncomingActivityItem =
  IncomingReactionActivity | IncomingCommentActivity;

export interface IncomingActivity {
  /** Newest first. */
  items: IncomingActivityItem[];
  /** All unread ones, also those past `limit`. */
  unreadCount: number;
  /** Pass to `markActivitySeen` when the list has been shown. Null if it's empty. */
  newestMs: number | null;
}

interface ActivityRow extends SqlRow {
  id: string;
  author_id: string;
  at: string;
  at_ms: number;
  display_name: string | null;
  workout_id: string;
  workout_title: string;
  workout_started_at: string;
}

interface ReactionActivityRow extends ActivityRow {
  emoji: string;
  set_id: string | null;
  exercise_id: string | null;
  custom_exercise_name: string | null;
  duration_s: number | null;
  distance_m: number | null;
}

// A reaction on a set counts only while the set is there and done.
const REACTIONS_FROM_SQL = `
FROM reactions r INDEXED BY reactions_target_active
JOIN workouts w ON w.id = r.workout_id
LEFT JOIN sets s ON s.id = r.set_id AND +s.workout_id = r.workout_id
LEFT JOIN exercise_entries e ON e.id = s.entry_id
WHERE r.target_owner_id = ?
  AND r.removed = 0
  AND r.updated_at_ms > ?
  AND r.owner_id != ?
  AND +w.owner_id = ?
  AND (r.set_id IS NULL OR (s.completed_at IS NOT NULL AND e.id IS NOT NULL))`;

const COMMENTS_FROM_SQL = `
FROM comments c INDEXED BY comments_target
JOIN workouts w ON w.id = c.workout_id
WHERE c.target_owner_id = ?
  AND c.created_at_ms > ?
  AND c.owner_id != ?
  AND +w.owner_id = ?`;

/** SQL for a person's name, from friends or from the authors of reactions and comments. */
export const nameOf = (userId: string) =>
  `COALESCE((SELECT display_name FROM owners WHERE user_id = ${userId}), (SELECT display_name FROM people WHERE user_id = ${userId}))`;

const REACTIONS_SQL = `
SELECT r.id, r.owner_id AS author_id, r.updated_at AS at, r.updated_at_ms AS at_ms,
  ${nameOf("r.owner_id")} AS display_name,
  w.id AS workout_id, w.title AS workout_title, w.started_at AS workout_started_at,
  r.emoji, r.set_id, e.exercise_id, ${SPLIT_COLUMNS_SQL}, s.duration_s, s.distance_m,
  (SELECT name FROM custom_exercises WHERE id = e.exercise_id) AS custom_exercise_name
${REACTIONS_FROM_SQL}
ORDER BY r.updated_at_ms DESC, r.id DESC
LIMIT ?`;

const COMMENTS_SQL = `
SELECT c.id, c.owner_id AS author_id, c.created_at AS at, c.created_at_ms AS at_ms,
  ${nameOf("c.owner_id")} AS display_name,
  w.id AS workout_id, w.title AS workout_title, w.started_at AS workout_started_at,
  c.text
${COMMENTS_FROM_SQL}
ORDER BY c.created_at_ms DESC, c.id DESC
LIMIT ?`;

/**
 * Other people's reactions and comments on your workouts as one list, newest
 * first, with what's unread on this phone. Private workouts are included, since
 * what was written before you hid them is still yours to see.
 */
export async function readIncomingActivity(
  db: SqlDatabase,
  options: ReadIncomingActivityOptions,
): Promise<IncomingActivity> {
  const { ownerId } = options;
  const rawLimit = Math.floor(options.limit ?? DEFAULT_ACTIVITY_LIMIT);
  const limit = Number.isFinite(rawLimit) ? Math.max(0, rawLimit) : 0;

  const seen = await db.get<{ from_ms: number | null; mark_ms: number | null }>(
    `SELECT activity_seen_ms AS from_ms,
       (SELECT seen_ms FROM inbox_marks WHERE owner_id = ? AND key = '${INBOX_ALL}') AS mark_ms
     FROM sync_meta WHERE id = 1`,
    [ownerId],
  );
  // Until the first full sync ends, everything is old news.
  const seenMs =
    seen?.from_ms === null || seen?.from_ms === undefined
      ? Number.MAX_SAFE_INTEGER
      : Math.max(Number(seen.from_ms), Number(seen.mark_ms ?? 0));

  const after = (ms: number): SqlValue[] => [ownerId, ms, ownerId, ownerId];
  const reactions = await db.all<ReactionActivityRow>(REACTIONS_SQL, [
    ...after(options.sinceMs ?? 0),
    limit,
  ]);
  const comments = await db.all<ActivityRow & { text: string }>(COMMENTS_SQL, [
    ...after(options.sinceMs ?? 0),
    limit,
  ]);
  const unread = await db.get<{ n: number }>(
    `SELECT (SELECT COUNT(*) ${REACTIONS_FROM_SQL}) + (SELECT COUNT(*) ${COMMENTS_FROM_SQL}) AS n`,
    [...after(seenMs), ...after(seenMs)],
  );

  const base = (row: ActivityRow): IncomingActivityBase => ({
    id: String(row.id),
    authorId: String(row.author_id),
    displayName: row.display_name === null ? null : String(row.display_name),
    workoutId: String(row.workout_id),
    workoutTitle: String(row.workout_title),
    workoutStartedAt: String(row.workout_started_at),
    at: String(row.at),
    unread: Number(row.at_ms) > seenMs,
  });
  const merged: { atMs: number; item: IncomingActivityItem }[] = [
    ...reactions.map((row) => {
      const exerciseId =
        row.exercise_id === null ? null : String(row.exercise_id);
      const item: IncomingReactionActivity = {
        ...base(row),
        kind: "reaction",
        emoji: displayReactionEmoji(String(row.emoji)),
        set:
          row.set_id === null || exerciseId === null
            ? null
            : {
                id: String(row.set_id),
                exerciseId,
                exerciseName:
                  getLibraryExerciseName(exerciseId) ??
                  (row.custom_exercise_name === null
                    ? null
                    : String(row.custom_exercise_name)),
                ...betterLift(splitFieldsOf(row)),
                durationS:
                  row.duration_s === null ? null : Number(row.duration_s),
                distanceM:
                  row.distance_m === null ? null : Number(row.distance_m),
              },
      };
      return { atMs: Number(row.at_ms), item };
    }),
    ...comments.map((row) => ({
      atMs: Number(row.at_ms),
      item: {
        ...base(row),
        kind: "comment" as const,
        text: String(row.text),
      },
    })),
  ];
  merged.sort((a, b) => b.atMs - a.atMs || (a.item.id < b.item.id ? 1 : -1));

  return {
    items: merged.slice(0, limit).map((m) => m.item),
    unreadCount: Number(unread?.n ?? 0),
    newestMs: merged[0]?.atMs ?? null,
  };
}
