// Everything Home needs for its first frame, in one read. Free of React Native
// so vitest runs it in Node.
import {
  type RoutineSummary,
  readCustomExercises,
  readInboxUnreadCount,
  readRoutine,
  readSelfHome,
  readSelfWorkoutDetail,
  readSelfWorkouts,
  type SelfHomeWithoutTotals,
  type SelfWorkoutSummary,
  type SqlDatabase,
  type Uuid,
  type Weekday,
} from "@lite/core";
import { routinesInOrder } from "../routines/weekdays";
import { type LastSet, readLastTime } from "../workout/last-time";
import type { SetRow } from "../workout/read-workout";
import { readRoutinesToStart } from "../workout/start-plan";
import {
  type Customs,
  doneLifts,
  entryNeedsLastTime,
  type LiftView,
  plannedLifts,
  type RunningEntry,
  runningLifts,
} from "./lifts";
import { homePlan } from "./plan";

/** Something to train, training now, or trained today. */
export type Session = {
  /** The workout's id, or the routine's for one that hasn't started. */
  id: Uuid;
  name: string;
  lifts: LiftView[];
} & (
  | { kind: "today" | "done" }
  | { kind: "running"; routineId: Uuid | null }
  | { kind: "next"; day: Weekday | null; upNext: boolean }
);

export interface HomeData {
  home: SelfHomeWithoutTotals;
  /** The latest workouts with something logged, newest first. */
  recent: SelfWorkoutSummary[];
  sessions: Session[];
  /** In the order Routines shows them. */
  routines: RoutineSummary[];
  /** Your own exercises, since a workout only has their ids. */
  customs: Customs;
  /** Notifications you haven't seen. */
  unread: number;
  friends: number;
}

/** Two a day for a whole week, and the two before it that Home shows. */
const RECENT_READ = 16;

function parsePrKinds(raw: unknown): string[] {
  if (typeof raw !== "string" || raw.length === 0 || raw === "[]") return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((k): k is string => typeof k === "string")
      : [];
  } catch {
    return [];
  }
}

/**
 * Loads only what Home's `runningLifts` needs for an active workout: header,
 * entries, sets, and `lastTime` solely for entries with no logged or planned
 * weight. Skips exercise notes, outbox unsynced count, and `ownWeightsG`.
 */
async function readRunningForHome(
  db: SqlDatabase,
  ownerId: Uuid,
): Promise<{
  id: Uuid;
  routineId: Uuid | null;
  title: string;
  entries: RunningEntry[];
} | null> {
  const workout = await db.get<{
    id: Uuid;
    routineId: Uuid | null;
    title: string;
  }>(
    `SELECT id, routine_id AS routineId, title
     FROM workouts INDEXED BY workouts_owner_in_progress
     WHERE owner_id = ? AND finished_at IS NULL
     ORDER BY started_at_ms DESC, id DESC LIMIT 1`,
    [ownerId],
  );
  if (!workout) return null;

  const entries = await db.all<{ id: Uuid; exerciseId: Uuid }>(
    `SELECT id, exercise_id AS exerciseId
     FROM exercise_entries
     WHERE workout_id = ?
     ORDER BY position, id`,
    [workout.id],
  );
  if (entries.length === 0) return { ...workout, entries: [] };
  const rawSets = await db.all<
    Omit<SetRow, "prKinds"> & { entryId: Uuid; prKinds: unknown }
  >(
    `SELECT id, entry_id AS entryId, type, side, weight_g AS weightG, reps,
       duration_s AS durationS, completed_at AS completedAt,
       other_weight_g AS otherWeightG, other_reps AS otherReps,
       other_completed_at AS otherCompletedAt, pr_kinds_json AS prKinds
     FROM sets
     WHERE workout_id = ?
     ORDER BY position, id`,
    [workout.id],
  );

  const setsByEntry = new Map<Uuid, SetRow[]>();
  for (const { entryId, prKinds, ...rest } of rawSets) {
    const list = setsByEntry.get(entryId);
    const row: SetRow = { ...rest, prKinds: parsePrKinds(prKinds) };
    if (list) list.push(row);
    else setsByEntry.set(entryId, [row]);
  }

  const lastTimeCache = new Map<Uuid, LastSet[]>();
  const views: RunningEntry[] = [];
  for (const e of entries) {
    const entrySets = setsByEntry.get(e.id) ?? [];
    let lastTime: LastSet[] = [];
    if (entryNeedsLastTime(entrySets)) {
      const cached = lastTimeCache.get(e.exerciseId);
      if (cached) {
        lastTime = cached;
      } else {
        lastTime = await readLastTime(db, ownerId, e.exerciseId, workout.id);
        lastTimeCache.set(e.exerciseId, lastTime);
      }
    }
    views.push({
      id: e.id,
      exerciseId: e.exerciseId,
      sets: entrySets,
      lastTime,
    });
  }

  return {
    id: workout.id,
    routineId: workout.routineId,
    title: workout.title,
    entries: views,
  };
}

