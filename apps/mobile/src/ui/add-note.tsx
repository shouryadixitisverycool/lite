import type { StyleProp, ViewStyle } from "react-native";
import { Icon } from "./icon";
import { useTextScale } from "./large-text";
import { Pressable } from "./pressable";
import { Text, themedStyles } from "./theme";

/** What an empty note is everywhere, until you tap it to write. */
export function AddNote({
  label,
  onPress,
  style,
}: {
  /** For a screen reader, like "Add a note for Bench Press". */
  label: string;
  onPress: () => void;
  /** Margins, where the space around it already keeps it apart. */
  style?: StyleProp<ViewStyle>;
}) {
  const styles = useStyles();
  return (
    <Pressable
      haptic="tap"
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={[styles.add, style]}
    >
      <Icon name="add" size="small" color="muted" scale={useTextScale()} />
      <Text role="small">Note</Text>
    </Pressable>
  );
}

const useStyles = themedStyles(() => ({
  add: {
    minHeight: 48,
    paddingRight: 16,
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-start",
    gap: 4,
  },
}));
