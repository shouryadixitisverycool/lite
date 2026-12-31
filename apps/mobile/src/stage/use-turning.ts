// A finger, or a screen reader, on something in 3D that turns.
import { useRef, useSyncExternalStore } from "react";
import type { AccessibilityActionEvent } from "react-native";
import type { PanMove } from "@/iron/use-pan";
import type { Hold } from "./turn";

/** Radians a point of drag turns it. About 250 points is half a turn. */
const TURN = 0.0125;
/** Up and down has less far to go. */
const TILT = 0.009;
/** A finger that rested this long before it let go wasn't a flick. */
export const RESTED_MS = 80;
/** Two taps this close together are one double tap. */
const DOUBLE_MS = 300;
const DOUBLE_PX = 40;
/** What a screen reader turns it by. */
const EIGHTH = Math.PI / 4;
const THIRD = 0.45;

/** The drag itself, for a control that has other drags too. */
export function useTurnDrag(hold: Hold) {
  const latest = useRef(hold);
  latest.current = hold;
  const last = useRef({ dx: 0, dy: 0, ms: 0 });
  return useRef({
    onStart: ({ dx, dy }: PanMove) => {
      latest.current.stop();
      last.current = { dx, dy, ms: Date.now() };
    },
    onMove: ({ dx, dy }: PanMove) => {
      const l = last.current;
      latest.current.by((dx - l.dx) * TURN, (dy - l.dy) * TILT);
      last.current = { dx, dy, ms: Date.now() };
    },
    onEnd: ({ vx, vy }: PanMove, cancelled: boolean) => {
      if (cancelled || Date.now() - last.current.ms > RESTED_MS) return;
      latest.current.let(vx * 1000 * TURN, vy * 1000 * TILT);
    },
  }).current;
}

/** Calls `then` on the second of two taps in one place, and says whether it was. */
export function useDoubleTap(then: () => void) {
  const last = useRef({ x: 0, y: 0, ms: 0 });
  return (x: number, y: number) => {
    const l = last.current;
    const now = Date.now();
    const twice =
      now - l.ms < DOUBLE_MS && Math.hypot(x - l.x, y - l.y) < DOUBLE_PX;
    last.current = { x, y, ms: twice ? 0 : now };
    if (twice) then();
    return twice;
  };
}

const ACTIONS = [
  { name: "turnRight", label: "Turn right" },
  { name: "turnLeft", label: "Turn left" },
  { name: "above", label: "Look from higher" },
  { name: "below", label: "Look from lower" },
  { name: "start", label: "Back to the start angle" },
];

/** What only goes round has no use for these. */
const ROUND = ACTIONS.filter((a) => a.name !== "above" && a.name !== "below");

/** The same turns without a finger. `seen` always says what's in view, also after a drag or another exercise. */
export function useTurnActions(hold: Hold, tilts = true) {
  return {
    actions: tilts ? ACTIONS : ROUND,
    seen: useSyncExternalStore(hold.watch, hold.seen),
    /** False when the action isn't about turning. */
    act: (e: AccessibilityActionEvent): boolean => {
      const { actionName } = e.nativeEvent;
      if (actionName === "turnRight") hold.by(EIGHTH, 0);
      else if (actionName === "turnLeft") hold.by(-EIGHTH, 0);
      else if (actionName === "above") hold.by(0, THIRD);
      else if (actionName === "below") hold.by(0, -THIRD);
      else if (actionName === "start") hold.home();
      else return false;
      return true;
    },
  };
}
