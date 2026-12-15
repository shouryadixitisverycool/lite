// Pure NumberStepper logic, kept free of React Native so vitest runs it in Node.
import { kgToGrams, platesPerSideKg } from "@lite/core";

/** Delay before the next auto-repeat, given how many repeats already fired. */
export function repeatDelayMs(repeatsFired: number): number {
  return Math.max(100, 200 - 20 * repeatsFired);
}

const PLATE_KG = 20;

/**
 * Which haptic one step from `fromKg` to `toKg` plays. Reaching last time's
 * weight confirms. On a barbell, a step that adds or removes a pair of 20 kg
 * plates clicks. Everything else ticks.
 */
export function stepHaptic(
  fromKg: number,
  toKg: number,
  opts: { barbell: boolean; lastTimeKg: number | null },
): "tick" | "click" | "confirm" {
  if (
    opts.lastTimeKg !== null &&
    kgToGrams(toKg) === kgToGrams(opts.lastTimeKg)
  )
    return "confirm";
  const pairs = (kg: number) => Math.floor(platesPerSideKg(kg) / PLATE_KG);
  if (opts.barbell && pairs(fromKg) !== pairs(toKg)) return "click";
  return "tick";
}
