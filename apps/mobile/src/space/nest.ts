import type { SharedValue } from "react-native-reanimated";
import { useAnimatedStyle } from "react-native-reanimated";
import type { Rect } from "./origin";
import { useStill } from "./reduce-motion";

/** The same thing seen at two zooms: its rect in the closer layer, and in the farther one. */
export interface Joint {
  near: Rect;
  far: Rect;
}

const clamp01 = (v: number) => {
  "worklet";
  return Math.min(1, Math.max(0, v));
};
const smooth = (v: number, a: number, b: number) => {
  "worklet";
  const t = clamp01((v - a) / (b - a));
  return t * t * (3 - 2 * t);
};

/**
 * Transform for layer `index` of a stack of zoom levels. Between two levels
 * both layers draw the shared thing in the same place at the same size, so
 * the zoom reads as one camera moving, whatever the finger does to it.
 */
export function useNest(
  level: SharedValue<number>,
  index: number,
  width: number,
  height: number,
  /** The joint to the next layer out, and to the next layer in. */
  out: SharedValue<Joint> | null,
  inner: SharedValue<Joint> | null,
) {
  const still = useStill();
  return useAnimatedStyle(() => {
    const L = level.value;
    // The outermost layer has nothing past it to hand over to.
    const away = out === null ? 0 : clamp01(L - index);
    const into = clamp01(L - (index - 1));
    const opacity = (1 - smooth(away, 0.4, 0.92)) * smooth(into, 0.08, 0.6);
    const hidden = away >= 1 || (inner !== null && L <= index - 1);
    const show = {
      opacity,
      display: hidden ? ("none" as const) : ("flex" as const),
    };
    if (still) return { ...show, transform: [] };
    const join = away > 0 ? out : into < 1 ? inner : null;
    if (!join) return { ...show, transform: [] };
    const { near, far } = join.value;
    const p = away > 0 ? away : into;
    const end = Math.max(0.02, far.w / Math.max(1, near.w));
    const s = end ** p;
    const q = Math.abs(1 - end) < 0.02 ? p : (1 - s) / (1 - end);
    const nx = near.x + near.w / 2;
    const ny = near.y + near.h / 2;
    const fx = far.x + far.w / 2;
    const fy = far.y + far.h / 2;
    const cx = nx + (fx - nx) * q;
    const cy = ny + (fy - ny) * q;
    // The near layer shrinks from 1, the far one arrives at 1.
    const scale = away > 0 ? s : s / end;
    const ax = away > 0 ? nx : fx;
    const ay = away > 0 ? ny : fy;
    return {
      ...show,
      transform: [
        { translateX: cx - width / 2 - scale * (ax - width / 2) },
        { translateY: cy - height / 2 - scale * (ay - height / 2) },
        { scale },
      ],
    };
  });
}
