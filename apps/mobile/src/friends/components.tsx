import { type ReactNode, useEffect, useRef, useState } from "react";
import {
  AccessibilityInfo,
  ActivityIndicator,
  Animated,
  Pressable,
  View,
} from "react-native";
import { Text, themedStyles, useColors } from "@/ui/theme";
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
    <View style={[styles.dotBox, box]} importantForAccessibility="no">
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

/** A rounded card that lifts off the screen background. Tappable when given `onPress`. */
export function Card({
  children,
  onPress,
  accessibilityLabel,
  accessibilityHint,
}: {
  children: ReactNode;
  onPress?: () => void;
  accessibilityLabel?: string;
  accessibilityHint?: string;
}) {
  const styles = useStyles();
  if (!onPress) return <View style={styles.card}>{children}</View>;
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityHint={accessibilityHint}
      style={({ pressed }) => [styles.card, pressed && styles.pressed]}
    >
      {children}
    </Pressable>
  );
}

export function SectionTitle({ title }: { title: string }) {
  const styles = useStyles();
  return (
    <Text style={styles.section} accessibilityRole="header">
      {title}
    </Text>
  );
}

/**
 * One-tap reaction on a friend's PR set. Shows the count, and fills in when
 * you've reacted. The label says who reacted, for screen readers.
 */
export function ReactionChip({
  summary,
  onPress,
  label,
}: {
  summary: ReactionSummary;
  onPress: () => void;
  /** What the PR was, like "Bench press 65 kg × 5". */
  label: string;
}) {
  const styles = useStyles();
  const who = namesLabel(summary.names);
  return (
    <Pressable
      onPress={onPress}
      hitSlop={6}
      accessibilityRole="button"
      accessibilityState={{ selected: summary.reactedByMe }}
      accessibilityLabel={
        summary.reactedByMe
          ? `Remove your reaction to ${label}`
          : `React to ${label}`
      }
      accessibilityHint={who ? `Reacted: ${who}` : undefined}
      style={({ pressed }) => [
        styles.chip,
        summary.reactedByMe && styles.chipOn,
        pressed && styles.pressed,
      ]}
    >
      <Text style={styles.chipIcon}>👏</Text>
      {summary.count > 0 && (
        <Text
          style={[styles.chipCount, summary.reactedByMe && styles.chipOnText]}
        >
          {summary.count}
        </Text>
      )}
    </Pressable>
  );
}

export function PrBadge({ children }: { children: string }) {
  const styles = useStyles();
  return (
    <View style={styles.badge}>
      <Text style={styles.badgeText}>{children}</Text>
    </View>
  );
}

export function Button({
  label,
  onPress,
  kind = "secondary",
  busy = false,
  disabled = false,
  accessibilityLabel,
}: {
  label: string;
  onPress: () => void;
  kind?: "primary" | "secondary" | "plain" | "danger";
  busy?: boolean;
  disabled?: boolean;
  accessibilityLabel?: string;
}) {
  const styles = useStyles();
  const c = useColors();
  const off = disabled || busy;
  return (
    <Pressable
      onPress={onPress}
      disabled={off}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ disabled: off, busy }}
      style={({ pressed }) => [
        styles.button,
        kind === "primary" && styles.buttonPrimary,
        kind === "secondary" && styles.buttonSecondary,
        (kind === "plain" || kind === "danger") && styles.buttonPlain,
        off && styles.disabled,
        pressed && styles.pressed,
      ]}
    >
      {busy ? (
        <ActivityIndicator color={kind === "primary" ? c.onPrimary : c.text} />
      ) : (
        <Text
          style={[
            styles.buttonText,
            kind === "primary" && styles.buttonPrimaryText,
            kind === "plain" && styles.buttonPlainText,
            kind === "danger" && styles.buttonDangerText,
          ]}
        >
          {label}
        </Text>
      )}
    </Pressable>
  );
}

const useStyles = themedStyles((c) => ({
  dotBox: { alignItems: "center", justifyContent: "center" },
  dot: { backgroundColor: c.success },
  dotRing: { position: "absolute", backgroundColor: c.success },
  card: {
    borderRadius: 16,
    padding: 16,
    gap: 8,
    backgroundColor: c.surface,
  },
  pressed: { opacity: 0.7 },
  disabled: { opacity: 0.5 },
  section: {
    fontSize: 13,
    fontWeight: "600",
    letterSpacing: 0.6,
    textTransform: "uppercase",
    color: c.muted,
    marginTop: 8,
    marginHorizontal: 4,
  },
  chip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    minHeight: 32,
    // Wide enough for the icon and a count, so reacting doesn't shift the row.
    minWidth: 64,
    paddingHorizontal: 10,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: c.secondary,
    justifyContent: "center",
  },
  chipOn: { backgroundColor: c.primary, borderColor: c.primary },
  chipIcon: { fontSize: 15 },
  chipCount: { fontSize: 14, fontWeight: "600", fontVariant: ["tabular-nums"] },
  chipOnText: { color: c.onPrimary },
  badge: {
    borderRadius: 6,
    paddingHorizontal: 6,
    paddingVertical: 1,
    backgroundColor: c.pr,
  },
  badgeText: { fontSize: 12, fontWeight: "700" },
  button: {
    minHeight: 48,
    paddingHorizontal: 20,
    borderRadius: 24,
    alignItems: "center",
    justifyContent: "center",
  },
  buttonPrimary: { backgroundColor: c.primary },
  buttonSecondary: { backgroundColor: c.secondary },
  buttonPlain: { minHeight: 44, paddingHorizontal: 12 },
  buttonText: { fontSize: 16, fontWeight: "600" },
  buttonPrimaryText: { color: c.onPrimary },
  buttonPlainText: { color: c.primary },
  buttonDangerText: { color: c.error },
}));
