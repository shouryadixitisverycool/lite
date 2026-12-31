import { useWindowDimensions, View } from "react-native";
import { Icon } from "@/ui/icon";
import { Pressable } from "@/ui/pressable";
import { Text, themedStyles } from "@/ui/theme";

/** An exercise menu's last row: arrows that move it, and the bin. */
export function ExerciseFoot({
  name,
  index,
  count,
  onMove,
  onRemove,
}: {
  name: string;
  /** From 0. */
  index: number;
  count: number;
  /** The menu stays open, so three places is three taps. Null leaves the arrows out. */
  onMove: ((by: -1 | 1) => void) | null;
  onRemove: () => void;
}) {
  const styles = useStyles();
  const { fontScale } = useWindowDimensions();
  const arrow = (by: -1 | 1) => {
    const off = index + by < 0 || index + by >= count;
    return (
      <Pressable
        haptic="tick"
        disabled={off}
        onPress={() => onMove?.(by)}
        accessibilityRole="button"
        accessibilityLabel={`Move ${name} ${by < 0 ? "up" : "down"}`}
        accessibilityState={{ disabled: off }}
        style={[styles.arrow, off && styles.off]}
      >
        <Icon name={by < 0 ? "arrow_upward" : "arrow_downward"} size="small" />
      </Pressable>
    );
  };
  return (
    <View style={styles.foot}>
      {onMove && (
        <View style={[styles.move, { minWidth: 104 + 70 * fontScale }]}>
          {arrow(-1)}
          <View style={styles.place}>
            <Text style={styles.moveText}>Move exercise</Text>
            <Text role="small" accessibilityLiveRegion="polite">
              {index + 1} of {count}
            </Text>
          </View>
          {arrow(1)}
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
  // Large text on a small phone puts the bin under the arrows, or "exercise" breaks in two.
  foot: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "flex-end",
    alignItems: "center",
    gap: 8,
  },
  move: {
    flex: 1,
    minHeight: 56,
    borderRadius: 28,
    paddingHorizontal: 4,
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: c.secondary,
  },
  place: { flex: 1, minWidth: 0, alignItems: "center", paddingVertical: 6 },
  moveText: { fontWeight: "600", textAlign: "center" },
  arrow: {
    width: 48,
    height: 48,
    alignItems: "center",
    justifyContent: "center",
  },
  off: { opacity: 0.3 },
  bin: {
    width: 56,
    height: 56,
    borderRadius: 28,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: c.secondary,
  },
}));
