// Adding a friend: you with a hand up, and an outline where they'll stand. Once
// you're friends they stand there and your hands meet.
import { readFriendNames, type SqlDatabase, type Uuid } from "@lite/core";
import { useIsFocused } from "expo-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { AppState, StyleSheet } from "react-native";
import { useAppStore } from "@/data/app-store";
import type { Scene } from "@/stage/engine";
import { useGlWorks } from "@/stage/gl-support";
import { moveOf } from "@/stage/moves";
import { castCrew } from "@/stage/people";
import { StageBox } from "@/stage/stage-box";
import { TurnArea } from "@/stage/turn-area";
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
  scrolls = false,
}: {
  /** Null while nobody is known, which leaves an outline. */
  them: Uuid | null;
  /** You're friends now. */
  met?: boolean;
  /** The colour behind it, when it isn't the page's. */
  ground?: string;
  /** It gives some of it up when there's no room. */
  height: number;
  /** The page scrolls, so a drag has to start sideways to turn them. */
  scrolls?: boolean;
}) {
  const styles = useStyles();
  const { ownerId } = useAppStore();
  const works = useGlWorks();
  const room = useRoom(ground);
  const still = useReduceMotion() !== false;
  const { data: ids } = useFocusedRead(readIds, {
    errorTitle: "Couldn't load friends",
  });
  const focused = useIsFocused();
  // Whose hand you've met. It waits until you're looking, and happens once.
  const [fived, setFived] = useState<Uuid | null>(null);
  const greeted = useRef<Uuid | null>(null);
  useEffect(() => {
    if (!works || !focused || !met || !them || greeted.current === them) return;
    const start = setTimeout(
      () => {
        greeted.current = them;
        setFived(them);
      },
      still ? 0 : ARRIVE_MS,
    );
    const meet = setTimeout(Haptic.confirm, still ? 0 : ARRIVE_MS + MEET_MS);
    // The picture stops while you're away and the timer doesn't, so they'd no
    // longer meet at the buzz.
    const look = (s: typeof AppState.currentState) => {
      if (s !== "active") clearTimeout(meet);
    };
    // The answer can come while you're away already.
    look(AppState.currentState);
    const away = AppState.addEventListener("change", look);
    return () => {
      away.remove();
      clearTimeout(start);
      clearTimeout(meet);
    };
  }, [works, focused, met, them, still]);
  const five = met && fived !== null && fived === them;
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
    >
      <TurnArea
        label={them ? "You and your friend" : "You, and a place for a friend"}
        scrolls={scrolls}
        style={StyleSheet.absoluteFill}
      />
    </StageBox>
  );
}

const NO_EQUIPMENT: readonly never[] = [];

const useStyles = themedStyles(() => ({
  stage: { alignSelf: "stretch", flexShrink: 1 },
}));
