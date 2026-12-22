import type {
  ExerciseProgressPoint,
  SelfWorkoutSummary,
  WeightUnit,
} from "@lite/core";
import { useState } from "react";
import { type LayoutChangeEvent, Pressable, View } from "react-native";
import { durationLabel } from "@/friends/logic";
import { countLabel, muscleTags, volumeLabel } from "@/friends/stats";
import { Text, themedStyles } from "@/ui/theme";
import {
  formatMetric,
  layoutChart,
  METRIC_LABELS,
  metricValue,
  type ProgressMetric,
  rangeChange,
} from "./chart";
import {
  axisDateLabel,
  type DeltaItem,
  shortDateLabel,
  signed,
  type WeekDay,
} from "./logic";

/** "3 weeks" streak, with the best one beside it (Ischys). */
export function StreakPill({
  current,
  longest,
}: {
  current: number;
  longest: number;
}) {
  const styles = useStyles();
  const on = current > 0;
  return (
    <View
      style={[styles.streak, on && styles.streakOn]}
      accessible
      accessibilityLabel={`Weekly streak: ${countLabel(current, "week")}. Best: ${countLabel(longest, "week")}.`}
    >
      <Text style={[styles.streakValue, on && styles.streakOnText]}>
        {current}
      </Text>
      <Text style={[styles.streakText, on && styles.streakOnText]}>
        week streak
      </Text>
      {longest > 0 && (
        <Text style={[styles.streakBest, on && styles.streakOnText]}>
          · best {longest}
        </Text>
      )}
    </View>
  );
}

/** Monday to Sunday. Trained days fill in; today gets a ring (GymMane). */
export function WeekStrip({ days }: { days: readonly WeekDay[] }) {
  const styles = useStyles();
  const trained = days.filter((d) => d.trained).length;
  return (
    <View
      style={styles.week}
      accessible
      accessibilityLabel={`Trained ${countLabel(trained, "day")} this week: ${
        days
          .filter((d) => d.trained)
          .map((d) => d.name)
          .join(", ") || "none yet"
      }`}
    >
      {days.map((d) => (
        <View key={d.date} style={styles.weekDay}>
          <Text style={[styles.weekLetter, d.isToday && styles.weekToday]}>
            {d.letter}
          </Text>
          <View
            style={[
              styles.weekDot,
              d.trained && styles.weekDotOn,
              d.isToday && !d.trained && styles.weekDotToday,
              d.isFuture && styles.weekDotFuture,
            ]}
          >
            <Text
              style={[
                styles.weekNumber,
                d.trained && styles.weekNumberOn,
                d.isFuture && styles.weekNumberFuture,
              ]}
            >
              {d.trained ? "✓" : d.dayOfMonth}
            </Text>
          </View>
        </View>
      ))}
    </View>
  );
}

