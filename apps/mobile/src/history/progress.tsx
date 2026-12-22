import type {
  ExerciseProgressRange,
  ExerciseProgressResult,
  WeightUnit,
} from "@lite/core";
import { useMemo, useRef, useState } from "react";
import { Pressable, View } from "react-native";
import { countLabel } from "@/friends/stats";
import { Detents } from "@/iron/kit";
import { loadColor } from "@/iron/load";
import { usePan } from "@/iron/use-pan";
import { Haptic } from "@/ui/haptic";
import { Text, themedStyles, useColors } from "@/ui/theme";
import {
  availableMetrics,
  formatMetric,
  METRIC_LABELS,
  metricValue,
  type ProgressMetric,
} from "./chart";
import { axisDateLabel } from "./logic";

const RANGES: readonly { value: ExerciseProgressRange; label: string }[] = [
  { value: "3m", label: "3M" },
  { value: "6m", label: "6M" },
  { value: "1y", label: "1Y" },
  { value: "all", label: "All" },
];
const HEIGHT = 132;
/** The page's side padding, where the chart starts. */
const GUTTER = 20;
/** More columns than this can't be told apart by a thumb. */
const MAX_COLUMNS = 48;

/**
 * Every session as a column, coloured by the plate that day's weight took.
 * Drag across it: the number, the date and the equipment above all follow.
 */
export function Progress({
  progress,
  range,
  onRange,
  unit,
  onScrub,
}: {
  progress: ExerciseProgressResult;
  range: ExerciseProgressRange;
  onRange: (range: ExerciseProgressRange) => void;
  unit: WeightUnit;
  /** The weight of the session under the thumb, or null when it lets go. */
  onScrub: (grams: number | null) => void;
}) {
  const styles = useStyles();
  const c = useColors();
  const [picked, setPicked] = useState<ProgressMetric | null>(null);
  const [at, setAt] = useState<number | null>(null);
  const [width, setWidth] = useState(0);
  const metrics = availableMetrics(progress.points);
  const metric =
    picked !== null && metrics.includes(picked) ? picked : metrics[0];
  const cols = useMemo(
    () =>
      metric
        ? progress.points
            .map((p) => ({ p, v: metricValue(p, metric) }))
            .filter((x): x is { p: typeof x.p; v: number } => x.v !== null)
            .slice(-MAX_COLUMNS)
        : [],
    [progress.points, metric],
  );
  const values = cols.map((x) => x.v);
  const hi = Math.max(...values, 0);
  const lo = Math.min(...values, hi);
  const best = values.lastIndexOf(hi);
  // Start the columns a little under the lowest, so change shows without lying about which is higher.
  const base = Math.max(0, lo - (hi - lo) * 0.6 - hi * 0.04);
  const last = useRef(-1);
  // Another range has other columns, so the picked one is gone.
  const unpick = () => {
    last.current = -1;
    setAt(null);
    onScrub(null);
  };
  const show = (i: number) => {
    const n = Math.min(cols.length - 1, Math.max(0, i));
    if (n === last.current) return;
    last.current = n;
    Haptic.tick();
    setAt(n);
    onScrub(cols[n]?.p.bestWeightG ?? null);
  };
  const indexAt = (x: number) =>
    Math.floor(((x - GUTTER) / Math.max(1, width)) * cols.length);
  const pan = usePan({
    axis: "x",
    onMove: ({ x }) => show(indexAt(x)),
    onEnd: unpick,
  });
  const here = cols[at ?? cols.length - 1] ?? cols.at(-1);
  const step = width / Math.max(1, cols.length);
  return (
    <View style={styles.wrap}>
      {metric && here ? (
        <>
          <View style={styles.head} accessibilityLiveRegion="polite">
            <Text style={styles.value}>
              {formatMetric(here.v, metric, unit)}
            </Text>
            <Text style={styles.date}>
              {axisDateLabel(Date.parse(here.p.startedAt))}
            </Text>
          </View>
          <View
            {...pan}
            style={styles.chart}
            onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
            accessible
            accessibilityRole="adjustable"
            accessibilityLabel={`${METRIC_LABELS[metric]} over ${countLabel(cols.length, "session")}, best ${formatMetric(hi, metric, unit)}`}
            accessibilityValue={{
              text: `${formatMetric(here.v, metric, unit)}, ${axisDateLabel(Date.parse(here.p.startedAt))}`,
            }}
            accessibilityActions={[
              { name: "increment" },
              { name: "decrement" },
            ]}
            onAccessibilityAction={(e) =>
              show(
                (at ?? cols.length - 1) +
                  (e.nativeEvent.actionName === "increment" ? 1 : -1),
              )
            }
          >
            {cols.map(({ p, v }, i) => {
              const h =
                hi > base ? ((v - base) / (hi - base)) * (HEIGHT - 8) : 40;
              const on = i === (at ?? cols.length - 1);
              return (
                <Pressable
                  key={p.workoutId}
                  accessible={false}
                  onPress={() => show(i)}
                  style={{
                    width: step,
                    alignItems: "center",
                    justifyContent: "flex-end",
                    height: HEIGHT,
                  }}
                >
                  <View
                    style={{
                      width: Math.max(2, Math.min(26, step - 3)),
                      height: Math.max(6, h),
                      borderRadius: 2,
                      opacity: at === null || on ? 1 : 0.45,
                      backgroundColor:
                        i === best
                          ? c.pr
                          : p.bestWeightG
                            ? loadColor(p.bestWeightG, unit)
                            : c.text,
                    }}
                  />
                </Pressable>
              );
            })}
            <View style={styles.floor} />
          </View>
        </>
      ) : (
        <View style={styles.none}>
          <Text style={styles.date}>
            {progress.summary.totalSessions > 0 ? "Nothing in this range" : "–"}
          </Text>
        </View>
      )}
      <Detents
        label="Time range"
        options={RANGES}
        value={range}
        onChange={(r) => {
          unpick();
          onRange(r);
        }}
      />
      {metrics.length > 1 && metric && (
        <Detents
          label="Measure"
          value={metric}
          options={metrics.map((m) => ({ value: m, label: METRIC_LABELS[m] }))}
          onChange={setPicked}
        />
      )}
    </View>
  );
}

const useStyles = themedStyles((c) => ({
  wrap: { gap: 10 },
  head: { flexDirection: "row", alignItems: "baseline", gap: 12 },
  value: { fontSize: 46, lineHeight: 50, fontWeight: "800" },
  date: { fontSize: 20, color: c.muted },
  chart: { height: HEIGHT + 4, flexDirection: "row", alignItems: "flex-end" },
  floor: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    height: 4,
    borderRadius: 2,
    backgroundColor: c.secondary,
  },
  none: { height: HEIGHT, alignItems: "center", justifyContent: "center" },
}));
