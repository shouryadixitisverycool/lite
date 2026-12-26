// What's in someone's hands, from the weight as equipment.
import { gramsToUnit, type WeightUnit } from "@lite/core";
import { kettleColor, type PlateSpec, plateSpec } from "../iron/plates";

/** One end of a bar, or the weight in each hand. */
export interface FigureLoad {
  plates: readonly { spec: PlateSpec; t: number }[];
  ez?: boolean;
  heavy: number;
  color: string;
  label: string;
  band?: string;
}

/** The biggest plate's radius, in metres. */
export const PLATE = 0.225;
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
      const spec = plateSpec(v, unit);
      return { spec, t: spec.t * 0.16 };
    }),
    ez,
    heavy: Math.min(1, Math.max(0, grams) / BIG_G),
    label: grams > 0 ? String(gramsToUnit(grams, unit)) : "",
    color: kettleColor(Math.round(Math.max(0, grams) / 1000)),
    ...(band && { band: band[1] }),
  };
}
