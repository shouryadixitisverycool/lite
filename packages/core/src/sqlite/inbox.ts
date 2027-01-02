import { resolveExerciseName } from "../library/catalog.ts";
import { INBOX_ALL } from "../protocol/ids.ts";
import type { Timestamp, Uuid } from "../protocol/types.ts";
import type { StoredWorkoutSet } from "../sync/store.ts";
import type { SqlDatabase, SqlRow } from "./driver.ts";
import { readRecentFriendActivity } from "./friend-profile.ts";
import {
  type IncomingActivityItem,
  nameOf,
  readIncomingActivity,
} from "./social.ts";

// The notification center. Nothing here is stored: every notification is worked
// out from rows the phone already has. Only how far you've read them syncs
// ("inboxMark" in docs/sync/data-model.md).

/** The first three are about you and count as new. The rest never do. */
export type InboxKind =
  "cheer" | "answer" | "joined" | "friendPr" | "yourPr" | "month";

interface InboxItemBase {
  /** Pass it to `clearInboxItem`. */
  key: string;
  /** When the latest part of it happened, in ms. */
  atMs: number;
  unread: boolean;
}

interface InboxWorkout {
  workoutId: Uuid;
  workoutTitle: string;
  workoutStartedAt: Timestamp;
}

/** Everything others left on one of your workouts. */
export interface InboxCheer extends InboxItemBase, InboxWorkout {
  kind: "cheer";
  /** Newest first, never empty. */
  activity: IncomingActivityItem[];
}

/** Someone else commented on a friend's workout after you did. */
export interface InboxAnswer extends InboxItemBase, InboxWorkout {
  kind: "answer";
  /** Newest first, never empty. */
  comments: {
    id: Uuid;
    authorId: Uuid;
    displayName: string | null;
    text: string;
  }[];
}

/** A friend who accepted your invite. */
export interface InboxJoined extends InboxItemBase {
  kind: "joined";
  userId: Uuid;
  displayName: string;
}

export interface InboxFriendPr extends InboxItemBase, InboxWorkout {
  kind: "friendPr";
  userId: Uuid;
  displayName: string;
  exerciseName: string | null;
  set: StoredWorkoutSet;
}

export interface InboxYourPr extends InboxItemBase, InboxWorkout {
  kind: "yourPr";
  prCount: number;
}

/** The month before this one, once it's over and you trained in it. */
export interface InboxMonth extends InboxItemBase {
  kind: "month";
  year: number;
  /** 1 to 12. */
  month: number;
}

export type InboxItem =
  | InboxCheer
  | InboxAnswer
  | InboxJoined
  | InboxFriendPr
  | InboxYourPr
  | InboxMonth;

export interface Inbox {
  /** Newest first. */
  items: InboxItem[];
  unreadCount: number;
  /**
   * Pass to `markInboxSeen` when the list has been shown. Null if nothing in it
   * can be new, or halfway through a pull. Pages come one friend after another,
   * so a mark from halfway could count what's still to come as read.
   */
  newestMs: number | null;
}

export interface ReadInboxOptions {
  /** The signed-in user. */
  ownerId: Uuid;
  /** The phone's clock. */
  nowMs: number;
}

/** Older things drop off the list on their own. */
export const INBOX_DAYS = 30;
const DAY_MS = 86_400_000;
/** More than a month of anything one person could read. */
const MAX_ROWS = 500;
const MAX_WORKOUTS = 60;

/**
 * How far the user has read. Until the first full sync ends, everything counts
 * as read.
 */
