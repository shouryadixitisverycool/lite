// The picture you tap in the list grows into the place where the same person stands on the workout's page.
import type { ExerciseItem } from "@lite/core";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Animated, type HostInstance, StyleSheet, View } from "react-native";
import { useReduceMotion } from "@/ui/reduce-motion";
import { useColors } from "@/ui/theme";

export interface Frame {
  y: number;
  height: number;
  /** What the page's camera shows of the same pose. */
  stage?: { y: number; height: number };
  /** The set they do in the picture. They finish it on the page before they stand. */
  doing?: { item: ExerciseItem; id: string; weightG: number | null };
}

interface Carried {
  uri: string;
  x: number;
  y: number;
  size: number;
  /** What the picture shows of someone who stands, in metres. */
  frame: Frame | undefined;
  at: number;
}
/** What the page's own camera shows of someone who stands. */
const STAGE = { y: 0.925, height: 2.23 };
let carried: Carried | null = null;

/** Call it as the tap opens the workout. `then` says whether it did. */
export function carry(
  view: HostInstance | null,
  uri: string | null,
  then: () => boolean,
  frame?: Frame,
) {
  if (!view || !uri) {
    then();
    return;
  }
  view.measureInWindow((x, y, width) => {
    const before = carried;
    carried = { uri, x, y, size: width, frame, at: performance.now() };
    // Another tap was first, so its picture stays.
    if (!then()) carried = before;
  });
}

/** The set of the picture that's on its way here. */
export const arriving = (): Frame["doing"] | null =>
  (carried && performance.now() - carried.at < 1500 && carried.frame?.doing) ||
  null;

/** Lies over the 3D. `inset` is the part of it that words cover. */
export function Landing({
  inset: { left = 0, bottom = 0 } = {},
}: {
  inset?: { left?: number; bottom?: number };
}) {
  const c = useColors();
  const reduced = useReduceMotion() !== false;
  // Only right after the tap. Back from another screen there's nothing to carry.
  const [from] = useState(() =>
    carried && performance.now() - carried.at < 1500 ? carried : null,
  );
  const box = useRef<HostInstance>(null);
  const [to, setTo] = useState<{
    x: number;
    y: number;
    w: number;
    h: number;
  }>();
  const [gone, setGone] = useState(false);
  const move = useRef(new Animated.Value(0)).current;
  const fade = useRef(new Animated.Value(1)).current;
  useLayoutEffect(() => {
    carried = null;
    if (!from || reduced) return;
    box.current?.measureInWindow((x, y, w, h) =>
      // No room for a picture, so the page just shows.
      w > left && h > bottom ? setTo({ x, y, w, h }) : setGone(true),
    );
  }, [from, reduced, left, bottom]);
  useEffect(() => {
    if (!to) return;
    const run = Animated.sequence([
      Animated.spring(move, {
        toValue: 1,
        stiffness: 210,
        damping: 26,
        mass: 1,
        useNativeDriver: true,
      }),
      Animated.timing(fade, {
        toValue: 0,
        duration: 160,
        useNativeDriver: true,
      }),
    ]);
    run.start(() => setGone(true));
    return () => run.stop();
  }, [to, move, fade]);
  if (!from || reduced || gone) return null;
  const room = to ? Math.min(to.w - left, to.h - bottom) : from.size;
  // A close-up grows to where that part of the body is on the page.
  const stage = from.frame?.stage ?? STAGE;
  const metre = room / stage.height;
  const size = from.frame ? from.frame.height * metre : room;
  const middle = to
    ? {
        x: left + (to.w - left) / 2,
        y:
          (to.h - bottom) / 2 +
          (from.frame ? (stage.y - from.frame.y) * metre : 0),
      }
    : { x: 0, y: 0 };
  const start = to
    ? {
        x: from.x - to.x + from.size / 2 - middle.x,
        y: from.y - to.y + from.size / 2 - middle.y,
      }
    : { x: 0, y: 0 };
  return (
    <View
      ref={box}
      collapsable={false}
      style={[StyleSheet.absoluteFill, { pointerEvents: "none" }]}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      {/* The live one waits behind this, or there would be two of you. */}
      <Animated.View
        style={[
          StyleSheet.absoluteFill,
          { backgroundColor: c.background, opacity: fade },
        ]}
      />
      {to && (
        <Animated.Image
          source={{ uri: from.uri }}
          style={{
            position: "absolute",
            left: middle.x - size / 2,
            top: middle.y - size / 2,
            width: size,
            height: size,
            opacity: fade,
            transform: [
              {
                translateX: move.interpolate({
                  inputRange: [0, 1],
                  outputRange: [start.x, 0],
                }),
              },
              {
                translateY: move.interpolate({
                  inputRange: [0, 1],
                  outputRange: [start.y, 0],
                }),
              },
              {
                scale: move.interpolate({
                  inputRange: [0, 1],
                  outputRange: [from.size / size, 1],
                }),
              },
            ],
          }}
        />
      )}
    </View>
  );
}
