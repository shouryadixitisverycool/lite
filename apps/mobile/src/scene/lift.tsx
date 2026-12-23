import {
  type ExerciseProgressRange,
  gramsToUnit,
  type Uuid,
  type WeightUnit,
} from "@lite/core";
import {
  Canvas,
  createPicture,
  Picture,
  Skia,
} from "@shopify/react-native-skia";
import { memo, useCallback, useMemo, useRef, useState } from "react";
import { Pressable, View } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, {
  runOnJS,
  type SharedValue,
  useAnimatedStyle,
  useDerivedValue,
  useSharedValue,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { countLabel } from "@/friends/stats";
import {
  availableMetrics,
  formatMetric,
  METRIC_LABELS,
  metricValue,
  type ProgressMetric,
  rangeChange,
} from "@/history/chart";
import { shortDateLabel, signed } from "@/history/logic";
import { Key } from "@/space/key";
import { BLOCK_INK, GROUPS, type MuscleGroup } from "@/space/muscles";
import { Unread } from "@/space/page";
import { usePinch } from "@/space/pinch";
import { SPRING, useStill } from "@/space/reduce-motion";
import type { BlockSet } from "@/space/set-block";
import { Haptic } from "@/ui/haptic";
import { Text, themedStyles, useColors } from "@/ui/theme";
import { blockHeight, blockWidth, ceilingFor, fitType } from "./block-size";
import { drawBox, HAZE, makeBrushes } from "./draw";
import type { LiftData } from "./lift-data";

const RANGES: { value: ExerciseProgressRange; label: string; a11y: string }[] =
  [
    { value: "3m", label: "3M", a11y: "3 months" },
    { value: "6m", label: "6M", a11y: "6 months" },
    { value: "1y", label: "1Y", a11y: "1 year" },
    { value: "all", label: "All", a11y: "All time" },
  ];

const FRONT_W: [number, number] = [38, 66];

/** Where set `i` of `n` stands in the front row. The set level zooms out of this rect. */
export function frontBlock(
  sets: readonly BlockSet[],
  i: number,
  ceiling: number,
  width: number,
  floorY: number,
  tall: number,
) {
  const w = (s: BlockSet | undefined) =>
    blockWidth(s?.reps ?? 0, FRONT_W[0], FRONT_W[1]);
  const total = sets.reduce((sum, s) => sum + w(s) + 10, -10);
  const fit = Math.min(1, (width - 60) / Math.max(1, total));
  let x = (width - total * fit) / 2 - 12;
  for (let k = 0; k < i; k++) x += (w(sets[k]) + 10) * fit;
  const h = blockHeight(sets[i]?.weightG ?? 0, ceiling, 26, tall);
  return { x, y: floorY - h, w: w(sets[i]) * fit, h };
}

/**
 * One lift through time. The last session stands in front and the ones before
 * it recede behind. Drag sideways and you walk round to its side, where the
 * same sessions line up by date and their tops draw your progress.
 */
export const Lift = memo(function Lift({
  data,
  group,
  front,
  unit,
  nowMs,
  width,
  height,
  range,
  onRange,
  onOpenSession,
  turn: given,
}: {
  data: LiftData | undefined;
  group: MuscleGroup;
  /** Sets of the open workout, in front of history. `done` ones are solid. */
  front?: readonly (BlockSet & { done: boolean })[] | undefined;
  unit: WeightUnit;
  nowMs: number;
  width: number;
  height: number;
  range: ExerciseProgressRange;
  onRange: (r: ExerciseProgressRange) => void;
  onOpenSession?: ((workoutId: Uuid) => void) | undefined;
  /** 0 facing it, 1 side on. */
  turn?: SharedValue<number>;
}) {
  const styles = useStyles();
  const c = useColors();
  const still = useStill();
  const own = useSharedValue(0);
  const turn = given ?? own;
  const [sideOn, setSideOn] = useState(false);
  const [picked, setPicked] = useState<ProgressMetric | null>(null);
  const [finger, setFinger] = useState<number | null>(null);
  const brushes = useMemo(() => makeBrushes(c), [c]);
  const hue = GROUPS.indexOf(group);
  const floorY = height - 116;
  const tall = floorY - 92;

  const points = data?.progress.points ?? [];
  const metrics = availableMetrics(points);
  const metric =
    picked !== null && metrics.includes(picked) ? picked : metrics[0];

  // Side on: one block a session, by date, its height the metric.
  const series = useMemo(() => {
    if (!metric) return [];
    const all = points
      .map((p) => ({
        id: p.workoutId,
        ms: Date.parse(p.startedAt),
        value: metricValue(p, metric),
      }))
      .filter(
        (p): p is { id: Uuid; ms: number; value: number } =>
          p.value !== null && Number.isFinite(p.ms),
      );
    const lo = Math.min(...all.map((p) => p.value));
    const hi = Math.max(...all.map((p) => p.value));
    const t0 = all[0]?.ms ?? 0;
    const span = Math.max(1, (all.at(-1)?.ms ?? 0) - t0);
    const w = Math.max(
      3,
      Math.min(26, (width - 48) / Math.max(1, all.length) - 2),
    );
    return all.map((p, i) => ({
      ...p,
      x:
        all.length === 1
          ? width / 2
          : 24 + w / 2 + ((p.ms - t0) / span) * (width - 60 - w),
      w,
      // From a floor under the worst, so a season of small gains still climbs.
      h:
        hi === lo
          ? tall * 0.6
          : 40 + ((p.value - lo * 0.92) / (hi - lo * 0.92)) * (tall - 50),
      best: p.value === hi && all.findLastIndex((q) => q.value === hi) === i,
    }));
  }, [points, metric, width, tall]);

  // Facing it: rows of sets, newest first, going back.
  const rows = useMemo(() => {
    const past = (data?.sessions ?? []).map((s) => ({
      id: s.workoutId,
      sets: s.sets.map((x) => ({ ...x, done: true })),
    }));
    const all = front?.length
      ? [{ id: "front", sets: [...front] }, ...past]
      : past;
    const ceiling = ceilingFor(
      ...all.flatMap((r) => r.sets.map((s) => s.weightG)),
    );
    return all.map((r) => ({
      id: r.id,
      boxes: r.sets.map((s, i) => ({
        ...frontBlock(r.sets, i, ceiling, width, floorY, tall * 0.8),
        done: s.done,
        weightG: s.weightG,
        reps: s.reps,
      })),
    }));
  }, [data?.sessions, front, width, floorY, tall]);

  const picture = useDerivedValue(() => {
    const t = Math.min(1, Math.max(0, turn.value));
    // Halfway round, the old layout is edge on and the new one takes over.
    const facing = Math.max(0, 1 - t * 1.7);
    const side = Math.max(0, (t - 0.25) / 0.75);
    const eye = {
      x: width * (0.74 - 0.24 * t),
      y: floorY - tall * 1.15,
      k: 0.09,
    };
    // The floor runs back to where the last row stands.
    const back =
      Math.max(0, floorY - eye.y) * (1 - 1 / (1 + (rows.length - 1) * 0.24));
    return createPicture((canvas) => {
      canvas.drawRect(
        Skia.XYWHRect(0, floorY - back * facing - 14, width, height),
        brushes.floor,
      );
      const h = brushes.hues[hue];
      if (!h) return;
      // Older rows are paler, not see-through: stacked glass hides everything.
      if (facing > 0)
        for (let r = rows.length - 1; r >= 0; r--) {
          const row = rows[r];
          const haze = r === 0 ? 0 : Math.min(0.86, 0.42 + r * 0.13);
          const h = brushes.hazy[Math.round(haze * HAZE)]?.[hue];
          if (!row || !h) continue;
          const s = 1 / (1 + r * 0.24);
          h.front.setAlphaf(facing);
          h.side.setAlphaf(facing);
          h.top.setAlphaf(facing);
          for (const b of row.boxes) {
            // Walking round it: rows swing out toward the left as they turn.
            const swing = t * width * (0.25 + r * 0.16);
            const x = eye.x + (b.x - eye.x) * s - swing;
            const y = eye.y + (b.y - eye.y) * s;
            if (b.done) drawBox(canvas, x, y, b.w * s, b.h * s, eye, h);
            else {
              brushes.inkLine.setAlphaf(facing);
              canvas.drawRect(
                Skia.XYWHRect(x + 1, y + 1, b.w * s - 2, b.h * s - 2),
                brushes.inkLine,
              );
              brushes.inkLine.setAlphaf(1);
            }
          }
          h.front.setAlphaf(1);
          h.side.setAlphaf(1);
          h.top.setAlphaf(1);
        }
      if (side > 0) {
        h.front.setAlphaf(side);
        h.side.setAlphaf(side);
        h.top.setAlphaf(side);
        for (const p of series) {
          const x = width / 2 + (p.x - width / 2) * (0.35 + 0.65 * side);
          const ph = p.h * (0.5 + 0.5 * side);
          drawBox(canvas, x - p.w / 2, floorY - ph, p.w, ph, eye, h);
          if (p.best)
            canvas.drawRect(
              Skia.XYWHRect(x - p.w / 2, floorY - ph, p.w, 7),
              brushes.cap,
            );
        }
        h.front.setAlphaf(1);
        h.side.setAlphaf(1);
        h.top.setAlphaf(1);
      }
    });
  });

  const facingStyle = useAnimatedStyle(() => ({
    opacity: Math.max(0, 1 - turn.value * 5),
  }));
  const at = finger === null ? series.at(-1) : series[finger];
  const seriesRef = useRef(series);
  seriesRef.current = series;
  const last = useRef(-1);
  const scrub = useCallback((x: number) => {
    const s = seriesRef.current;
    if (s.length === 0) return;
    let best = 0;
    for (let i = 1; i < s.length; i++)
      if (Math.abs((s[i]?.x ?? 0) - x) < Math.abs((s[best]?.x ?? 0) - x))
        best = i;
    if (best === last.current) return;
    last.current = best;
    s[best]?.best ? Haptic.confirm() : Haptic.tick();
    setFinger(best);
  }, []);
  const settle = useCallback(
    (to: number) => {
      setSideOn(to === 1);
      Haptic.click();
      turn.value = still
        ? withTiming(to, { duration: 0 })
        : withSpring(to, SPRING);
    },
    [turn, still],
  );
  const from = useSharedValue(0);
  const flat = series.length > 0;
  const { pinch, pinching } = usePinch();
  const drag = useMemo(
    () =>
      Gesture.Pan()
        .simultaneousWithExternalGesture(pinch)
        .maxPointers(1)
        .activeOffsetX([-10, 10])
        .failOffsetY([-14, 14])
        .onStart((e) => {
          from.value = turn.value;
          if (turn.value > 0.95) runOnJS(scrub)(e.x);
        })
        .onUpdate((e) => {
          if (pinching.value) return;
          if (from.value > 0.95) runOnJS(scrub)(e.x);
          else if (flat)
            turn.value = Math.min(
              1,
              Math.max(
                0,
                from.value + Math.abs(e.translationX) / (width * 0.6),
              ),
            );
        })
        .onEnd((e, ok) => {
          if (from.value > 0.95 || !flat) return;
          // A second finger made it a pinch, so it never was a turn.
          const turned = turn.value > 0.4 || Math.abs(e.velocityX) > 700;
          runOnJS(settle)(ok && !pinching.value && turned ? 1 : 0);
        }),
    [flat, from, scrub, settle, turn, width, pinch, pinching],
  );
  const tap = useMemo(
    () =>
      Gesture.Tap().onEnd((e) => {
        if (turn.value > 0.95) runOnJS(scrub)(e.x);
      }),
    [scrub, turn],
  );
  const gesture = useMemo(() => Gesture.Race(drag, tap), [drag, tap]);

  if (!data)
    return (
      <View style={{ width, height, justifyContent: "center" }}>
        <Unread failure={null} onRetry={() => {}} />
      </View>
    );
  const { summary } = data.progress;
  const change = rangeChange(series.map((s) => s.value));
  const empty = summary.totalSessions === 0 && !front?.length;
  return (
    <View style={{ width, height }}>
      <Canvas
        style={{ position: "absolute", width, height }}
        pointerEvents="none"
      >
        <Picture picture={picture} />
      </Canvas>
      <Animated.View
        style={[{ position: "absolute", width, height }, facingStyle]}
        pointerEvents="none"
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      >
        {rows[0]?.boxes.map((b, i) => {
          if (b.weightG === null) return null;
          const text = String(gramsToUnit(b.weightG, unit));
          const color = b.done ? BLOCK_INK : c.text;
          return (
            <View
              // biome-ignore lint/suspicious/noArrayIndexKey: sets have no other name here
              key={i}
              style={[
                styles.face,
                { left: b.x, top: b.y, width: b.w, height: b.h },
              ]}
            >
              <Text
                style={{
                  color,
                  fontWeight: "800",
                  fontSize: fitType(text, b.w - 10, 28),
                }}
                maxFontSizeMultiplier={1}
              >
                {text}
              </Text>
              {b.h > 56 && b.reps !== null ? (
                <Text
                  style={{ color, fontWeight: "600", fontSize: 18 }}
                  maxFontSizeMultiplier={1}
                >
                  ×{b.reps}
                </Text>
              ) : null}
            </View>
          );
        })}
      </Animated.View>
      <GestureDetector gesture={gesture}>
        <View
          collapsable={false}
          style={{
            position: "absolute",
            left: 0,
            right: 0,
            top: 60,
            height: floorY - 40,
          }}
          accessible
          accessibilityRole="image"
          accessibilityLabel={
            metric && series.length > 0
              ? `${METRIC_LABELS[metric]} over ${countLabel(series.length, "session")}, from ${formatMetric(series[0]?.value ?? 0, metric, unit)} to ${formatMetric(series.at(-1)?.value ?? 0, metric, unit)}`
              : "No sessions yet"
          }
        />
      </GestureDetector>

      <View style={styles.read} pointerEvents="box-none">
        <View style={styles.flex}>
          <Text style={styles.value} accessibilityLiveRegion="polite">
            {metric && at
              ? formatMetric(sideOn ? at.value : bestOf(series), metric, unit)
              : empty
                ? "0"
                : "–"}
          </Text>
          <Text style={styles.sub}>
            {metric && at
              ? sideOn
                ? `${METRIC_LABELS[metric]} · ${shortDateLabel(at.ms, nowMs)}`
                : `Best ${METRIC_LABELS[metric]}`
              : countLabel(summary.totalSessions, "session")}
            {sideOn && change !== null
              ? `   ${signed(Math.round(change), (n) => `${n}%`)}`
              : ""}
          </Text>
        </View>
        {flat && (
          <Key
            glyph="flip"
            size={48}
            selected={sideOn}
            onPress={() => settle(sideOn ? 0 : 1)}
            a11y={sideOn ? "Face the sets" : "See it over time"}
          />
        )}
      </View>
      {sideOn && at && onOpenSession ? (
        <Pressable
          onPress={() => onOpenSession(at.id)}
          accessibilityRole="button"
          accessibilityLabel={`Open the workout from ${shortDateLabel(at.ms, nowMs)}`}
          hitSlop={8}
          style={[
            styles.pin,
            { left: at.x - 15, top: Math.max(56, floorY - at.h - 42) },
          ]}
        >
          <View style={styles.pinBox} />
          <View style={styles.pinTip} />
        </Pressable>
      ) : null}

      <View style={styles.bottom}>
        {sideOn ? (
          <>
            <View style={styles.keys} accessibilityLabel="Time range">
              {RANGES.map((r) => (
                <Key
                  key={r.value}
                  wide
                  size={42}
                  label={r.label}
                  a11y={r.a11y}
                  selected={range === r.value}
                  onPress={() => {
                    setFinger(null);
                    last.current = -1;
                    onRange(r.value);
                  }}
                />
              ))}
            </View>
            <View style={styles.keys}>
              {metrics.map((m) => (
                <Key
                  key={m}
                  wide
                  size={42}
                  label={METRIC_LABELS[m]}
                  selected={m === metric}
                  onPress={() => setPicked(m)}
                />
              ))}
            </View>
          </>
        ) : (
          <View style={styles.facts}>
            {summary.bestWeightG !== null && (
              <Fact
                label="Heaviest"
                value={formatMetric(summary.bestWeightG, "weight", unit)}
              />
            )}
            {summary.bestSetVolumeG !== null && (
              <Fact
                label="Best set"
                value={formatMetric(summary.bestSetVolumeG, "volume", unit)}
              />
            )}
            <Fact label="Sessions" value={String(summary.totalSessions)} />
          </View>
        )}
      </View>
    </View>
  );
});

const bestOf = (s: readonly { value: number }[]) =>
  Math.max(0, ...s.map((p) => p.value));

function Fact({ label, value }: { label: string; value: string }) {
  const styles = useStyles();
  return (
    <View
      style={styles.flex}
      accessible
      accessibilityLabel={`${label}: ${value}`}
    >
      <Text style={styles.factValue} numberOfLines={1} adjustsFontSizeToFit>
        {value}
      </Text>
      <Text style={styles.sub}>{label}</Text>
    </View>
  );
}

const useStyles = themedStyles((c) => ({
  flex: { flex: 1 },
  read: {
    position: "absolute",
    top: 0,
    left: 20,
    right: 16,
    flexDirection: "row",
    alignItems: "center",
  },
  value: {
    fontSize: 44,
    lineHeight: 46,
    fontWeight: "800",
    fontVariant: ["tabular-nums"],
  },
  sub: { fontSize: 17, color: c.muted, fontWeight: "600" },
  face: {
    position: "absolute",
    alignItems: "center",
    paddingTop: 6,
    overflow: "hidden",
  },
  pin: { position: "absolute", width: 30, height: 40, alignItems: "center" },
  pinBox: { width: 16, height: 16, backgroundColor: c.text },
  pinTip: { width: 3, height: 20, backgroundColor: c.text },
  bottom: {
    position: "absolute",
    left: 16,
    right: 16,
    bottom: 0,
    height: 100,
    gap: 6,
  },
  keys: { flexDirection: "row", gap: 6 },
  facts: { flexDirection: "row", gap: 16, paddingHorizontal: 4, paddingTop: 6 },
  factValue: { fontSize: 26, fontWeight: "800", fontVariant: ["tabular-nums"] },
}));
