import type { WeightUnit } from "@lite/core";
import { Stack } from "expo-router";
import { useState } from "react";
import { ScrollView, StyleSheet } from "react-native";
import { NumberStepper } from "@/ui/number-stepper";
import { Surface } from "@/ui/surface";
import { Text } from "@/ui/theme";

/** Dev screen to try NumberStepper by hand. Each commit is counted, so ten steps in one drag must show one commit. */
export default function StepperDev() {
  return (
    <ScrollView contentContainerStyle={styles.screen}>
      <Stack.Screen options={{ title: "NumberStepper" }} />
      <Demo
        label="Barbell, last time 60 kg"
        equipment="barbell"
        start={50000}
        lastTime={60000}
      />
      <Demo label="Dumbbell" equipment="dumbbell" start={20000} />
      <Demo label="Machine" equipment="machine" start={40000} />
      <Demo
        label="Barbell in pounds, last time 135 lb"
        equipment="barbell"
        unit="lb"
        start={56699}
        lastTime={61235}
      />
    </ScrollView>
  );
}

function Demo(props: {
  label: string;
  equipment: string;
  start: number;
  lastTime?: number;
  unit?: WeightUnit;
}) {
  const [grams, setGrams] = useState(props.start);
  const [live, setLive] = useState(props.start);
  const [commits, setCommits] = useState(0);
  return (
    <Surface>
      <Text>{props.label}</Text>
      <Text role="heading">{live} g</Text>
      <NumberStepper
        valueGrams={grams}
        equipment={props.equipment}
        unit={props.unit ?? "kg"}
        lastTimeGrams={props.lastTime ?? null}
        onChange={setLive}
        onCommit={(g) => {
          setGrams(g);
          setCommits((c) => c + 1);
        }}
      />
      <Text>
        Committed {grams} g, {commits} commits
      </Text>
    </Surface>
  );
}

const styles = StyleSheet.create({
  screen: { padding: 16, gap: 16 },
});