async function readMarks(
  db: SqlDatabase,
  ownerId: Uuid,
  metaRow?: {
    activity_seen_ms: number | null;
    pull_unfinished: number;
    server_clock_offset_ms: number;
  } | null,
) {
  const meta =
    metaRow === undefined
      ? await db.get<{
          activity_seen_ms: number | null;
          pull_unfinished: number;
          server_clock_offset_ms: number;
        }>(
          "SELECT activity_seen_ms, pull_unfinished, server_clock_offset_ms FROM sync_meta WHERE id = 1",
        )
      : metaRow;
  const rows = await db.all<{
    key: string;
    seen_ms: number | null;
    cleared_ms: number | null;
  }>("SELECT key, seen_ms, cleared_ms FROM inbox_marks WHERE owner_id = ?", [
    ownerId,
  ]);
  const marks = new Map(rows.map((r) => [String(r.key), r]));
  const all = marks.get(INBOX_ALL);
  const start = meta?.activity_seen_ms;
  const seenMs =
    start === null || start === undefined
      ? Number.MAX_SAFE_INTEGER
      : Math.max(Number(start), Number(all?.seen_ms ?? 0));
  const allClearedMs = Number(all?.cleared_ms ?? 0);
  const serverClockOffsetMs = Number(meta?.server_clock_offset_ms ?? 0);
  return {
    seenMs,
    allClearedMs,
    serverClockOffsetMs,
    /** A later page can bring something older than what's here. */
    complete:
      start !== null &&
      start !== undefined &&
      Number(meta?.pull_unfinished) === 0,
    unread: (key: string, atMs: number) =>
      atMs > Math.max(seenMs, Number(marks.get(key)?.seen_ms ?? 0)),
    /** Up to when things under this key were swiped away. 0 for never. */
    clearedMs: (key: string) =>
      Math.max(allClearedMs, Number(marks.get(key)?.cleared_ms ?? 0)),
    /** For what happens only once, where `atMs` may come from a wrong clock. */
    cleared: (key: string, atMs: number) =>
      (marks.get(key)?.cleared_ms ?? null) !== null || allClearedMs >= atMs,
  };
}

type Marks = Awaited<ReturnType<typeof readMarks>>;

interface AnswerRow extends SqlRow {
  id: string;
  author_id: string;
  text: string;
  at_ms: number;
  display_name: string | null;
  workout_id: string;
  workout_title: string;
  workout_started_at: string;
}

// The same rule as the `answer` push alert (docs/push-notifications.md): the
// comment isn't yours, the workout isn't yours, and you commented before it.
// Drives from `owners` into `comments_target` so only comments after `sinceMs`
// are inspected instead of scanning all-time comments by `owner_id`.
const ANSWERS_SQL = `
SELECT c.id, c.owner_id AS author_id, c.text, c.created_at_ms AS at_ms,
  ${nameOf("c.owner_id")} AS display_name,
  w.id AS workout_id, w.title AS workout_title, w.started_at AS workout_started_at
FROM owners
CROSS JOIN comments c INDEXED BY comments_target
  ON c.target_owner_id = owners.user_id AND c.created_at_ms > ?
JOIN workouts w ON w.id = c.workout_id
WHERE owners.self = 0
  AND owners.user_id != ?
  AND c.owner_id != ?
  AND EXISTS (
    SELECT 1
    FROM comments m INDEXED BY comments_workout
    WHERE m.workout_id = c.workout_id
      AND m.owner_id = ?
      AND m.target_owner_id != ?
      AND m.created_at_ms IS NOT NULL
      AND (m.created_at_ms, m.id) < (c.created_at_ms, c.id)
  )
ORDER BY c.created_at_ms DESC, c.id DESC
LIMIT ?`;

interface OwnPrRow extends SqlRow {
  id: string;
  title: string;
  started_at: string;
  finished_at: string;
  prs: number;
}

const OWN_PRS_SQL = `
SELECT w.id, w.title, w.started_at, w.finished_at, COUNT(*) AS prs
FROM workouts w INDEXED BY workouts_owner_finished
CROSS JOIN exercise_entries e ON e.workout_id = w.id
CROSS JOIN sets s ON s.entry_id = e.id
WHERE w.owner_id = ? AND w.finished_at IS NOT NULL AND w.started_at_ms > ?
  AND s.completed_at IS NOT NULL AND s.pr_kinds_json != '[]'
GROUP BY w.id`;

