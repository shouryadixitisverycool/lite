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
  oneRm: "e1RM",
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
  return v !== null && Number.isFinite(v) && v > 0 ? v : null;
}

/**
 * The metrics worth a chip for these sessions, in a fixed order. A weighted
 * lift gets e1RM, weight and volume; reps only show when nothing heavier
 * does, so a bench press doesn't offer a reps chart.
 */
export function availableMetrics(
  points: readonly ExerciseProgressPoint[],
): ProgressMetric[] {
  const has = (m: ProgressMetric) =>
    points.some((p) => metricValue(p, m) !== null);
  const weighted = has("oneRm") || has("weight");
  return ORDER.filter((m) => {
    if (m === "reps" && weighted) return false;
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
      return formatWeight(value, unit);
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

/** Change from the first to the last session in range, as a signed percentage. Null with under two values. */
export function rangeChange(values: readonly (number | null)[]): number | null {
  const shown = values.filter((v): v is number => v !== null && v > 0);
  const first = shown[0];
  const last = shown.at(-1);
  if (shown.length < 2 || first === undefined || last === undefined)
    return null;
  return ((last - first) / first) * 100;
}
