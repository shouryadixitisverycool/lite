// Pure rules for Home, History and the exercise progress chart. Free of React Native so vitest runs them in Node.
import { formatWeight, type WeightUnit } from "@lite/core";
import { groupDigits, localDateKey, volumeLabel } from "../friends/stats";

/** Sunday first, like `Date.getDay()`. */
export const DAYS_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
export const DAYS_LONG = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
];
const MONTHS_SHORT = [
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
];
const MONTHS_LONG = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

export interface WeekDay {
  /** `YYYY-MM-DD`, local. */
  date: string;
  /** "M", "T", "W"... */
  letter: string;
  /** "Monday", for screen readers. */
  name: string;
  /** Day of the month, like 14. */
  dayOfMonth: number;
  trained: boolean;
  isToday: boolean;
  isFuture: boolean;
}

/**
 * This week, Monday to Sunday, in the device's time zone. `nowMs` should
 * already include the server clock offset, matching how core computed
 * `trainedDays` and the streak.
 */
export function weekStrip(
  trainedDays: readonly string[],
  nowMs: number,
): WeekDay[] {
  const trained = new Set(trainedDays);
  const today = new Date(nowMs);
  const mondayOffset = (today.getDay() + 6) % 7;
  const todayKey = localDateKey(nowMs);
  const days: WeekDay[] = [];
  for (let i = 0; i < 7; i++) {
    const d = new Date(
      today.getFullYear(),
      today.getMonth(),
      today.getDate() - mondayOffset + i,
    );
    const date = localDateKey(d.getTime());
    days.push({
      date,
      letter: (DAYS_LONG[d.getDay()] ?? "").charAt(0),
      name: DAYS_LONG[d.getDay()] ?? "",
      dayOfMonth: d.getDate(),
      trained: trained.has(date),
      isToday: date === todayKey,
      isFuture: i > mondayOffset,
    });
  }
  return days;
}

/** "Mon, 14 Dec", with the year only when it isn't the current one. */
export function shortDateLabel(ms: number, nowMs: number): string | null {
  if (!Number.isFinite(ms)) return null;
  const d = new Date(ms);
  const base = `${DAYS_SHORT[d.getDay()]}, ${d.getDate()} ${MONTHS_SHORT[d.getMonth()]}`;
  return d.getFullYear() === new Date(nowMs).getFullYear()
    ? base
    : `${base} ${d.getFullYear()}`;
}

/** "Wednesday 16 December", home's title. */
export function todayTitle(ms: number): string {
  const d = new Date(ms);
  return `${DAYS_LONG[d.getDay()]} ${d.getDate()} ${MONTHS_LONG[d.getMonth()]}`;
}

/** "Monday, 14 December 2026 at 09:30". */
export function longDateLabel(ms: number): string | null {
  if (!Number.isFinite(ms)) return null;
  const d = new Date(ms);
  const time = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  return `${DAYS_LONG[d.getDay()]}, ${d.getDate()} ${MONTHS_LONG[d.getMonth()]} ${d.getFullYear()} at ${time}`;
}

/** "December 2026": the History list's section headers. */
export function monthTitle(ms: number): string {
  const d = new Date(ms);
  return `${MONTHS_LONG[d.getMonth()]} ${d.getFullYear()}`;
}

/** "Nov" for a day in an earlier month than now, with the year when that isn't the current one. Null in this month. */
export function otherMonthLabel(ms: number, nowMs: number): string | null {
  if (!Number.isFinite(ms) || monthTitle(ms) === monthTitle(nowMs)) return null;
  const d = new Date(ms);
  const month = MONTHS_SHORT[d.getMonth()] ?? "";
  return d.getFullYear() === new Date(nowMs).getFullYear()
    ? month
    : `${month} ${d.getFullYear()}`;
}

/** "14 Dec" for a chart's x-axis. */
export function axisDateLabel(ms: number): string {
  const d = new Date(ms);
  return `${d.getDate()} ${MONTHS_SHORT[d.getMonth()]}`;
}

export interface MonthSection<T> {
  title: string;
  items: T[];
}

/** Splits newest-first workouts into month sections, keeping their order. */
export function groupByMonth<T>(
  items: readonly T[],
  startedMs: (item: T) => number,
): MonthSection<T>[] {
  const sections: MonthSection<T>[] = [];
  for (const item of items) {
    const ms = startedMs(item);
    const title = Number.isFinite(ms) ? monthTitle(ms) : "Undated";
    const last = sections.at(-1);
    if (last && last.title === title) last.items.push(item);
    else sections.push({ title, items: [item] });
  }
  return sections;
}

/** "+3", "−2" (a real minus sign) or "±0". */
export function signed(n: number, format: (abs: number) => string = String) {
  if (n === 0) return `±${format(0)}`;
  return `${n > 0 ? "+" : "−"}${format(Math.abs(n))}`;
}

export interface DeltaItem {
  label: string;
  value: string;
  /** 1 for up, -1 for down, 0 for no change. */
  trend: -1 | 0 | 1;
}

/** The "vs last time" strip (docs/UI.md, "Progress"): sets, reps, volume and percent. */
export function vsLastTimeItems(
  vs: {
    setsDelta: number;
    repsDelta: number;
    volumeDeltaG: number;
    volumePercentChange: number | null;
  },
  unit: WeightUnit,
): DeltaItem[] {
  const trend = (n: number): -1 | 0 | 1 => (n > 0 ? 1 : n < 0 ? -1 : 0);
  const items: DeltaItem[] = [
    { label: "Sets", value: signed(vs.setsDelta), trend: trend(vs.setsDelta) },
    { label: "Reps", value: signed(vs.repsDelta), trend: trend(vs.repsDelta) },
    {
      label: "Volume",
      value: signed(
        vs.volumeDeltaG,
        (g) => volumeLabel(g, unit) ?? `0 ${unit}`,
      ),
      trend: trend(vs.volumeDeltaG),
    },
  ];
  if (vs.volumePercentChange !== null) {
    const pct = Math.round(vs.volumePercentChange);
    items.push({
      label: "Change",
      value: signed(pct, (p) => `${p}%`),
      trend: trend(pct),
    });
  }
  return items;
}

