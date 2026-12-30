// Your last weeks, and the latest records, for version B.
import {
  readSelfWorkouts,
  resolveExercise,
  type SelfWorkoutSummary,
  type SqlDatabase,
} from "@lite/core";
import { MONTHS_LONG, MONTHS_SHORT } from "@/history/logic";
import type { Customs } from "./lifts";

export const WEEKS = 16;
/** Six workouts a week. Someone who trains more sees fewer weeks. */
const READ = WEEKS * 6;

export interface Week {
  /** Monday, local midnight. */
  startMs: number;
  /** Oldest first. */
  workouts: SelfWorkoutSummary[];
  volumeG: number;
  sets: number;
  records: number;
}

const monday = (ms: number, back = 0): number => {
  const d = new Date(ms);
  return new Date(
    d.getFullYear(),
    d.getMonth(),
    d.getDate() - ((d.getDay() + 6) % 7) - back * 7,
  ).getTime();
};

const sum = (
  all: SelfWorkoutSummary[],
  of: (w: SelfWorkoutSummary) => number,
) => all.reduce((n, w) => n + of(w), 0);

/** Oldest first, and this week last. */
export async function readWeeks(
  db: SqlDatabase,
  ownerId: string,
  nowMs: number,
): Promise<Week[]> {
  const { workouts, nextCursor } = await readSelfWorkouts(db, {
    ownerId,
    limit: READ,
  });
  const done = workouts.filter((w) => w.totalSets > 0).reverse();
  const oldest = Date.parse(workouts.at(-1)?.startedAt ?? "");
  const weeks = Array.from({ length: WEEKS }, (_, i): Week => {
    const back = WEEKS - 1 - i;
    const startMs = monday(nowMs, back);
    const endMs = back === 0 ? Infinity : monday(nowMs, back - 1);
    const mine = done.filter((w) => {
      const at = Date.parse(w.startedAt);
      return at >= startMs && at < endMs;
    });
    return {
      startMs,
      workouts: mine,
      volumeG: sum(mine, (w) => w.totalVolumeG),
      sets: sum(mine, (w) => w.totalSets),
      records: sum(mine, (w) => w.prCount),
    };
  });
  // A week the read stopped inside of would look smaller than it was.
  return nextCursor ? weeks.filter((w) => w.startMs > oldest) : weeks;
}

/** "This week", "Last week", "7 to 13 December". */
export function weekName(startMs: number, back: number): string {
  if (back === 0) return "This week";
  if (back === 1) return "Last week";
  const a = new Date(startMs);
  const b = new Date(a.getFullYear(), a.getMonth(), a.getDate() + 6);
  return a.getMonth() === b.getMonth()
    ? `${a.getDate()} to ${b.getDate()} ${MONTHS_LONG[b.getMonth()]}`
    : `${a.getDate()} ${MONTHS_SHORT[a.getMonth()]} to ${b.getDate()} ${MONTHS_SHORT[b.getMonth()]}`;
}

export interface RecordSet {
  id: string;
  exerciseId: string;
  weightG: number | null;
  reps: number | null;
  atMs: number;
}

/** The latest record of each exercise, newest first. */
export async function readRecords(
  db: SqlDatabase,
  weeks: readonly Week[],
  max: number,
): Promise<RecordSet[]> {
  const ids = weeks
    .flatMap((w) => w.workouts)
    .filter((w) => w.prCount > 0)
    .slice(-8)
    .map((w) => w.id);
  if (ids.length === 0) return [];
  const rows = await db.all<{
    id: string;
    exercise_id: string;
    weight_g: number | null;
    reps: number | null;
    at: number;
  }>(
    `SELECT s.id, e.exercise_id, s.weight_g, s.reps, w.started_at_ms AS at
     FROM sets s INDEXED BY sets_workout
     JOIN exercise_entries e ON e.id = s.entry_id
     JOIN workouts w ON w.id = s.workout_id
     WHERE s.workout_id IN (${ids.map(() => "?").join(", ")})
       AND s.completed_at IS NOT NULL AND s.pr_kinds_json != '[]'
     ORDER BY w.started_at_ms DESC, s.weight_g DESC, s.reps DESC`,
    ids,
  );
  const seen = new Set<string>();
  return rows
    .filter((r) => !seen.has(r.exercise_id) && seen.add(r.exercise_id))
    .slice(0, max)
    .map((r) => ({
      id: r.id,
      exerciseId: r.exercise_id,
      weightG: r.weight_g,
      reps: r.reps,
      atMs: Number(r.at),
    }));
}

export const exerciseName = (id: string, customs: Customs): string =>
  resolveExercise(id, customs)?.name ?? "Unknown exercise";
