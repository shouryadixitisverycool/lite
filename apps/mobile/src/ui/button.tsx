import { ActivityIndicator } from "react-native";
import { Pressable, type PressHaptic } from "./pressable";
import { Text, themedStyles, useColors } from "./theme";

export type ButtonKind = "primary" | "secondary" | "plain" | "danger";

/** A button. Primary is a screen's accent button, usually the only one; `plain` and `danger` are text-only. */
export function Button({
  label,
  onPress,
  onLongPress,
  onPressIn,
  onPressOut,
  kind = "secondary",
  busy = false,
  disabled = false,
  haptic = "tap",
  fill = false,
  tall = false,
  compact = false,
  flush = false,
  readableOff = false,
  accessibilityLabel,
  accessibilityHint,
  longPressLabel,
  maxFontSizeMultiplier,
  numberOfLines,
}: {
  label: string;
  onPress: () => void;
  /** A shortcut. What it does also needs a control you can see. */
  onLongPress?: (() => void) | undefined;
  onPressIn?: () => void;
  onPressOut?: () => void;
  kind?: ButtonKind;
  busy?: boolean;
  disabled?: boolean;
  /** `none` when it only opens a screen, or when its result has its own haptic. */
  haptic?: PressHaptic;
  /** Takes the full height of its box, to match a taller button beside it. */
  fill?: boolean;
  /** Makes a secondary button the size of a primary one, where the two swap or line up. */
  tall?: boolean;
  /** Less padding beside the label, for a row shared with something that needs the width. */
  compact?: boolean;
  /** Ends the label at the button's right edge, where a negative margin can't: Android's header ignores taps outside its box. */
  flush?: boolean;
  /** While disabled, a `secondary` button has muted text instead of fading, for one that starts out disabled and has to be read. */
  readableOff?: boolean;
  accessibilityLabel?: string;
  accessibilityHint?: string | undefined;
  /** What holding does. Screen readers offer it as an action only with this. */
  longPressLabel?: string | undefined;
  /** Only where a longer label would push something more important away. */
  maxFontSizeMultiplier?: number;
  /** For a label with a name in it, which can be very long. */
  numberOfLines?: number;
}) {
  const styles = useStyles();
  const c = useColors();
  const off = disabled || busy;
  const muted = readableOff && disabled && kind === "secondary";
  return (
    <Pressable
      haptic={haptic}
      onPress={onPress}
      onLongPress={onLongPress}
      onPressIn={onPressIn}
      onPressOut={onPressOut}
      accessibilityActions={
        onLongPress && longPressLabel
          ? [{ name: "longpress", label: longPressLabel }]
          : undefined
      }
      onAccessibilityAction={
        onLongPress && longPressLabel
          ? (e) => {
              if (!off && e.nativeEvent.actionName === "longpress")
                onLongPress();
            }
          : undefined
      }
      disabled={off}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled: off, busy }}
      style={[
        styles.button,
        kind === "primary" && styles.primary,
        kind === "secondary" && styles.secondary,
        (kind === "plain" || kind === "danger") && styles.plain,
        fill && styles.fill,
        tall && kind === "secondary" && styles.tall,
        compact && styles.compact,
        flush && styles.flush,
        off && !muted && styles.disabled,
      ]}
    >
      {busy ? (
        <ActivityIndicator color={kind === "primary" ? c.onAccent : c.text} />
      ) : (
        <Text
          maxFontSizeMultiplier={maxFontSizeMultiplier}
          numberOfLines={numberOfLines}
          style={[
            styles.text,
            kind === "primary" && styles.primaryText,
            kind === "plain" && styles.plainText,
            kind === "danger" && styles.dangerText,
            muted && styles.mutedText,
          ]}
        >
          {label}
        </Text>
      )}
    </Pressable>
  );
}

const useStyles = themedStyles((c, dark) => ({
  button: {
    minHeight: 48,
    maxWidth: "100%", // In a browser a long label would run off a wrapping row.
    paddingHorizontal: 20,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
  },
  primary: { minHeight: 56, backgroundColor: c.accent },
  // 1.5 px outlines disappear on black, so dark mode fills instead.
  secondary: dark
    ? { backgroundColor: c.secondary }
    : { borderWidth: 1.5, borderColor: c.text },
  // The outline takes width too, so the padding gives it back.
  tall: { minHeight: 56, paddingHorizontal: dark ? 20 : 18.5 },
  plain: { paddingHorizontal: 12 },
  fill: { flexGrow: 1 },
  compact: { paddingHorizontal: 12 },
  // A short label still has 48 to tap.
  flush: { minWidth: 48, paddingRight: 0, alignItems: "flex-end" },
  disabled: { opacity: 0.5 },
  text: { fontSize: 16, fontWeight: "600", textAlign: "center" },
  primaryText: { color: c.onAccent },
  plainText: { color: c.primary },
  dangerText: { color: c.error },
  mutedText: { color: c.muted },
}));
