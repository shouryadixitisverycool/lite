import type { Cheer, TrainingWorkout } from "../achievements/index.ts";
import { resolveExerciseName } from "../library/catalog.ts";
import type { PullOwner, Uuid } from "../protocol/types.ts";
import type { SqlDatabase } from "./driver.ts";
import { computeWeeklyStreak } from "./friend-profile.ts";
import { readAllOwners, readServerClockOffsetMs } from "./friends-internal.ts";
import {
  HAS_COMPLETED_SET_SQL,
  oneRmG,
  primaryMusclesFrom,
  readCheersReceived,
  readExerciseInfo,
  readFirstSyncDone,
  readOwner,
  readTrainingWorkouts,
} from "./training-facts.ts";

const DEFAULT_RECAP_LIST_LIMIT = 5;

/** A calendar month (1 to 12) or year in the phone's time zone. */
export type RecapPeriod =
  | { kind: "month"; year: number; month: number }
  | { kind: "year"; year: number };

export interface ReadRecapOptions {
  /** The signed-in user or a friend. */
  ownerId: Uuid;
  period: RecapPeriod;
  /** Device clock in ms. `serverClockOffsetMs` is added. */
  nowMs: number;
  /** Length of `bestLifts`, `topExercises` and `cheers`. Defaults to 5. */
  limit?: number | undefined;
}

export type ReadGroupRecapOptions = Omit<ReadRecapOptions, "ownerId">;

export interface RecapTotals {
  /** Finished workouts with at least one completed set, by start time. */
  workouts: number;
  /** Time across workouts whose finish is after their start, in ms. */
  durationMs: number;
  volumeG: number;
  /** Completed sets, warm-ups included, each with its drops as one. */
  sets: number;
  /** Completed sets with at least one PR. */
  records: number;
}

export interface RecapChange {
  delta: number;
  /** `null` when the earlier value is 0. */
  percent: number | null;
}

export interface RecapComparison {
  period: RecapPeriod;
  startMs: number;
  /**
   * Where the earlier period was cut. A period still going is compared with
   * the same stretch of the one before, so the 10th of March faces the first
   * ten days of February and not all of it.
   */
  endMs: number;
  totals: RecapTotals;
  change: Record<keyof RecapTotals, RecapChange>;
}

export interface RecapLift {
  exerciseId: Uuid;
  exerciseName: string | null;
  weightG: number;
  reps: number;
  /** Estimated one-rep max (Epley), in grams. */
  oneRmG: number;
  workoutId: Uuid;
  startedAtMs: number;
}

export interface RecapExercise {
  exerciseId: Uuid;
  exerciseName: string | null;
  workouts: number;
  sets: number;
  volumeG: number;
}

export interface RecapMuscle {
  muscle: string;
  /** Completed sets of exercises with this primary muscle. */
  sets: number;
  /** Share of all the muscle counts, 0 to 1. */
  share: number;
}

export interface RecapDay {
  /** `YYYY-MM-DD` in the phone's time zone. */
  date: string;
  workouts: number;
  sets: number;
  volumeG: number;
}

export interface RecapCheerer {
  ownerId: Uuid;
  /** `null` if they are no longer in the owners list. */
  displayName: string | null;
  count: number;
}

export interface Recap {
  ownerId: Uuid;
  period: RecapPeriod;
  /** Local midnight at the start of the period. */
  startMs: number;
  /** Local midnight after its last day. */
  endMs: number;
  /** `partial` while the period is still going. */
  status: "upcoming" | "partial" | "complete";
  /** No workouts in the period. Totals are 0 and lists are empty. */
  isEmpty: boolean;
  /** The first workout ever is in this period. False until `historyComplete`. */
  isFirst: boolean;
  /**
   * False until the first sync is done, while older workouts may still be
   * missing. It doesn't notice a new friend's history still arriving.
   */
  historyComplete: boolean;
  totals: RecapTotals;
  /** `null` when there is no training before this period to compare with. */
  previous: RecapComparison | null;
  /** The best set of each exercise by estimated one-rep max, heaviest first. */
  bestLifts: RecapLift[];
  /** By workouts, then sets. */
  topExercises: RecapExercise[];
  /** Different exercises done. */
  exerciseCount: number;
  /** Most sets first. */
  muscles: RecapMuscle[];
  /** Consecutive Monday-to-Sunday weeks trained, counting only this period. */
  longestStreakWeeks: number;
  /** Days trained, ascending, as `YYYY-MM-DD`. */
  trainedDays: string[];
  /** The day with the most sets. The earliest wins a tie. */
  busiestDay: RecapDay | null;
  /** The weekday trained most often, 0 for Sunday as in `Date.getDay()`. */
  busiestWeekday: { weekday: number; workouts: number } | null;
  /**
   * Who reacted most to the workouts in this period. `null` for a friend,
   * because their reactions never reach your phone.
   */
  cheers: RecapCheerer[] | null;
}

