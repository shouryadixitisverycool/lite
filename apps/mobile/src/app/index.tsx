import { epley1RM } from "@lite/core";
import { Link, Stack } from "expo-router";
import { StyleSheet, Text, View } from "react-native";
import { Surface } from "@/ui/surface";

const weightKg = 100;
const reps = 5;

export default function Home() {
  return (
    <View style={styles.screen}>
      <Stack.Screen options={{ title: "Lite" }} />
      <Surface>
        <Text>
          {weightKg} kg x {reps} reps, estimated 1RM{" "}
          {epley1RM(weightKg, reps).toFixed(1)} kg
        </Text>
      </Surface>
      <Link href="/dev/stepper">
        <Text style={styles.link}>Try the NumberStepper</Text>
      </Link>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, padding: 16, gap: 16 },
  link: { color: "#6750A4", fontSize: 16 },
});
