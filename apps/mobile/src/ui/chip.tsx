import { Icon, type IconName } from "./icon";
import { Pressable, type PressHaptic } from "./pressable";
import { Text, themedStyles } from "./theme";

/**
 * A filter or choice chip, 36 visible in a 48 touch area. Filled in `ink` when selected. Screen
 * readers get the selected state, so the label stays the plain option name.
 */
export function Chip({
  label,
  icon,
  trailingIcon,
  selected = false,
  disabled = false,
  toggle = false,
  invalid = false,
  haptic = "tick",
  onPress,
  accessibilityLabel,
  accessibilityHint,
}: {
  label: string;
  /** Before the label, like the plus on "New folder". */
  icon?: IconName;
  /** After the label, like the arrow on a filter that opens a panel. */
  trailingIcon?: IconName;
  selected?: boolean;
  disabled?: boolean;
  /**
   * It's an on or off of its own, so a screen reader hears a switch. Disabled, it
   * has no state yet and isn't one, because Android reads that as off. Its label
   * wraps when large text doesn't fit.
   */
  toggle?: boolean;
  /** Its value is what a refused save complained about. */
  invalid?: boolean;
  haptic?: PressHaptic;
  onPress: () => void;
  accessibilityLabel?: string;
  accessibilityHint?: string;
}) {
  const styles = useStyles();
  const tint = selected ? "onPrimary" : "text";
  return (
    <Pressable
      haptic={haptic}
      onPress={onPress}
      disabled={disabled}
      hitSlop={6}
      accessibilityRole={toggle ? (disabled ? undefined : "switch") : "button"}
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityHint={accessibilityHint}
      accessibilityState={
        toggle
          ? disabled
            ? { busy: true, disabled }
            : { checked: selected }
          : { selected, disabled }
      }
      style={[
        styles.chip,
        toggle && styles.wraps,
        icon && styles.iconBefore,
        trailingIcon && styles.iconAfter,
        selected && styles.selected,
        invalid && styles.invalid,
        disabled && styles.disabled,
      ]}
    >
      {icon && <Icon name={icon} size="small" color={tint} />}
      <Text
        style={[styles.text, selected && styles.selectedText]}
        numberOfLines={toggle ? undefined : 1}
      >
        {label}
      </Text>
      {trailingIcon && <Icon name={trailingIcon} size="small" color={tint} />}
    </Pressable>
  );
}

const useStyles = themedStyles((c, dark) => ({
  chip: {
    flexDirection: "row",
    gap: 2,
    minHeight: 36,
    paddingHorizontal: 14,
    borderRadius: 8,
    borderWidth: 1.5,
    // Unselected follows the secondary button: outlined in light, filled in dark.
    borderColor: dark ? c.secondary : c.text,
    backgroundColor: dark ? c.secondary : undefined,
    alignItems: "center",
    justifyContent: "center",
  },
  wraps: { paddingVertical: 2 },
  // The icon's own margin makes up the rest of the padding.
  iconBefore: { paddingLeft: 8 },
  iconAfter: { paddingRight: 8 },
  selected: { backgroundColor: c.primary, borderColor: c.primary },
  invalid: { borderColor: c.error },
  disabled: { opacity: 0.45 },
  text: { flexShrink: 1, fontSize: 14, fontWeight: "600" },
  selectedText: { color: c.onPrimary },
}));
