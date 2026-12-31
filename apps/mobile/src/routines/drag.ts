// Pure rules for scrolling a list while you drag something to its edge. Free of
// React Native so vitest runs them in Node.

/** How close to an edge the finger must be before the list scrolls, in points. */
export const EDGE = 88;
/** Points per second with the finger at the edge or past it. */
export const MAX_SCROLL_SPEED = 900;

/**
 * How fast the list scrolls with the finger at `fingerY`, in points per
 * second. Negative is up. It speeds up towards the edge.
 */
export function edgeScrollSpeed(
  fingerY: number,
  viewportHeight: number,
): number {
  // A short list, like in split screen, keeps a middle where nothing scrolls.
  const edge = Math.min(EDGE, viewportHeight / 4);
  if (edge <= 0) return 0;
  const up = Math.min(1, (edge - fingerY) / edge);
  if (up > 0) return -MAX_SCROLL_SPEED * up * up;
  const down = Math.min(1, (fingerY - (viewportHeight - edge)) / edge);
  if (down > 0) return MAX_SCROLL_SPEED * down * down;
  return 0;
}

/** Keeps a scroll offset between the top and the end of the content. */
export function clampScroll(
  y: number,
  contentHeight: number,
  viewportHeight: number,
): number {
  return Math.max(0, Math.min(y, contentHeight - viewportHeight));
}
