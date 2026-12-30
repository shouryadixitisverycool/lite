// You and your friends as people on a stage, for version C.
import {
  type FriendWork,
  readFriendBodies,
  readFriendsOverview,
  resolveExercise,
  type SqlDatabase,
} from "@lite/core";
import type { Customs } from "./lifts";

const DAY_MS = 86_400_000;
const WORK_DAYS = 9;

/**
 * The same read as `readFriendBodies`, for yourself. In the app that function
 * would take your own id too.
 */
async function readOwnWork(
  db: SqlDatabase,
  ownerId: string,
  serverNow: number,
) {
  return db.all<{ exercise_id: string; at: number; sets: number }>(
    `SELECT e.exercise_id,
            MAX(COALESCE(s.completed_at_ms, w.started_at_ms)) AS at,
            COUNT(*) AS sets
     FROM workouts w INDEXED BY workouts_owner_started
     JOIN exercise_entries e INDEXED BY exercise_entries_workout ON e.workout_id = w.id
     JOIN sets s INDEXED BY sets_entry ON s.entry_id = e.id
     WHERE w.owner_id = ? AND w.started_at_ms >= ?
       AND s.completed_at IS NOT NULL AND s.type != 'warmup'
     GROUP BY w.id, e.exercise_id`,
    [ownerId, serverNow - WORK_DAYS * DAY_MS],
  );
}

/** This week's midnights, Monday to the next Monday. */
function weekBounds(nowMs: number): number[] {
  const d = new Date(nowMs);
  return Array.from({ length: 8 }, (_, i) =>
    new Date(
      d.getFullYear(),
      d.getMonth(),
      d.getDate() - ((d.getDay() + 6) % 7) + i,
    ).getTime(),
  );
}

export async function readCrew(
  db: SqlDatabase,
  ownerId: string,
  nowMs: number,
  era: number | null,
) {
  const meta = await readFriendsOverview(db, {
    nowMs,
    dayBoundariesMs: weekBounds(nowMs),
  });
  const serverNow = nowMs + meta.serverClockOffsetMs;
  return {
    era,
    serverNow,
    friends: meta.friends,
    bodies: await readFriendBodies(db, { nowMs }),
    own: await readOwnWork(db, ownerId, serverNow),
  };
}

export type Crew = Awaited<ReturnType<typeof readCrew>>;

export const workOf = (crew: Crew, customs: Customs): FriendWork[] =>
  crew.own.flatMap((r) => {
    const e = resolveExercise(r.exercise_id, customs);
    if (!e) return [];
    return {
      primaryMuscles: e.primaryMuscles,
      secondaryMuscles: e.secondaryMuscles,
      sets: Number(r.sets),
      ageMs: Math.max(0, crew.serverNow - Number(r.at)),
    };
  });