export type GroupHighlightKind =
  | "workouts"
  | "durationMs"
  | "volumeG"
  | "records"
  | "longestStreakWeeks"
  | "exerciseCount";

export interface GroupHighlight {
  kind: GroupHighlightKind;
  value: number;
  /** Everyone who shares the top value, in owners order. */
  ownerIds: Uuid[];
}

export interface GroupRecap {
  period: RecapPeriod;
  startMs: number;
  endMs: number;
  status: Recap["status"];
  isEmpty: boolean;
  /** You and your friends in owners order. Not a ranking. */
  members: Array<{ owner: PullOwner; recap: Recap }>;
  totals: RecapTotals;
  /** Days on which at least two of you trained. */
  sharedDays: string[];
  /** One per kind that anyone scored on. */
  highlights: GroupHighlight[];
}

const EMPTY_TOTALS: Readonly<RecapTotals> = {
  workouts: 0,
  durationMs: 0,
  volumeG: 0,
  sets: 0,
  records: 0,
};
const TOTAL_KEYS = Object.keys(EMPTY_TOTALS) as (keyof RecapTotals)[];

/** `YYYY-MM-DD` in the phone's time zone. */
function localDate(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number, length = 2) => String(n).padStart(length, "0");
  return `${pad(d.getFullYear(), 4)}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function assertOptions({ period, nowMs }: ReadGroupRecapOptions): void {
  if (!Number.isFinite(nowMs)) {
    throw new RangeError(`nowMs must be a finite number (got ${nowMs})`);
  }
  const { year } = period;
  if (!Number.isInteger(year) || year < 1970 || year > 9999) {
    throw new RangeError(`year must be 1970 to 9999 (got ${year})`);
  }
  if (period.kind === "month") {
    const { month } = period;
    if (!Number.isInteger(month) || month < 1 || month > 12) {
      throw new RangeError(`month must be 1 to 12 (got ${month})`);
    }
  }
}

function periodBounds(period: RecapPeriod): { startMs: number; endMs: number } {
  const { year } = period;
  if (period.kind === "year") {
    return {
      startMs: new Date(year, 0, 1).getTime(),
      endMs: new Date(year + 1, 0, 1).getTime(),
    };
  }
  return {
    startMs: new Date(year, period.month - 1, 1).getTime(),
    endMs: new Date(year, period.month, 1).getTime(),
  };
}

function periodBefore(period: RecapPeriod): RecapPeriod {
  if (period.kind === "year") return { kind: "year", year: period.year - 1 };
  return period.month === 1
    ? { kind: "month", year: period.year - 1, month: 12 }
    : { kind: "month", year: period.year, month: period.month - 1 };
}

function periodStatus(
  nowMs: number,
  { startMs, endMs }: { startMs: number; endMs: number },
): Recap["status"] {
  if (nowMs < startMs) return "upcoming";
  return nowMs < endMs ? "partial" : "complete";
}

/**
 * The moment in the previous period that matches `nowMs`, by calendar and
 * clock. A day that month doesn't have (February 30, or February 29 a year
 * earlier) becomes the end of the month.
 */
function sameMomentBefore(nowMs: number, period: RecapPeriod): number {
  const moment = new Date(nowMs);
  const year = moment.getFullYear();
  const month = moment.getMonth() - (period.kind === "year" ? 12 : 1);
  const nextMonth = new Date(year, month + 1, 1);
  const lastDay = new Date(year, month + 1, 0).getDate();
  if (moment.getDate() > lastDay) return nextMonth.getTime();
  moment.setMonth(month);
  return moment.getTime();
}

function sumTotals(workouts: readonly TrainingWorkout[]): RecapTotals {
  const totals = { ...EMPTY_TOTALS };
  for (const { startedAtMs, finishedAtMs, exercises } of workouts) {
    totals.workouts++;
    if (finishedAtMs !== null && finishedAtMs > startedAtMs) {
      totals.durationMs += finishedAtMs - startedAtMs;
    }
    for (const exercise of exercises) {
      totals.volumeG += exercise.volumeG;
      totals.sets += exercise.sets;
      totals.records += exercise.recordSets;
    }
  }
  return totals;
}

function compareTotals(
  now: RecapTotals,
  before: RecapTotals,
): RecapComparison["change"] {
  const change = {} as RecapComparison["change"];
  for (const key of TOTAL_KEYS) {
    const delta = now[key] - before[key];
    change[key] = {
      delta,
      percent: before[key] > 0 ? (delta / before[key]) * 100 : null,
    };
  }
  return change;
}

async function trainedBefore(
  db: SqlDatabase,
  ownerId: Uuid,
  beforeMs: number,
  sharedOnly: boolean,
): Promise<boolean> {
  const row = await db.get(
    `SELECT w.id
     FROM workouts w INDEXED BY workouts_owner_finished
     WHERE w.owner_id = ?
       AND w.finished_at IS NOT NULL
       AND w.started_at_ms < ?${sharedOnly ? "\n       AND w.private = 0" : ""}
       AND ${HAS_COMPLETED_SET_SQL}
     LIMIT 1`,
    [ownerId, beforeMs],
  );
  return row !== null;
}

function compareIds(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function countCheers(
  cheers: readonly Cheer[],
  workouts: readonly TrainingWorkout[],
  ownerNames: Readonly<Record<Uuid, string>>,
  limit: number,
): RecapCheerer[] {
  const inPeriod = new Set(workouts.map((w) => w.id));
  const counts = new Map<Uuid, number>();
  for (const { workoutId, fromId } of cheers) {
    if (inPeriod.has(workoutId)) {
      counts.set(fromId, (counts.get(fromId) ?? 0) + 1);
    }
  }
  return Array.from(counts, ([ownerId, count]) => ({
    ownerId,
    displayName: ownerNames[ownerId] ?? null,
    count,
  }))
    .sort((a, b) => b.count - a.count || compareIds(a.ownerId, b.ownerId))
    .slice(0, limit);
}

/**
 * One person's month or year. Workouts belong to the period they started in,
 * by the phone's own calendar, for friends too.
 */
export function readRecap(
  db: SqlDatabase,
  options: ReadRecapOptions,
): Promise<Recap> {
  return recapOf(db, options, false);
}

async function recapOf(
  db: SqlDatabase,
  options: ReadRecapOptions,
  sharedOnly: boolean,
): Promise<Recap> {
  const { ownerId, period } = options;
  assertOptions(options);
  const limit = Math.max(0, options.limit ?? DEFAULT_RECAP_LIST_LIMIT);
  const nowMs = options.nowMs + (await readServerClockOffsetMs(db));
  const { startMs, endMs } = periodBounds(period);
  const status = periodStatus(nowMs, { startMs, endMs });

  const workouts = await readTrainingWorkouts(db, ownerId, {
    startMs,
    endMs,
    sharedOnly,
  });
  const totals = sumTotals(workouts);
  const hasHistory = await trainedBefore(db, ownerId, startMs, sharedOnly);
  const historyComplete = await readFirstSyncDone(db);

  let previous: RecapComparison | null = null;
  if (hasHistory && status !== "upcoming") {
    const before = periodBefore(period);
    const bounds = periodBounds(before);
    if (status === "partial") {
      bounds.endMs = Math.min(bounds.endMs, sameMomentBefore(nowMs, period));
    }
    const beforeTotals = sumTotals(
      await readTrainingWorkouts(db, ownerId, { ...bounds, sharedOnly }),
    );
    previous = {
      period: before,
      ...bounds,
      totals: beforeTotals,
      change: compareTotals(totals, beforeTotals),
    };
  }

  const info = await readExerciseInfo(db, workouts);
  const primaryMuscles = primaryMusclesFrom(info);
  const exercises = new Map<Uuid, RecapExercise>();
  const lifts = new Map<Uuid, RecapLift>();
  const muscleSets = new Map<string, number>();
  const days = new Map<string, RecapDay>();
  const weekdays = new Map<number, number>();

  for (const workout of workouts) {
    const { startedAtMs } = workout;
    const date = localDate(startedAtMs);
    const day = days.get(date) ?? { date, workouts: 0, sets: 0, volumeG: 0 };
    days.set(date, day);
    day.workouts++;
    const weekday = new Date(startedAtMs).getDay();
    weekdays.set(weekday, (weekdays.get(weekday) ?? 0) + 1);

    for (const done of workout.exercises) {
      const { exerciseId, sets, volumeG, bestSet } = done;
      const exerciseName = resolveExerciseName(exerciseId, info.names);
      day.sets += sets;
      day.volumeG += volumeG;

      const total = exercises.get(exerciseId) ?? {
        exerciseId,
        exerciseName,
        workouts: 0,
        sets: 0,
        volumeG: 0,
      };
      exercises.set(exerciseId, total);
      total.workouts++;
      total.sets += sets;
      total.volumeG += volumeG;

      const muscles = new Set(
        primaryMuscles(exerciseId).map((m) => m.trim().toLowerCase()),
      );
      for (const muscle of muscles) {
        muscleSets.set(muscle, (muscleSets.get(muscle) ?? 0) + sets);
      }

      if (bestSet) {
        const best = lifts.get(exerciseId);
        const estimate = oneRmG(bestSet);
        // Oldest workout first, so a tie stays with whoever got there first.
        if (!best || estimate > best.oneRmG) {
          lifts.set(exerciseId, {
            exerciseId,
            exerciseName,
            ...bestSet,
            oneRmG: estimate,
            workoutId: workout.id,
            startedAtMs,
          });
        }
      }
    }
  }

  let muscleTotal = 0;
  for (const sets of muscleSets.values()) muscleTotal += sets;
  const [busiestDay] = Array.from(days.values()).sort(
    (a, b) => b.sets - a.sets || compareIds(a.date, b.date),
  );
  // Monday first on a tie, like the weeks.
  const [busiestWeekday] = Array.from(weekdays, ([weekday, count]) => ({
    weekday,
    workouts: count,
  })).sort(
    (a, b) =>
      b.workouts - a.workouts || ((a.weekday + 6) % 7) - ((b.weekday + 6) % 7),
  );
  const { isSelf, ownerNames } = await readOwner(db, ownerId);

  return {
    ownerId,
    period,
    startMs,
    endMs,
    status,
    isEmpty: workouts.length === 0,
    isFirst: historyComplete && workouts.length > 0 && !hasHistory,
    historyComplete,
    totals,
    previous,
    bestLifts: Array.from(lifts.values())
      .sort(
        (a, b) => b.oneRmG - a.oneRmG || compareIds(a.exerciseId, b.exerciseId),
      )
      .slice(0, limit),
    topExercises: Array.from(exercises.values())
      .sort(
        (a, b) =>
          b.workouts - a.workouts ||
          b.sets - a.sets ||
          compareIds(a.exerciseId, b.exerciseId),
      )
      .slice(0, limit),
    exerciseCount: exercises.size,
    muscles: Array.from(muscleSets, ([muscle, sets]) => ({
      muscle,
      sets,
      share: sets / muscleTotal,
    })).sort((a, b) => b.sets - a.sets || compareIds(a.muscle, b.muscle)),
    longestStreakWeeks: computeWeeklyStreak(
      workouts.map((w) => w.startedAtMs),
      nowMs,
    ).longestStreakWeeks,
    trainedDays: Array.from(days.keys()).sort(compareIds),
    busiestDay: busiestDay ?? null,
    busiestWeekday: busiestWeekday ?? null,
    cheers: isSelf
      ? countCheers(
          await readCheersReceived(db, ownerId),
          workouts,
          ownerNames,
          limit,
        )
      : null,
  };
}

/**
 * The same period for you and every friend, with what you did as a group. Your
 * private workouts don't count, because friends' phones don't have them and
 * would name someone else as having done the most.
 */
export async function readGroupRecap(
  db: SqlDatabase,
  options: ReadGroupRecapOptions,
): Promise<GroupRecap> {
  assertOptions(options);
  const { allOwners } = await readAllOwners(db);
  const members: GroupRecap["members"] = [];
  for (const owner of allOwners) {
    members.push({
      owner,
      recap: await recapOf(db, { ...options, ownerId: owner.userId }, true),
    });
  }

  const totals = { ...EMPTY_TOTALS };
  const peopleByDay = new Map<string, number>();
  for (const { recap } of members) {
    for (const key of TOTAL_KEYS) totals[key] += recap.totals[key];
    for (const day of recap.trainedDays) {
      peopleByDay.set(day, (peopleByDay.get(day) ?? 0) + 1);
    }
  }

  const score: Record<GroupHighlightKind, (recap: Recap) => number> = {
    workouts: (r) => r.totals.workouts,
    durationMs: (r) => r.totals.durationMs,
    volumeG: (r) => r.totals.volumeG,
    records: (r) => r.totals.records,
    longestStreakWeeks: (r) => r.longestStreakWeeks,
    exerciseCount: (r) => r.exerciseCount,
  };
  const highlights: GroupHighlight[] = [];
  for (const kind of Object.keys(score) as GroupHighlightKind[]) {
    const value = Math.max(0, ...members.map((m) => score[kind](m.recap)));
    if (value === 0) continue;
    highlights.push({
      kind,
      value,
      ownerIds: members
        .filter((m) => score[kind](m.recap) === value)
        .map((m) => m.owner.userId),
    });
  }

  const bounds = periodBounds(options.period);
  const nowMs = options.nowMs + (await readServerClockOffsetMs(db));
  return {
    period: options.period,
    ...bounds,
    status: periodStatus(nowMs, bounds),
    isEmpty: totals.workouts === 0,
    members,
    totals,
    sharedDays: Array.from(peopleByDay)
      .filter(([, people]) => people >= 2)
      .map(([day]) => day)
      .sort(compareIds),
    highlights,
  };
}