/** One finished workout in a list: title, date, totals, muscles, PRs and what was done. */
export function WorkoutSummaryRow({
  workout,
  unit,
  nowMs,
  onPress,
  maxExercises = 3,
}: {
  workout: SelfWorkoutSummary;
  unit: WeightUnit;
  nowMs: number;
  onPress: () => void;
  maxExercises?: number;
}) {
  const styles = useStyles();
  const title = workout.title.trim() || "Workout";
  const date = shortDateLabel(Date.parse(workout.startedAt), nowMs);
  const totals = [
    durationLabel(workout.durationMs),
    volumeLabel(workout.totalVolumeG, unit),
    countLabel(workout.totalSets, "set"),
  ].filter(Boolean);
  const shown = workout.exercisesPreview.slice(0, maxExercises);
  const more = workout.exercisesPreview.length - shown.length;
  const muscles = muscleTags(workout.primaryMuscles, 3);
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={[
        title,
        date,
        ...totals,
        workout.prCount > 0 ? countLabel(workout.prCount, "PR") : null,
        workout.reactionCount > 0
          ? countLabel(workout.reactionCount, "reaction")
          : null,
      ]
        .filter(Boolean)
        .join(", ")}
      accessibilityHint="Shows every set"
      style={({ pressed }) => [styles.row, pressed && styles.pressed]}
    >
      <View style={styles.rowHead}>
        <Text style={styles.rowTitle} numberOfLines={1}>
          {title}
        </Text>
        {date ? <Text style={styles.rowDate}>{date}</Text> : null}
      </View>
      <Text style={styles.rowTotals}>{totals.join(" · ")}</Text>
      {(muscles.length > 0 ||
        workout.prCount > 0 ||
        workout.reactionCount > 0) && (
        <View style={styles.rowTags}>
          {muscles.map((m) => (
            <View key={m} style={styles.tag}>
              <Text style={styles.tagText}>{m}</Text>
            </View>
          ))}
          <View style={styles.flex} />
          {workout.prCount > 0 && (
            <View style={[styles.tag, styles.prTag]}>
              <Text style={styles.tagText}>
                {countLabel(workout.prCount, "PR")}
              </Text>
            </View>
          )}
          {workout.reactionCount > 0 && (
            <View style={styles.tag}>
              <Text style={styles.tagText}>👏 {workout.reactionCount}</Text>
            </View>
          )}
        </View>
      )}
      {shown.length > 0 && (
        <View style={styles.preview}>
          {shown.map((e) => (
            <View key={e.entryId} style={styles.previewLine}>
              <Text style={styles.previewCount}>{e.completedSetCount} ×</Text>
              <Text style={styles.previewName} numberOfLines={1}>
                {e.exerciseName ?? "Unknown exercise"}
              </Text>
            </View>
          ))}
          {more > 0 && (
            <Text style={styles.previewMore}>
              + {countLabel(more, "more exercise")}
            </Text>
          )}
        </View>
      )}
    </Pressable>
  );
}

/** Sets, reps, volume and percent against the last comparable workout (Setgraph). */
export function DeltaStrip({ items }: { items: readonly DeltaItem[] }) {
  const styles = useStyles();
  return (
    <View style={styles.deltas}>
      {items.map((d) => (
        <View
          key={d.label}
          style={styles.delta}
          accessible
          accessibilityLabel={`${d.label} ${d.value}`}
        >
          <Text
            style={[
              styles.deltaValue,
              d.trend > 0 && styles.up,
              d.trend < 0 && styles.down,
            ]}
            numberOfLines={1}
            adjustsFontSizeToFit
          >
            {d.value}
          </Text>
          <Text style={styles.deltaLabel}>{d.label}</Text>
        </View>
      ))}
    </View>
  );
}

const CHART_HEIGHT = 168;
/** Room on the right for the y-axis labels, so they never sit on the line. */
const AXIS_WIDTH = 56;

/**
 * One line for one metric across sessions (docs/UI.md, "Progress"). Plain
 * views, so it draws the same on Android, iOS and web. Tap a point to read
 * it; the latest session is selected to start.
 */
