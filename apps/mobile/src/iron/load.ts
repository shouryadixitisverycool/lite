// What a weight is as equipment. Pure, so vitest runs it in Node.
import { gramsToUnit, unitToGrams, type WeightUnit } from "@lite/core";
import { PLATES } from "./plates";

/** How a piece of equipment takes weight, which decides the control. */
export type Rig =
  | { kind: "bar"; ez?: true; bars: readonly number[] }
  | { kind: "belt" }
  | { kind: "pick"; shape: "dumbbell" | "kettlebell" | "ball" | "band" }
  | { kind: "stack" };

/** `kind` is how the exercise is logged. It decides only when the equipment says nothing. */
export function rigFor(
  equipment: string | null,
  unit: WeightUnit,
  kind: string | null = null,
): Rig {
  switch (equipment) {
    case "barbell":
      return { kind: "bar", bars: unit === "kg" ? [20, 15, 10] : [45, 35, 15] };
    case "ez_bar":
      return {
        kind: "bar",
        ez: true,
        bars: unit === "kg" ? [10, 7.5] : [25, 15],
      };
    case "bodyweight":
      return { kind: "belt" };
    case "dumbbell":
      return { kind: "pick", shape: "dumbbell" };
    case "kettlebell":
      return { kind: "pick", shape: "kettlebell" };
    case "machine":
    case "cable":
      return { kind: "stack" };
    case "bands":
      return { kind: "pick", shape: "band" };
    case "medicine_ball":
    case "exercise_ball":
    case "foam_roll":
      return { kind: "pick", shape: "ball" };
    // No equipment set, or something this app doesn't know: a bar takes any weight.
    default:
      // Dips and pull-ups: the weight hangs from you.
      if (kind === "repsOnly" || kind?.endsWith("Bodyweight"))
        return { kind: "belt" };
      return {
        kind: "bar",
        bars: unit === "kg" ? [20, 15, 10, 0] : [45, 35, 15, 0],
      };
  }
}

export interface BarLoad {
  bar: number;
  /** One side, inside out. */
  plates: number[];
  /** What no plate covers, for the whole bar. Kept so a stored weight is never rounded by looking at it. */
  odd: number;
}

const round = (n: number) => Math.round(n * 1000) / 1000;

/** The fewest plates per side that make `total` on the heaviest bar that fits. */
export function loadBar(
  total: number,
  bars: readonly number[],
  unit: WeightUnit,
): BarLoad {
  // Nothing planned yet starts from the usual bar.
  const bar =
    bars.find((b) => b <= total) ?? (total > 0 ? bars.at(-1) : bars[0]) ?? 0;
  // Lighter than the lightest bar: show that bar with nothing on it.
  let left = Math.max(0, (total - bar) / 2);
  const plates: number[] = [];
  for (const p of PLATES[unit])
    while (left >= p.value - 1e-6) {
      plates.push(p.value);
      left -= p.value;
    }
  return { bar, plates, odd: round(total < bar ? total - bar : left * 2) };
}

/** The belt hangs its plates in one pile, so nothing is doubled. */
export function loadBelt(total: number, unit: WeightUnit): BarLoad {
  let left = total;
  const plates: number[] = [];
  for (const p of PLATES[unit])
    while (left >= p.value - 1e-6) {
      plates.push(p.value);
      left -= p.value;
    }
  return { bar: 0, plates, odd: round(left) };
}

export function barTotal(load: BarLoad, sides: 1 | 2): number {
  const plates = load.plates.reduce((a, b) => a + b, 0);
  return Math.max(0, round(load.bar + plates * sides + load.odd));
}

/** Biggest inside, the way a bar is loaded so small plates come off first. */
export function addPlate(load: BarLoad, value: number): BarLoad {
  const at = load.plates.findIndex((p) => p < value);
  const plates = [...load.plates];
  plates.splice(at < 0 ? plates.length : at, 0, value);
  // A weight under the bar's own isn't real. With plates on, the bar counts.
  return { ...load, plates, odd: Math.max(0, load.odd) };
}

export function removePlate(load: BarLoad, index: number): BarLoad {
  return { ...load, plates: load.plates.filter((_, i) => i !== index) };
}

export type PickShape = Extract<Rig, { kind: "pick" }>["shape"];

/** Steps of `by` up to and including each end: [[10, 1], [50, 2]] is 1 to 10, then 12 to 50. */
const steps = (...runs: readonly (readonly [to: number, by: number])[]) => {
  const out: number[] = [];
  let v = 0;
  for (const [to, by] of runs)
    while (v + by <= to + 1e-6) {
      v = round(v + by);
      out.push(v);
    }
  return out;
};

/** What gyms have. 0 is a ball or band that isn't marked with a weight. */
const RACKS: Record<PickShape, Record<WeightUnit, readonly number[]>> = {
  dumbbell: {
    kg: steps([10, 1], [50, 2]),
    lb: steps([15, 2.5], [120, 5]),
  },
  kettlebell: {
    kg: steps([24, 2], [48, 4]).slice(1),
    lb: steps([105, 5]),
  },
  ball: {
    kg: [0, ...steps([10, 1], [30, 2])],
    lb: [0, ...steps([20, 2], [60, 5])],
  },
  band: { kg: [0, ...steps([60, 5])], lb: [0, ...steps([130, 10])] },
};

/** The weights on the shelf, light to heavy: the usual ones and `own`, those this person uses. */
export const rackSizes = (
  shape: PickShape,
  unit: WeightUnit,
  own: readonly number[] = [],
): number[] =>
  [...new Set([...RACKS[shape][unit], ...own])].sort((a, b) => a - b);

/** A machine's slabs: what one adds, and how many there are. */
export const STACK: Record<
  WeightUnit,
  { slab: number; addOn: number; max: number }
> = {
  kg: { slab: 5, addOn: 2.5, max: 250 },
  lb: { slab: 10, addOn: 5, max: 500 },
};

/**
 * 0 for a feather, 1 for about 200 kg. Decides how slowly things move and how
 * hard they buzz. Square root, because the jump from 20 to 60 kg is one you
 * feel more than 160 to 200.
 */
export function heft(grams: number): number {
  if (!(grams > 0)) return 0;
  return Math.min(1, Math.sqrt(grams / 200_000));
}

export const toUnit = (grams: number, unit: WeightUnit) =>
  gramsToUnit(grams, unit);

export const toGrams = (value: number, unit: WeightUnit) =>
  Math.min(1_000_000, Math.max(0, unitToGrams(value, unit)));

/** "82.5": the number alone. The unit never changes mid-session, so it's shown once, small. */
export function bare(grams: number, unit: WeightUnit): string {
  return String(round(gramsToUnit(grams, unit)));
}

/** Barbell lifts you take out of a rack, by name: squats, bench presses and presses overhead. */
export const usesRack = (name: string, equipment: string | null): boolean =>
  equipment === "barbell" &&
  /\b(squats?|bench press|(shoulder|military|overhead|push) press)\b/i.test(
    name,
  ) &&
  // These start on the floor.
  !/\b(hack|jefferson|jerk|floor)\b/i.test(name);
