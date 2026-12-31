import { useEffect, useRef } from "react";
import { Animated, View } from "react-native";
import { countLabel, groupDigits } from "@/friends/stats";
import { Icon } from "@/ui/icon";
import { useTextScale } from "@/ui/large-text";
import { useReduceMotion } from "@/ui/reduce-motion";
import { Text, themedStyles } from "@/ui/theme";
import { spokenTime } from "./stopwatch";

/** Beside 14 text. Even, so each half of the ring is whole. */
const RING = 14;
const STROKE = 3;
const FILL_MS = 250;
/** How wide Archivo's tabular digits are at 14. */
const DIGIT = 0.568 * 14;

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
          // Keeps a second digit's place, so the sets don't move at 10 minutes.
          style={minutes < 10 && { marginRight: DIGIT * scale }}
        >
          {h === 0
            ? `${minutes} min`
            : `${h} h ${String(minutes % 60).padStart(2, "0")}`}
        </Text>
      </View>
      {total > 0 && (
        <View style={[styles.part, styles.sets]}>
          <Ring part={done / total} size={2 * Math.round((RING * scale) / 2)} />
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
function Ring({ part, size }: { part: number; size: number }) {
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

  const half = size / 2;
  const borderWidth = (STROKE * size) / RING;
  const box = { width: size, height: size };
  const window = { width: half, height: size };
  const spin = (outputRange: string[]) => ({
    transform: [
      { rotate: turn.interpolate({ inputRange: [0, 0.5, 1], outputRange }) },
    ],
  });
  return (
    <View style={box}>
      <View style={[styles.track, box, { borderRadius: half, borderWidth }]} />
      <View style={[styles.window, window, { left: half }]}>
        <Animated.View
          style={[
            styles.layer,
            box,
            { left: -half },
            spin(["0deg", "180deg", "180deg"]),
          ]}
        >
          <View
            style={[
              styles.arc,
              window,
              {
                left: 0,
                borderWidth,
                borderRightWidth: 0,
                borderTopLeftRadius: half,
                borderBottomLeftRadius: half,
              },
            ]}
          />
        </Animated.View>
      </View>
      <View style={[styles.window, window, { left: 0 }]}>
        <Animated.View
          style={[
            styles.layer,
            box,
            { left: 0 },
            spin(["0deg", "0deg", "180deg"]),
          ]}
        >
          <View
            style={[
              styles.arc,
              window,
              {
                left: half,
                borderWidth,
                borderLeftWidth: 0,
                borderTopRightRadius: half,
                borderBottomRightRadius: half,
              },
            ]}
          />
        </Animated.View>
      </View>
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
  track: { position: "absolute", borderColor: c.line },
  window: { position: "absolute", top: 0, overflow: "hidden" },
  layer: { position: "absolute", top: 0 },
  arc: { position: "absolute", top: 0, borderColor: c.accent },
}));
