// One line for one lift. Drag along it: each session ticks past and the number
// on top follows your finger.
import type { ExerciseProgressPoint, WeightUnit } from "@lite/core";
import { useMemo, useRef, useState } from "react";
import { Dimensions, PanResponder, StyleSheet, View } from "react-native";
import Svg, { Circle, Line, Path } from "react-native-svg";
import { countLabel } from "@/friends/stats";
import {
  formatMetric,
  layoutChart,
  METRIC_LABELS,
  metricValue,
  type ProgressMetric,
  rangeChange,
} from "@/history/chart";
import { shortDateLabel, signed } from "@/history/logic";
import { HEAT } from "@/stage/people";
import { Haptic } from "@/ui/haptic";
import { Icon } from "@/ui/icon";
import { T, useRoom } from "@/ui/kit";

const HEIGHT = 150;

export function ProgressLine({
  points,
  metric,
  unit,
  nowMs,
}: {
  points: readonly ExerciseProgressPoint[];
  metric: ProgressMetric;
  unit: WeightUnit;
  nowMs: number;
}) {
  const room = useRoom();
  // A close guess until layout, so the first frame has its number.
  const [width, setWidth] = useState(() => Dimensions.get("window").width - 36);
  const [at, setAt] = useState<number | null>(null);
  const values = useMemo(
    () =>
      points.map((p) => ({
        timeMs: Date.parse(p.startedAt),
        value: metricValue(p, metric),
      })),
    [points, metric],
  );
  const chart = useMemo(
    () => layoutChart(values, width, HEIGHT, 12),
    [values, width],
  );
  const live = useRef({ chart, at });
  live.current = { chart, at };
  const move = (x: number) => {
    const all = live.current.chart.points;
    let near = all[0];
    for (const p of all)
      if (near && Math.abs(p.x - x) < Math.abs(near.x - x)) near = p;
    if (!near || near.index === live.current.at) return;
    if (near.index === live.current.chart.bestIndex) Haptic.click();
    else Haptic.tick();
    setAt(near.index);
  };
  const moveRef = useRef(move);
  moveRef.current = move;
  const pan = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: (_, g) => Math.abs(g.dx) > Math.abs(g.dy),
      onPanResponderTerminationRequest: (_, g) =>
        Math.abs(g.dy) > Math.abs(g.dx),
      onPanResponderGrant: (e) => moveRef.current(e.nativeEvent.locationX),
      onPanResponderMove: (e) => moveRef.current(e.nativeEvent.locationX),
    }),
  ).current;

  const last = chart.points.at(-1);
  const shown = chart.points.find((p) => p.index === at) ?? last;
  const best = chart.points.find((p) => p.index === chart.bestIndex);
  const change = rangeChange(values.map((v) => v.value));
  const line = chart.points
    .map((p, i) => `${i === 0 ? "M" : "L"}${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
    .join("");
  const when = shown
    ? shortDateLabel(values[shown.index]?.timeMs ?? Number.NaN, nowMs)
    : null;
  const step = (d: -1 | 1) => {
    const i = chart.points.findIndex((p) => p.index === shown?.index);
    const p = chart.points[i + d];
    if (p) move(p.x);
  };
  return (
    <View style={{ gap: 8 }}>
      <View style={styles.head}>
        <View style={{ flex: 1 }}>
          <T
            as="huge"
            numberOfLines={1}
            style={{ fontSize: 46, lineHeight: 50 }}
          >
            {shown ? formatMetric(shown.value, metric, unit) : "–"}
          </T>
          <View style={styles.when}>
            {shown && shown.index === chart.bestIndex && (
              <Icon name="peak" size={18} color={room.heatInk} weight={3} />
            )}
            <T as="small" tone="soft">
              {[METRIC_LABELS[metric], when].filter(Boolean).join("  ")}
            </T>
          </View>
        </View>
        {change !== null && (
          <T
            as="title"
            accessibilityLabel={`${signed(Math.round(change), (p) => `${p}%`)} over this range`}
          >
            {signed(Math.round(change), (p) => `${p}%`)}
          </T>
        )}
      </View>
      <View
        {...pan.panHandlers}
        onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
        style={{ height: HEIGHT }}
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel={`${METRIC_LABELS[metric]} over ${countLabel(chart.points.length, "session")}${best ? `, best ${formatMetric(best.value, metric, unit)}` : ""}`}
        accessibilityValue={{
          text: shown
            ? `${formatMetric(shown.value, metric, unit)}, ${when ?? ""}`
            : "",
        }}
        accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
        onAccessibilityAction={(e) =>
          step(e.nativeEvent.actionName === "increment" ? 1 : -1)
        }
      >
        {width > 0 && (
          <View style={{ pointerEvents: "none" }}>
            <Svg width={width} height={HEIGHT}>
              {last && chart.points[0] && (
                <Path
                  d={`${line}L${last.x} ${HEIGHT}L${chart.points[0].x} ${HEIGHT}Z`}
                  fill={room.pad}
                />
              )}
              <Path
                d={line}
                stroke={room.ink}
                strokeWidth={4}
                strokeLinejoin="round"
                strokeLinecap="round"
                fill="none"
              />
              {best && <Circle cx={best.x} cy={best.y} r={7} fill={HEAT} />}
              {shown && (
                <Line
                  x1={shown.x}
                  x2={shown.x}
                  y1={shown.y}
                  y2={HEIGHT}
                  stroke={room.ink}
                  strokeWidth={2}
                />
              )}
              {shown && (
                <Circle
                  cx={shown.x}
                  cy={shown.y}
                  r={9}
                  fill={shown.index === chart.bestIndex ? HEAT : room.floor}
                  stroke={room.ink}
                  strokeWidth={4}
                />
              )}
            </Svg>
          </View>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  head: { flexDirection: "row", alignItems: "flex-start", gap: 12 },
  when: { flexDirection: "row", alignItems: "center", gap: 5 },
});
