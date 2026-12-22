// Pure rules for Home, History and the exercise progress chart. Free of React Native so vitest runs them in Node.
import type { WeightUnit } from "@lite/core";
import { groupDigits, volumeLabel } from "../friends/stats";

const DAYS_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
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

/** "Mon, 14 Dec", with the year only when it isn't the current one. */
export function shortDateLabel(ms: number, nowMs: number): string | null {
  if (!Number.isFinite(ms)) return null;
  const d = new Date(ms);
  const base = `${DAYS_SHORT[d.getDay()]}, ${d.getDate()} ${MONTHS_SHORT[d.getMonth()]}`;
  return d.getFullYear() === new Date(nowMs).getFullYear()
    ? base
    : `${base} ${d.getFullYear()}`;
}

/** "December 2026": the History list's section headers. */
export function monthTitle(ms: number): string {
  const d = new Date(ms);
  return `${MONTHS_LONG[d.getMonth()]} ${d.getFullYear()}`;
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

/** "12:05" or "1:02:05" for the live workout clock. */
export function workoutClock(startedMs: number, nowMs: number): string {
  if (!Number.isFinite(startedMs)) return "0:00";
  const total = Math.max(0, Math.floor((nowMs - startedMs) / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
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

/** Who reacted, from detail reactions: "Mira", "Mira and Jun", "Mira, Jun and Sam". */
export function reactorNames(
  reactions: readonly { displayName: string | null }[],
): string {
  const names = reactions.map((r) => r.displayName?.trim() || "Friend");
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}
