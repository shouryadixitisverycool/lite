import { useCallback, useMemo, useRef, useState } from "react";
import { Pressable, View } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, {
  runOnJS,
  type SharedValue,
  useAnimatedReaction,
  useAnimatedStyle,
  useSharedValue,
} from "react-native-reanimated";
import Svg, { Rect } from "react-native-svg";
import { heldZoom, LEVEL_NAMES, throughDoor } from "@/scene/view-model";
import { Haptic } from "@/ui/haptic";
import { Text, themedStyles, useColors } from "@/ui/theme";

// Each stop is a picture of what you see there: one block, a row, a session,
// a week of towers, a year of them.
const STOPS: [x: number, y: number, w: number, h: number][][] = [
  [[7, 4, 14, 18]],
  [
    [3, 10, 6, 12],
    [11, 7, 6, 15],
    [19, 4, 6, 18],
  ],
  [
    [3, 4, 14, 4],
    [3, 11, 22, 4],
    [3, 18, 10, 4],
  ],
  [
    [3, 14, 4, 8],
    [9, 5, 4, 17],
    [15, 18, 4, 4],
    [21, 9, 4, 13],
  ],
  [
    [2, 16, 2, 6],
    [5, 11, 2, 11],
    [8, 14, 2, 8],
    [11, 7, 2, 15],
    [14, 12, 2, 10],
    [17, 5, 2, 17],
    [20, 10, 2, 12],
    [23, 14, 2, 8],
  ],
];

export const LENS_HEIGHT = 60;

/**
 * The thumb's zoom. Slide along it and the space zooms with you; tap a stop to
 * go there. It's the one-handed way to do what a pinch does, and it always
 * says how far out you are.
 */
export function Lens({
  level,
  min,
  door,
  go,
  enter,
  onHold,
  width,
}: {
  level: SharedValue<number>;
  /** The closest stop there is something at. */
  min: number;
  /** Whether the camera is on something that opens as a page of its own. */
  door: boolean;
  /** Settles on a stop, from wherever the level is now. */
  go: (level: number) => void;
  /** Opens what the camera is on. */
  enter: () => void;
  /** A worklet for when a finger takes hold of the zoom. */
  onHold: (from: number) => void;
  width: number;
}) {
  const styles = useStyles();
  const c = useColors();
  const stop = width / STOPS.length;
  const from = useSharedValue(0);
  const wanted = useSharedValue(0);
  const js = useRef({ go, enter });
  js.current = { go, enter };
  const settle = useCallback((l: number) => js.current.go(l), []);
  const goIn = useCallback(() => js.current.enter(), []);
  const [current, setCurrent] = useState(() => Math.round(level.value));
  const notch = useCallback((now: number, out: boolean) => {
    setCurrent(now);
    if (out) Haptic.zoomOut();
    else Haptic.zoomIn();
  }, []);

  // One notch per level crossed, whichever hand is doing the zooming.
  useAnimatedReaction(
    () => Math.round(level.value),
    (now, before) => {
      if (before !== null && now !== before) runOnJS(notch)(now, now > before);
    },
  );

  const slide = useMemo(
    () =>
      Gesture.Pan()
        .minDistance(4)
        .onStart(() => {
          from.value = level.value;
          onHold(from.value);
        })
        .onUpdate((e) => {
          const l = from.value + e.translationX / stop;
          wanted.value = l;
          level.value = heldZoom(l, from.value, door, min, 4);
        })
        .onEnd((e) => {
          const l = wanted.value + (e.velocityX / stop) * 0.12;
          if (min < 3 && throughDoor(l, from.value, door) === "in")
            runOnJS(goIn)();
          else
            runOnJS(settle)(
              Math.min(
                4,
                Math.max(
                  throughDoor(l, from.value, door) ? 3 : min,
                  Math.round(l),
                ),
              ),
            );
        }),
    [from, level, min, door, settle, goIn, onHold, wanted, stop],
  );

  const thumb = useAnimatedStyle(() => ({
    transform: [
      { translateX: Math.min(4.25, Math.max(-0.1, level.value)) * stop },
    ],
  }));

  return (
    <GestureDetector gesture={slide}>
      <View
        style={[styles.root, { width }]}
        accessibilityRole="tablist"
        accessibilityLabel="Zoom"
        collapsable={false}
      >
        <Animated.View style={[styles.thumb, { width: stop }, thumb]} />
        {STOPS.map((rects, i) => (
          <Stop
            key={LEVEL_NAMES[i]}
            index={i}
            level={level}
            width={stop}
            off={i < min}
            selected={i === current}
            onPress={() => go(i)}
          >
            {rects.map(([x, y, w, h]) => (
              <Rect
                key={`${x}-${y}`}
                x={x}
                y={y}
                width={w}
                height={h}
                fill={c.text}
              />
            ))}
          </Stop>
        ))}
      </View>
    </GestureDetector>
  );
}

function Stop({
  index,
  level,
  width,
  off,
  selected,
  onPress,
  children,
}: {
  index: number;
  level: SharedValue<number>;
  width: number;
  off: boolean;
  selected: boolean;
  onPress: () => void;
  children: React.ReactNode;
}) {
  const styles = useStyles();
  const name = LEVEL_NAMES[index] ?? "";
  const here = useAnimatedStyle(() => ({
    opacity: Math.max(0, 1 - Math.abs(level.value - index) * 2.2),
  }));
  return (
    <Pressable
      onPress={onPress}
      disabled={off}
      accessibilityRole="tab"
      accessibilityLabel={`${name} view`}
      accessibilityState={{ disabled: off, selected }}
      style={[styles.stop, { width }, off && styles.off]}
    >
      <Svg width={28} height={26} viewBox="0 0 28 26">
        {children}
      </Svg>
      <Animated.View style={here}>
        <Text style={styles.name} maxFontSizeMultiplier={1}>
          {name}
        </Text>
      </Animated.View>
    </Pressable>
  );
}

const useStyles = themedStyles((c) => ({
  root: {
    height: LENS_HEIGHT,
    flexDirection: "row",
    backgroundColor: c.surface,
    borderRadius: 7,
  },
  thumb: {
    position: "absolute",
    top: 0,
    bottom: 0,
    borderRadius: 7,
    backgroundColor: c.secondary,
  },
  stop: { alignItems: "center", justifyContent: "center" },
  off: { opacity: 0.25 },
  name: { fontSize: 14, lineHeight: 15, fontWeight: "600" },
}));
