import { ActivityIndicator, Pressable } from "react-native";
import { Text, themedStyles, useColors } from "./theme";

export type ButtonKind = "primary" | "secondary" | "plain" | "danger";

/** A button. Primary is the one `ink` button on a screen; `plain` and `danger` are text-only. */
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
  kind?: ButtonKind;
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
        kind === "primary" && styles.primary,
        kind === "secondary" && styles.secondary,
        (kind === "plain" || kind === "danger") && styles.plain,
        off && styles.disabled,
        pressed && styles.pressed,
      ]}
    >
      {busy ? (
        <ActivityIndicator color={kind === "primary" ? c.onPrimary : c.text} />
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
  primary: { minHeight: 56, backgroundColor: c.primary },
  // 1.5 px outlines disappear on black, so dark mode fills instead.
  secondary: dark
    ? { backgroundColor: c.secondary }
    : { borderWidth: 1.5, borderColor: c.text },
  plain: { paddingHorizontal: 12 },
  disabled: { opacity: 0.5 },
  pressed: { opacity: 0.7 },
  text: { fontSize: 16, fontWeight: "600" },
  primaryText: { color: c.onPrimary },
  plainText: { color: c.primary },
  dangerText: { color: c.error },
}));
