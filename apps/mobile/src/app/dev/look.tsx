import { Stack } from "expo-router";
import { useMemo } from "react";
import { View } from "react-native";
import type { Scene } from "@/stage/engine";
import { BROWS, EYES, MOUTHS, packFace } from "@/stage/face";
import { LookCanvas } from "@/stage/look-canvas";
import { hex } from "@/stage/math";
import { castCrew, type Person, useRoomColors } from "@/stage/people";
import { useScene } from "@/stage/stage";

export default function LookDev() {
  const base = castCrew("a", []).get("a") as Person;
  const room = useRoomColors(base);
  const scene = useMemo<Scene>(() => {
    const dress = (skin: string, hair: string, more: object): Person => {
      const zones = Float32Array.from(base.zones);
      zones.set(hex(skin), 0);
      const face = packFace({
        eye: EYES.almond,
        brow: BROWS.soft,
        mouth: MOUTHS.soft,
        iris: "#5B3A21",
        hair,
        ...more,
      });
      return { ...base, zones, hair, hairRgb: hex(hair), face };
    };
    return {
      figures: [
        {
          id: "a",
          person: dress("#E3A983", "#2A1A12", {}),
          at: [-0.16, 0],
          yaw: 0,
        },
        {
          id: "b",
          person: dress("#8A5638", "#17110F", {
            beard: [0, 1, 1, 1],
            warp: [0.8, 0.5, 0, 0, 0.3, 0.8, 0.4],
          }),
          at: [0.16, 0],
          yaw: 0.35,
        },
      ],
      camera: { at: [0, 1.67, 0], height: 0.4, width: 0.78, pitch: 0.02 },
      room,
    };
  }, [base, room]);
  useScene(scene);
  return (
    <View style={{ flex: 1 }}>
      <Stack.Screen options={{ headerShown: false }} />
      <LookCanvas />
    </View>
  );
}
