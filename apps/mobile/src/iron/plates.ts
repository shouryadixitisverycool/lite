// What each weight looks like: its size and its real colour.
import type { WeightUnit } from "@lite/core";

export interface PlateSpec {
  /** In the gym's unit: 20 kg or 45 lb. */
  value: number;
  /** Radius and thickness against the biggest plate's radius. */
  r: number;
  t: number;
  /** Competition colours. Only equipment uses these, never a button or text (docs/UI.md, "Orange and ink"). */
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

/** A size that isn't listed looks like the nearest one, with its own number. */
export const plateSpec = (value: number, unit: WeightUnit): PlateSpec => ({
  ...PLATES[unit].reduce((a, b) =>
    Math.abs(b.value - value) < Math.abs(a.value - value) ? b : a,
  ),
  value,
});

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
