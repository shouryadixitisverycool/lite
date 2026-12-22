import { useLocalSearchParams } from "expo-router";
import { useMemo } from "react";
import { View } from "react-native";
import { MOVES, type MoveName } from "@/stage/moves";
import { castCrew, useRoomColors } from "@/stage/people";
import { BodyTouch, useScene } from "@/stage/stage";

/** Dev only: every pose, for judging the figure. ?move=squat&t=1&view=back */
export default function FigureGallery() {
  const { move, t, who, turn, page } = useLocalSearchParams<{
    move?: string;
    t?: string;
    who?: string;
    turn?: string;
    page?: string;
  }>();
  const ids = useMemo(() => ["a", "b", "c", "d", "e", "f"], []);
  const crew = useMemo(() => castCrew("a", ids), [ids]);
  const me = crew.get(who ?? "a") ?? null;
  const room = useRoomColors(me);
  const scene = useMemo(() => {
    const person = me;
    if (!person) return null;
    const heat = Array.from({ length: 18 }, (_, i) =>
      i === 17 ? 0 : (i % 5) / 4,
    );
    const all = move === "all";
    const names = (Object.keys(MOVES) as MoveName[]).slice(
      Number(page ?? 0) * 6,
      Number(page ?? 0) * 6 + 6,
    );
    return {
      room,
      floor: {
        radius: all ? 9 : 1.15,
        at: [0, all ? -3 : 0] as [number, number],
      },
      camera: all
        ? {
            at: [0, 0.9, -1] as [number, number, number],
            height: 7,
            width: 4.3,
            pitch: 0.42,
          }
        : {
            at: [0, 0.95, 0] as [number, number, number],
            height: 2.3,
            pitch: 0.12,
            yaw: 0,
          },
      figures: all
        ? names.map((n, i) => ({
            id: n,
            person: crew.get(ids[i % 6] as string) ?? person,
            at: [((i % 2) - 0.5) * 2, 1.2 - Math.floor(i / 2) * 2.4] as [
              number,
              number,
            ],
            yaw: MOVES[n].yaw,
            move: n,
            hold: Number(t ?? 0.9),
            heat,
          }))
        : [
            {
              id: "one",
              person,
              at: [0, 0] as [number, number],
              yaw: Number(turn ?? 0),
              move: (move ?? "idle") as MoveName,
              hold: Number(t ?? 0),
              heat,
            },
          ],
    };
  }, [crew, ids, me, move, page, room, t, turn]);
  useScene(scene);
  return (
    <View style={{ flex: 1 }}>
      <BodyTouch id="one" style={{ flex: 1 }} />
    </View>
  );
}
