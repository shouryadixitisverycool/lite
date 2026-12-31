import { View } from "react-native";
import { Pressable } from "@/ui/pressable";
import { Text, themedStyles } from "@/ui/theme";
import { timeLabel } from "@/workout/stopwatch";

/** Says whose time it is, and goes back to the default once the exercise has its own. */
export function DefaultLine({
  own,
  defaultSeconds,
  onDefault,
}: {
  own: boolean;
  defaultSeconds: number;
  onDefault: () => void;
}) {
  const styles = useStyles();
  if (!own)
    return (
      <View style={styles.defaultLine}>
        <Text role="small">Your default rest</Text>
      </View>
    );
  return (
    <Pressable
      haptic="tick"
      onPress={onDefault}
      accessibilityRole="button"
      style={styles.defaultLine}
    >
      <Text style={styles.link}>
        Back to default, {timeLabel(defaultSeconds)}
      </Text>
    </Pressable>
  );
}

const useStyles = themedStyles(() => ({
  defaultLine: {
    minHeight: 48,
    alignItems: "center",
    justifyContent: "center",
  },
  link: { fontSize: 14, fontWeight: "600", textAlign: "center" },
}));
