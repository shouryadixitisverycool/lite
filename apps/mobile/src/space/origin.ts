import type { ComponentRef, RefObject } from "react";
import type { View } from "react-native";

/** A rect in window coordinates. */
export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

// The rect the next pushed route grows out of. Only good for the push it was
// set for, so a later `router.push` from code doesn't grow from a stale spot.
let next: { rect: Rect; at: number } | null = null;
const FRESH_MS = 700;

export function setOrigin(rect: Rect): void {
  next = { rect, at: Date.now() };
}

export function takeOrigin(): Rect | null {
  const got = next;
  next = null;
  return got && Date.now() - got.at < FRESH_MS ? got.rect : null;
}

/** Measures `ref`, remembers it as the origin, then runs `then` (usually a push). */
export function growFrom(
  ref: RefObject<ComponentRef<typeof View> | null>,
  then: () => void,
): void {
  const node = ref.current;
  if (!node?.measureInWindow) {
    then();
    return;
  }
  let went = false;
  const go = () => {
    if (went) return;
    went = true;
    then();
  };
  node.measureInWindow((x, y, w, h) => {
    if (Number.isFinite(x) && w > 0 && h > 0) setOrigin({ x, y, w, h });
    go();
  });
  // A detached view may never call back. The tap still has to work.
  setTimeout(go, 60);
}
