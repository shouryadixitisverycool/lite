import type { ReactNode } from "react";
import { ActivityIndicator, Pressable, type ViewStyle } from "react-native";
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { Haptic } from "@/ui/haptic";
import { Text, themedStyles, useColors } from "@/ui/theme";
import { Glyph, type GlyphName } from "./glyph";
import { useStill } from "./reduce-motion";

const DEPTH = 5;

/**
 * A button. In this app a thing with depth can be pressed and a flat thing
 * can't, so a key stands on its own edge and sinks under the finger.
 */
export function Key({
  glyph,
  label,
  onPress,
  onLongPress,
  tone = "plain",
  size = 56,
  wide = false,
  busy = false,
  disabled = false,
  selected,
  a11y,
  hint,
  style,
  children,
}: {
  glyph?: GlyphName;
  /** Shown on the key. Leave it out when the glyph is enough. */
  label?: string | undefined;
  onPress: () => void;
  onLongPress?: (() => void) | undefined;
  /** `ink` is the one main action on a screen. */
  tone?: "ink" | "plain" | "danger";
  size?: number;
  wide?: boolean;
  busy?: boolean;
  disabled?: boolean;
  selected?: boolean;
  /** What a screen reader says. Defaults to the label. */
  a11y?: string;
  hint?: string;
  style?: ViewStyle | undefined;
  children?: ReactNode;
}) {
  const styles = useStyles();
  const c = useColors();
  const still = useStill();
  const down = useSharedValue(0);
  const off = disabled || busy;
  const ink = tone === "ink" || selected === true;
  const color = ink ? c.onPrimary : tone === "danger" ? c.error : c.text;
  const face = useAnimatedStyle(() => ({
    transform: [{ translateY: down.value * (DEPTH - 1) }],
  }));
  return (
    <Pressable
      disabled={off}
      onPress={() => {
        Haptic.click();
        onPress();
      }}
      onLongPress={onLongPress}
      onPressIn={() => {
        down.value = still ? 1 : withTiming(1, { duration: 40 });
      }}
      onPressOut={() => {
        down.value = still
          ? 0
          : withSpring(0, { stiffness: 500, damping: 18, mass: 0.7 });
      }}
      accessibilityRole="button"
      accessibilityLabel={a11y ?? label}
      accessibilityHint={hint}
      accessibilityState={{
        disabled: off,
        busy,
        ...(selected !== undefined && { selected }),
      }}
      hitSlop={size < 48 ? (48 - size) / 2 : 0}
      style={[
        { height: size + DEPTH },
        wide ? styles.wide : { minWidth: size },
        disabled && styles.off,
        style,
      ]}
    >
      <Animated.View
        style={[
          styles.edge,
          { top: DEPTH, backgroundColor: ink ? c.muted : c.secondary },
        ]}
      />
      <Animated.View
        style={[
          styles.face,
          { height: size, backgroundColor: ink ? c.primary : c.surface },
          face,
        ]}
      >
        {busy ? (
          <ActivityIndicator color={color} />
        ) : (
          <>
            {glyph ? (
              <Glyph
                name={glyph}
                size={Math.min(26, size * 0.46)}
                color={color}
              />
            ) : null}
            {label ? (
              <Text
                numberOfLines={1}
                style={[styles.label, { color, fontSize: size < 46 ? 17 : 20 }]}
              >
                {label}
              </Text>
            ) : null}
            {children}
          </>
        )}
      </Animated.View>
    </Pressable>
  );
}

const useStyles = themedStyles(() => ({
  wide: { flex: 1 },
  off: { opacity: 0.4 },
  edge: { position: "absolute", left: 0, right: 0, bottom: 0, borderRadius: 7 },
  face: {
    borderRadius: 7,
    paddingHorizontal: 12,
    flexDirection: "row",
    gap: 8,
    alignItems: "center",
    justifyContent: "center",
  },
  label: { fontWeight: "600" },
}));
