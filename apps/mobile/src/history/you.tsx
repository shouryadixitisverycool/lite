// You on the workout's page: standing with what you trained lit up, or doing one of its sets with its weight.
import type { WeightUnit } from "@lite/core";
import { useEffect, useMemo, useState } from "react";
import { type StyleProp, View, type ViewStyle } from "react-native";
import { arriving, Landing } from "@/stage/carry";
import { people, type Scene } from "@/stage/engine";
import { heatForExercise } from "@/stage/heat";
import { isLow, moveOf } from "@/stage/moves";
import { me } from "@/stage/people";
import { doingSet, figureSpec, standing } from "@/stage/person-figure";
import { StageBox } from "@/stage/stage-box";
import { useRoom } from "@/stage/use-room";
import { useReduceMotion } from "@/ui/reduce-motion";
import type { Lift } from "./finished-lifts";

const NONE: readonly never[] = [];

export function You({
  lift,
  muscles,
  unit,
  covered,
  style,
}: {
  /** Null stands. */
  lift: Lift | null;
  /** What lights up on someone who stands. */
  muscles: readonly string[];
  unit: WeightUnit;
  /** How much of the bottom words cover. */
  covered: number;
  style: StyleProp<ViewStyle>;
}) {
  const room = useRoom();
  const key = muscles.join();
  // From a picture of you lifting, you put the weight down first.
  const [came, setCame] = useState(arriving);
  const still = useReduceMotion() !== false;
  useEffect(() => {
    if (!came) return;
    const t = setTimeout(() => setCame(null), 1100);
    return () => clearTimeout(t);
  }, [came]);
  const first = lift || still ? null : came;
  const setId = (lift ? lift.top?.id : first?.id) ?? "";
  // The weight the page says, also when another set has the record.
  const grams = (lift ? lift.view?.weightG : first?.weightG) ?? null;
  const item = (lift ?? first)?.item ?? null;
  const scene = useMemo((): Scene => {
    const person = me();
    const figure = item
      ? doingSet(item, { id: setId, weightG: grams }, unit)
      : standing(
          heatForExercise({
            primaryMuscles: key.split(","),
            secondaryMuscles: [],
          }),
        );
    const { tall = 1.95, wide = 1.3 } = moveOf(figure.move);
    return {
      room,
      subject: figure.about,
      figures: [
        { id: person.id, person, at: [0, 0], ...figureSpec(figure, false) },
      ],
      camera: {
        at: [0, tall / 2 - 0.05, 0],
        height: tall + 0.28,
        width: isLow(figure.move)
          ? 2
          : Math.max(wide, figure.tool === "bar" ? 1.8 : 0),
      },
      inset: { top: 4, bottom: covered + 8, left: 4, right: 4 },
      floor: { radius: 0.6 },
    };
  }, [room, item, setId, grams, unit, key, covered]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs as the set changes
  useEffect(() => people.wake(), [setId]);
  return (
    <View style={style}>
      <StageBox
        testID="worked-figure"
        nodes={NONE}
        scene={scene}
        style={FILL}
      />
      <Landing inset={{ bottom: covered }} />
    </View>
  );
}
const FILL = { flex: 1 } as const;
