import type { WeightUnit } from "@lite/core";
import { useWindowDimensions, View } from "react-native";
import { type LoggedSet, setValueLabel, sideValues } from "@/friends/logic";
import { Text, themedStyles } from "@/ui/theme";

/**
 * A logged set's numbers, for a finished workout and a friend's. A split set has
 * its letter before each side, and a side that doesn't fit goes on its own line.
 * A screen reader reads each side as one item.
 */
export function SetValue({ set, unit }: { set: LoggedSet; unit: WeightUnit }) {
  const styles = useStyles();
  const { fontScale } = useWindowDimensions();
  const sides = sideValues(set, unit);
  if (sides.length === 0)
    return <Text role="value">{setValueLabel(set, unit) || "Done"}</Text>;
  return (
    <View style={styles.sides}>
      {sides.map(({ side, letter, value }) => (
        <View
          key={side}
          accessible
          accessibilityLabel={`${side === "left" ? "Left" : "Right"}, ${value}`}
          style={styles.side}
        >
          {/* One width for both letters, so stacked values line up. */}
          <Text role="small" style={{ minWidth: 10 * fontScale }}>
            {letter}
          </Text>
          <Text role="value" style={styles.value}>
            {value}
          </Text>
        </View>
      ))}
    </View>
  );
}

const useStyles = themedStyles(() => ({
  sides: {
    flexShrink: 1,
    flexDirection: "row",
    flexWrap: "wrap",
    columnGap: 16,
  },
  side: { flexDirection: "row", alignItems: "baseline", gap: 6 },
  value: { flexShrink: 1 },
}));
