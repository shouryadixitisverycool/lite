// Pure rules for the finished workout's summary (UI v1 spec, "Finish"). Free of React Native so vitest runs them in Node.
import {
  type ExercisePrBests,
  emptyExercisePrBests,
  formatWeight,
  gramsToUnit,
  lastLoggedAt,
  mergeMetricsIntoBest,
  type PrKind,
  type RepsRecord,
  repsRecord,
  type Sides,
  setPrMetrics,
  type WeightUnit,
} from "@lite/core";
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

/**
 * The best of each metric over logged sets, as core's detector counts them.
 * `sides` is the entry's `effectiveSides` and only counts toward volume.
 */
export function bestsOf(
  sets: readonly Parameters<typeof setPrMetrics>[0][],
  sides: Sides,
  assisted: boolean,
): ExercisePrBests {
  const best = emptyExercisePrBests();
  for (const set of sets)
    mergeMetricsIntoBest(best, setPrMetrics(set, sides, assisted));
  return best;
}

type EarnedSet = Parameters<typeof setPrMetrics>[0] & {
  prKinds: readonly string[];
};

/**
 * The reps record that `own`, one entry of an assisted exercise, earned with the least help. The
 * set it beat can be from the same workout, so this goes through `sets`, the exercise's logged
 * sets from every entry, in the order they were logged.
 */
export function earnedReps(
  sets: readonly EarnedSet[],
  before: ExercisePrBests,
  own: readonly EarnedSet[] = sets,
): RepsRecord | null {
  const best = { ...before };
  const at = (set: EarnedSet) => Date.parse(lastLoggedAt(set) ?? "");
  const earned: RepsRecord[] = [];
  for (const set of [...sets].sort((a, b) => at(a) - at(b))) {
    const metrics = setPrMetrics(set, 1, true);
    const record =
      own.includes(set) && set.prKinds.includes("reps")
        ? repsRecord(metrics, best)
        : null;
    if (record) earned.push(record);
    mergeMetricsIntoBest(best, metrics);
  }
  const least = Math.max(...earned.map((r) => r.weightG));
  // Several with the same help are one row, from the first one's old best to the last one's reps.
  const [first, ...more] = earned.filter((r) => r.weightG === least);
  return first ? { ...first, reps: more.at(-1)?.reps ?? first.reps } : null;
}

export interface RecordRow {
  kind: PrKind;
  label: string;
  /** The old best, or null when there was none. */
  before: string | null;
  after: string;
  unit: string;
}

/**
 * One before/after row per record kind the workout's sets set (spec call 19).
 * Volume uses the measure core's detector compared, or a split set after an even
 * one on a x1 exercise would show twice the gain. `earned` is an assisted
 * exercise's `earnedReps`.
 */
export function recordRows(
  kinds: readonly string[],
  before: ExercisePrBests,
  after: ExercisePrBests,
  unit: WeightUnit,
  earned: RepsRecord | null = null,
): RecordRow[] {
  const show = (kind: PrKind, v: number | null): string | null => {
    if (v === null) return null;
    if (kind === "reps") return String(v);
    if (kind === "duration") return timeLabel(v);
    if (kind === "oneRm") return String(Math.round(gramsToUnit(v / 30, unit)));
    if (kind === "volume") return thousands(gramsToUnit(v, unit));
    return String(gramsToUnit(v, unit));
  };
  /** A weight of help beside one without: "20 help" and "no help". On its own the row's unit says it. */
  const helped = (g: number | null): string | null =>
    g === null
      ? null
      : g === 0
        ? "no help"
        : `${gramsToUnit(Math.abs(g), unit)}${g < 0 ? "\u00a0help" : ""}`;
  const helpRow = (kind: PrKind): RecordRow | null => {
    if (kind === "weight") {
      const [was, now] = [before.weight, after.weight];
      if (now === null || (now > 0 && (was ?? 0) >= 0)) return null;
      const both = now < 0 && (was === null || was < 0);
      return {
        kind,
        label: "Help",
        before: both ? show(kind, was && Math.abs(was)) : helped(was),
        after: (both ? show(kind, Math.abs(now)) : helped(now)) ?? "",
        unit: now === 0 ? "" : both ? `${unit} help` : unit,
      };
    }
    if (kind !== "reps" || !earned) return null;
    return {
      kind,
      label:
        earned.weightG < 0
          ? `Reps, ${formatWeight(earned.weightG, unit)}`
          : "Reps",
      before: String(earned.before),
      after: String(earned.reps),
      unit: earned.reps === 1 ? "rep" : "reps",
    };
  };
  const bothSides = before.hasSplitSet || after.hasSplitSet;
  const bestFor = (best: ExercisePrBests, kind: PrKind) =>
    kind === "volume" && bothSides ? best.bothSidesVolume : best[kind];
  return SHOWN.flatMap((kind) => {
    if (!kinds.includes(kind)) return [];
    const row = helpRow(kind);
    if (row) return [row];
    // An old mark with no gain behind it.
    if (kind === "reps" && (after.reps ?? 0) <= (before.reps ?? 0)) return [];
    const now = show(kind, bestFor(after, kind));
    if (now === null) return [];
    return [
      {
        kind,
        label: LABELS[kind] ?? kind,
        before: show(kind, bestFor(before, kind)),
        after: now,
        unit:
          kind === "reps"
            ? now === "1"
              ? "rep"
              : "reps"
            : kind === "duration"
              ? ""
              : unit,
      },
    ];
  });
}
