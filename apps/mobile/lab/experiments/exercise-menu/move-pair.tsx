import { View } from "react-native";
import { Haptic } from "@/ui/haptic";
import { Icon } from "@/ui/icon";
import { Pressable } from "@/ui/pressable";
import { Text, themedStyles } from "@/ui/theme";
import { type Lift, moveLift } from "../../menus/store";

/** Up, its place, down. It stays open, so three places is three taps and not three menus. */
export function MovePair(props: {
  lift: Lift;
  index: number;
  count: number;
  /** Fills the row and says what the arrows do. */
  named?: boolean;
}) {
  const styles = useStyles();
  const { lift, index, count, named = false } = props;
  const arrow = (by: -1 | 1) => {
    const off = index + by < 0 || index + by >= count;
    return (
      <Pressable
        disabled={off}
        onPress={() => {
          Haptic.tick();
          moveLift(lift.id, index + by);
        }}
        accessibilityRole="button"
        accessibilityLabel={`Move ${lift.name} ${by < 0 ? "up" : "down"}`}
        accessibilityState={{ disabled: off }}
        style={[styles.arrow, off && styles.off]}
      >
        <Icon name={by < 0 ? "arrow_upward" : "arrow_downward"} size="small" />
      </Pressable>
    );
  };
  return (
    <View style={[styles.pair, named && styles.pairNamed]}>
      {arrow(-1)}
      <View style={named && styles.middle}>
        {named && <Text style={styles.name}>Move exercise</Text>}
        <Text
          role={named ? "small" : "body"}
          style={!named && styles.place}
          accessibilityLiveRegion="polite"
        >
          {index + 1} of {count}
        </Text>
      </View>
      {arrow(1)}
    </View>
  );
}

const useStyles = themedStyles((c) => ({
  pair: {
    flexDirection: "row",
    alignItems: "center",
    borderRadius: 24,
    backgroundColor: c.secondary,
  },
  pairNamed: { flex: 1, minHeight: 56, borderRadius: 28, paddingHorizontal: 4 },
  middle: { flex: 1, minWidth: 0, alignItems: "center", paddingVertical: 6 },
  name: { fontWeight: "600", textAlign: "center" },
  arrow: {
    width: 48,
    height: 48,
    alignItems: "center",
    justifyContent: "center",
  },
  off: { opacity: 0.3 },
  place: { fontSize: 14, fontWeight: "600" },
}));
