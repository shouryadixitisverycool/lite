import type {
  ExerciseProgressPoint,
  SelfWorkoutSummary,
  WeightUnit,
} from "@lite/core";
import { useState } from "react";
import { type LayoutChangeEvent, View } from "react-native";
import { durationLabel } from "@/friends/logic";
import { countLabel, volumeLabel } from "@/friends/stats";
import { Icon } from "@/ui/icon";
import { useLargeText, useTextScale } from "@/ui/large-text";
import { Pressable } from "@/ui/pressable";
import { Text, themedStyles } from "@/ui/theme";
import { PrMark } from "@/workout/pr-mark";
import {
  axisLabel,
  formatMetric,
  helpChange,
  layoutChart,
  METRIC_LABELS,
  metricValue,
  type ProgressMetric,
  rangeChange,
} from "./chart";
import {
  type DeltaItem,
  dayMonthLabel,
  longDateLabel,
  otherMonthLabel,
  shortDateLabel,
  signed,
  type WeekDay,
} from "./logic";

/**
 * "3 weeks in a row, best 5" in Small, from 2 weeks up (spec call 27: "1 week
 * in a row" says nothing). Weeks count, not days.
 */
export function StreakLine({
  current,
  longest,
}: {
  current: number;
  longest: number;
}) {
  const label = `Weekly streak: ${countLabel(current, "week")}. Best: ${countLabel(longest, "week")}.`;
  if (current < 2 && longest < 2) return null;
  const text =
    current >= 2
      ? `${current} weeks in a row${longest > current ? `, best ${longest}` : ""}`
      : `Best streak ${longest} weeks`;
  return (
    <Text role="small" accessibilityLabel={label}>
      {text}
    </Text>
  );
}

/**
 * Monday to Sunday: the day letters, then a 40 px cell per day with its date.
 * A trained day is an accent cell; today, before you train, is outlined.
 * Today's letter is `ink` SemiBold (spec call 26).
 */
export function WeekStrip({ days }: { days: readonly WeekDay[] }) {
  const styles = useStyles();
  const trained = days.filter((d) => d.trained).length;
  return (
    <View
      accessible
      accessibilityLabel={`Trained ${countLabel(trained, "day")} this week: ${
        days
          .filter((d) => d.trained)
          .map((d) => d.name)
          .join(", ") || "none yet"
      }`}
      style={styles.week}
    >
      <View style={styles.weekRow}>
        {days.map((d) => (
          <Text
            key={d.date}
            role="minimum"
            style={[styles.weekLetter, d.isToday && styles.weekToday]}
          >
            {d.letter}
          </Text>
        ))}
      </View>
      <View style={styles.weekRow}>
        {days.map((d) => (
          <View
            key={d.date}
            // So a day that fills in later keeps its radius on Android (see AppTabBar).
            collapsable={false}
            style={[
              styles.weekDay,
              d.trained && styles.weekDayOn,
              d.isToday && !d.trained && styles.weekDayToday,
            ]}
          >
            <Text
              style={[
                styles.weekNumber,
                d.trained && styles.weekNumberOn,
                d.isFuture && styles.weekNumberFuture,
              ]}
            >
              {d.dayOfMonth}
            </Text>
          </View>
        ))}
      </View>
    </View>
  );
}

/**
 * One finished workout in a list (spec, "History", with dixit's exercise
 * lines): the day's date numeral and weekday, the name, "10 sets, 41 min,
 * 4,720 kg", the exercises, a lock when only you can see it, and the PR mark
 * when it set a record.
 */
