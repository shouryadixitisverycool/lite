// What's in someone's hands, from the weight as equipment.
import type { WeightUnit } from "@lite/core";
import { kettleColor, plateSpec } from "../iron/plates";
import type { FigureLoad } from "./engine";

/** The biggest plate's radius, in metres. */
const PLATE = 0.225;
/** This heavy, a dumbbell or kettlebell is as big as it's drawn. */
const BIG_G = 40_000;
/** What a band this strong or stronger looks like, in kg. */
const BANDS = [
  [25, "#1D1F21"],
  [10, "#1F8A4C"],
  [0, "#C8202B"],
] as const;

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
  /** Below 0 it's help. */
  grams: number;
}): FigureLoad {
  const band = BANDS.find(([kg]) => -grams > kg * 1000);
  return {
    plates: plates.map((v) => {
      const { r, t, color } = plateSpec(v, unit);
      return { r: r * PLATE, t: t * 0.16, color };
    }),
    ez,
    heavy: Math.min(1, Math.max(0, grams) / BIG_G),
    color: kettleColor(Math.max(0, grams) / 1000),
    ...(band && { band: band[1] }),
  };
}
