import { View } from "react-native";
import { Icon } from "@/ui/icon";
import { themedStyles } from "@/ui/theme";

/** A record: the logged set's accent with an up arrow (spec calls 12 and 21). */
export function PrMark() {
  const styles = useStyles();
  return (
    <View
      style={styles.pr}
      accessible
      accessibilityLabel="New best"
      accessibilityRole="image"
    >
      <Icon name="arrow_upward" size="small" color="onAccent" />
    </View>
  );
}

const useStyles = themedStyles((c) => ({
  pr: {
    width: 22,
    height: 22,
    borderRadius: 6,
    backgroundColor: c.accent,
    alignItems: "center",
    justifyContent: "center",
  },
}));
