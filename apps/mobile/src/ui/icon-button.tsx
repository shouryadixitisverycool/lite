import { Pressable } from "react-native";
import { Icon, type IconName } from "./icon";
import { type Colors, themedStyles } from "./theme";

/** A button that is only an icon, so `label` is what screen readers say. The touch target is 48. */
export function IconButton({
  icon,
  label,
  onPress,
  disabled = false,
  color = "muted",
  small = false,
  accessibilityHint,
}: {
  icon: IconName;
  label: string;
  onPress: () => void;
  disabled?: boolean;
  color?: keyof Colors;
  /** 36 wide and tall, with hit slop that keeps the touch target at 48. Leave 12 between two of them. */
  small?: boolean;
  accessibilityHint?: string;
}) {
  const styles = useStyles();
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      hitSlop={small ? 6 : 0}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled }}
      style={({ pressed }) => [
        styles.button,
        small && styles.small,
        disabled && styles.disabled,
        pressed && styles.pressed,
      ]}
    >
      <Icon name={icon} color={color} />
    </Pressable>
  );
}

const useStyles = themedStyles(() => ({
  button: {
    width: 48,
    height: 48,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
  },
  small: { width: 36, height: 36 },
  disabled: { opacity: 0.35 },
  pressed: { opacity: 0.6 },
}));
