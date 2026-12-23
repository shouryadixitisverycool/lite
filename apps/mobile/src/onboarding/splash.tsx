import { useCallback, useMemo, useRef, useState } from "react";
import { useWindowDimensions, View } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, {
  FadeInUp,
  ReduceMotion,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { isThrow } from "@/scene/block-size";
import { Glyph } from "@/space/glyph";
import { Key } from "@/space/key";
import { GROUPS, HUES } from "@/space/muscles";
import { SPRING, useStill } from "@/space/reduce-motion";
import { Haptic } from "@/ui/haptic";
import { Text, themedStyles } from "@/ui/theme";

// A first tower: widths as a share of the screen, bottom one first.
export const STACK = [0.62, 0.5, 0.56, 0.42, 0.34];

/**
 * The first thing anyone sees: a tower going up, and the key that throws. It
 * works here the way it works on every set, so you've learned it before you
 * lift anything.
 */
export function Splash({ onGetStarted }: { onGetStarted: () => void }) {
  const styles = useStyles();
  const still = useStill();
  const { width, height } = useWindowDimensions();
  const { bottom } = useSafeAreaInsets();
  const push = useSharedValue(0);
  const gone = useSharedValue(0);
  const [leaving, setLeaving] = useState(false);
  const slab = Math.min(78, (height - 330) / STACK.length);

  const js = useRef(() => {});
  js.current = () => {
    if (leaving) return;
    setLeaving(true);
    Haptic.toss();
    gone.value = withTiming(1, { duration: still ? 0 : 340 });
    // The next step never waits for the picture.
    setTimeout(onGetStarted, still ? 0 : 200);
  };
  const go = useCallback(() => js.current(), []);
  const shove = useMemo(
    () =>
      Gesture.Pan()
        .activeOffsetY([-8, 8])
        .onUpdate((e) => {
          push.value = Math.max(0, -e.translationY);
        })
        .onEnd((e, done) => {
          if (done && isThrow(e)) runOnJS(go)();
        })
        .onFinalize(() => {
          push.value = withSpring(0, SPRING);
        }),
    [go, push],
  );
  const tower = useAnimatedStyle(() => ({
    transform: [
      { translateY: -push.value * 1.2 - gone.value * height },
      { rotate: `${gone.value * 14}deg` },
    ],
  }));
  const key = useAnimatedStyle(() => ({
    transform: [{ translateY: -Math.min(40, push.value * 0.45) }],
  }));
  return (
    <View style={styles.root}>
      <Text style={styles.name} accessibilityRole="header">
        lite
      </Text>
      <View style={[styles.floor, { height: 214 + bottom }]} />
      <Animated.View
        style={[styles.tower, { bottom: 200 + bottom }, tower]}
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      >
        {STACK.map((w, i) => {
          const hue = HUES[GROUPS[i] ?? "other"];
          return (
            <Animated.View
              // biome-ignore lint/suspicious/noArrayIndexKey: a fixed stack
              key={i}
              entering={FadeInUp.delay(150 + i * 170)
                .springify()
                .damping(15)
                .stiffness(210)
                .reduceMotion(ReduceMotion.System)}
              style={{
                width: width * w,
                height: slab,
                backgroundColor: hue.front,
                borderTopWidth: 12,
                borderTopColor: hue.top,
              }}
            />
          );
        })}
      </Animated.View>
      <GestureDetector gesture={shove}>
        <Animated.View
          style={[styles.dock, { bottom: 34 + bottom }, key]}
          collapsable={false}
        >
          <Glyph name="toss" size={28} weight={3} />
          <Key
            glyph="right"
            tone="ink"
            size={76}
            style={{ width: 168 }}
            onPress={go}
            a11y="Get started"
          />
        </Animated.View>
      </GestureDetector>
    </View>
  );
}

const useStyles = themedStyles((c) => ({
  root: { flex: 1, backgroundColor: c.background, overflow: "hidden" },
  name: {
    position: "absolute",
    top: 56,
    left: 24,
    fontSize: 84,
    lineHeight: 88,
    fontWeight: "800",
  },
  floor: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: c.floor,
  },
  tower: {
    position: "absolute",
    left: 0,
    right: 0,
    alignItems: "center",
    flexDirection: "column-reverse",
  },
  dock: {
    position: "absolute",
    left: 0,
    right: 0,
    alignItems: "center",
    gap: 6,
  },
}));
