// What the equipment stands on when a finger turns it. The scene places
// everything for the angle it starts at, and this turns all of it together and
// keeps it inside its frame. Free of React Native, so vitest runs it in Node.
import { compose, type M4, multiply, toScreen, type V3 } from "./math";

export interface Turntable {
  /** What it's about, like the exercise. Another one starts at its own angle. */
  subject: string;
  /** It turns around this, in layout pixels. */
  pivot: V3;
  /** The outside of it from the pivot, at the angle it starts at. */
  points: readonly V3[];
  /** What it has to stay inside once turned, in layout pixels. */
  frame: { left: number; top: number; right: number; bottom: number };
  box: { width: number; height: number };
}

/** The equipment's places at the start, and where they are on a turned stage. */
export interface View {
  matrix: M4;
  scale: number;
  turned(p: V3): V3;
  unturned(p: V3): V3;
}

/** How a turn puts the pivot somewhere else and makes things smaller, to keep them in the frame. */
export interface Fit {
  scale: number;
  x: number;
  y: number;
}
export const FITS: Fit = { scale: 1, x: 0, y: 0 };

export const plain: View = {
  matrix: compose([0, 0, 0], [0, 0, 0], 1),
  scale: 1,
  turned: (p) => p,
  unturned: (p) => p,
};

/** Y points down here, so looking from above turns the other way than in the figures' space. */
const turning = (yaw: number, tilt: number) =>
  multiply(
    compose([0, 0, 0], [-tilt, 0, 0], 1),
    compose([0, 0, 0], [0, yaw, 0], 1),
  );

const spun = (m: M4, p: V3): V3 =>
  [0, 1, 2].map(
    (i) =>
      (m[i] as number) * p[0] +
      (m[4 + i] as number) * p[1] +
      (m[8 + i] as number) * p[2],
  ) as unknown as V3;

/** The edges of some points on the screen. */
function edges(t: Turntable, points: readonly V3[], fit: Fit, eye: number) {
  let [left, right, top, bottom] = [1e9, -1e9, 1e9, -1e9];
  for (const p of points) {
    const at = toScreen(
      [
        t.pivot[0] + fit.x + p[0] * fit.scale,
        t.pivot[1] + fit.y + p[1] * fit.scale,
        t.pivot[2] + p[2] * fit.scale,
      ],
      t.box.width,
      t.box.height,
      eye,
    );
    left = Math.min(left, at.x);
    right = Math.max(right, at.x);
    top = Math.min(top, at.y);
    bottom = Math.max(bottom, at.y);
  }
  return { left, right, top, bottom };
}

/** This far from the start, in radians, the frame is all that counts. */
const LEFT_START = 0.35;

/** What keeps it in its frame at an angle. At the start nothing changes, even where that reaches past the frame. */
export function fitTurn(
  t: Turntable,
  yaw: number,
  tilt: number,
  eye: number,
): Fit {
  if ((yaw === 0 && tilt === 0) || t.points.length === 0) return FITS;
  const start = edges(t, t.points, FITS, eye);
  const u = Math.min(1, Math.hypot(yaw, tilt) / LEFT_START);
  const at = u * u * (3 - 2 * u);
  const mix = (a: number, b: number) => a + (b - a) * at;
  const f = t.frame;
  const left = mix(Math.min(f.left, start.left), f.left);
  const right = mix(Math.max(f.right, start.right), f.right);
  const top = mix(Math.min(f.top, start.top), f.top);
  const bottom = mix(Math.max(f.bottom, start.bottom), f.bottom);
  const m = turning(yaw, tilt);
  const points = t.points.map((p) => spun(m, p));
  const fit = { ...FITS };
  // Smaller also means less perspective, so this closes in on the answer.
  for (let i = 0; i < 4; i++) {
    const e = edges(t, points, fit, eye);
    fit.scale *= Math.min(
      1,
      (right - left) / (e.right - e.left),
      (bottom - top) / (e.bottom - e.top),
    );
    const now = edges(t, points, fit, eye);
    fit.x += Math.max(0, left - now.left) - Math.max(0, now.right - right);
    fit.y += Math.max(0, top - now.top) - Math.max(0, now.bottom - bottom);
  }
  return fit;
}

export function viewOf(pivot: V3, yaw: number, tilt: number, fit: Fit): View {
  const m = turning(yaw, tilt);
  const { scale } = fit;
  const to: V3 = [pivot[0] + fit.x, pivot[1] + fit.y, pivot[2]];
  const turned = (p: V3): V3 => {
    const q = spun(m, [p[0] - pivot[0], p[1] - pivot[1], p[2] - pivot[2]]);
    return [to[0] + q[0] * scale, to[1] + q[1] * scale, to[2] + q[2] * scale];
  };
  const matrix = m.map((v) => v * scale);
  const o = turned([0, 0, 0]);
  matrix.set([...o, 1], 12);
  return {
    matrix,
    scale,
    turned,
    unturned: (p) => {
      const q = [p[0] - to[0], p[1] - to[1], p[2] - to[2]] as const;
      const back = (c: number) =>
        ((m[c] as number) * q[0] +
          (m[c + 1] as number) * q[1] +
          (m[c + 2] as number) * q[2]) /
        scale;
      return [back(0) + pivot[0], back(4) + pivot[1], back(8) + pivot[2]];
    },
  };
}

/** The angles `compose` would need for this turn, as near as they come to `like`. */
export function anglesOf(m: M4, like: V3): V3 {
  const size = Math.hypot(m[0] as number, m[1] as number, m[2] as number);
  const e = (i: number) => (m[i] as number) / size;
  const y = Math.asin(Math.max(-1, Math.min(1, e(8))));
  const x = Math.atan2(-e(9), e(10));
  const z = Math.atan2(-e(4), e(0));
  const near = (v: number, to: number) =>
    v - Math.round((v - to) / (2 * Math.PI)) * 2 * Math.PI;
  const both = [
    [x, y, z],
    [x + Math.PI, Math.PI - y, z + Math.PI],
  ].map((r) => r.map((v, i) => near(v, like[i] as number)) as unknown as V3);
  const off = (r: V3) =>
    r.reduce((a, v, i) => a + (v - (like[i] as number)) ** 2, 0);
  const [a, b] = both as [V3, V3];
  return off(a) <= off(b) ? a : b;
}