export function WorkoutSummaryRow({
  workout,
  unit,
  onPress,
  maxExercises = 3,
  divider = true,
  nowMs,
}: {
  workout: SelfWorkoutSummary;
  unit: WeightUnit;
  onPress: () => void;
  maxExercises?: number;
  /** A line above the row, off for the first row under a heading. */
  divider?: boolean;
  /** Adds the month to a day of an earlier one, for a list without month headers. */
  nowMs?: number;
}) {
  const styles = useStyles();
  const large = useLargeText();
  const scale = useTextScale();
  const title = workout.title.trim() || "Workout";
  const startedMs = Date.parse(workout.startedAt);
  const day = new Date(startedMs);
  const month = nowMs === undefined ? null : otherMonthLabel(startedMs, nowMs);
  const totals = [
    countLabel(workout.totalSets, "set"),
    durationLabel(workout.durationMs),
    volumeLabel(workout.totalVolumeG, unit),
  ].filter(Boolean);
  const social = [
    workout.reactionCount > 0
      ? countLabel(workout.reactionCount, "reaction")
      : null,
    workout.commentCount > 0
      ? countLabel(workout.commentCount, "comment")
      : null,
  ].filter(Boolean);
  const shown = workout.exercisesPreview.slice(0, maxExercises);
  const more = workout.exercisesPreview.length - shown.length;
  return (
    <Pressable
      feedback="dim"
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={[
        title,
        longDateLabel(startedMs),
        ...totals,
        ...social,
        workout.prCount > 0 ? countLabel(workout.prCount, "PR") : null,
        workout.private ? "only you can see it" : null,
      ]
        .filter(Boolean)
        .join(", ")}
      accessibilityHint="Shows every set"
      style={[styles.row, divider && styles.divider]}
    >
      <View style={[styles.rowDate, { width: DATE_WIDTH + DATE_TEXT * scale }]}>
        <Text role="date">
          {Number.isFinite(startedMs) ? day.getDate() : ""}
        </Text>
        <Text role="minimum">
          {Number.isFinite(startedMs) ? DAYS_SHORT[day.getDay()] : ""}
        </Text>
        {month && (
          <Text role="minimum" style={styles.rowMonth}>
            {month}
          </Text>
        )}
      </View>
      <View style={styles.flex}>
        <Text style={styles.rowTitle}>{title}</Text>
        <Text role="small">{totals.join(", ")}</Text>
        {social.length > 0 && <Text role="small">{social.join(", ")}</Text>}
        {shown.map((e) => (
          <Text
            key={e.entryId}
            role="small"
            numberOfLines={large ? undefined : 1}
          >
            {e.completedSetCount} × {e.exerciseName ?? "Unknown exercise"}
          </Text>
        ))}
        {more > 0 && (
          <Text role="small">and {countLabel(more, "more exercise")}</Text>
        )}
      </View>
      {workout.private && <Icon name="lock" size="small" />}
      {workout.prCount > 0 && <PrMark />}
    </Pressable>
  );
}

/** The day's column is 40 wide, and 28 of that is text, which grows with the phone's text size. */
const DATE_TEXT = 28;
const DATE_WIDTH = 40 - DATE_TEXT;

