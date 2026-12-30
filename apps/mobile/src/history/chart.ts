// Geometry and metric choice for the exercise progress chart. Pure, so vitest runs it in Node.
import {
  type ExerciseProgressPoint,
  formatWeight,
  type WeightUnit,
} from "@lite/core";
import { clockLabel, distanceLabel } from "../friends/logic";
import { volumeLabel } from "../friends/stats";
import { roundOneRm } from "./logic";

export type ProgressMetric =
  "oneRm" | "weight" | "volume" | "reps" | "duration" | "distance";

export const METRIC_LABELS: Record<ProgressMetric, string> = {
  oneRm: "Estimated max",
  weight: "Weight",
  volume: "Volume",
  reps: "Reps",
  duration: "Time",
  distance: "Distance",
};

const ORDER: readonly ProgressMetric[] = [
  "oneRm",
  "weight",
  "volume",
  "reps",
  "duration",
  "distance",
];

/** One session's value for a metric, or null when that session has none. */
export function metricValue(
  point: ExerciseProgressPoint,
  metric: ProgressMetric,
): number | null {
  const v = (() => {
    switch (metric) {
      case "oneRm":
        return point.bestOneRmG;
      case "weight":
        return point.bestWeightG;
      case "volume":
        return point.totalVolumeG;
      case "reps":
        return point.bestReps;
      case "duration":
        return point.bestDurationS;
      case "distance":
        return point.bestDistanceM;
    }
  })();
  if (v === null || !Number.isFinite(v)) return null;
  // Core gives a weight of 0 or less only for an assisted exercise: no help, or help.
  return v > 0 || metric === "weight" ? v : null;
}

/**
 * The metrics worth a chip for these sessions, in a fixed order. A weighted
 * lift gets estimated max, weight and volume; reps only show when nothing heavier
 * does, so a bench press doesn't offer a reps chart. With help the reps still
 * tell something, and weight only does once some session had help.
 */
export function availableMetrics(
  points: readonly ExerciseProgressPoint[],
): ProgressMetric[] {
  const has = (m: ProgressMetric) =>
    points.some((p) => metricValue(p, m) !== null);
  const some = (test: (g: number) => boolean) =>
    points.some((p) => p.bestWeightG !== null && test(p.bestWeightG));
  const weighted = some((g) => g > 0);
  return ORDER.filter((m) => {
    if (m === "reps" && weighted) return false;
    if (m === "weight" && !some((g) => g !== 0)) return false;
    return has(m);
  });
}

/** A metric's value in the viewer's unit: "102.5 kg", "12 reps", "2:05", "5.25 km". */
export function formatMetric(
  value: number,
  metric: ProgressMetric,
  unit: WeightUnit,
): string {
  switch (metric) {
    case "oneRm":
      // Epley's decimals aren't real precision.
      return formatWeight(roundOneRm(value, unit) ?? value, unit);
    case "weight":
      return value === 0 ? "No help" : formatWeight(value, unit);
    case "volume":
      return volumeLabel(value, unit) ?? `0 ${unit}`;
    case "reps":
      return `${value} ${value === 1 ? "rep" : "reps"}`;
    case "duration":
      return clockLabel(value);
    case "distance":
      return distanceLabel(value);
  }
}

/**
 * `formatMetric` for the narrow axis, which has no room for the word "help". The headline has it.
 * With help on the chart too, added weight gets a plus.
 */
export function axisLabel(
  value: number,
  metric: ProgressMetric,
  unit: WeightUnit,
  helped: boolean,
): string {
  if (metric !== "weight") return formatMetric(value, metric, unit);
  const plus = helped && value > 0 ? "+" : "";
  return `${plus}${formatWeight(Math.abs(value), unit)}`;
}

export interface PlotPoint {
  /** Index into the input points. */
  index: number;
  x: number;
  y: number;
  value: number;
}

