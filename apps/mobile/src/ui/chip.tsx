import { Pressable } from "react-native";
import { Text, themedStyles } from "./theme";

/**
 * A filter or choice chip. Filled in the primary colour when selected. Screen
 * readers get the selected state, so the label stays the plain option name.
 */
export function Chip({
  label,
  selected = false,
  disabled = false,
  onPress,
  accessibilityLabel,
  accessibilityHint,
}: {
  label: string;
  selected?: boolean;
  disabled?: boolean;
  onPress: () => void;
  accessibilityLabel?: string;
  accessibilityHint?: string;
}) {
  const styles = useStyles();
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      hitSlop={4}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ selected, disabled }}
      style={({ pressed }) => [
        styles.chip,
        selected && styles.selected,
        disabled && styles.disabled,
        pressed && styles.pressed,
      ]}
    >
      <Text
        style={[styles.text, selected && styles.selectedText]}
        numberOfLines={1}
      >
        {label}
      </Text>
    </Pressable>
  );
}

const useStyles = themedStyles((c) => ({
  chip: {
    minHeight: 36,
    paddingHorizontal: 14,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: c.secondary,
    alignItems: "center",
    justifyContent: "center",
  },
  selected: { backgroundColor: c.primary, borderColor: c.primary },
  disabled: { opacity: 0.45 },
  pressed: { opacity: 0.7 },
  text: { fontSize: 14, fontWeight: "500" },
  selectedText: { color: c.onPrimary, fontWeight: "600" },
}));
