import { View } from "react-native";
import { Chip } from "@/ui/chip";
import { Text, themedStyles } from "@/ui/theme";
import { useActiveWorkout } from "@/workout/active-workout";
import { Block, Section } from "./components";

/** Which way the rest timer counts. Kept on this phone, and a running rest follows at once. */
export function RestSection() {
  const styles = useStyles();
  const { restDirection, setRestDirection } = useActiveWorkout();
  return (
    <Section title="Workout" footer="Kept on this phone only.">
      <Block>
        <View style={styles.text}>
          <Text style={styles.title}>Rest timer</Text>
          <Text style={styles.muted}>
            Shows the time left, or the time since you logged the set.
          </Text>
        </View>
        <View style={styles.chips} accessibilityLabel="Rest timer direction">
          <Chip
            label="Counts down"
            selected={restDirection === "down"}
            onPress={() => setRestDirection("down")}
          />
          <Chip
            label="Counts up"
            selected={restDirection === "up"}
            onPress={() => setRestDirection("up")}
          />
        </View>
      </Block>
    </Section>
  );
}

const useStyles = themedStyles((c) => ({
  text: { gap: 2 },
  title: { fontSize: 16, fontWeight: "500" },
  muted: { fontSize: 13, color: c.muted },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
}));