/** Run it inside `store.read()`. */
export async function readHome(
  db: SqlDatabase,
  ownerId: Uuid,
  nowMs: number,
): Promise<HomeData> {
  const home = await readSelfHome(db, {
    ownerId,
    nowMs,
    // Monday is at most six days back, so a week of days covers the strip.
    calendarDays: 7,
    recentWorkoutsLimit: RECENT_READ,
    includeTotals: false,
  });
  const read = [...home.recentWorkouts];
  // A fuller week than that takes another read. Eight days always hold Monday.
  let more = read.length === RECENT_READ;
  while (more) {
    const last = read[read.length - 1] as SelfWorkoutSummary;
    const startedAtMs = Date.parse(last.startedAt);
    if (startedAtMs < nowMs + home.serverClockOffsetMs - 8 * 86_400_000) break;
    const page = await readSelfWorkouts(db, {
      ownerId,
      limit: RECENT_READ,
      cursor: { startedAtMs, id: last.id },
    });
    read.push(...page.workouts);
    more = page.nextCursor !== null;
  }
  const recent = read.filter((w) => w.totalSets > 0);
  const routines = await readRoutinesToStart(db, ownerId);
  const customs = new Map(
    (await readCustomExercises(db, ownerId, { includeArchived: true })).map(
      (e) => [e.id, e],
    ),
  );
  const sessions: Session[] = [];
  const running = await readRunningForHome(db, ownerId);
  if (running)
    sessions.push({
      kind: "running",
      id: running.id,
      routineId: running.routineId,
      name: running.title.trim() || "Workout",
      lifts: runningLifts(running, customs),
    });
  else {
    const plan = homePlan(routines, nowMs);
    const planned = async ({ id, name }: RoutineSummary) => {
      const r = await readRoutine(db, { ownerId, routineId: id });
      return { id, name, lifts: r ? plannedLifts(r, customs) : [] };
    };
    for (const r of plan.today)
      sessions.push({ kind: "today", ...(await planned(r)) });
    // Done by the phone's day it finished on, as for the start button.
    const day = new Date(nowMs).toDateString();
    const shown = new Set<Uuid>();
    for (const w of recent) {
      if (new Date(w.finishedAt).toDateString() !== day) continue;
      // A routine you did twice shows its latest. This week lists both.
      if (w.routineId && shown.has(w.routineId)) continue;
      const detail = await readSelfWorkoutDetail(db, {
        ownerId,
        workoutId: w.id,
      });
      if (!detail) continue;
      if (w.routineId) shown.add(w.routineId);
      sessions.push({
        kind: "done",
        id: w.id,
        name: w.title.trim() || "Workout",
        lifts: doneLifts(detail, customs),
      });
    }
    if (sessions.length === 0 && plan.next) {
      const { routine, day: on, upNext } = plan.next;
      sessions.push({
        kind: "next",
        day: on,
        upNext,
        ...(await planned(routine)),
      });
    }
  }
  return {
    home,
    recent,
    sessions,
    routines: routinesInOrder(routines.list),
    customs,
    unread: await readInboxUnreadCount(db, { ownerId, nowMs }),
    // First run offers an invite only to someone with no friends yet.
    friends:
      (
        await db.get<{ n: number }>(
          "SELECT COUNT(*) AS n FROM owners WHERE self = 0",
        )
      )?.n ?? 0,
  };
}
