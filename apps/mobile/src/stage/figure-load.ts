// What's in someone's hands, from the weight as equipment.
import type { WeightUnit } from "@lite/core";
import { kettleColor, plateSpec } from "../iron/plates";
import type { FigureLoad } from "./engine";

/** The biggest plate's radius, in metres. */
const PLATE = 0.225;
/** This heavy, a dumbbell or kettlebell is as big as it's drawn. */
const BIG_G = 40_000;

export function figureLoad({
  plates,
  unit,
  ez,
  grams,
}: {
  /** One end of the bar, inside out. */
  plates: readonly number[];
  unit: WeightUnit;
  ez: boolean;
  grams: number;
}): FigureLoad {
  return {
    plates: plates.map((v) => {
      const { r, t, color } = plateSpec(v, unit);
      return { r: r * PLATE, t: t * 0.16, color };
    }),
    ez,
    heavy: Math.min(1, grams / BIG_G),
    color: kettleColor(grams / 1000),
  };
}
