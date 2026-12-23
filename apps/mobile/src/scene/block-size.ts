// The one shape in the app: a set is a block, its height the weight and its
// width the reps, so its area is the volume. Pure, for vitest.

/** Reps that fill the width. Past this a block stops growing sideways. */
export const FULL_REPS = 20;

/** The heaviest thing on this screen, with headroom, so the tallest block clears the top. */
export function ceilingFor(...grams: (number | null | undefined)[]): number {
  return Math.max(20_000, ...grams.map((g) => g ?? 0)) * 1.18;
}

export function blockWidth(reps: number, min: number, max: number): number {
  "worklet";
  const t = Math.min(1, Math.max(0, reps) / FULL_REPS);
  return min + (max - min) * t;
}

export function blockHeight(
  grams: number,
  ceiling: number,
  min: number,
  max: number,
): number {
  "worklet";
  const t = Math.min(1, Math.max(0, grams) / Math.max(1, ceiling));
  return min + (max - min) * t;
}

/** Largest type size that fits `text` in `width`, for condensed heavy digits. */
export function fitType(text: string, width: number, max: number): number {
  let units = 0;
  // Tabular digits: a 1 is as wide as an 8.
  for (const ch of text) units += ch === "." ? 0.27 : 0.52;
  return Math.max(18, Math.min(max, width / Math.max(0.4, units)));
}

/** Pixels of drag for one step. A slow finger gets one step at a time, a fast one covers ground. */
export const WEIGHT_PX = 22;
export const REPS_PX = 26;

/** Push the log key this far, or let go this fast, and the set is thrown. */
export const THROW = { distance: 70, speed: 650 };

/** Pull the key of a logged set down this far and it comes back. */
export const UNDO_PX = 56;

/** A second press on the log key this soon after the first is the same press. */
export const DOUBLE_TAP_MS = 350;

/**
 * Whether letting go of the log key throws the set. The throw starts on the
 * key and never on the block, where the same movement means a heavier weight.
 */
export function isThrow(e: {
  translationY: number;
  velocityY: number;
}): boolean {
  "worklet";
  return (
    e.translationY < -THROW.distance ||
    (e.translationY < -14 && e.velocityY < -THROW.speed)
  );
}
