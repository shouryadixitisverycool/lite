import { ActivityIndicator } from "react-native";
import { Pressable, type PressHaptic } from "./pressable";
import { Text, themedStyles, useColors } from "./theme";

export type ButtonKind = "primary" | "secondary" | "plain" | "danger";

/** A button. Primary is the one orange button on a screen; `plain` and `danger` are text-only. */
export function Button({
  label,
  onPress,
  kind = "secondary",
  busy = false,
  disabled = false,
  haptic = "tap",
  accessibilityLabel,
  onLongPress,
  longPressLabel,
}: {
  label: string;
  onPress: () => void;
  kind?: ButtonKind;
  busy?: boolean;
  disabled?: boolean;
  /** `none` when it only opens a screen, or when its result has its own haptic. */
  haptic?: PressHaptic;
  accessibilityLabel?: string;
  onLongPress?: () => void;
  /** What holding does, for screen readers, which offer it as an action. */
  longPressLabel?: string;
}) {
  const styles = useStyles();
  const c = useColors();
  const off = disabled || busy;
  return (
    <Pressable
      haptic={haptic}
      onPress={onPress}
      onLongPress={onLongPress}
      accessibilityActions={
        onLongPress && [{ name: "longpress", label: longPressLabel }]
      }
      onAccessibilityAction={
        onLongPress &&
        ((e) => {
          if (!off && e.nativeEvent.actionName === "longpress") onLongPress();
        })
      }
      disabled={off}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ disabled: off, busy }}
      style={[
        styles.button,
        kind === "primary" && styles.primary,
        kind === "secondary" && styles.secondary,
        (kind === "plain" || kind === "danger") && styles.plain,
        off && styles.disabled,
      ]}
    >
      {busy ? (
        <ActivityIndicator color={kind === "primary" ? c.onAccent : c.text} />
      ) : (
        <Text
          style={[
            styles.text,
            kind === "primary" && styles.primaryText,
            kind === "plain" && styles.plainText,
            kind === "danger" && styles.dangerText,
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
  plain: { paddingHorizontal: 12 },
  disabled: { opacity: 0.5 },
  text: { fontSize: 16, fontWeight: "600" },
  primaryText: { color: c.onAccent },
  plainText: { color: c.primary },
  dangerText: { color: c.error },
}));
