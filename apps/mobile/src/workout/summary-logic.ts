// Pure rules for the finish summary and history (spec, "Finish" and "History"). Free of React Native so vitest runs them in Node.
import {
  type ExercisePrBests,
  gramsToUnit,
  type PrKind,
  type WeightUnit,
} from "@lite/core";
import { lastTimeLabel, type WeightReps } from "./logic";

const DAYS = "Sunday Monday Tuesday Wednesday Thursday Friday Saturday".split(
  " ",
);
const MONTHS =
  "January February March April May June July August September October November December".split(
    " ",
  );

/** "Wednesday 16 December". Local time. */
export function dateLabel(ms: number): string {
  const d = new Date(ms);
  return `${DAYS[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]}`;
}

/** "Wed". */
export const shortDay = (ms: number) =>
  (DAYS[new Date(ms).getDay()] ?? "").slice(0, 3);

/** "Saturday" within the past six days, else "12 Dec", for "155 kg more than Saturday". */
export function sinceLabel(thenMs: number, nowMs: number): string {
  const short = lastTimeLabel(thenMs, nowMs);
  return short.includes(" ")
    ? short
    : (DAYS[new Date(thenMs).getDay()] ?? short);
}

/** "19:05". Local time, 24-hour like the rest of the app. */
export function clockTime(ms: number): string {
  const d = new Date(ms);
  return `${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/** Whole minutes from start to finish, never negative. */
export const minutesBetween = (startMs: number, endMs: number) =>
  Math.max(0, Math.round((endMs - startMs) / 60_000));

/** How many ticks each ring of the hour dial lights: the first hour outside, the second inside (spec call 17). */
export const dialLaps = (minutes: number): [number, number] => [
  Math.min(60, minutes),
  Math.min(60, Math.max(0, minutes - 60)),
];

/** "4,720". Hermes' Intl support varies by build, so no toLocaleString. */
export const thousands = (n: number) =>
  String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");

/** Weight times reps over the sets, in grams. A missing field counts as 0. */
export const volumeG = (sets: readonly WeightReps[]) =>
  sets.reduce((a, s) => a + (s.weightG ?? 0) * (s.reps ?? 0), 0);

/** "80 kg" when every set used one weight, "60 to 80 kg" otherwise, null with no weights (spec call 23). */
export function weightRange(
  sets: readonly WeightReps[],
  unit: WeightUnit,
): string | null {
  const ws = sets.flatMap((s) => (s.weightG === null ? [] : [s.weightG]));
  if (ws.length === 0) return null;
  const lo = gramsToUnit(Math.min(...ws), unit);
  const hi = gramsToUnit(Math.max(...ws), unit);
  return lo === hi ? `${hi} ${unit}` : `${lo} to ${hi} ${unit}`;
}

/** Local midnight of the Monday that starts `ms`'s week. */
export function weekStart(ms: number): number {
  const d = new Date(ms);
  return new Date(
    d.getFullYear(),
    d.getMonth(),
    d.getDate() - ((d.getDay() + 6) % 7),
  ).getTime();
}

/** "This week", "7 to 13 December", "30 November to 6 December", with the year when it isn't this year. */
export function weekLabel(startMs: number, nowMs: number): string {
  if (startMs === weekStart(nowMs)) return "This week";
  const s = new Date(startMs);
  const e = new Date(s.getFullYear(), s.getMonth(), s.getDate() + 6);
  const nowYear = new Date(nowMs).getFullYear();
  const endYear = e.getFullYear() === nowYear ? "" : ` ${e.getFullYear()}`;
  const startYear =
    s.getFullYear() === e.getFullYear() ? "" : ` ${s.getFullYear()}`;
  const start =
    s.getMonth() === e.getMonth() && !startYear
      ? `${s.getDate()}`
      : `${s.getDate()} ${MONTHS[s.getMonth()]}${startYear}`;
  return `${start} to ${e.getDate()} ${MONTHS[e.getMonth()]}${endYear}`;
}

/** Rows grouped by week, in the order given (newest first from the query). */
export function groupByWeek<T extends { startedAtMs: number }>(
  rows: readonly T[],
  nowMs: number,
): { title: string; data: T[] }[] {
  const groups: { start: number; title: string; data: T[] }[] = [];
  for (const row of rows) {
    const start = weekStart(row.startedAtMs);
    const last = groups.at(-1);
    if (last?.start === start) last.data.push(row);
    else groups.push({ start, title: weekLabel(start, nowMs), data: [row] });
  }
  return groups.map(({ title, data }) => ({ title, data }));
}

/** The record kinds the summary draws, in core's order. Duration and distance have no UI yet. */
const SHOWN: readonly PrKind[] = ["weight", "oneRm", "volume", "reps"];
const LABELS: Record<string, string> = {
  weight: "Weight",
  oneRm: "Estimated max",
  volume: "Set volume",
  reps: "Reps",
};

/** The best of each metric over logged sets, in core's units (`oneRm` is grams × 30 Epley, see `ExercisePrBests`). */
export function bestsOf(sets: readonly WeightReps[]): ExercisePrBests {
  const max = (xs: number[]) => (xs.length ? Math.max(...xs) : null);
  const w = sets.flatMap((s) => (s.weightG && s.weightG > 0 ? [s] : []));
  const wr = w.filter((s) => s.reps !== null && s.reps > 0);
  return {
    weight: max(w.map((s) => s.weightG ?? 0)),
    oneRm: max(
      wr.map((s) =>
        s.reps === 1
          ? (s.weightG ?? 0) * 30
          : (s.weightG ?? 0) * (30 + (s.reps ?? 0)),
      ),
    ),
    volume: max(wr.map((s) => (s.weightG ?? 0) * (s.reps ?? 0))),
    reps: max(sets.flatMap((s) => (s.reps && s.reps > 0 ? [s.reps] : []))),
    duration: null,
    distance: null,
  };
}

export interface RecordRow {
  kind: PrKind;
  label: string;
  /** The old best, or null when there was none. */
  before: string | null;
  after: string;
  unit: string;
}

/** One before/after row per record kind the workout's sets set (spec call 19). */
export function recordRows(
  kinds: readonly string[],
  before: ExercisePrBests,
  after: ExercisePrBests,
  unit: WeightUnit,
): RecordRow[] {
  const show = (kind: PrKind, v: number | null): string | null => {
    if (v === null) return null;
    if (kind === "reps") return String(v);
    if (kind === "oneRm") return String(Math.round(gramsToUnit(v / 30, unit)));
    if (kind === "volume") return thousands(gramsToUnit(v, unit));
    return String(gramsToUnit(v, unit));
  };
  return SHOWN.flatMap((kind) => {
    const now = show(kind, after[kind]);
    if (!kinds.includes(kind) || now === null) return [];
    return [
      {
        kind,
        label: LABELS[kind] ?? kind,
        before: show(kind, before[kind]),
        after: now,
        unit: kind === "reps" ? "reps" : unit,
      },
    ];
  });
}
