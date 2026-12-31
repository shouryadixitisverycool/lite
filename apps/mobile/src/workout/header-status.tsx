import { useEffect, useMemo, useRef } from "react";
import { Animated, PixelRatio, View } from "react-native";
import { countLabel, groupDigits } from "@/friends/stats";
import { Icon } from "@/ui/icon";
import { useTextScale } from "@/ui/large-text";
import { useReduceMotion } from "@/ui/reduce-motion";
import { Text, themedStyles } from "@/ui/theme";
import { spokenTime } from "./stopwatch";

/** Beside 14 text. */
const RING = 14;
const STROKE = 3;
/** How far each half of the ring reaches past the middle, so no line shows where they meet. */
const OVERLAP = 0.5;
const FILL_MS = 250;
/** Just over how wide "59 min" is at 14, the widest time under 10 hours. */
const TIME = 44;

/** How far a workout is: a clock and the time, a ring and the sets, and a lock while it's private. A screen reader hears it as one sentence. */
export function HeaderStatus({
  elapsedMs,
  done,
  total,
  isPrivate,
}: {
  elapsedMs: number;
  done: number;
  total: number;
  isPrivate: boolean;
}) {
  const styles = useStyles();
  const scale = useTextScale();
  // Rounded like the in-progress bar's time, so both show the same minute.
  const minutes = Math.round(elapsedMs / 60_000);
  const h = Math.floor(minutes / 60);
  const spoken = [
    minutes === 0 ? "0 minutes" : spokenTime(minutes * 60),
    total === 0
      ? "no sets yet"
      : `${groupDigits(done)} of ${countLabel(total, "set")} done`,
    ...(isPrivate ? ["private"] : []),
  ].join(", ");
  return (
    <View
      accessible
      accessibilityRole="text"
      accessibilityLabel={spoken}
      style={styles.row}
      testID="workout-status"
    >
      <View style={styles.part}>
        <Icon name="schedule" size="caret" color="muted" scale={scale} />
        <Text
          role="small"
          // As wide for every time, so the sets don't move at 10 minutes or an hour.
          style={{ minWidth: TIME * scale }}
        >
          {h === 0
            ? `${minutes} min`
            : `${h} h ${String(minutes % 60).padStart(2, "0")}`}
        </Text>
      </View>
      {total > 0 && (
        <View style={[styles.part, styles.sets]}>
          <Ring part={done / total} scale={scale} />
          <Text role="small">
            {groupDigits(done)}/{groupDigits(total)}
          </Text>
        </View>
      )}
      {isPrivate && (
        <Icon name="lock" size="caret" color="muted" scale={scale} />
      )}
    </View>
  );
}

/**
 * A ring that fills clockwise from the top. Each half of it is a window, and
 * behind the window half a ring in the accent turns into view.
 */
function Ring({ part, scale }: { part: number; scale: number }) {
  const styles = useStyles();
  const still = useReduceMotion() !== false;
  const turn = useRef(new Animated.Value(part)).current;
  useEffect(() => {
    if (still) {
      turn.setValue(part);
      return;
    }
    const run = Animated.timing(turn, {
      toValue: part,
      duration: FILL_MS,
      useNativeDriver: true,
    });
    run.start();
    return () => run.stop();
  }, [part, still, turn]);

  // Made once, because the turn jumps when it's given new ones. A half is hidden until its turn starts, or its overlap would show.
  const [right, left] = useMemo(() => {
    const inputRange = [0, 0.001, 0.5, 0.501, 1];
    const shown = (outputRange: number[]) =>
      turn.interpolate({ inputRange, outputRange });
    const angle = (outputRange: string[]) =>
      turn.interpolate({ inputRange, outputRange });
    return [
      {
        opacity: shown([0, 1, 1, 1, 1]),
        transform: [
          { rotate: angle(["0deg", "0.36deg", "180deg", "180deg", "180deg"]) },
        ],
      },
      {
        opacity: shown([0, 0, 0, 1, 1]),
        transform: [
          { rotate: angle(["0deg", "0deg", "0deg", "0.36deg", "180deg"]) },
        ],
      },
    ];
  }, [turn]);

  // Whole pixels, so both halves of the ring round to the same size.
  const half = PixelRatio.roundToNearestPixel((RING * scale) / 2);
  const size = 2 * half;
  const over = OVERLAP * scale;
  const box = { width: size, height: size };
  const window = { width: half + over, height: size };
  // Android draws a border that's even all round as one clean stroke, so half a ring is a whole one cut in two.
  const circle = [
    styles.circle,
    box,
    { borderRadius: half, borderWidth: STROKE * scale },
  ];
  /** The window at `x`, and the half ring that starts at `hidden`, out of its sight. */
  const side = (x: number, hidden: number, turning: typeof right) => (
    <View style={[styles.window, window, { left: x }]}>
      <Animated.View style={[styles.layer, box, { left: -x }, turning]}>
        <View style={[styles.window, window, { left: hidden }]}>
          <View style={[circle, styles.filled, { left: -hidden }]} />
        </View>
      </Animated.View>
    </View>
  );
  return (
    <View style={box}>
      <View style={circle} />
      {side(half - over, 0, right)}
      {side(0, half - over, left)}
    </View>
  );
}

const useStyles = themedStyles((c) => ({
  // It has the room for one line. Text sizes and counts nobody planned for wrap before they'd be cut.
  row: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: 8,
  },
  part: { flexDirection: "row", alignItems: "center", gap: 3 },
  // The clock has empty space around it in its box, and the ring has none.
  sets: { gap: 5 },
  circle: { position: "absolute", top: 0, borderColor: c.line },
  filled: { borderColor: c.accent },
  window: { position: "absolute", top: 0, overflow: "hidden" },
  layer: { position: "absolute", top: 0 },
}));
