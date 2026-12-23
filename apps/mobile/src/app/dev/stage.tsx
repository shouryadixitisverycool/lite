import { Stack } from "expo-router";
import { useMemo, useState } from "react";
import { useWindowDimensions } from "react-native";
import type { Model } from "@/iron/models";
import { PLATES } from "@/iron/plates";
import type { NodeSpec } from "@/iron/stage";
import { useGlWorks } from "@/stage/gl-support";
import { StageBox } from "@/stage/stage-box";
import { Pressable } from "@/ui/pressable";
import { Text } from "@/ui/theme";

const plate = (i: number): Model => ({
  kind: "plate",
  spec: PLATES.kg[i] as (typeof PLATES.kg)[number],
});

/** Everything the workout can draw. `at` is across and down, from 0 to 1. */
const THINGS: { model: Model; at: [number, number]; size: number }[] = [
  { model: { kind: "bar", label: "20" }, at: [0.72, 0.09], size: 34 },
  { model: { kind: "bar", ez: true, label: "10" }, at: [0.72, 0.24], size: 42 },
  { model: plate(0), at: [0.16, 0.42], size: 46 },
  { model: plate(1), at: [0.44, 0.42], size: 46 },
  { model: plate(4), at: [0.7, 0.42], size: 46 },
  { model: { kind: "clip" }, at: [0.88, 0.42], size: 60 },
  {
    model: { kind: "dumbbell", weight: 22, heavy: 0.4 },
    at: [0.24, 0.6],
    size: 50,
  },
  {
    model: { kind: "kettlebell", kg: 24, label: "24" },
    at: [0.6, 0.62],
    size: 46,
  },
  {
    model: { kind: "ball", weight: 6, heavy: 0.1 },
    at: [0.86, 0.62],
    size: 40,
  },
  { model: { kind: "slab", label: "40", on: true }, at: [0.3, 0.78], size: 56 },
  { model: { kind: "pin" }, at: [0.66, 0.78], size: 50 },
  { model: { kind: "band", heavy: 0.5 }, at: [0.86, 0.8], size: 40 },
];

/** Dev screen to see the equipment on a real phone. Tap to turn it. */
export default function StageDev() {
  const { width } = useWindowDimensions();
  const [height, setHeight] = useState(0);
  const [turn, setTurn] = useState(0);
  const works = useGlWorks();
  const nodes = useMemo(
    () =>
      THINGS.map(
        ({ model, at, size }, i): NodeSpec => ({
          id: String(i),
          model,
          pos: [at[0] * width, at[1] * height, 0],
          rot: [0.06, -0.6 + turn * 0.8, 0.04],
          size: (size * width) / 360,
          heft: i / THINGS.length,
          from: { pos: [at[0] * width, -200, 0] },
        }),
      ),
    [width, height, turn],
  );
  return (
    <Pressable
      style={{ flex: 1 }}
      feedback="dim"
      onLayout={(e) => setHeight(e.nativeEvent.layout.height)}
      onPress={() => setTurn((t) => t + 1)}
      accessibilityLabel="Turn"
    >
      <Stack.Screen options={{ title: "Equipment" }} />
      <StageBox nodes={height > 0 ? nodes : NONE} style={{ flex: 1 }}>
        {!works && <Text>3D is off on this phone.</Text>}
      </StageBox>
    </Pressable>
  );
}

const NONE: readonly NodeSpec[] = [];
