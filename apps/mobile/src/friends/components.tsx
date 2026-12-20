import { type ReactNode, useEffect, useRef, useState } from "react";
import { AccessibilityInfo, Animated, Pressable, View } from "react-native";
import { Text, themedStyles } from "@/ui/theme";
import { namesLabel, type ReactionSummary } from "./logic";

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

/** The `ink` "training now" dot. A soft ring pulses around it unless reduce motion is on. */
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
 * Fades a row in over 120 ms when it arrives while the screen is open, like a friend's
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
      duration: 120,
      useNativeDriver: true,
    });
    anim.start();
    return () => anim.stop();
  }, [fade, reduce, opacity]);
  return <Animated.View style={{ opacity }}>{children}</Animated.View>;
}

/**
 * Clap on a friend's record set (spec, "Friends"). Reads "Clapped" once you
 * have, with the count of claps after it. A second tap takes the clap back.
 * The label says who clapped, for screen readers.
 */
export function ClapButton({
  summary,
  onPress,
  label,
}: {
  summary: ReactionSummary;
  onPress: () => void;
  /** What the record was, like "Bench press 65 kg × 5". */
  label: string;
}) {
  const styles = useStyles();
  const who = namesLabel(summary.names);
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityState={{ selected: summary.reactedByMe }}
      accessibilityLabel={
        summary.reactedByMe
          ? `Remove your reaction to ${label}`
          : `React to ${label}`
      }
      accessibilityHint={who ? `Clapped: ${who}` : undefined}
      style={({ pressed }) => [styles.clap, pressed && styles.pressed]}
    >
      <Text style={styles.clapText}>
        {summary.reactedByMe ? "Clapped" : "Clap"}
      </Text>
      {summary.count > 0 && <Text role="small">{summary.count}</Text>}
    </Pressable>
  );
}

const useStyles = themedStyles((c, dark) => ({
  dotBox: { alignItems: "center", justifyContent: "center" },
  dot: { backgroundColor: c.text },
  dotRing: { position: "absolute", backgroundColor: c.text },
  pressed: { opacity: 0.7 },
  // The secondary button's look (ui/button.tsx), with room for the count.
  clap: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    minHeight: 48,
    paddingHorizontal: 16,
    borderRadius: 8,
    ...(dark
      ? { backgroundColor: c.secondary }
      : { borderWidth: 1.5, borderColor: c.text }),
  },
  clapText: { fontWeight: "600" },
}));
