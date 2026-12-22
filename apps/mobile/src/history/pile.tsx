import type { WeightUnit } from "@lite/core";
import { useEffect, useMemo, useState } from "react";
import { useWindowDimensions } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { discHeight, type PegSet } from "@/iron/pegs";
import { pegNodes } from "@/iron/props";
import type { NodeSpec } from "@/iron/stage";
import { Haptic } from "@/ui/haptic";

/** The room the pile takes at the top of a page. */
export const PILE_HEIGHT = 296;

/**
 * A whole workout standing on the floor: a peg for each exercise, a disc for
 * each set. `drop` lets it fall together a peg at a time, for the moment you
 * finish, and each one lands in your hand.
 */
export function usePile(
  pegs: readonly (readonly PegSet[])[] | undefined,
  unit: WeightUnit,
  { drop = false, id = "pile" }: { drop?: boolean; id?: string } = {},
): NodeSpec[] {
  const { width } = useWindowDimensions();
  const { top } = useSafeAreaInsets();
  const count = Math.min(8, pegs?.length ?? 0);
  const [shown, setShown] = useState(drop ? 0 : 99);
  useEffect(() => {
    if (!drop || shown >= count) return;
    const t = setTimeout(
      () => {
        Haptic.plateOn(0.35 + shown * 0.1);
        setShown((n) => n + 1);
      },
      shown === 0 ? 260 : 210,
    );
    return () => clearTimeout(t);
  }, [drop, shown, count]);
  return useMemo(() => {
    const list = (pegs ?? []).slice(0, 8);
    if (list.length === 0) return [];
    // Two rows once there are more than four, the back one between the front ones.
    const front = list.length > 4 ? Math.ceil(list.length / 2) : list.length;
    const step = Math.min(96, (width - 40) / front);
    const size = Math.min(52, step * 0.5);
    const tallest = Math.max(
      ...list.map((p) => p.reduce((n, s) => n + discHeight(s.reps), 0)),
    );
    const slice = Math.min(0.045, 2.5 / Math.max(1, tallest));
    const floor = top + 52 + PILE_HEIGHT - 54;
    return list.flatMap((sets, i) => {
      const back = i >= front;
      const n = back ? list.length - front : front;
      const k = back ? i - front : i;
      const x = width / 2 + (k - (n - 1) / 2) * step;
      return pegNodes({
        id: `${id}-${i}`,
        sets: i < shown ? sets : [],
        pos: [x, back ? floor - 56 : floor, back ? -150 : 0],
        size,
        unit,
        slice,
      });
    });
  }, [pegs, unit, width, top, shown, id]);
}