const PR_NAMES: Record<string, string> = {
  weight: "weight",
  oneRm: "e1RM",
  volume: "volume",
  reps: "reps",
  duration: "time",
  distance: "distance",
};

/** The PR moment's headline: "New e1RM PR", "New weight and e1RM PRs", "3 new PRs". */
export function prBannerTitle(kinds: readonly string[]): string {
  const names = kinds.map((k) => PR_NAMES[k] ?? "personal");
  if (names.length === 0) return "New PR";
  if (names.length === 1) return `New ${names[0]} PR`;
  if (names.length === 2) return `New ${names[0]} and ${names[1]} PRs`;
  return `${names.length} new PRs`;
}

/** A short pill for one PR kind on a set row: "e1RM", "Weight". */
export function prPillLabel(kind: string): string {
  const name = PR_NAMES[kind];
  if (!name) return "PR";
  return name === "e1RM" ? name : name.charAt(0).toUpperCase() + name.slice(1);
}

/** A set row's PR badge: "e1RM PR", "Weight PR". */
export function prBadgeLabel(kind: string): string {
  // A kind from a newer app has no name yet, so it's just "PR".
  return PR_NAMES[kind] ? `${prPillLabel(kind)} PR` : "PR";
}

export const SET_TYPES = ["normal", "warmup", "drop", "failure"] as const;
export type KnownSetType = (typeof SET_TYPES)[number];

export const SET_TYPE_LABELS: Record<KnownSetType, string> = {
  normal: "Normal",
  warmup: "Warm-up",
  drop: "Drop set",
  failure: "Failure",
};

export const SET_TYPE_HINTS: Record<KnownSetType, string> = {
  normal: "Counts toward PRs and rest",
  warmup: "No PRs, no rest after it",
  drop: "No rest before it",
  failure: "Taken to failure",
};

/** The next type when tapping through set types. Unknown types start over at normal. */
export function nextSetType(type: string): KnownSetType {
  const i = SET_TYPES.indexOf(type as KnownSetType);
  return SET_TYPES[(i + 1) % SET_TYPES.length] ?? "normal";
}

/** Rest choices for an exercise. Null means the app default, 0 means no timer. */
export const REST_OPTIONS: readonly (number | null)[] = [
  null,
  0,
  30,
  60,
  90,
  120,
  150,
  180,
  240,
  300,
];

/** "Default (1:30)", "Off", "45 s", "2:30". */
export function restLabel(seconds: number | null, defaultSeconds = 90): string {
  if (seconds === null) return `Default (${restClock(defaultSeconds)})`;
  if (seconds === 0) return "Off";
  return restClock(seconds);
}

function restClock(seconds: number): string {
  if (seconds < 60) return `${seconds} s`;
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

/** The entry ids with `id` moved one place up (-1) or down (1). Null when it can't move. */
export function moveEntry<T>(
  ids: readonly T[],
  id: T,
  direction: -1 | 1,
): T[] | null {
  const i = ids.indexOf(id);
  const j = i + direction;
  if (i < 0 || j < 0 || j >= ids.length) return null;
  const next = [...ids];
  next[i] = ids[j] as T;
  next[j] = id;
  return next;
}

/** Compact volume for stat tiles: "820 kg", "12.4k kg", "1.2M lb". */
export function compactVolume(grams: number, unit: WeightUnit): string {
  const value = unit === "kg" ? grams / 1000 : grams / 453.59237;
  if (!Number.isFinite(value) || value <= 0) return `0 ${unit}`;
  if (value < 10_000) return `${groupDigits(value)} ${unit}`;
  if (value < 1_000_000) return `${(value / 1000).toFixed(1)}k ${unit}`;
  return `${(value / 1_000_000).toFixed(1)}M ${unit}`;
}

/** An estimated 1RM rounded to 0.5 kg or 1 lb, since Epley's decimals aren't real precision. */
export function roundOneRm(
  grams: number | null,
  unit: WeightUnit,
): number | null {
  if (grams === null || !Number.isFinite(grams) || grams <= 0) return null;
  const step = unit === "kg" ? 500 : 453.59237;
  return Math.round(grams / step) * step;
}

/** A weight for a stat card, or a dash when there's none. */
export function weightOrDash(grams: number | null, unit: WeightUnit): string {
  return grams !== null && grams > 0 ? formatWeight(grams, unit) : "–";
}

/** Who reacted, from detail reactions: "Mira", "Mira and Jun", "Mira, Jun and Sam". */
export function reactorNames(
  reactions: readonly { displayName: string | null }[],
): string {
  const names = reactions.map((r) => r.displayName?.trim() || "Friend");
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

export interface ReactionGroup<R> {
  setId: string;
  first: R;
  names: string[];
}

/** Reactions on the same set as one row, newest set first, so three claps read as one line. */
export function groupReactionsBySet<
  R extends { setId: string; displayName: string | null },
>(list: readonly R[]): ReactionGroup<R>[] {
  const bySet = new Map<string, ReactionGroup<R>>();
  for (const r of list) {
    const name = r.displayName?.trim() || "Friend";
    const g = bySet.get(r.setId);
    if (g) {
      if (!g.names.includes(name)) g.names.push(name);
    } else bySet.set(r.setId, { setId: r.setId, first: r, names: [name] });
  }
  return [...bySet.values()];
}
