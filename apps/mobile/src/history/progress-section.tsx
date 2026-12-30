import {
  type ExerciseProgressRange,
  type ExerciseProgressResult,
  formatWeight,
  type WeightUnit,
} from "@lite/core";
import { useState } from "react";
import { View } from "react-native";
import { Segmented } from "@/friends/components";
import { countLabel, groupDigits } from "@/friends/stats";
import { Chip } from "@/ui/chip";
import { Text, themedStyles } from "@/ui/theme";
import {
  availableMetrics,
  formatMetric,
  METRIC_LABELS,
  type ProgressMetric,
} from "./chart";
import { ProgressChart } from "./components";
import { compactVolume, roundOneRm, spaceUnit, weightOrDash } from "./logic";

// The four ranges from Ischys (docs/UI.md, "Progress").
const RANGES: readonly { value: ExerciseProgressRange; label: string }[] = [
  { value: "3m", label: "3M" },
  { value: "6m", label: "6M" },
  { value: "1y", label: "1Y" },
  { value: "all", label: "All" },
];

const RANGE_NAMES: Record<ExerciseProgressRange, string> = {
  "3m": "the last 3 months",
  "6m": "the last 6 months",
  "1y": "the last year",
  all: "all time",
};

/** All-time bests and one chart for an exercise, on its detail screen. */
export function ExerciseProgress({
  progress,
  range,
  onRange,
  unit,
  nowMs,
  name,
}: {
  progress: ExerciseProgressResult;
  range: ExerciseProgressRange;
  onRange: (range: ExerciseProgressRange) => void;
  unit: WeightUnit;
  nowMs: number;
  name: string;
}) {
  const styles = useStyles();
  const [picked, setPicked] = useState<ProgressMetric | null>(null);
  const { summary, points } = progress;

  if (summary.totalSessions === 0) {
    return (
      <View style={styles.summary}>
        <Text role="heading" accessibilityRole="header">
          Progress
        </Text>
        <Text style={styles.emptyTitle}>No sessions yet</Text>
        <Text role="small">
          Log {name} in a workout and your bests and a progress chart show up
          here.
        </Text>
      </View>
    );
  }

  const metrics = availableMetrics(points);
  const metric =
    picked !== null && metrics.includes(picked) ? picked : metrics[0];
  const best = summary.bestWeightG;
  const weighted = summary.bestOneRmG !== null || (best !== null && best > 0);
  const helped = !weighted && best !== null;
  // With a weight or a distance, a longer time isn't a better one.
  const bestTimeS =
    !weighted && !helped && summary.bestDistanceM === null
      ? summary.bestDurationS
      : null;
  const cards = [
    ...(weighted
      ? [
          {
            label: "Best estimated max",
            value: weightOrDash(roundOneRm(summary.bestOneRmG, unit), unit),
          },
          {
            label: "Best weight",
            value: weightOrDash(best, unit),
          },
          {
            label: "Best set volume",
            value:
              summary.bestSetVolumeG !== null
                ? compactVolume(summary.bestSetVolumeG, unit)
                : "–",
          },
        ]
      : []),
    ...(helped
      ? [
          {
            label: "Least help",
            value: best < 0 ? formatWeight(-best, unit) : "None",
          },
        ]
      : []),
    ...(bestTimeS !== null
      ? [
          {
            label: "Best time",
            value: formatMetric(bestTimeS, "duration", unit),
          },
        ]
      : []),
    { label: "Sessions", value: groupDigits(summary.totalSessions) },
  ];

  return (
    <View style={styles.section}>
      <View style={styles.summary}>
        <Text role="heading" accessibilityRole="header">
          Progress
        </Text>
        <View style={styles.cards}>
          {cards.map((c) => (
            <View
              key={c.label}
              style={styles.stat}
              accessible
              accessibilityLabel={`${c.label}: ${c.value}`}
            >
              <Text role="date" numberOfLines={1} adjustsFontSizeToFit>
                {spaceUnit(c.value)}
              </Text>
              <Text role="small">{c.label}</Text>
            </View>
          ))}
        </View>
      </View>
      <View style={styles.trend}>
        <View style={styles.controls}>
          <Segmented
            label="Time range"
            options={RANGES}
            value={range}
            onChange={onRange}
          />
          {metrics.length > 1 && (
            <View style={styles.metrics}>
              {metrics.map((m) => (
                <Chip
                  key={m}
                  label={METRIC_LABELS[m]}
                  selected={m === metric}
                  onPress={() => setPicked(m)}
                />
              ))}
            </View>
          )}
        </View>
        {metric && points.length > 0 ? (
          <ProgressChart
            points={points}
            metric={metric}
            unit={unit}
            nowMs={nowMs}
          />
        ) : (
          <View>
            <Text role="small">
              {points.length > 0
                ? // Sessions in range, but only warm-ups: nothing counts toward a chart.
                  `Only warm-up sets in ${RANGE_NAMES[range]}, so there's nothing to chart yet.`
                : `No sessions in ${RANGE_NAMES[range]}. Pick a longer range to see all ${countLabel(summary.totalSessions, "session")}.`}
            </Text>
          </View>
        )}
      </View>
    </View>
  );
}

const useStyles = themedStyles(() => ({
  // The range changes only the chart, so the controls sit closer to it than to the all-time bests.
  section: { gap: 24 },
  summary: { gap: 12 },
  trend: { gap: 16 },
  controls: { gap: 12 },
  emptyTitle: { fontWeight: "600" },
  cards: { flexDirection: "row", flexWrap: "wrap", rowGap: 12, columnGap: 16 },
  stat: { flexGrow: 1, flexBasis: "40%" },
  metrics: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
}));