/** What's about you: the only things that can be new. */
async function readAboutYou(
  db: SqlDatabase,
  ownerId: Uuid,
  sinceMs: number,
  marks: Marks,
): Promise<(InboxCheer | InboxAnswer | InboxJoined)[]> {
  const cheers = new Map<string, InboxCheer>();
  const incoming = await readIncomingActivity(db, {
    ownerId,
    limit: MAX_ROWS,
    sinceMs,
  });
  for (const item of incoming.items) {
    const atMs = Date.parse(item.at);
    const key = `cheer:${item.workoutId}`;
    if (atMs <= marks.clearedMs(key)) continue;
    const activity = { ...item, unread: marks.unread(key, atMs) };
    const group = cheers.get(key);
    if (group) group.activity.push(activity);
    else
      cheers.set(key, {
        kind: "cheer",
        key,
        atMs,
        unread: activity.unread,
        workoutId: activity.workoutId,
        workoutTitle: activity.workoutTitle,
        workoutStartedAt: activity.workoutStartedAt,
        activity: [activity],
      });
  }

  const answers = new Map<string, InboxAnswer>();
  const rows = await db.all<AnswerRow>(ANSWERS_SQL, [
    sinceMs,
    ownerId,
    ownerId,
    ownerId,
    ownerId,
    MAX_ROWS,
  ]);
  for (const row of rows) {
    const atMs = Number(row.at_ms);
    const key = `answer:${row.workout_id}`;
    if (atMs <= marks.clearedMs(key)) continue;
    const comment = {
      id: String(row.id),
      authorId: String(row.author_id),
      displayName: row.display_name === null ? null : String(row.display_name),
      text: String(row.text),
    };
    const group = answers.get(key);
    if (group) group.comments.push(comment);
    else
      answers.set(key, {
        kind: "answer",
        key,
        atMs,
        unread: marks.unread(key, atMs),
        workoutId: String(row.workout_id),
        workoutTitle: String(row.workout_title),
        workoutStartedAt: String(row.workout_started_at),
        comments: [comment],
      });
  }

  const joined: InboxJoined[] = [];
  const friends = await db.all<{
    user_id: string;
    display_name: string;
    friends_since: string;
  }>(
    "SELECT user_id, display_name, friends_since FROM owners WHERE self = 0 AND invited = 1 AND friends_since IS NOT NULL",
  );
  for (const friend of friends) {
    const atMs = Date.parse(String(friend.friends_since));
    const key = `joined:${friend.user_id}`;
    if (!(atMs > sinceMs) || atMs <= marks.clearedMs(key)) continue;
    joined.push({
      kind: "joined",
      key,
      atMs,
      unread: marks.unread(key, atMs),
      userId: String(friend.user_id),
      displayName: String(friend.display_name),
    });
  }
  return [...cheers.values(), ...answers.values(), ...joined];
}

async function start(db: SqlDatabase, { ownerId, nowMs }: ReadInboxOptions) {
  const marks = await readMarks(db, ownerId);
  const serverNowMs = nowMs + marks.serverClockOffsetMs;
  return {
    marks,
    sinceMs: serverNowMs - INBOX_DAYS * DAY_MS,
  };
}

/** How many notifications are new, for the badge. Cheaper than the whole list. */
export async function readInboxUnreadCount(
  db: SqlDatabase,
  options: ReadInboxOptions,
): Promise<number> {
  const meta = await db.get<{
    activity_seen_ms: number | null;
    pull_unfinished: number;
    server_clock_offset_ms: number;
  }>(
    "SELECT activity_seen_ms, pull_unfinished, server_clock_offset_ms FROM sync_meta WHERE id = 1",
  );
  // Before the first full sync finishes, nothing counts as unread.
  if (meta?.activity_seen_ms === null || meta?.activity_seen_ms === undefined) {
    return 0;
  }
  const marks = await readMarks(db, options.ownerId, meta);
  if (marks.seenMs === Number.MAX_SAFE_INTEGER) return 0;
  const sinceMs =
    options.nowMs + marks.serverClockOffsetMs - INBOX_DAYS * DAY_MS;
  const floorMs = Math.max(sinceMs, marks.seenMs, marks.allClearedMs);
  const items = await readAboutYou(db, options.ownerId, floorMs, marks);
  return items.filter((i) => i.unread).length;
}

