// Adding a friend: you with a hand up, and an outline where they'll stand. When
// they're in, the outline fills with them and you high five.
import { useEffect, useMemo } from "react";
import type { Scene } from "@/stage/engine";
import { type Person, useRoom } from "@/stage/people";
import { StageBox } from "@/stage/stage";
import { COLD } from "./heat";
import { meeting, slap } from "./meet";
import type { useCrew } from "./use-crew";

const GHOST = "ghost";

export function PairStage({
  crew,
  them,
  there,
  met = false,
  ground,
  height = 220,
}: {
  crew: ReturnType<typeof useCrew>;
  /** Who it will be, if that's known. */
  them: Person | null;
  /** They stand there with a hand up. Otherwise it's an outline. */
  there: boolean;
  /** You're friends now, so your hands meet. */
  met?: boolean;
  ground?: string;
  height?: number;
}) {
  const room = useRoom(ground);
  const { me } = crew;
  const scene = useMemo((): Scene => {
    const [mine, other] = meeting(
      { person: me, heat: COLD },
      { person: them ?? me, heat: COLD },
    );
    return {
      room,
      figures:
        mine && other
          ? [mine, there ? other : { ...other, id: GHOST, ghost: true }]
          : [],
      camera: { at: [0, 0.96, 0], height: 2.15, width: 1.7, pitch: 0.1 },
      // Room below for the front edge of the floor.
      inset: { top: 6, bottom: height * 0.08 },
      floor: { radius: 0.85 },
    };
  }, [me, them, there, room, height]);
  const themId = them?.id;
  useEffect(() => {
    if (met && themId) return slap(me.id, themId, 420);
  }, [met, me.id, themId]);
  return (
    <StageBox
      scene={scene}
      {...(ground && { ground })}
      style={{ height, alignSelf: "stretch" }}
    />
  );
}
