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
/** How far the ring's left half reaches over the right one, so no line shows where they meet. */
const OVERLAP = 0.75;
const FILL_MS = 250;
/** Just over how wide "59 min" is at 14, the widest time under 10 hours. */
const TIME = 44;

/** How far a workout is: a clock and the time, a ring and the sets, and a lock while it's private. A screen reader hears it as one sentence. */
export function HeaderStatus({
  elapsedMs,
  done,
  total,
  isPrivate,
  brief = false,
}: {
  elapsedMs: number;
  done: number;
  total: number;
  isPrivate: boolean;
  /** Without the sets, where something else needs the room. A screen reader still hears them. */
  brief?: boolean;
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
      {total > 0 && !brief && (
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

  // Made once, because the turn jumps when it's given new ones.
  const [right, left] = useMemo(() => {
    const inputRange = [0, 0.5, 1];
    const angle = (outputRange: string[]) => [
      { rotate: turn.interpolate({ inputRange, outputRange }) },
    ];
    return [
      { transform: angle(["0deg", "180deg", "180deg"]) },
      {
        transform: angle(["0deg", "0deg", "180deg"]),
        // Its overlap would show before the right half is full.
        opacity: turn.interpolate({
          inputRange: [0, 0.5, 0.501, 1],
          outputRange: [0, 0, 1, 1],
        }),
      },
    ];
  }, [turn]);

  // Whole pixels, so both halves round to the same size.
  const half = PixelRatio.roundToNearestPixel((RING * scale) / 2);
  const over = PixelRatio.roundToNearestPixel(OVERLAP * scale);
  const size = 2 * half;
  const box = { width: size, height: size };
  // Android draws a border that's even all round as one clean stroke, so half a ring is a whole one cut in two.
  const circle = [
    styles.circle,
    box,
    { borderRadius: half, borderWidth: STROKE * scale },
  ];
  /** The window at `x`, and the half ring that starts at `hidden`, out of its sight. Both are `width` wide. */
  const side = (
    x: number,
    hidden: number,
    width: number,
    turning: typeof right | typeof left,
  ) => (
    <View style={[styles.window, { left: x, width, height: size }]}>
      <Animated.View style={[styles.layer, box, { left: -x }, turning]}>
        <View style={[styles.window, { left: hidden, width, height: size }]}>
          <View style={[circle, styles.filled, { left: -hidden }]} />
        </View>
      </Animated.View>
    </View>
  );
  return (
    <View style={box}>
      <View style={circle} />
      {side(half, 0, half, right)}
      {side(0, half - over, half + over, left)}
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
