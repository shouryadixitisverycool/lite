import { useEffect, useMemo, useState } from "react";
import { View } from "react-native";
import type { Scene } from "@/stage/engine";
import { LookCanvas } from "@/stage/look-canvas";
import { hex } from "@/stage/math";
import { castCrew, type Person } from "@/stage/people";
import { stage, useScene } from "@/stage/stage";
import { dress, type Field, lookWith, STARTERS } from "./look";
import { usePageRoom } from "./room";

const VIEWS = {
  face: [0.36, 1.675, 0.25],
  shape: [0.31, 1.672, 0],
  hair: [0.35, 1.685, 0.6],
  nose: [0.17, 1.65, 0.85],
  beard: [0.23, 1.62, 0.35],
  glasses: [0.24, 1.68, 0.35],
  marks: [0.19, 1.65, 0.15],
} as const;
type Kind = keyof typeof VIEWS;

/** Mock only: one head at a time, for scripts to photograph as the picker's tiles. */
export function TileStudio() {
  const base = castCrew("a", []).get("a") as Person;
  const room = usePageRoom("#5F7F96");
  const [shot, setShot] = useState<{ kind: Kind; i: number; figure: number }>({
    kind: "face",
    i: 0,
    figure: 0,
  });
  useEffect(() => {
    // A tile must never catch a blink.
    stage.calm = true;
    (globalThis as { __tile?: typeof setShot }).__tile = setShot;
  }, []);
  const scene = useMemo<Scene>(() => {
    const { kind, i, figure } = shot;
    const [height, y, yaw] = VIEWS[kind];
    const look =
      kind === "face"
        ? { ...(STARTERS[i] as (typeof STARTERS)[number]), figure }
        : lookWith({
            hair: kind === "hair" ? 0 : 5,
            skin: 2,
            hairColor: 1,
            figure,
            [kind as Field]: i,
          });
    const person = dress(base, look);
    if (kind !== "face") {
      // Clay, so a tile is about the part and not about anyone's skin.
      person.zones.set(hex("#C9C3BC"), 0);
      person.zones.set(hex("#8F8A85"), 6);
      person.hairRgb = hex("#3F3B38");
      person.hatRgb = hex("#5E5955");
    }
    return {
      figures: [{ id: `${kind}${i}${figure}`, person, at: [0, 0], yaw }],
      camera: {
        at: [(height < 0.3 ? 0.15 : 0.1) * Math.sin(yaw), y, 0],
        height,
        width: height,
        pitch: 0.02,
      },
      room,
      floor: { radius: 0 },
    };
  }, [shot, base, room]);
  useScene(scene);
  return (
    <View style={{ flex: 1 }}>
      <LookCanvas />
    </View>
  );
}
