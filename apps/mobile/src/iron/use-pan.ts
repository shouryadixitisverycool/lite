import { useMemo, useRef } from "react";
import { PanResponder, useWindowDimensions } from "react-native";

export interface PanMove {
  dx: number;
  dy: number;
  /** Where the finger is, in window pixels. */
  x: number;
  y: number;
  /** Pixels per millisecond. */
  vx: number;
  vy: number;
  x0: number;
  y0: number;
}

// Android's back gesture starts at the side edges. A sideways drag that begins there is the system's.
const EDGE = 24;
const SLOP = 7;

/**
 * One-finger drags in plain React Native. `axis` limits which way a drag must
 * start, so a sideways drag inside a scrolling list doesn't fight the scroll.
 */
export function usePan(options: {
  axis: "x" | "y" | "any";
  /** Return false to leave this touch to whatever is underneath. */
  claim?: (x: number, y: number) => boolean;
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
    const wants = (dx: number, dy: number, x0: number) => {
      const { axis } = latest.current;
      const ax = Math.abs(dx);
      const ay = Math.abs(dy);
      if (Math.max(ax, ay) < SLOP) return false;
      if (ax > ay && (x0 < EDGE || x0 > w.current - EDGE)) return false;
      if (axis === "x") return ax > ay * 1.3;
      if (axis === "y") return ay > ax * 1.3;
      return true;
    };
    const claims = (x: number, y: number) =>
      latest.current.claim?.(x, y) !== false;
    return PanResponder.create({
      onStartShouldSetPanResponder: (e) =>
        latest.current.onTap !== undefined &&
        claims(e.nativeEvent.pageX, e.nativeEvent.pageY),
      onMoveShouldSetPanResponder: (_e, g) =>
        wants(g.dx, g.dy, g.x0 || g.moveX) &&
        claims(g.x0 || g.moveX, g.y0 || g.moveY),
      onPanResponderGrant: () => {
        started = false;
      },
      onPanResponderMove: (_e, g) => {
        const m = { ...g, x: g.moveX, y: g.moveY };
        if (!started) {
          if (!wants(g.dx, g.dy, g.x0)) return;
          started = true;
          latest.current.onStart?.(m);
        }
        latest.current.onMove?.(m);
      },
      onPanResponderRelease: (_e, g) => {
        if (started)
          latest.current.onEnd?.({ ...g, x: g.moveX, y: g.moveY }, false);
        else if (Math.max(Math.abs(g.dx), Math.abs(g.dy)) < SLOP * 1.5)
          latest.current.onTap?.(g.x0, g.y0);
        started = false;
      },
      onPanResponderTerminate: (_e, g) => {
        if (started)
          latest.current.onEnd?.({ ...g, x: g.moveX, y: g.moveY }, true);
        started = false;
      },
      // A list may take a touch back until the drag is really ours.
      onPanResponderTerminationRequest: () => !started,
    }).panHandlers;
  }, []);
}
