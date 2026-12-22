import { useRef, useState } from "react";
import { type LayoutChangeEvent, Pressable } from "react-native";
import Animated, {
  cancelAnimation,
  Easing,
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { confirmAction } from "@/settings/confirm";
import { Haptic } from "@/ui/haptic";
import { Text, themedStyles, useColors } from "@/ui/theme";
import { Glyph, type GlyphName } from "./glyph";

const HOLD_MS = 750;
const TICKS = 7;

/**
 * Something you can't undo. Holding fills it and the ticks under your finger
 * get heavier until it goes. A tap asks in words instead, which is also what
 * a screen reader gets.
 */
export function Hold({
  label,
  glyph,
  onDone,
  ask,
  tone = "danger",
  disabled = false,
  a11y,
}: {
  label: string;
  glyph: GlyphName;
  onDone: () => void;
  /** The question a tap asks. */
  ask: { title: string; message: string; confirm: string };
  tone?: "danger" | "ink";
  disabled?: boolean;
  a11y?: string;
}) {
  const styles = useStyles();
  const c = useColors();
  const [width, setWidth] = useState(0);
  const fill = useSharedValue(0);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const fired = useRef(false);
  const stop = () => {
    for (const t of timers.current) clearTimeout(t);
    timers.current = [];
    cancelAnimation(fill);
    fill.value = withTiming(0, { duration: 160 });
  };
  const start = () => {
    fired.current = false;
    // The fill says how much longer to hold, so it runs under reduced motion too.
    fill.value = withTiming(1, {
      duration: HOLD_MS,
      easing: Easing.linear,
      reduceMotion: ReduceMotion.Never,
    });
    for (let i = 1; i <= TICKS; i++)
      timers.current.push(
        setTimeout(() => Haptic.charge(i / TICKS), (HOLD_MS * i) / (TICKS + 1)),
      );
    timers.current.push(
      setTimeout(() => {
        fired.current = true;
        if (tone === "danger") Haptic.crumble();
        else Haptic.land();
        stop();
        onDone();
      }, HOLD_MS),
    );
  };
  const bar = useAnimatedStyle(() => ({ width: fill.value * width }));
  const ink = tone === "danger" ? c.error : c.text;
  const askFirst = () =>
    void confirmAction({ ...ask, destructive: tone === "danger" }).then(
      (ok) => ok && onDone(),
    );
  return (
    <Pressable
      disabled={disabled}
      onLayout={(e: LayoutChangeEvent) => setWidth(e.nativeEvent.layout.width)}
      onPressIn={start}
      onPressOut={stop}
      // A long press on Android would otherwise also count as a press.
      onLongPress={() => {}}
      delayLongPress={HOLD_MS / 2}
      onPress={() => {
        if (!fired.current) askFirst();
      }}
      accessibilityRole="button"
      accessibilityLabel={a11y ?? label}
      accessibilityState={{ disabled }}
      style={[styles.root, { borderColor: ink }, disabled && styles.off]}
    >
      <Animated.View style={[styles.fill, { backgroundColor: ink }, bar]} />
      <Glyph name={glyph} color={ink} size={20} />
      <Text style={[styles.label, { color: ink }]} numberOfLines={1}>
        {label}
      </Text>
    </Pressable>
  );
}

const useStyles = themedStyles(() => ({
  root: {
    height: 52,
    borderRadius: 7,
    borderWidth: 2,
    flexDirection: "row",
    gap: 10,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 16,
    overflow: "hidden",
  },
  off: { opacity: 0.4 },
  fill: { position: "absolute", left: 0, top: 0, bottom: 0, opacity: 0.35 },
  label: { fontWeight: "600", fontSize: 19 },
}));