export interface Segment {
  /** Left and top of the unrotated line, so its centre sits between the two points. */
  left: number;
  top: number;
  length: number;
  /** Radians. */
  angle: number;
}

export interface ChartLayout {
  points: PlotPoint[];
  segments: Segment[];
  min: number;
  max: number;
  /** Index of the highest value, for the "best" marker. */
  bestIndex: number | null;
}

/**
 * Places sessions in a `width` × `height` box, x by time and y by value. The
 * value range gets 12% headroom each way so the line never touches the edges.
 * Sessions without a value for the metric are skipped.
 */
export function layoutChart(
  input: readonly { timeMs: number; value: number | null }[],
  width: number,
  height: number,
  inset = 8,
  thickness = 2,
): ChartLayout {
  const valid = input
    .map((p, index) => ({ ...p, index }))
    .filter(
      (p): p is { timeMs: number; value: number; index: number } =>
        p.value !== null && Number.isFinite(p.timeMs),
    );
  if (valid.length === 0 || width <= 0 || height <= 0)
    return { points: [], segments: [], min: 0, max: 0, bestIndex: null };

  const values = valid.map((p) => p.value);
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  const spread = hi - lo || Math.max(Math.abs(hi) * 0.1, 1);
  const pad = spread * 0.12;
  // Neither end passes 0: a weight doesn't turn into help, nor help into a weight.
  const min = lo >= 0 ? Math.max(0, lo - pad) : lo - pad;
  const max = hi <= 0 ? Math.min(0, hi + pad) : hi + pad;
  const t0 = valid[0]?.timeMs ?? 0;
  const t1 = valid.at(-1)?.timeMs ?? 0;
  const span = t1 - t0;
  const innerW = Math.max(0, width - inset * 2);
  const innerH = Math.max(0, height - inset * 2);

  const points: PlotPoint[] = valid.map((p, i) => {
    // Sessions on one instant (or a single session) spread evenly instead.
    const fx =
      span > 0
        ? (p.timeMs - t0) / span
        : valid.length === 1
          ? 0.5
          : i / (valid.length - 1);
    const fy = max > min ? (p.value - min) / (max - min) : 0.5;
    return {
      index: p.index,
      x: inset + fx * innerW,
      y: inset + (1 - fy) * innerH,
      value: p.value,
    };
  });

  const segments: Segment[] = [];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    if (!a || !b) continue;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const length = Math.sqrt(dx * dx + dy * dy);
    segments.push({
      left: (a.x + b.x) / 2 - length / 2,
      top: (a.y + b.y) / 2 - thickness / 2,
      length,
      angle: Math.atan2(dy, dx),
    });
  }

  let bestIndex: number | null = null;
  let best = Number.NEGATIVE_INFINITY;
  for (const p of points) {
    // Ties go to the latest session, the one the lifter remembers.
    if (p.value >= best) {
      best = p.value;
      bestIndex = p.index;
    }
  }
  return { points, segments, min, max, bestIndex };
}

/** Change from the first to the last session in range, as a signed percentage. Null with under two values, or with help in them. */
export function rangeChange(values: readonly (number | null)[]): number | null {
  const shown = values.filter((v): v is number => v !== null);
  if (shown.some((v) => v <= 0)) return null;
  const first = shown[0];
  const last = shown.at(-1);
  if (shown.length < 2 || first === undefined || last === undefined)
    return null;
  return ((last - first) / first) * 100;
}

/** How much less or more help the last session in range had than the first, "10 kg less help". Null without help in both. */
export function helpChange(
  values: readonly (number | null)[],
  unit: WeightUnit,
): { text: string; worse: boolean } | null {
  const shown = values.filter((v): v is number => v !== null);
  const first = shown[0];
  const last = shown.at(-1);
  if (first === undefined || last === undefined || first === last) return null;
  if (first > 0 || last > 0) return null;
  const worse = last < first;
  const size = formatWeight(Math.abs(last - first), unit);
  return { text: `${size} ${worse ? "more" : "less"} help`, worse };
}
