// Adding a friend: you with a hand up, and an outline where they'll stand. Once
// you're friends they stand there and your hands meet.
import { readFriendNames, type SqlDatabase, type Uuid } from "@lite/core";
import { useEffect, useMemo, useState } from "react";
import { useAppStore } from "@/data/app-store";
import type { Scene } from "@/stage/engine";
import { useGlWorks } from "@/stage/gl-support";
import { moveOf } from "@/stage/moves";
import { castCrew } from "@/stage/people";
import { StageBox } from "@/stage/stage-box";
import { useRoom } from "@/stage/use-room";
import { Haptic } from "@/ui/haptic";
import { useReduceMotion } from "@/ui/reduce-motion";
import { themedStyles } from "@/ui/theme";
import { useFocusedRead } from "./use-focused-read";

/** They get to stand there for a moment before the high five. */
const ARRIVE_MS = 420;
const MEET_MS = (moveOf("five").seconds ?? 0) * 1000;

const readIds = async (db: SqlDatabase) =>
  Object.keys(await readFriendNames(db));

export function PairStage({
  them,
  met = false,
  ground,
  height,
}: {
  /** Null while nobody is known, which leaves an outline. */
  them: Uuid | null;
  /** You're friends now. */
  met?: boolean;
  /** The colour behind it, when it isn't the page's. */
  ground?: string;
  /** It gives some of it up when there's no room. */
  height: number;
}) {
  const styles = useStyles();
  const { ownerId } = useAppStore();
  const works = useGlWorks();
  const room = useRoom(ground);
  const still = useReduceMotion() !== false;
  const { data: ids } = useFocusedRead(readIds, {
    errorTitle: "Couldn't load friends",
  });
  const [five, setFive] = useState(false);
  useEffect(() => {
    setFive(false);
    if (!works || !met || !them) return;
    const start = setTimeout(() => setFive(true), still ? 0 : ARRIVE_MS);
    const meet = setTimeout(Haptic.confirm, still ? 0 : ARRIVE_MS + MEET_MS);
    return () => {
      clearTimeout(start);
      clearTimeout(meet);
    };
  }, [works, met, them, still]);
  const scene = useMemo((): Scene | null => {
    if (!ids) return null;
    // Among your friends, so they look the way they will on Friends.
    const cast = castCrew(ownerId, them ? [...ids, them] : ids);
    const me = cast.get(ownerId);
    const other = them ? cast.get(them) : me;
    if (!me || !other) return null;
    const move = five ? "five" : "offer";
    return {
      room,
      figures: [
        {
          id: me.id,
          person: me,
          at: [-0.4, -0.33],
          yaw: Math.PI / 2 - 0.12,
          move,
        },
        {
          id: them ?? "nobody",
          person: other,
          at: [0.4, 0.35],
          yaw: -Math.PI / 2 - 0.12,
          move,
          ghost: !them,
        },
      ],
      camera: { at: [0, 0.96, 0], height: 2.15, width: 1.7, pitch: 0.1 },
      // Room below for the front edge of the floor.
      inset: { top: 6, bottom: height * 0.08 },
      floor: { radius: 0.85 },
    };
  }, [ids, ownerId, them, five, room, height]);
  // The words around it say it all, so there's nothing to put in its place.
  if (!works) return null;
  return (
    <StageBox
      testID="pair-stage"
      nodes={NO_EQUIPMENT}
      scene={scene}
      {...(ground && { ground })}
      style={[styles.stage, { height }]}
    />
  );
}

const NO_EQUIPMENT: readonly never[] = [];

const useStyles = themedStyles(() => ({
  stage: { alignSelf: "stretch", flexShrink: 1 },
}));
