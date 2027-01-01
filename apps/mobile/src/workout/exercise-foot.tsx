import { View } from "react-native";
import { Icon } from "@/ui/icon";
import { Pressable } from "@/ui/pressable";
import { themedStyles } from "@/ui/theme";
import { LinkRow } from "./link-row";

/** An exercise menu's last row: the way into the order, and the bin. */
export function ExerciseFoot({
  name,
  index,
  count,
  onOrder,
  onRemove,
}: {
  name: string;
  /** From 0. */
  index: number;
  /** One on its own has no order. */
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
      <Pressable
        haptic="tap"
        onPress={onRemove}
        accessibilityRole="button"
        accessibilityLabel={`Remove ${name}`}
        style={styles.bin}
      >
        <Icon name="delete" />
      </Pressable>
    </View>
  );
}

const useStyles = themedStyles((c) => ({
  foot: {
    flexDirection: "row",
    justifyContent: "flex-end",
    alignItems: "center",
    gap: 8,
  },
  grow: { flex: 1, minWidth: 0 },
  bin: {
    width: 56,
    height: 56,
    borderRadius: 28,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: c.secondary,
  },
}));
