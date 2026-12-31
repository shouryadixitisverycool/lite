// The weight of one lift in 3D, or you doing it when it needs no equipment. It
// has no TurnArea on purpose: here a sideways drag changes the lift.
import { gramsToUnit, type WeightUnit } from "@lite/core";
import { useMemo } from "react";
import { View } from "react-native";
import { barFor, useKit } from "@/iron/gym";
import { loadBar, rigFor, usesRack } from "@/iron/load";
import { buildNodes, type LoaderBox, place, shelfNodes } from "@/iron/scene";
import { Slider } from "@/iron/slider";
import type { NodeSpec } from "@/iron/stage";
import type { Scene } from "@/stage/engine";
import { useGlWorks } from "@/stage/gl-support";
import { moveOf } from "@/stage/moves";
import { me } from "@/stage/people";
import { figureSpec, showing } from "@/stage/person-figure";
import { StageBox } from "@/stage/stage-box";
import { useRoom } from "@/stage/use-room";
import { useColorScheme } from "@/ui/color-scheme";
import { Barbell } from "@/workout/barbell";
import type { LiftView } from "./lifts";

const NOTHING: readonly NodeSpec[] = [];
const tray = new Slider(0);
const front = new Slider(0);
const silent = () => {};

/** What fits in `box`. The bottom of it stays free for words. */
function useLiftNodes(
  lift: LiftView | null,
  unit: WeightUnit,
  box: LoaderBox,
): readonly NodeSpec[] {
  const kit = useKit(unit);
  const dark = useColorScheme() === "dark";
  return useMemo(() => {
    if (box.width === 0) return NOTHING;
    const equipment = lift ? (lift.item?.equipment ?? null) : "barbell";
    const rig = rigFor(equipment, unit, lift?.item?.kind ?? null, kit);
    if (rig.kind === "body") return NOTHING;
    const total = Math.abs(gramsToUnit(lift?.weightG ?? 0, unit));
    const load =
      rig.kind === "bar"
        ? loadBar(
            total,
            rig,
            lift ? barFor(lift.exerciseId, unit, total, rig.bars) : null,
          )
        : { bar: 0, plates: [], odd: 0 };
    // The nth plate of a size stays itself, so the next lift only adds and removes the difference.
    const seen = new Map<number, number>();
    const keys = load.plates.map((p) => {
      const n = (seen.get(p) ?? 0) + 1;
      seen.set(p, n);
      return `plate-${p}-${n}`;
    });
    const loaded = { load, keys };
    const racked = !!lift && usesRack(lift.name, equipment);
    const layout = place(rig, box, loaded, unit, racked);
    if (rig.kind === "pick")
      return shelfNodes({
        shape: rig.shape,
        box,
        unit,
        layout,
        sizes: [total],
        slider: front,
        dark,
      }).filter((n) => n.id !== "shelf");
    return buildNodes({
      rig,
      box,
      loaded,
      unit,
      total,
      flying: null,
      layout,
      racked,
      dark,
      tray,
      onSeat: silent,
    }).filter((n) => !n.id.startsWith("tray-"));
  }, [lift, unit, box, kit, dark]);
}

/** You, showing how it goes. */
function useDemo(
  lift: LiftView | null,
  unit: WeightUnit,
  { height }: LoaderBox,
  words: number,
): Scene | null {
  const room = useRoom();
  return useMemo(() => {
    const item = lift?.item;
    if (!item || rigFor(item.equipment, unit, item.kind).kind !== "body")
      return null;
    const person = me();
    const figure = showing(item, unit);
    const { tall = 1.95, wide = 1.3 } = moveOf(figure.move);
    return {
      room,
      figures: [
        { id: person.id, person, at: [0, 0], ...figureSpec(figure, false) },
      ],
      camera: {
        at: [0, tall / 2 - 0.05, 0],
        height: tall + 0.28,
        width: Math.max(2, wide),
      },
      inset: { top: 4, bottom: Math.min(words, height / 2) },
      floor: { radius: 0.6 },
    };
  }, [lift, unit, height, words, room]);
}

export function LiftBox({
  lift,
  unit,
  box,
  words,
}: {
  /** Null shows an empty bar. */
  lift: LiftView | null;
  unit: WeightUnit;
  box: LoaderBox;
  /** Pixels at the bottom that words cover. */
  words: number;
}) {
  const works = useGlWorks();
  const nodes = useLiftNodes(lift, unit, box);
  const scene = useDemo(lift, unit, box, words);
  if (works)
    return (
      <StageBox
        testID="home-lift"
        nodes={nodes}
        scene={scene}
        style={{ height: box.height }}
      />
    );
  // Without 3D, a bar still shows its plates. Other equipment is in the words.
  const bar =
    lift?.item &&
    rigFor(lift.item.equipment, unit, lift.item.kind).kind === "bar" &&
    lift;
  return (
    <View
      style={{
        height: box.height,
        paddingBottom: words,
        paddingHorizontal: 16,
        justifyContent: "center",
      }}
    >
      {bar && (
        <Barbell
          exerciseId={bar.exerciseId}
          weight={gramsToUnit(bar.weightG ?? 0, unit)}
          unit={unit}
          on="background"
        />
      )}
    </View>
  );
}
