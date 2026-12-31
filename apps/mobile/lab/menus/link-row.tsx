import type { ReactNode } from "react";
import { View } from "react-native";
import { Icon } from "@/ui/icon";
import { Pressable } from "@/ui/pressable";
import { Text, themedStyles } from "@/ui/theme";
import { BinButton } from "./bin";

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

/** The menu's last row: the way into the order, and the bin. */
export function OrderFoot({
  name,
  index,
  count,
  onOrder,
  onRemove,
}: {
  name: string;
  index: number;
  count: number;
  onOrder: () => void;
  onRemove: () => void;
}) {
  const styles = useStyles();
  return (
    <View style={styles.foot}>
      {count > 1 && (
        <View style={styles.grow}>
          <LinkRow
            label="Move exercise"
            value={`${index + 1} of ${count}`}
            onPress={onOrder}
          />
        </View>
      )}
      <BinButton spoken={`Remove ${name}`} onPress={onRemove} />
    </View>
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
  foot: {
    flexDirection: "row",
    justifyContent: "flex-end",
    alignItems: "center",
    gap: 8,
  },
  grow: { flex: 1, minWidth: 0 },
}));