/**
 * Everything from the last 30 days that you haven't swiped away, newest first.
 * Call it inside `store.read()`, so a page can't land between its queries.
 */
export async function readInbox(
  db: SqlDatabase,
  options: ReadInboxOptions,
): Promise<Inbox> {
  const { ownerId, nowMs } = options;
  const { marks, sinceMs } = await start(db, options);
  const aboutYou = await readAboutYou(db, ownerId, sinceMs, marks);
  const items: InboxItem[] = [...aboutYou];

  const friends = await readRecentFriendActivity(db, {
    nowMs,
    days: INBOX_DAYS,
    limit: MAX_WORKOUTS,
    onlyPrs: true,
  });
  for (const { owner, summary } of friends.items) {
    const { workout, prSets } = summary;
    const pr = prSets[0];
    const key = `friendPr:${workout.id}`;
    const atMs = Date.parse(workout.finishedAt ?? workout.startedAt);
    if (!pr || !Number.isFinite(atMs) || marks.cleared(key, atMs)) continue;
    items.push({
      kind: "friendPr",
      key,
      atMs,
      unread: false,
      workoutId: workout.id,
      workoutTitle: workout.title,
      workoutStartedAt: workout.startedAt,
      userId: owner.userId,
      displayName: owner.displayName,
      exerciseName:
        pr.exerciseId === null
          ? null
          : resolveExerciseName(pr.exerciseId, friends.customExerciseNames),
      set: pr.set,
    });
  }

  const mine = await db.all<OwnPrRow>(OWN_PRS_SQL, [ownerId, sinceMs]);
  for (const row of mine) {
    const atMs = Date.parse(String(row.finished_at));
    const key = `yourPr:${row.id}`;
    if (!Number.isFinite(atMs) || marks.cleared(key, atMs)) continue;
    items.push({
      kind: "yourPr",
      key,
      atMs,
      unread: false,
      workoutId: String(row.id),
      workoutTitle: String(row.title),
      workoutStartedAt: String(row.started_at),
      prCount: Number(row.prs),
    });
  }

  const month = await readMonth(db, ownerId, nowMs);
  if (month && !marks.cleared(month.key, month.atMs)) items.push(month);

  items.sort((a, b) => b.atMs - a.atMs || (a.key < b.key ? 1 : -1));
  return {
    items,
    unreadCount: aboutYou.filter((i) => i.unread).length,
    newestMs:
      aboutYou.length === 0 || !marks.complete
        ? null
        : Math.max(...aboutYou.map((i) => i.atMs)),
  };
}

/** Last month's recap, by the phone's calendar. It comes at nine on the first. */
async function readMonth(
  db: SqlDatabase,
  ownerId: Uuid,
  nowMs: number,
): Promise<InboxMonth | null> {
  const now = new Date(nowMs);
  const atMs = new Date(now.getFullYear(), now.getMonth(), 1, 9).getTime();
  if (nowMs < atMs) return null;
  const from = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const to = new Date(now.getFullYear(), now.getMonth(), 1);
  const trained = await db.get(
    `SELECT 1 AS yes FROM workouts INDEXED BY workouts_owner_finished
     WHERE owner_id = ? AND finished_at IS NOT NULL AND started_at_ms >= ? AND started_at_ms < ? LIMIT 1`,
    [ownerId, from.getTime(), to.getTime()],
  );
  if (!trained) return null;
  const [year, month] = [from.getFullYear(), from.getMonth() + 1];
  return {
    kind: "month",
    key: `month:${year}-${String(month).padStart(2, "0")}`,
    atMs,
    unread: false,
    year,
    month,
  };
}
