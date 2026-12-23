// Which muscles light up on a figure, one number from 0 to 1 for each in MUSCLES order.
import { MUSCLES } from "@lite/core";
import type { Heat } from "./engine";
import { type MoveName, moveOf } from "./moves";

/** Full for the muscles a lift is for, a small dot for the ones that help. */
export function heatForExercise(e: {
  primaryMuscles: readonly string[];
  secondaryMuscles: readonly string[];
}): Heat {
  return MUSCLES.map((m) =>
    e.primaryMuscles.includes(m)
      ? 0.85
      : e.secondaryMuscles.includes(m)
        ? 0.2
        : 0,
  );
}

const BACK = new Set<string>([
  "glutes",
  "hamstrings",
  "lats",
  "lower_back",
  "middle_back",
  "traps",
  "triceps",
  "calves",
]);
const FRONT = new Set<string>([
  "abdominals",
  "biceps",
  "chest",
  "quadriceps",
  "adductors",
]);

/** Which side of the body shows this heat best. */
export function bestSide(heat: Heat): "front" | "back" {
  let score = 0;
  heat.forEach((warmth, i) => {
    const m = MUSCLES[i];
    if (!m) return;
    // The muscles worked most decide, not a crowd of ones that helped.
    const h = warmth ** 3;
    if (BACK.has(m)) score += h;
    if (FRONT.has(m)) score -= h;
  });
  return score > 0.05 ? "back" : "front";
}

/** How far to turn someone doing a lift, so the muscles it's for face you. Lying down, there's only one good angle. */
export function yawFor(move: MoveName, heat: Heat): number {
  const { yaw, tall = 2 } = moveOf(move);
  const side = Math.cos(yaw) < 0 ? "back" : "front";
  return tall < 1.3 || side === bestSide(heat) ? yaw : yaw + Math.PI;
}
