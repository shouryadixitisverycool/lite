// What a weight looks like as equipment. Pure, so vitest runs it in Node.
import { gramsToUnit, unitToGrams, type WeightUnit } from "@lite/core";

export interface PlateSpec {
  /** In the gym's unit: 20 kg or 45 lb. */
  value: number;
  /** Radius and thickness against the biggest plate's radius. */
  r: number;
  t: number;
  /** Competition colours. This is the only place colour enters the app, so a colour always means a weight. */
  color: string;
}

const RED = "#C8202B";
const BLUE = "#1D58B7";
const YELLOW = "#EFB010";
const GREEN = "#1F8A4C";
const WHITE = "#E9E7E1";
const STEEL = "#A9AFB5";

export const PLATES: Record<WeightUnit, readonly PlateSpec[]> = {
  kg: [
    { value: 25, r: 1, t: 0.3, color: RED },
    { value: 20, r: 1, t: 0.25, color: BLUE },
    { value: 15, r: 0.92, t: 0.22, color: YELLOW },
    { value: 10, r: 0.8, t: 0.19, color: GREEN },
    { value: 5, r: 0.62, t: 0.15, color: WHITE },
    { value: 2.5, r: 0.5, t: 0.12, color: RED },
    { value: 1.25, r: 0.41, t: 0.1, color: STEEL },
  ],
  lb: [
    { value: 45, r: 1, t: 0.28, color: BLUE },
    { value: 35, r: 0.92, t: 0.24, color: YELLOW },
    { value: 25, r: 0.8, t: 0.2, color: GREEN },
    { value: 10, r: 0.62, t: 0.16, color: WHITE },
    { value: 5, r: 0.5, t: 0.13, color: RED },
    { value: 2.5, r: 0.41, t: 0.1, color: STEEL },
  ],
};

export const plateSpec = (value: number, unit: WeightUnit): PlateSpec =>
  PLATES[unit].find((p) => p.value === value) ?? (PLATES[unit][0] as PlateSpec);

/** How a piece of equipment takes weight, which decides the control. */
export type Rig =
  | { kind: "bar"; bars: readonly number[] }
  | { kind: "belt" }
  | { kind: "pick"; shape: "dumbbell" | "kettlebell" | "ball" | "band" }
  | { kind: "stack" };

export function rigFor(equipment: string | null, unit: WeightUnit): Rig {
  switch (equipment) {
    case "barbell":
      return { kind: "bar", bars: unit === "kg" ? [20, 15, 10] : [45, 35, 15] };
    case "ez_bar":
      return { kind: "bar", bars: unit === "kg" ? [10, 7.5] : [25, 15] };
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

/** The dumbbells, bells or balls on the rack, light to heavy. */
export function rackSizes(
  shape: "dumbbell" | "kettlebell" | "ball" | "band",
  unit: WeightUnit,
): number[] {
  const kg = unit === "kg";
  const run = (from: number, to: number, by: number) => {
    const out: number[] = [];
    for (let v = from; v <= to + 1e-6; v += by) out.push(round(v));
    return out;
  };
  if (shape === "kettlebell") return kg ? run(4, 60, 2) : run(5, 130, 5);
  if (shape === "dumbbell")
    return kg
      ? [...run(1, 9, 1), ...run(10, 80, 1)]
      : [...run(2.5, 25, 2.5), ...run(30, 180, 5)];
  return kg ? [0, ...run(1, 60, 1)] : [0, ...run(2, 130, 2)];
}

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

/** The colour of a load: its heaviest plate, so 100 kg is red everywhere it appears. */
export function loadColor(grams: number, unit: WeightUnit): string {
  const total = gramsToUnit(grams, unit);
  const bar = unit === "kg" ? 20 : 45;
  const side = total > bar ? (total - bar) / 2 : total / 2;
  return (
    PLATES[unit].find((p) => p.value <= side + 1e-6) ?? PLATES[unit].at(-1)
  )?.color as string;
}

const KETTLE: readonly [number, string][] = [
  [32, RED],
  [28, "#D8661E"],
  [24, GREEN],
  [20, "#6B3FA0"],
  [16, YELLOW],
  [12, BLUE],
  [8, "#D26A8C"],
];

/** Competition kettlebell colours by weight. */
export const kettleColor = (kg: number): string =>
  KETTLE.find(([w]) => kg >= w)?.[1] ?? STEEL;

export const toUnit = (grams: number, unit: WeightUnit) =>
  gramsToUnit(grams, unit);

export const toGrams = (value: number, unit: WeightUnit) =>
  Math.min(1_000_000, Math.max(0, unitToGrams(value, unit)));

/** "82.5": the number alone. The unit never changes mid-session, so it's shown once, small. */
export function bare(grams: number, unit: WeightUnit): string {
  return String(round(gramsToUnit(grams, unit)));
}
