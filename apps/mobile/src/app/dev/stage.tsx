import { Stack } from "expo-router";
import { useMemo, useState } from "react";
import { StyleSheet, useWindowDimensions, View } from "react-native";
import { compose, type V3 } from "@/iron/math";
import { EZ_SHAFT, type Model, SHAFT, SLEEVE } from "@/iron/models";
import { PLATES } from "@/iron/plates";
import { corners } from "@/iron/scene";
import type { NodeSpec } from "@/iron/stage";
import { useGlWorks } from "@/stage/gl-support";
import { StageBox } from "@/stage/stage-box";
import { TurnArea } from "@/stage/turn-area";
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

const ROT: V3 = [0.06, -0.6, 0.04];

/** A bar's own place is its near collar, so it turns around a place further back. */
function middleOf(model: Model, pos: V3, size: number): V3 {
  if (model.kind !== "bar") return pos;
  const m = compose(pos, ROT, size);
  const half = (model.ez ? EZ_SHAFT : SHAFT) / 2;
  return [0, 1, 2].map(
    (i) => (pos[i] as number) - (m[i] as number) * half,
  ) as unknown as V3;
}

/** A box around all of it, so it stays on the page while it turns. */
function outside(model: Model, size: number): V3[] {
  const long =
    model.kind === "bar"
      ? (model.ez ? EZ_SHAFT : SHAFT) / 2 + SLEEVE + 0.05
      : 1.35;
  const thick = model.kind === "bar" ? 0.3 : 1.1;
  return corners(ROT, long * size, thick * size, thick * size);
}

/** Dev screen to see the equipment on a real phone. Drag to turn it. */
export default function StageDev() {
  const { width } = useWindowDimensions();
  const [height, setHeight] = useState(0);
  const works = useGlWorks();
  const nodes = useMemo(
    () =>
      THINGS.map(
        ({ model, at, size }, i): NodeSpec => ({
          id: String(i),
          model,
          pos: [at[0] * width, at[1] * height, 0],
          rot: ROT,
          size: (size * width) / 360,
          heft: i / THINGS.length,
          from: { pos: [at[0] * width, -200, 0] },
          // Each turns where it is.
          turntable: {
            subject: "",
            pivot: middleOf(
              model,
              [at[0] * width, at[1] * height, 0],
              (size * width) / 360,
            ),
            points: outside(model, (size * width) / 360),
            frame: { left: 0, top: 0, right: width, bottom: height },
            box: { width, height },
          },
        }),
      ),
    [width, height],
  );
  return (
    <View
      style={{ flex: 1 }}
      onLayout={(e) => setHeight(e.nativeEvent.layout.height)}
    >
      <Stack.Screen options={{ title: "Equipment" }} />
      <StageBox nodes={height > 0 ? nodes : NONE} style={{ flex: 1 }}>
        {works ? (
          <TurnArea
            of="equipment"
            label="Equipment"
            style={StyleSheet.absoluteFill}
          />
        ) : (
          <Text>3D is off on this phone.</Text>
        )}
      </StageBox>
    </View>
  );
}

const NONE: readonly NodeSpec[] = [];
