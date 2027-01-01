import { type RefObject, useMemo, useRef } from "react";
import {
  PanResponder,
  type PanResponderGestureState,
  useWindowDimensions,
} from "react-native";

export interface PanMove {
  dx: number;
  dy: number;
  /** Where the finger is, inside the box. */
  x: number;
  y: number;
  /** Pixels per millisecond. */
  vx: number;
  vy: number;
  x0: number;
  y0: number;
  /** How far sideways the finger had gone before this counted as a drag. `dx` starts at 0 after it. */
  lead: number;
}

// Android's back gesture starts at the side edges. A sideways drag that begins there is the system's.
const EDGE = 24;
const SLOP = 7;

/**
 * One-finger drags in plain React Native. `axis` limits which way a drag must
 * start, so a sideways drag inside a scrolling list doesn't fight the scroll.
 */
export function usePan(options: {
  /** Where the box's corner is in the window. */
  origin: RefObject<{ x: number; y: number }>;
  axis: "x" | "y" | "any";
  /** Where it started and how far it's gone. Return false to leave it to whatever is underneath. */
  claim?: (x: number, y: number, dx: number, dy: number) => boolean;
  onStart?: (m: PanMove) => void;
  onMove?: (m: PanMove) => void;
  onEnd?: (m: PanMove, cancelled: boolean) => void;
  /** Take taps too. Without it, taps go to the children. */
  onTap?: (x: number, y: number) => void;
}) {
  const latest = useRef(options);
  latest.current = options;
  const { width } = useWindowDimensions();
  const w = useRef(width);
  w.current = width;
  return useMemo(() => {
    let started = false;
    /** Took the touch on the way down (for taps), so it isn't a drag yet. */
    let pressed = false;
    let lead = 0;
    const byEdge = (x: number) => x < EDGE || x > w.current - EDGE;
    const wants = (dx: number, dy: number, x0: number) => {
      const { axis } = latest.current;
      const ax = Math.abs(dx);
      const ay = Math.abs(dy);
      if (Math.max(ax, ay) < SLOP) return false;
      if (ax > ay && byEdge(x0)) return false;
      if (axis === "x") return ax > ay * 1.3;
      if (axis === "y") return ay > ax * 1.3;
      return true;
    };
    const inBox = (x: number, y: number) => {
      const o = latest.current.origin.current;
      return { x: x - o.x, y: y - o.y };
    };
    const claims = (px: number, py: number, dx = 0, dy = 0) => {
      const { x, y } = inBox(px, py);
      return latest.current.claim?.(x, y, dx, dy) !== false;
    };
    /** The same drag with every position measured from the box's corner. */
    const local = (g: PanResponderGestureState, x: number, y: number) => {
      const from = inBox(g.x0, g.y0);
      return { ...g, ...inBox(x, y), x0: from.x, y0: from.y, lead };
    };
    return PanResponder.create({
      onStartShouldSetPanResponder: (e) => {
        lead = 0;
        // The testing library asks without an event, to see if taps work here.
        pressed =
          latest.current.onTap !== undefined &&
          (!e || claims(e.nativeEvent.pageX, e.nativeEvent.pageY));
        return pressed;
      },
      onMoveShouldSetPanResponder: (_e, g) => {
        lead = g.dx;
        // `x0` isn't set yet, and one move can go a long way from where the finger came down.
        const x = g.moveX - g.dx;
        const y = g.moveY - g.dy;
        // From the edge it counts once the finger is clear of it, if the system hasn't taken it.
        return (
          wants(g.dx, g.dy, byEdge(x) ? g.moveX : x) && claims(x, y, g.dx, g.dy)
        );
      },
      onPanResponderGrant: (_e, g) => {
        // Granted mid-drag, it's already past the slop.
        started = !pressed;
        if (started) latest.current.onStart?.(local(g, g.x0, g.y0));
      },
      onPanResponderMove: (_e, g) => {
        const m = local(g, g.moveX, g.moveY);
        if (!started) {
          if (!wants(g.dx, g.dy, g.x0)) return;
          started = true;
          latest.current.onStart?.(m);
        }
        latest.current.onMove?.(m);
      },
      onPanResponderRelease: (_e, g) => {
        if (started) latest.current.onEnd?.(local(g, g.moveX, g.moveY), false);
        else if (Math.max(Math.abs(g.dx), Math.abs(g.dy)) < SLOP * 1.5) {
          const at = inBox(g.x0, g.y0);
          latest.current.onTap?.(at.x, at.y);
        }
        started = false;
        pressed = false;
      },
      onPanResponderTerminate: (_e, g) => {
        if (started) latest.current.onEnd?.(local(g, g.moveX, g.moveY), true);
        started = false;
        pressed = false;
      },
      // Until it's a drag, a control gives way to one behind it that wants this
      // direction. Anything that only drags vertically keeps the touch.
      onPanResponderTerminationRequest: () =>
        !started && latest.current.axis !== "y",
    }).panHandlers;
  }, []);
}
