import {
  type CompareRange,
  formatWeight,
  gramsToUnit,
  MAX_ROUTINE_EXERCISES,
  MAX_ROUTINE_SETS_PER_EXERCISE,
  muscleLabel,
  type SaveFriendWorkoutAsRoutineResult,
  type SharedExerciseLifterStats,
  type WeightUnit,
} from "@lite/core";
import { durationLabel } from "./logic";

/** "1,234" for whole numbers, so big totals read at a glance. */
export function groupDigits(n: number): string {
  const sign = n < 0 ? "-" : "";
  const digits = String(Math.round(Math.abs(n)));
  return sign + digits.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/**
 * Total volume in the viewer's unit, rounded to whole kg or lb: "5,230 kg".
 * Null for no volume (bodyweight, timed or cardio workouts), so the stat hides.
 */
export function volumeLabel(grams: number, unit: WeightUnit): string | null {
  if (!Number.isFinite(grams) || grams <= 0) return null;
  return `${groupDigits(gramsToUnit(grams, unit))} ${unit}`;
}

/** Like `volumeLabel`, but "0 kg" instead of null, for tables that compare. */
export function volumeOrZero(grams: number, unit: WeightUnit): string {
  return volumeLabel(grams, unit) ?? `0 ${unit}`;
}

export function countLabel(n: number, one: string, many = `${one}s`): string {
  return `${groupDigits(n)} ${n === 1 ? one : many}`;
}

/** The first `max` muscle labels, then "+N": `["Chest", "Triceps", "+2"]`. */
export function muscleTags(muscles: readonly string[], max = 3): string[] {
  const shown = muscles.slice(0, max).map(muscleLabel);
  const rest = muscles.length - shown.length;
  return rest > 0 ? [...shown, `+${rest}`] : shown;
}

/** "RPE 8" or "RPE 8.5". Null when the set has none or it's out of range. */
export function rpeLabel(rpe: number | null | undefined): string | null {
  if (rpe === null || rpe === undefined || !Number.isFinite(rpe) || rpe <= 0)
    return null;
  return `RPE ${Math.round(rpe * 10) / 10}`;
}

/** Notes with surrounding space trimmed. Null for missing or blank notes. */
export function noteText(notes: string | null | undefined): string | null {
  const t = notes?.trim();
  return t ? t : null;
}

export interface EntryGroup<T> {
  /** The shared superset number, or null for an exercise on its own. */
  supersetGroup: number | null;
  items: T[];
}

/**
 * Runs of adjacent entries that share a superset number, in order. A superset
 * of one, or entries split by another exercise, show as plain entries: Hevy
 * draws a superset only around exercises done back to back.
 */
export function groupSupersets<T>(
  items: readonly T[],
  groupOf: (item: T) => number | null,
): EntryGroup<T>[] {
  const runs: EntryGroup<T>[] = [];
  for (const item of items) {
    const g = groupOf(item);
    const last = runs.at(-1);
    if (g !== null && last && last.supersetGroup === g) last.items.push(item);
    else runs.push({ supersetGroup: g, items: [item] });
  }
  return runs.flatMap((run) =>
    run.supersetGroup !== null && run.items.length < 2
      ? [{ supersetGroup: null, items: run.items }]
      : [run],
  );
}

export function streakLabel(weeks: number): string {
  return `${weeks} ${weeks === 1 ? "week" : "weeks"}`;
}

const pad = (n: number) => String(n).padStart(2, "0");

/** `YYYY-MM-DD` for a local day, matching `FriendProfile.trainedDays`. */
export function localDateKey(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export interface CalendarCell {
  /** `YYYY-MM-DD`, local. */
  date: string;
  trained: boolean;
  /** False for days before the window or after today. They draw as blanks. */
  inRange: boolean;
  isToday: boolean;
}

/**
 * The profile's consistency calendar as Monday-first week columns, oldest
 * week first, covering the `days` local days ending today. Each column has
 * seven cells, Monday to Sunday.
 */
export function calendarWeeks(
  trainedDays: readonly string[],
  days: number,
  nowMs: number,
): CalendarCell[][] {
  if (!Number.isFinite(days) || days <= 0) return [];
  const trained = new Set(trainedDays);
  const today = new Date(nowMs);
  const y = today.getFullYear();
  const m = today.getMonth();
  const d = today.getDate();
  const first = new Date(y, m, d - (days - 1));
  // Pad back to that week's Monday and on to this week's Sunday.
  const lead = (first.getDay() + 6) % 7;
  const trail = 6 - ((today.getDay() + 6) % 7);
  const total = lead + days + trail;
  const todayKey = localDateKey(nowMs);
  const weeks: CalendarCell[][] = [];
  for (let i = 0; i < total; i++) {
    const day = new Date(
      first.getFullYear(),
      first.getMonth(),
      first.getDate() - lead + i,
    );
    const date = localDateKey(day.getTime());
    const inRange = i >= lead && i < lead + days;
    if (i % 7 === 0) weeks.push([]);
    weeks.at(-1)?.push({
      date,
      trained: inRange && trained.has(date),
      inRange,
      isToday: date === todayKey,
    });
  }
  return weeks;
}

/** Short month name for the calendar's first day of each month. */
export function monthLabel(dateKey: string): string {
  const month = Number(dateKey.slice(5, 7));
  return (
    [
      "Jan",
      "Feb",
      "Mar",
      "Apr",
      "May",
      "Jun",
      "Jul",
      "Aug",
      "Sep",
      "Oct",
      "Nov",
      "Dec",
    ][month - 1] ?? ""
  );
}

export const COMPARE_RANGES: readonly { value: CompareRange; label: string }[] =
  [
    { value: "30d", label: "30 days" },
    { value: "3m", label: "3 months" },
    { value: "1y", label: "1 year" },
    { value: "all", label: "All time" },
  ];

/** Each side's share of a two-way bar. Both 0 when neither side has any. */
export function shares(a: number, b: number): [number, number] {
  const total = Math.max(0, a) + Math.max(0, b);
  if (total <= 0) return [0, 0];
  return [Math.max(0, a) / total, Math.max(0, b) / total];
}

/** Which side leads: -1 for the first, 1 for the second, 0 for a tie. */
export function leader(a: number | null, b: number | null): -1 | 0 | 1 {
  const x = a ?? Number.NEGATIVE_INFINITY;
  const y = b ?? Number.NEGATIVE_INFINITY;
  if (x === y) return 0;
  return x > y ? -1 : 1;
}

/**
 * Comparable score tuple matching `@lite/core`'s exercise ranking order:
 * weighted e1RM -> weighted max -> unassisted reps -> assisted weight/reps ->
 * duration -> distance -> no working set.
 */
function lifterScore(stats: SharedExerciseLifterStats): readonly number[] {
  if (stats.bestOneRmG !== null) {
    return [
      5,
      stats.bestOneRmG,
      stats.bestWeightG ?? 0,
      stats.bestSet?.reps ?? 0,
    ];
  }
  if (stats.bestWeightG !== null) return [4, stats.bestWeightG, 0, 0];
  const s = stats.bestSet;
  if (!s) return [0, 0, 0, 0];
  if (
    (s.weightG === null || s.weightG === 0) &&
    s.reps !== null &&
    s.reps > 0
  ) {
    return [3, s.reps, 0, 0];
  }
  if (s.weightG !== null && s.weightG < 0 && s.reps !== null && s.reps > 0) {
    return [2, s.weightG, s.reps, 0];
  }
  const dur = s.durationS !== null && s.durationS > 0 ? s.durationS : 0;
  const dist = s.distanceM !== null && s.distanceM > 0 ? s.distanceM : 0;
  if (dur > 0 || dist > 0) return [1, dur, dist, 0];
  return [0, 0, 0, 0];
}

/** Which lifter leads on a shared exercise (weighted or non-weighted): -1 self, 1 friend, 0 tie. */
export function sharedExerciseLeader(
  self: SharedExerciseLifterStats,
  friend: SharedExerciseLifterStats,
): -1 | 0 | 1 {
  const a = lifterScore(self);
  const b = lifterScore(friend);
  for (let i = 0; i < a.length; i++) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    if (x !== y) return x > y ? -1 : 1;
  }
  return 0;
}

/**
 * Drops removed friends from a competition-ranked leaderboard while preserving
 * ties and recomputing contiguous 1-based competition ranks.
 */
export function filterRankedEntries<
  T extends { rank: number; owner: { userId: string } },
>(entries: readonly T[], hiddenIds: ReadonlySet<string>): T[] {
  if (hiddenIds.size === 0) return [...entries];
  const kept = entries.filter((e) => !hiddenIds.has(e.owner.userId));
  const out: T[] = [];
  for (let i = 0; i < kept.length; i++) {
    const item = kept[i];
    if (!item) continue;
    const prevOrig = i > 0 ? kept[i - 1] : undefined;
    const prevOut = i > 0 ? out[i - 1] : undefined;
    const rank =
      prevOrig && prevOut && prevOrig.rank === item.rank ? prevOut.rank : i + 1;
    out.push({ ...item, rank });
  }
  return out;
}

export interface MuscleShareRow {
  muscle: string;
  label: string;
  /** Share of that lifter's sets in range, 0 to 1. */
  self: number;
  friend: number;
}

/**
 * Muscles both lifters trained, as each lifter's share of their own sets, so
 * a lifter who logs twice as much doesn't win every row. Sorted by the
 * combined share, top `limit`.
 */
export function muscleShareRows(
  self: Readonly<Record<string, number>>,
  friend: Readonly<Record<string, number>>,
  limit = 8,
): MuscleShareRow[] {
  const sum = (r: Readonly<Record<string, number>>) =>
    Object.values(r).reduce((t, n) => t + Math.max(0, n), 0);
  const selfTotal = sum(self);
  const friendTotal = sum(friend);
  const muscles = new Set([...Object.keys(self), ...Object.keys(friend)]);
  return [...muscles]
    .map((muscle) => ({
      muscle,
      label: muscleLabel(muscle),
      self: selfTotal > 0 ? Math.max(0, self[muscle] ?? 0) / selfTotal : 0,
      friend:
        friendTotal > 0 ? Math.max(0, friend[muscle] ?? 0) / friendTotal : 0,
    }))
    .filter((r) => r.self > 0 || r.friend > 0)
    .sort(
      (a, b) =>
        b.self + b.friend - (a.self + a.friend) ||
        a.label.localeCompare(b.label),
    )
    .slice(0, limit);
}

export function percentLabel(share: number): string {
  return `${Math.round(share * 100)}%`;
}

/** Total training time for a compare or leaderboard row: "3 h 20 min", or "0 min". */
export function totalTimeLabel(ms: number): string {
  return durationLabel(Math.max(0, ms)) ?? "0 min";
}

/** "e1RM 117.5 kg", rounded to the nearest 0.5 kg or 1 lb. */
export function oneRmLabel(grams: number | null, unit: WeightUnit): string {
  if (grams === null || !Number.isFinite(grams) || grams <= 0) return "";
  const step = unit === "kg" ? 500 : 453.59237;
  return `e1RM ${formatWeight(Math.round(grams / step) * step, unit)}`;
}

/** "1st", "2nd", "3rd", "11th". */
export function ordinal(n: number): string {
  const tens = n % 100;
  if (tens >= 11 && tens <= 13) return `${n}th`;
  const suffix = ["th", "st", "nd", "rd"][n % 10] ?? "th";
  return `${n}${n % 10 > 3 ? "th" : suffix}`;
}

/** The alert after "Save as routine". Says what the routine left out and what it added. */
export function routineSavedMessage(
  name: string,
  result: Pick<
    SaveFriendWorkoutAsRoutineResult,
    | "exerciseCount"
    | "setCount"
    | "truncatedExerciseCount"
    | "truncatedSetCount"
    | "clonedCustomExerciseIds"
  >,
): string {
  const lines = [
    `"${name}" is in your routines with ${countLabel(result.exerciseCount, "exercise")} and ${countLabel(result.setCount, "set")}.`,
  ];
  const cut: string[] = [];
  if (result.truncatedExerciseCount > 0)
    cut.push(countLabel(result.truncatedExerciseCount, "exercise"));
  if (result.truncatedSetCount > 0)
    cut.push(countLabel(result.truncatedSetCount, "set"));
  if (cut.length > 0)
    lines.push(
      `A routine has room for ${MAX_ROUTINE_EXERCISES} exercises of up to ${MAX_ROUTINE_SETS_PER_EXERCISE} sets, so ${cut.join(" and ")} didn't fit.`,
    );
  const cloned = result.clonedCustomExerciseIds.length;
  if (cloned > 0)
    lines.push(
      `${cloned === 1 ? "1 custom exercise was" : `${cloned} custom exercises were`} added to your exercises.`,
    );
  return lines.join("\n\n");
}