export function ProgressChart({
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
  const styles = useStyles();
  const [width, setWidth] = useState(0);
  // By workout, not index, so a new range or metric never highlights another session.
  const [selected, setSelected] = useState<string | null>(null);
  const series = points.map((p) => ({
    timeMs: Date.parse(p.startedAt),
    value: metricValue(p, metric),
  }));
  const layout = layoutChart(
    series,
    Math.max(0, width - AXIS_WIDTH),
    CHART_HEIGHT,
    12,
  );
  // Selection, the headline and the spoken summary come from the data, so
  // they're right before the plot has measured its width.
  const valid = series
    .map((s, index) => ({ index, value: s.value, timeMs: s.timeMs }))
    .filter(
      (s): s is { index: number; value: number; timeMs: number } =>
        s.value !== null && Number.isFinite(s.timeMs),
    );
  const pick =
    valid.find((p) => points[p.index]?.workoutId === selected) ?? valid.at(-1);
  const pickPoint = pick ? points[pick.index] : undefined;
  const change = rangeChange(series.map((s) => s.value));
  const first = valid[0];
  const last = valid.at(-1);
  const bestIndex = layout.bestIndex;
  const label = METRIC_LABELS[metric];
  const onLayout = (e: LayoutChangeEvent) =>
    setWidth(Math.round(e.nativeEvent.layout.width));

  return (
    <View style={styles.chartCard}>
      <View style={styles.chartHead}>
        <View style={styles.flex}>
          <Text style={styles.chartValue} accessibilityLiveRegion="polite">
            {pick ? formatMetric(pick.value, metric, unit) : "–"}
          </Text>
          <Text style={styles.chartSub}>
            {[
              label,
              pickPoint
                ? shortDateLabel(Date.parse(pickPoint.startedAt), nowMs)
                : null,
            ]
              .filter(Boolean)
              .join(" · ")}
          </Text>
        </View>
        {change !== null && (
          <View
            style={[
              styles.changePill,
              change > 0 && styles.changeUp,
              change < 0 && styles.changeDown,
            ]}
            accessible
            accessibilityLabel={`${signed(Math.round(change), (n) => `${n}%`)} over this range`}
          >
            <Text style={styles.changeText}>
              {signed(Math.round(change), (n) => `${n}%`)}
            </Text>
          </View>
        )}
      </View>
      <View style={styles.plot} onLayout={onLayout}>
        {/* The spoken summary sits behind the points instead of wrapping
            them, so screen readers can still reach each point. */}
        <View
          style={styles.summary}
          pointerEvents="none"
          accessible
          accessibilityLabel={
            first && last
              ? `${label} chart, ${countLabel(valid.length, "session")}, from ${formatMetric(first.value, metric, unit)} to ${formatMetric(last.value, metric, unit)}`
              : `${label} chart, no sessions`
          }
        />
        {/* Three guide lines: top, middle and bottom of the range. */}
        {[0, 0.5, 1].map((f) => (
          <View
            key={f}
            style={[styles.grid, { top: 12 + f * (CHART_HEIGHT - 24) }]}
          />
        ))}
        {width > 0 && (
          <>
            <Text style={[styles.axis, styles.axisTop]}>
              {formatMetric(Math.round(layout.max), metric, unit)}
            </Text>
            <Text style={[styles.axis, styles.axisBottom]}>
              {formatMetric(Math.max(0, Math.round(layout.min)), metric, unit)}
            </Text>
          </>
        )}
        {layout.segments.map((s, i) => (
          <View
            // biome-ignore lint/suspicious/noArrayIndexKey: segments are positional
            key={i}
            style={[
              styles.line,
              {
                left: s.left,
                top: s.top,
                width: s.length,
                transform: [{ rotate: `${s.angle}rad` }],
              },
            ]}
          />
        ))}
        {layout.points.map((p) => {
          const on = p.index === pick?.index;
          const best = p.index === bestIndex;
          const size = on ? 14 : 8;
          const point = points[p.index];
          return (
            <Pressable
              key={p.index}
              onPress={() => setSelected(point?.workoutId ?? null)}
              hitSlop={12}
              accessibilityRole="button"
              accessibilityLabel={`${formatMetric(p.value, metric, unit)}${
                point
                  ? `, ${shortDateLabel(Date.parse(point.startedAt), nowMs)}`
                  : ""
              }${best ? ", best" : ""}`}
              style={[
                styles.dot,
                best && styles.dotBest,
                on && styles.dotOn,
                {
                  width: size,
                  height: size,
                  borderRadius: size / 2,
                  left: p.x - size / 2,
                  top: p.y - size / 2,
                },
              ]}
            />
          );
        })}
      </View>
      {first && last && points[first.index] && points[last.index] && (
        <View style={styles.xAxis}>
          <Text style={styles.axisText}>
            {axisDateLabel(Date.parse(points[first.index]?.startedAt ?? ""))}
          </Text>
          {valid.length > 1 && (
            <Text style={styles.axisText}>
              {axisDateLabel(Date.parse(points[last.index]?.startedAt ?? ""))}
            </Text>
          )}
        </View>
      )}
    </View>
  );
}

const useStyles = themedStyles((c) => ({
  flex: { flex: 1 },
  pressed: { opacity: 0.7 },
  streak: {
    flexDirection: "row",
    alignItems: "baseline",
    gap: 4,
    alignSelf: "flex-start",
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 6,
    backgroundColor: c.secondary,
  },
  streakOn: { backgroundColor: c.primary },
  streakValue: {
    fontSize: 17,
    fontWeight: "800",
    fontVariant: ["tabular-nums"],
  },
  streakText: { fontSize: 14, fontWeight: "600" },
  streakBest: { fontSize: 13, opacity: 0.8 },
  streakOnText: { color: c.onPrimary },
  week: { flexDirection: "row", justifyContent: "space-between" },
  weekDay: { alignItems: "center", gap: 6, flex: 1 },
  weekLetter: { fontSize: 12, fontWeight: "600", color: c.muted },
  weekToday: { color: c.text },
  weekDot: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: c.background,
  },
  weekDotOn: { backgroundColor: c.text },
  weekDotToday: { borderWidth: 2, borderColor: c.primary },
  weekDotFuture: { opacity: 0.45 },
  weekNumber: {
    fontSize: 14,
    fontWeight: "600",
    fontVariant: ["tabular-nums"],
  },
  weekNumberOn: { color: c.background, fontWeight: "800" },
  weekNumberFuture: { color: c.muted },
  row: {
    borderRadius: 16,
    padding: 16,
    gap: 8,
    backgroundColor: c.surface,
  },
  rowHead: { flexDirection: "row", alignItems: "baseline", gap: 8 },
  rowTitle: { flex: 1, fontSize: 17, fontWeight: "700" },
  rowDate: { fontSize: 13, color: c.muted },
  rowTotals: { fontSize: 14, color: c.muted, fontVariant: ["tabular-nums"] },
  rowTags: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 6,
  },
  tag: {
    borderRadius: 8,
    paddingHorizontal: 8,
    paddingVertical: 3,
    backgroundColor: c.secondary,
  },
  prTag: { backgroundColor: c.secondary },
  tagText: { fontSize: 12, fontWeight: "600" },
  preview: {
    gap: 3,
    borderTopWidth: 1,
    borderTopColor: c.background,
    paddingTop: 8,
  },
  previewLine: { flexDirection: "row", gap: 8 },
  previewCount: {
    width: 28,
    fontSize: 14,
    color: c.muted,
    fontVariant: ["tabular-nums"],
    textAlign: "right",
  },
  previewName: { flex: 1, fontSize: 14 },
  previewMore: { fontSize: 13, color: c.muted, marginLeft: 36 },
  deltas: { flexDirection: "row", gap: 8 },
  delta: {
    flex: 1,
    borderRadius: 12,
    paddingVertical: 10,
    paddingHorizontal: 6,
    alignItems: "center",
    gap: 2,
    backgroundColor: c.background,
  },
  deltaValue: {
    fontSize: 16,
    fontWeight: "700",
    fontVariant: ["tabular-nums"],
  },
  deltaLabel: { fontSize: 12, color: c.muted },
  up: { color: c.text },
  down: { color: c.muted },
  chartCard: {
    borderRadius: 16,
    padding: 16,
    gap: 12,
    backgroundColor: c.surface,
  },
  chartHead: { flexDirection: "row", alignItems: "flex-start", gap: 12 },
  chartValue: {
    fontSize: 26,
    fontWeight: "800",
    fontVariant: ["tabular-nums"],
  },
  chartSub: { fontSize: 13, color: c.muted },
  changePill: {
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 4,
    backgroundColor: c.secondary,
  },
  changeUp: { backgroundColor: c.secondary },
  changeDown: { backgroundColor: c.secondary },
  changeText: {
    fontSize: 13,
    fontWeight: "700",
    fontVariant: ["tabular-nums"],
  },
  plot: { height: CHART_HEIGHT, position: "relative" },
  summary: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0 },
  grid: {
    position: "absolute",
    left: 0,
    right: 0,
    height: 1,
    backgroundColor: c.background,
  },
  axis: {
    position: "absolute",
    right: 0,
    width: AXIS_WIDTH,
    textAlign: "right",
    fontSize: 11,
    color: c.muted,
    fontVariant: ["tabular-nums"],
  },
  // Centred on the top and bottom guide lines.
  axisTop: { top: 4 },
  axisBottom: { bottom: 4 },
  line: {
    position: "absolute",
    height: 2,
    borderRadius: 1,
    backgroundColor: c.primary,
  },
  dot: {
    position: "absolute",
    backgroundColor: c.primary,
    borderWidth: 2,
    borderColor: c.surface,
  },
  dotBest: { backgroundColor: c.secondary, borderColor: c.primary },
  dotOn: { borderColor: c.text, borderWidth: 3 },
  xAxis: { flexDirection: "row", justifyContent: "space-between" },
  axisText: { fontSize: 11, color: c.muted },
}));
