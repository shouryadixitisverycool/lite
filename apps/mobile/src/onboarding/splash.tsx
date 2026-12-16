import { useEffect, useRef, useState } from "react";
import { AccessibilityInfo, Animated, Pressable, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Text, themedStyles } from "@/ui/theme";

const LINES = ["Log every set.", "See when friends train.", "That's lite."];
const CHAR_MS = 45;
const LINE_PAUSE_MS = 400;

/** One animated screen: the lines type out one by one, then "Get started" springs in. */
export function Splash({ onGetStarted }: { onGetStarted: () => void }) {
  const styles = useStyles();
  // How many characters of all lines together are showing.
  const [shown, setShown] = useState(0);
  const total = LINES.join("").length;
  const done = shown >= total;
  const spring = useRef(new Animated.Value(0)).current;
  const reduceMotion = useRef(false);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let cancelled = false;
    AccessibilityInfo.isReduceMotionEnabled().then(
      (reduce) => {
        if (cancelled) return;
        if (reduce) {
          reduceMotion.current = true;
          return setShown(total);
        }
        let n = 0;
        const tick = () => {
          n += 1;
          setShown(n);
          if (n >= total) return;
          // Pause at the end of each line before typing the next.
          const lineEnd = LINES.some(
            (_, i) => LINES.slice(0, i + 1).join("").length === n,
          );
          timer = setTimeout(tick, lineEnd ? LINE_PAUSE_MS : CHAR_MS);
        };
        timer = setTimeout(tick, LINE_PAUSE_MS);
      },
      () => setShown(total),
    );
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [total]);

  useEffect(() => {
    if (!done) return;
    // Reduced motion: the button is just there, with no bounce or growth.
    if (reduceMotion.current) return spring.setValue(1);
    // Low stiffness and damping so the button overshoots and settles slowly.
    Animated.spring(spring, {
      toValue: 1,
      stiffness: 60,
      damping: 6,
      mass: 1,
      useNativeDriver: true,
    }).start();
  }, [done, spring]);

  let left = shown;
  const visible = LINES.map((line) => {
    const part = line.slice(0, Math.max(0, left));
    left -= line.length;
    return part;
  });

  return (
    <SafeAreaView style={styles.screen}>
      <View
        accessible
        accessibilityLabel={LINES.join(" ")}
        style={styles.lines}
      >
        {visible.map((text, i) => (
          <Text key={LINES[i]} style={styles.line}>
            {text}
          </Text>
        ))}
      </View>
      <Animated.View
        style={{
          opacity: spring.interpolate({
            inputRange: [0, 0.3],
            outputRange: [0, 1],
            extrapolate: "clamp",
          }),
          transform: [
            {
              translateY: spring.interpolate({
                inputRange: [0, 1],
                outputRange: [80, 0],
              }),
            },
            {
              scale: spring.interpolate({
                inputRange: [0, 1],
                outputRange: [0.8, 1],
              }),
            },
          ],
        }}
      >
        <Pressable
          accessibilityRole="button"
          disabled={!done}
          onPress={onGetStarted}
          style={styles.button}
        >
          <Text style={styles.buttonText}>Get started</Text>
        </Pressable>
      </Animated.View>
    </SafeAreaView>
  );
}

const useStyles = themedStyles((c) => ({
  screen: { flex: 1, padding: 24, justifyContent: "space-between" },
  lines: { flex: 1, justifyContent: "center", gap: 8 },
  line: { fontSize: 32, fontWeight: "600", minHeight: 40 },
  button: {
    minHeight: 56,
    borderRadius: 28,
    backgroundColor: c.primary,
    alignItems: "center",
    justifyContent: "center",
  },
  buttonText: { color: c.onPrimary, fontSize: 18, fontWeight: "600" },
}));
