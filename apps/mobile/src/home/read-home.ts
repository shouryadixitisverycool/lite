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
  type SelfHome,
  type SelfWorkoutSummary,
  type SqlDatabase,
  type Uuid,
  type Weekday,
} from "@lite/core";
import { routinesInOrder } from "../routines/weekdays";
import { readActiveWorkout } from "../workout/read-workout";
import { readRoutinesToStart } from "../workout/start-plan";
import {
  type Customs,
  doneLifts,
  type LiftView,
  plannedLifts,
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
  home: SelfHome;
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
  const running = await readActiveWorkout(db, ownerId);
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
