// Just enough matrix math for the stage. Column-major, like GL. Free of React Native so vitest runs it in Node.

export type V3 = readonly [number, number, number];
export type M4 = Float32Array;

const at = (m: ArrayLike<number>, i: number) => m[i] as number;

export function multiply(a: M4, b: M4): M4 {
  const out = new Float32Array(16);
  for (let c = 0; c < 4; c++)
    for (let r = 0; r < 4; r++) {
      let sum = 0;
      for (let k = 0; k < 4; k++) sum += at(a, k * 4 + r) * at(b, c * 4 + k);
      out[c * 4 + r] = sum;
    }
  return out;
}

/** Translate, then rotate X, Y, Z (applied Z first), then scale. */
export function compose(pos: V3, rot: V3, scale: number): M4 {
  const [cx, cy, cz] = [Math.cos(rot[0]), Math.cos(rot[1]), Math.cos(rot[2])];
  const [sx, sy, sz] = [Math.sin(rot[0]), Math.sin(rot[1]), Math.sin(rot[2])];
  const s = scale;
  // R = Rx * Ry * Rz
  return new Float32Array([
    cy * cz * s,
    (cx * sz + sx * sy * cz) * s,
    (sx * sz - cx * sy * cz) * s,
    0,
    -cy * sz * s,
    (cx * cz - sx * sy * sz) * s,
    (sx * cz + cx * sy * sz) * s,
    0,
    sy * s,
    -sx * cy * s,
    cx * cy * s,
    0,
    pos[0],
    pos[1],
    pos[2],
    1,
  ]);
}

/** Turns a model around its own X axis before anything else: a bar rolling in its hooks. */
export function rollX(m: M4, a: number): M4 {
  const c = Math.cos(a);
  const s = Math.sin(a);
  const out = new Float32Array(m);
  for (let r = 0; r < 3; r++) {
    const y = at(m, 4 + r);
    const z = at(m, 8 + r);
    out[4 + r] = y * c + z * s;
    out[8 + r] = z * c - y * s;
  }
  return out;
}

/** Which way a model's X axis points once turned by `rot`. Plates sit along it. */
export function axisOf(rot: V3): V3 {
  const m = compose([0, 0, 0], rot, 1);
  return [at(m, 0), at(m, 1), at(m, 2)];
}

export function transformPoint(m: M4, p: V3): V3 {
  const f = (r: number) =>
    at(m, r) * p[0] + at(m, 4 + r) * p[1] + at(m, 8 + r) * p[2] + at(m, 12 + r);
  return [f(0), f(1), f(2)];
}

/**
 * A camera that looks straight at the screen: at z = 0 one world unit is one
 * layout pixel, x right, y down from the top left. So a node placed at a
 * button's coordinates sits exactly behind that button.
 */
export function screenProjection(
  width: number,
  height: number,
  distance: number,
): M4 {
  const near = distance * 0.1;
  const far = distance * 4;
  const nf = 1 / (near - far);
  // Perspective, with the eye at (width/2, height/2, distance) and y flipped.
  const px = (2 * distance) / width;
  const py = (2 * distance) / height;
  const zz = (far + near) * nf;
  const zw = 2 * far * near * nf;
  const view = new Float32Array([
    1,
    0,
    0,
    0,
    0,
    -1,
    0,
    0,
    0,
    0,
    1,
    0,
    -width / 2,
    height / 2,
    -distance,
    1,
  ]);
  const proj = new Float32Array([
    px,
    0,
    0,
    0,
    0,
    py,
    0,
    0,
    0,
    0,
    zz,
    -1,
    0,
    0,
    zw,
    0,
  ]);
  return multiply(proj, view);
}

/** Where a world point lands on screen, in layout pixels. */
export function toScreen(p: V3, w: number, h: number, distance: number) {
  const k = distance / (distance - p[2]);
  return { x: w / 2 + (p[0] - w / 2) * k, y: h / 2 + (p[1] - h / 2) * k };
}

export interface Spring {
  x: number;
  v: number;
  to: number;
}

/** One damped step. Semi-implicit Euler, stable for the stiffnesses the stage uses at 1/120 s. */
export function stepSpring(
  s: Spring,
  stiffness: number,
  damping: number,
  dt: number,
): void {
  s.v += (stiffness * (s.to - s.x) - damping * s.v) * dt;
  s.x += s.v * dt;
}
