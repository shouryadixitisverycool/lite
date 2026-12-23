import type { WeightUnit } from "@lite/core";
import { kettleColor, loadBar, plateSpec, rigFor, toUnit } from "@/iron/load";
import type { FigureLoad } from "@/stage/engine";
import { toolFor } from "@/stage/moves";

/** A 20 kg plate, in metres, against the model's 1. */
const PLATE_R = 0.225;

/** What a figure holds for this weight, in the same colours as the plates you load. */
export function figureLoad(
  grams: number,
  equipment: string | null,
  unit: WeightUnit,
  /** One side of the bar, when it's known. Otherwise the usual plates for the weight. */
  plates?: readonly number[],
): FigureLoad {
  const rig = rigFor(equipment, unit);
  const side =
    plates ??
    (rig.kind === "bar"
      ? loadBar(toUnit(grams, unit), rig.bars, unit).plates
      : []);
  const kg = grams / 1000;
  return {
    plates: side.map((v) => {
      const p = plateSpec(v, unit);
      return { r: p.r * PLATE_R, t: p.t * 0.16, color: p.color };
    }),
    tool: toolFor(equipment),
    heavy: Math.min(1, kg / 40),
    color: kettleColor(kg),
  };
}
