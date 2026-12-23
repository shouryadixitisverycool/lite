// You, doing the exercise, with the muscles it works lit up. It takes the
// place of the equipment.
import { muscleLabel, type WeightUnit } from "@lite/core";
import { useEffect, useMemo, useState } from "react";
import { View } from "react-native";
import type { Rig } from "@/iron/load";
import { people, type Scene } from "@/stage/engine";
import { figureLoad } from "@/stage/figure-load";
import { bestSide, heatForExercise, yawFor } from "@/stage/heat";
import { isLow, moveFor, moveOf, ownMoveFor, toolFor } from "@/stage/moves";
import { castCrew } from "@/stage/people";
import { TurnArea } from "@/stage/turn-area";
import { useRoom } from "@/stage/use-room";
import { Text, themedStyles } from "@/ui/theme";
import type { Lift } from "./lift-stage";

/** How much of the width the names get. */
const NAMES = 0.4;

/** The 3D draws on its own thread. By now the weight you replaced is gone, so the names don't land on it. */
const CLEARED_MS = 80;

const ME = "me";

/** Everything about how you look comes from here. Nobody can choose yet, so it's what the first person gets. */
const me = () => castCrew(ME, []).get(ME);

/** The scene for a StageBox. Null when the equipment is there instead. */
export function useLiftScene({
  lift,
  on,
  rig,
  unit,
  grams,
  plates,
  resting,
  ground,
  width,
}: {
  lift: Lift;
  on: boolean;
  rig: Rig;
  unit: WeightUnit;
  grams: number;
  /** One end of the bar, inside out. */
  plates: readonly number[];
  resting: boolean;
  ground: string;
  width: number;
}): Scene | null {
  const room = useRoom(ground);
  const { exerciseId, setId, name, kind, primaryMuscles, secondaryMuscles } =
    lift;
  const exercise = { name, primaryMuscles, kind: kind ?? "" };
  const move = rig.kind === "body" ? ownMoveFor(exercise) : moveFor(exercise);
  const load = useMemo(
    () =>
      figureLoad({
        plates,
        unit,
        ez: rig.kind === "bar" && rig.ez === true,
        grams,
      }),
    [plates, unit, rig, grams],
  );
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
  useEffect(() => people.straighten(), [exerciseId, resting]);
  // You stop after a while without a touch. The next set gets you going again.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs as the set changes
  useEffect(() => people.wake(), [setId]);
  return useMemo(() => {
    const person = me();
    if (!on || !person) return null;
    const low = !resting && isLow(move);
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
          // Nothing to repeat when nobody knows how the exercise goes.
          motion: resting || move === "idle" ? "still" : "reps",
          heat,
          tool: toolFor(rig),
          load,
        },
      ],
      camera: {
        at: [0, tall / 2, 0],
        height: tall + 0.12,
        width: low ? 2 : rig.kind === "bar" ? 1.8 : 1.3,
      },
      inset: { top: 6, bottom: 12, left: width * NAMES, right: 8 },
      floor: { radius: low ? 0.95 : 0.6 },
    };
  }, [on, resting, move, heat, room, width, rig, load]);
}

/** The words beside the figure, and a finger's hold on it. */
export function FigureControls({
  lift,
  locked,
}: {
  lift: Lift;
  /** A touch does something else now, so it can't turn you too. */
  locked: boolean;
}) {
  const styles = useStyles();
  const [cleared, setCleared] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setCleared(true), CLEARED_MS);
    return () => clearTimeout(t);
  }, []);
  const names = (muscles: readonly string[]) =>
    muscles.map(muscleLabel).join(", ");
  const primary = names(lift.primaryMuscles);
  const secondary = names(lift.secondaryMuscles);
  const label = [
    primary && `Works ${primary}`,
    secondary &&
      `${secondary} ${lift.secondaryMuscles.length > 1 ? "help" : "helps"}`,
  ]
    .filter(Boolean)
    .join(". ");
  return (
    <>
      <View
        style={[styles.names, !cleared && styles.unseen]}
        accessible={label !== ""}
        accessibilityLabel={label || undefined}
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
      {!locked && <TurnArea id={ME} label="Turn around" style={styles.body} />}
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
  unseen: { opacity: 0 },
  muted: { color: c.muted },
  body: {
    position: "absolute",
    top: 0,
    bottom: 0,
    left: `${NAMES * 100}%`,
    right: 0,
  },
}));