const DAYS_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** Sets, reps, volume and percent against the last comparable workout (Setgraph). */
export function DeltaStrip({ items }: { items: readonly DeltaItem[] }) {
  const styles = useStyles();
  const large = useLargeText();
  return (
    <View style={[styles.deltas, large && styles.deltasLarge]}>
      {items.map((d) => (
        <View
          key={d.label}
          style={styles.delta}
          accessible
          accessibilityLabel={
            // "Sets 0" sounds like a count. "Change 0%" doesn't.
            d.trend === 0 && d.label !== "Change"
              ? `${d.label}, no change`
              : `${d.label} ${d.value}`
          }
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
  // The axis labels grow with the text and stay centred on the top and bottom lines.
  const scale = useTextScale();
  const axisWidth = AXIS_WIDTH * scale;
  const axisEdge = 12 - 8 * scale;
  // By workout, not index, so a new range or metric never highlights another session.
  const [selected, setSelected] = useState<string | null>(null);
  const series = points.map((p) => ({
    timeMs: Date.parse(p.startedAt),
    value: metricValue(p, metric),
  }));
  const layout = layoutChart(
    series,
    Math.max(0, width - axisWidth),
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
  const values = series.map((s) => s.value);
  const percent = rangeChange(values);
  const change =
    percent !== null
      ? {
          text: signed(Math.round(percent), (n) => `${n}%`),
          worse: percent < 0,
        }
      : metric === "weight"
        ? helpChange(values, unit)
        : null;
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
          <Text role="date" accessibilityLiveRegion="polite">
            {pick ? formatMetric(pick.value, metric, unit) : "–"}
          </Text>
          <Text role="small">
            {[
              label,
              pickPoint
                ? shortDateLabel(Date.parse(pickPoint.startedAt), nowMs)
                : null,
            ]
              .filter(Boolean)
              .join(", ")}
          </Text>
        </View>
        {change !== null && (
          <View
            style={styles.changePill}
            accessible
            accessibilityLabel={`${change.text} over this range`}
          >
            <Text style={[styles.changeText, change.worse && styles.down]}>
              {change.text}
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
            style={[
              styles.grid,
              { top: 12 + f * (CHART_HEIGHT - 24), right: axisWidth },
            ]}
          />
        ))}
        {width > 0 && (
          <>
            <Text style={[styles.axis, { width: axisWidth, top: axisEdge }]}>
              {axisLabel(Math.round(layout.max), metric, unit, layout.min < 0)}
            </Text>
            <Text style={[styles.axis, { width: axisWidth, bottom: axisEdge }]}>
              {axisLabel(Math.round(layout.min), metric, unit, layout.min < 0)}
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
              haptic="tick"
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
            {dayMonthLabel(
              Date.parse(points[first.index]?.startedAt ?? ""),
              nowMs,
            )}
          </Text>
          {valid.length > 1 && (
            <Text style={styles.axisText}>
              {dayMonthLabel(
                Date.parse(points[last.index]?.startedAt ?? ""),
                nowMs,
              )}
            </Text>
          )}
        </View>
      )}
    </View>
  );
}

const useStyles = themedStyles((c) => ({
  flex: { flex: 1 },
  week: { gap: 6 },
  weekRow: { flexDirection: "row", gap: 6 },
  weekLetter: { flex: 1, textAlign: "center" },
  weekToday: { color: c.text, fontWeight: "600" },
  weekDay: {
    flex: 1,
    minHeight: 40,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
  },
  weekDayOn: { backgroundColor: c.accent },
  weekDayToday: { borderWidth: 2, borderColor: c.text },
  weekNumber: { fontSize: 14, color: c.muted },
  weekNumberOn: { color: c.onAccent, fontWeight: "600" },
  weekNumberFuture: { color: c.faint },
  row: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 14,
    paddingVertical: 12,
    minHeight: 48,
  },
  divider: { borderTopWidth: 1, borderColor: c.line },
  rowDate: { alignItems: "center" },
  rowMonth: { textAlign: "center" },
  rowTitle: { fontWeight: "600" },
  deltas: { flexDirection: "row", gap: 16 },
  deltasLarge: { flexWrap: "wrap", rowGap: 8 },
  // As wide as its own number, since a volume needs more room than a set count.
  delta: { flexGrow: 1, flexShrink: 1 },
  deltaValue: { fontSize: 20, fontWeight: "600" },
  deltaLabel: { fontSize: 13, color: c.muted },
  up: { color: c.text },
  down: { color: c.muted },
  chartCard: { gap: 12 },
  chartHead: { flexDirection: "row", alignItems: "flex-start", gap: 12 },
  changePill: {
    borderRadius: 8,
    paddingHorizontal: 8,
    paddingVertical: 2,
    backgroundColor: c.secondary,
  },
  changeText: { fontSize: 14, fontWeight: "600" },
  plot: { height: CHART_HEIGHT, position: "relative" },
  summary: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0 },
  grid: {
    position: "absolute",
    left: 0,
    height: 1,
    backgroundColor: c.line,
  },
  axis: {
    position: "absolute",
    right: 0,
    textAlign: "right",
    fontSize: 13,
    color: c.muted,
  },
  line: {
    position: "absolute",
    height: 2,
    borderRadius: 1,
    backgroundColor: c.accent,
  },
  dot: {
    position: "absolute",
    backgroundColor: c.accent,
    borderWidth: 2,
    borderColor: c.background,
  },
  dotBest: { backgroundColor: c.secondary, borderColor: c.accent },
  dotOn: { borderColor: c.text, borderWidth: 3 },
  xAxis: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "space-between",
    columnGap: 12,
  },
  axisText: { fontSize: 13, color: c.muted },
}));
