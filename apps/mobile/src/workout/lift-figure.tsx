// You, doing the exercise, with the muscles it works lit up. It takes the
// place of the equipment for lifts with your own weight.
import { muscleLabel } from "@lite/core";
import { type RefObject, useEffect, useMemo, useRef } from "react";
import { View } from "react-native";
import { usePan } from "@/iron/use-pan";
import { people, type Scene } from "@/stage/engine";
import { bestSide, heatForExercise, yawFor } from "@/stage/heat";
import { moveFor, moveOf } from "@/stage/moves";
import { castCrew } from "@/stage/people";
import { useRoom } from "@/stage/use-room";
import { Pressable } from "@/ui/pressable";
import { Text, themedStyles } from "@/ui/theme";
import type { Lift } from "./lift-stage";

/** Radians a point of drag turns you. */
const TURN = 0.0125;
/** How much of the width the names get. */
const NAMES = 0.4;

const ME = "me";

/** Everything about how you look comes from here. Nobody can choose yet, so it's what the first person gets. */
const me = () => castCrew(ME, []).get(ME);

/** The scene for a StageBox. Null when the lift isn't shown by a person. */
export function useLiftScene({
  lift,
  on,
  resting,
  ground,
  width,
}: {
  lift: Lift;
  on: boolean;
  resting: boolean;
  ground: string;
  width: number;
}): Scene | null {
  const room = useRoom(ground);
  const { name, kind, primaryMuscles, secondaryMuscles } = lift;
  const move = moveFor({ name, primaryMuscles, kind: kind ?? "" });
  // The lists are new after every read of the workout, but say the same.
  const muscles = JSON.stringify([primaryMuscles, secondaryMuscles]);
  const heat = useMemo(() => {
    const [primary, secondary] = JSON.parse(muscles) as [string[], string[]];
    return heatForExercise({
      primaryMuscles: primary,
      secondaryMuscles: secondary,
    });
  }, [muscles]);
  // A turn by hand is for the lift you turned.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs as the lift or its rest changes
  useEffect(() => people.straighten(), [move, resting]);
  return useMemo(() => {
    const person = me();
    if (!on || !person) return null;
    const tall = resting ? 1.95 : (moveOf(move).tall ?? 1.95);
    return {
      room,
      figures: [
        {
          id: ME,
          person,
          at: [0, 0],
          // At rest you face whichever way shows the muscles just worked.
          yaw: resting
            ? bestSide(heat) === "back"
              ? Math.PI
              : 0
            : yawFor(move, heat),
          move: resting ? "idle" : move,
          motion: resting ? "still" : "reps",
          heat,
          // Your own weight, so there's nothing in your hands.
          tool: "none",
        },
      ],
      camera: {
        at: [0, tall / 2, 0],
        height: tall + 0.12,
        width: tall < 1.3 ? 2 : 1.3,
      },
      inset: { top: 6, bottom: 12, left: width * NAMES, right: 8 },
      floor: { radius: tall < 1.3 ? 0.95 : 0.6 },
    };
  }, [on, resting, move, heat, room, width]);
}

/** The words beside the figure, and a finger's hold on it. */
export function FigureControls({
  lift,
  origin,
}: {
  lift: Lift;
  origin: RefObject<{ x: number; y: number }>;
}) {
  const styles = useStyles();
  const last = useRef(0);
  const drag = usePan({
    origin,
    axis: "x",
    onStart: ({ dx }) => {
      last.current = dx;
    },
    onMove: ({ dx }) => {
      people.spinBy(ME, (dx - last.current) * TURN);
      last.current = dx;
    },
    onEnd: ({ vx }, cancelled) => {
      people.release(ME, cancelled ? 0 : vx * 1000 * TURN);
    },
  });
  const names = (muscles: readonly string[]) =>
    muscles.map(muscleLabel).join(", ");
  const primary = names(lift.primaryMuscles);
  const secondary = names(lift.secondaryMuscles);
  return (
    <>
      <View
        style={styles.names}
        accessible
        accessibilityLabel={
          primary &&
          `Works ${primary}${secondary && `. ${secondary} ${lift.secondaryMuscles.length > 1 ? "help" : "helps"}`}`
        }
      >
        <Text role="heading" maxFontSizeMultiplier={1.4}>
          {primary}
        </Text>
        <Text
          role="small"
          style={styles.muted}
          maxFontSizeMultiplier={1.4}
          numberOfLines={5}
        >
          {secondary}
        </Text>
      </View>
      <View {...drag} style={styles.body}>
        <Pressable
          style={styles.fill}
          onPress={() => people.flip(ME)}
          accessibilityRole="button"
          accessibilityLabel="Turn around"
        />
      </View>
    </>
  );
}

const useStyles = themedStyles((c) => ({
  names: {
    position: "absolute",
    left: 16,
    top: 16,
    width: `${NAMES * 100 - 4}%`,
    gap: 4,
  },
  muted: { color: c.muted },
  body: {
    position: "absolute",
    top: 0,
    bottom: 0,
    left: `${NAMES * 100}%`,
    right: 0,
  },
  fill: { flex: 1 },
}));
