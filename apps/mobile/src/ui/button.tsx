import { ActivityIndicator, Pressable } from "react-native";
import { Text, themedStyles, useColors } from "./theme";

export type ButtonKind = "primary" | "secondary" | "plain" | "danger";

/** A pill button. `plain` and `danger` are text-only. */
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

const useStyles = themedStyles((c) => ({
  button: {
    minHeight: 48,
    paddingHorizontal: 20,
    borderRadius: 24,
    alignItems: "center",
    justifyContent: "center",
  },
  primary: { backgroundColor: c.primary },
  secondary: { backgroundColor: c.secondary },
  plain: { minHeight: 44, paddingHorizontal: 12 },
  disabled: { opacity: 0.5 },
  pressed: { opacity: 0.7 },
  text: { fontSize: 16, fontWeight: "600" },
  primaryText: { color: c.onPrimary },
  plainText: { color: c.primary },
  dangerText: { color: c.error },
}));
