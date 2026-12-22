import { type ReactNode, useEffect, useRef, useState } from "react";
import { AccessibilityInfo, Animated, View } from "react-native";
import { themedStyles } from "@/ui/theme";

// The last answer from the system, so rows that mount later know it at once.
let lastReduceMotion: boolean | null = null;

/**
 * Whether the system asks for less motion: null until it answers. Starts from
 * the last known answer, then asks again and follows changes.
 */
export function useReduceMotion(): boolean | null {
  const [reduce, setReduce] = useState(lastReduceMotion);
  useEffect(() => {
    let live = true;
    const update = (r: boolean) => {
      lastReduceMotion = r;
      if (live) setReduce(r);
    };
    AccessibilityInfo.isReduceMotionEnabled().then(update, () => update(true));
    const sub = AccessibilityInfo.addEventListener(
      "reduceMotionChanged",
      update,
    );
    return () => {
      live = false;
      sub.remove();
    };
  }, []);
  return reduce;
}

/** The green "training now" dot. A soft ring pulses around it unless reduce motion is on. */
export function LiveDot({ size = 10 }: { size?: number }) {
  const styles = useStyles();
  const reduce = useReduceMotion() !== false;
  const pulse = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (reduce) return;
    const loop = Animated.loop(
      Animated.timing(pulse, {
        toValue: 1,
        duration: 1600,
        useNativeDriver: true,
      }),
    );
    loop.start();
    return () => {
      loop.stop();
      pulse.setValue(0);
    };
  }, [reduce, pulse]);
  // The box leaves room for the ring. Negative margins keep the dot itself
  // flush with the text around it.
  const box = {
    width: size * 2,
    height: size * 2,
    marginHorizontal: -size / 2,
  };
  const dot = { width: size, height: size, borderRadius: size / 2 };
  return (
    <View
      style={[styles.dotBox, box]}
      // Decoration: the text beside it already says "Training now".
      importantForAccessibility="no"
      accessibilityElementsHidden
    >
      {!reduce && (
        <Animated.View
          style={[
            styles.dotRing,
            dot,
            {
              opacity: pulse.interpolate({
                inputRange: [0, 1],
                outputRange: [0.5, 0],
              }),
              transform: [
                {
                  scale: pulse.interpolate({
                    inputRange: [0, 1],
                    outputRange: [1, 2],
                  }),
                },
              ],
            },
          ]}
        />
      )}
      <View style={[styles.dot, dot]} />
    </View>
  );
}

/**
 * Fades a row in when it arrives while the screen is open, like a friend's
 * new set. `animate` counts only on mount: the row starts hidden, then fades
 * in once the system says motion is fine, or shows at once if it isn't.
 */
export function FadeIn({
  animate,
  children,
}: {
  animate: boolean;
  children: ReactNode;
}) {
  const reduce = useReduceMotion();
  const fade = useRef(animate && reduce !== true).current;
  const opacity = useRef(new Animated.Value(fade ? 0 : 1)).current;
  useEffect(() => {
    if (!fade || reduce === null) return;
    if (reduce) return opacity.setValue(1);
    const anim = Animated.timing(opacity, {
      toValue: 1,
      duration: 250,
      useNativeDriver: true,
    });
    anim.start();
    return () => anim.stop();
  }, [fade, reduce, opacity]);
  return <Animated.View style={{ opacity }}>{children}</Animated.View>;
}

const useStyles = themedStyles((c) => ({
  dotBox: { alignItems: "center", justifyContent: "center" },
  dotRing: { position: "absolute", backgroundColor: c.success },
  dot: { backgroundColor: c.success },
}));
