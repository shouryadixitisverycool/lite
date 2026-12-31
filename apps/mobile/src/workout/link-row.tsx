import type { ReactNode } from "react";
import { View } from "react-native";
import { Icon } from "@/ui/icon";
import { Pressable } from "@/ui/pressable";
import { Text, themedStyles } from "@/ui/theme";

/** A row in an exercise's menu that opens something else, with what it's set to. */
export function LinkRow({
  label,
  value,
  icon,
  onPress,
}: {
  label: string;
  /** Null while it loads. */
  value: string | null;
  icon?: ReactNode;
  onPress: () => void;
}) {
  const styles = useStyles();
  return (
    <Pressable
      haptic="tap"
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={value ? `${label}, ${value}` : label}
      style={styles.row}
    >
      {icon}
      <View style={styles.words}>
        <Text style={styles.label}>{label}</Text>
        <Text role="small">{value ?? " "}</Text>
      </View>
      <Icon name="chevron_right" color="muted" />
    </Pressable>
  );
}

const useStyles = themedStyles((c) => ({
  row: {
    minHeight: 64,
    borderRadius: 24,
    paddingLeft: 18,
    paddingRight: 14,
    paddingVertical: 10,
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    backgroundColor: c.background,
  },
  words: { flex: 1, minWidth: 0, gap: 2 },
  label: { fontWeight: "600" },
}));
