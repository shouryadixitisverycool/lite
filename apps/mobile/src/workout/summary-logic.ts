// Pure rules for the finished workout's summary (UI v1 spec, "Finish"). Free of React Native so vitest runs them in Node.
import {
  type ExercisePrBests,
  gramsToUnit,
  type PrKind,
  type Sides,
  setVolumeG,
  type WeightUnit,
} from "@lite/core";
import type { SetTime, WeightReps } from "./logic";
import { timeLabel } from "./stopwatch";

const MONTHS = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");

/** "19:05". Local time, 24-hour like the rest of the app. */
export function clockTime(ms: number): string {
  const d = new Date(ms);
  return `${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/**
 * "19:00 to 19:41", or "21 Dec 19:00 to 22 Dec 19:18" when the workout ran
 * past midnight, so a workout left open overnight doesn't read as 18 minutes.
 */
export function timeRange(startMs: number, endMs: number): string {
  const s = new Date(startMs);
  const e = new Date(endMs);
  if (s.toDateString() === e.toDateString())
    return `${clockTime(startMs)} to ${clockTime(endMs)}`;
  const day = (d: Date) => `${d.getDate()} ${MONTHS[d.getMonth()]}`;
  return `${day(s)} ${clockTime(startMs)} to ${day(e)} ${clockTime(endMs)}`;
}

/** Whole minutes from start to finish, never negative. */
export const minutesBetween = (startMs: number, endMs: number) =>
  Math.max(0, Math.round((endMs - startMs) / 60_000));

/** How many ticks each ring of the hour dial lights: the first hour outside, the second inside (spec call 17). */
export const dialLaps = (minutes: number): [number, number] => [
  Math.min(60, minutes),
  Math.min(60, Math.max(0, minutes - 60)),
];

/** The number in the dial's middle and the word under it: "41" and "min", or "1:13" and "hours" from an hour up. */
export function dialCentre(minutes: number): { value: string; unit: string } {
  if (minutes < 60) return { value: String(minutes), unit: "min" };
  const m = String(minutes % 60).padStart(2, "0");
  return { value: `${Math.floor(minutes / 60)}:${m}`, unit: "hours" };
}

/** "4,720". Hermes' Intl support varies by build, so no toLocaleString. */
export const thousands = (n: number) =>
  String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");

/** The record kinds the summary draws, in core's order. Distance has no UI yet. */
const SHOWN: readonly PrKind[] = [
  "weight",
  "oneRm",
  "volume",
  "reps",
  "duration",
];
const LABELS: Record<string, string> = {
  weight: "Weight",
  oneRm: "Estimated max",
  volume: "Set volume",
  reps: "Reps",
  duration: "Time",
};

/** The best of each metric over logged sets, in core's units (`oneRm` is grams × 30 Epley, see `ExercisePrBests`). `sides` is the entry's `effectiveSides` and only counts toward volume. */
export function bestsOf(
  sets: readonly (WeightReps & Partial<SetTime>)[],
  sides: Sides,
): ExercisePrBests {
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
    volume: max(wr.map((s) => setVolumeG(s, sides))),
    reps: max(sets.flatMap((s) => (s.reps && s.reps > 0 ? [s.reps] : []))),
    duration: max(sets.flatMap((s) => (s.durationS ? [s.durationS] : []))),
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
    if (kind === "duration") return timeLabel(v);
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
        unit: kind === "reps" ? "reps" : kind === "duration" ? "" : unit,
      },
    ];
  });
}
