import { View } from "react-native";
import { Icon, type IconName } from "./icon";
import { useLargeText } from "./large-text";
import { Pressable, type PressHaptic } from "./pressable";
import { Text, themedStyles } from "./theme";

/**
 * A button for a popover, as tall as a `Segmented` beside it: 40 to see in a 48
 * touch area. The extra takes no room, so leave 8 or more between two of them.
 */
export function PillButton({
  label,
  icon,
  value,
  expanded,
  share = false,
  disabled = false,
  haptic = "tap",
  onPress,
  accessibilityLabel,
}: {
  label: string;
  icon?: IconName | undefined;
  /** At the right end, with the label at the left one. Null keeps the label there for a value that's still to come. */
  value?: string | null;
  /** For one that opens something under it. */
  expanded?: boolean;
  /** Shares its row evenly with the others. */
  share?: boolean;
  disabled?: boolean;
  haptic?: PressHaptic;
  onPress: () => void;
  accessibilityLabel?: string;
}) {
  const styles = useStyles();
  const large = useLargeText();
  return (
    <Pressable
      haptic={haptic}
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={
        accessibilityLabel ?? (value ? `${label}, ${value}` : label)
      }
      accessibilityState={
        expanded === undefined ? { disabled } : { disabled, expanded }
      }
      style={[styles.touch, share && styles.share, disabled && styles.disabled]}
    >
      <View style={[styles.pill, value !== undefined && styles.apart]}>
        {icon && <Icon name={icon} size="small" />}
        <Text style={styles.text} numberOfLines={large ? 2 : 1}>
          {label}
        </Text>
        {value ? (
          <Text role="small" style={styles.value}>
            {value}
          </Text>
        ) : null}
      </View>
    </Pressable>
  );
}

/** The round one, with only an icon. `label` is what screen readers say. */
export function RoundButton({
  icon,
  label,
  disabled = false,
  onPress,
}: {
  icon: IconName;
  label: string;
  disabled?: boolean;
  onPress: () => void;
}) {
  const styles = useStyles();
  return (
    <Pressable
      haptic="tap"
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={disabled}
      accessibilityState={{ disabled }}
      style={[styles.roundTouch, disabled && styles.disabled]}
    >
      <View style={styles.round}>
        <Icon name={icon} />
      </View>
    </Pressable>
  );
}

const useStyles = themedStyles((c) => ({
  touch: { minHeight: 48, marginVertical: -4, paddingVertical: 4 },
  share: { flex: 1, minWidth: 0 },
  pill: {
    flexGrow: 1,
    minHeight: 40,
    borderRadius: 20,
    paddingHorizontal: 12,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
    backgroundColor: c.secondary,
  },
  // With large text a long value goes under the label.
  apart: {
    justifyContent: "space-between",
    flexWrap: "wrap",
    alignContent: "center",
    paddingVertical: 2,
    paddingHorizontal: 16,
  },
  text: { flexShrink: 1, textAlign: "center", fontSize: 14, fontWeight: "600" },
  value: { flexShrink: 1 },
  disabled: { opacity: 0.35 },
  roundTouch: { width: 48, height: 48, margin: -4, padding: 4 },
  round: {
    flex: 1,
    borderRadius: 20,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: c.secondary,
  },
}));
