import { View } from "react-native";
import { themedStyles } from "@/ui/theme";

/** A record: the logged set's orange with an up arrow (spec calls 12 and 21). */
export function PrMark() {
  const styles = useStyles();
  return (
    <View
      style={styles.pr}
      accessible
      accessibilityLabel="New best"
      accessibilityRole="image"
    >
      <View style={styles.arrow} />
    </View>
  );
}

/** The mark's up arrow alone, `size` px wide, for the corner of a set cell (spec call 20). */
export function PrArrow({ size = 10 }: { size?: number }) {
  const styles = useStyles();
  return (
    <View
      style={[
        styles.arrow,
        {
          borderLeftWidth: size / 2,
          borderRightWidth: size / 2,
          borderBottomWidth: size * 0.8,
        },
      ]}
    />
  );
}

const useStyles = themedStyles((c) => ({
  pr: {
    width: 22,
    height: 22,
    borderRadius: 6,
    backgroundColor: c.done,
    alignItems: "center",
    justifyContent: "center",
  },
  arrow: {
    width: 0,
    height: 0,
    borderLeftWidth: 5,
    borderRightWidth: 5,
    borderBottomWidth: 8,
    borderLeftColor: "transparent",
    borderRightColor: "transparent",
    borderBottomColor: c.onDone,
  },
}));
