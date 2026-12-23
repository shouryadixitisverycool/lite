import { useLocalSearchParams } from "expo-router";
import { useMemo } from "react";
import { View } from "react-native";
import type { Scene } from "@/stage/engine";
import { LookCanvas } from "@/stage/look-canvas";
import { castCrew, type Person } from "@/stage/people";
import { useScene } from "@/stage/stage";
import { decodeLook, dress, type Look, lookWith, STARTERS } from "./look";
import { usePageRoom } from "./room";

/** Mock only. Rows of heads: ?looks=code,code or ?vary=eyes&n=8, with &figure and &turn. */
export function Gallery() {
  const q = useLocalSearchParams<Record<string, string>>();
  const ids = "abcdefgh".split("");
  const crew = castCrew("a", ids);
  const room = usePageRoom();
  const key = JSON.stringify(q);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the key stands for the query.
  const scene = useMemo<Scene>(() => {
    const figure = Number(q.figure ?? 0);
    const base = decodeLook(q.on) ?? (STARTERS[0] as Look);
    const looks: Look[] = q.looks
      ? q.looks.split(",").map((c) => decodeLook(c) ?? base)
      : q.vary
        ? Array.from({ length: Number(q.n ?? 8) }, (_, i) =>
            lookWith({ ...base, [q.vary as string]: i, figure }),
          )
        : STARTERS.map((s, i) => ({ ...s, figure: q.figure ? figure : i % 2 }));
    const gap = 0.3;
    const cols = 4;
    const rows = Math.ceil(looks.length / cols);
    return {
      figures: looks.map((l, i) => ({
        id: ids[i] as string,
        person: dress(crew.get(ids[i] as string) as Person, l),
        at: [
          ((i % cols) - (cols - 1) / 2) * gap,
          -Math.floor(i / cols) * 0.001,
        ],
        lift: 0,
        yaw: Number(q.turn ?? 0.25),
      })),
      camera: {
        at: [0, 1.67, 0],
        height: 0.36 * rows,
        width: gap * cols,
        pitch: 0.02,
      },
      room,
    };
  }, [key, room]);
  // Two rows would stand inside each other, so each row is its own page.
  const row = Number(q.row ?? 0);
  const shown = useMemo<Scene>(
    () => ({
      ...scene,
      figures: scene.figures.slice(row * 4, row * 4 + 4),
      camera: { ...scene.camera, height: 0.36 },
    }),
    [scene, row],
  );
  useScene(shown);
  return (
    <View style={{ flex: 1 }}>
      <LookCanvas />
    </View>
  );
}
