// The little 3D maths the stage needs. Matrices are 4x4, column-major, like GL.

export type Vec3 = [number, number, number];
export type Mat4 = Float32Array;

export const v3 = {
  add: (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]],
  sub: (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]],
  scale: (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s],
  dot: (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
  cross: (a: Vec3, b: Vec3): Vec3 => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ],
  len: (a: Vec3) => Math.hypot(a[0], a[1], a[2]),
  norm: (a: Vec3): Vec3 => {
    const l = Math.hypot(a[0], a[1], a[2]) || 1;
    return [a[0] / l, a[1] / l, a[2] / l];
  },
};

export function identity(): Mat4 {
  const m = new Float32Array(16);
  m[0] = m[5] = m[10] = m[15] = 1;
  return m;
}

/** out = a * b. `out` may be neither input. */
export function multiply(out: Mat4, a: Mat4, b: Mat4): Mat4 {
  for (let c = 0; c < 4; c++) {
    const b0 = b[c * 4] as number;
    const b1 = b[c * 4 + 1] as number;
    const b2 = b[c * 4 + 2] as number;
    const b3 = b[c * 4 + 3] as number;
    for (let r = 0; r < 4; r++)
      out[c * 4 + r] =
        (a[r] as number) * b0 +
        (a[r + 4] as number) * b1 +
        (a[r + 8] as number) * b2 +
        (a[r + 12] as number) * b3;
  }
  return out;
}

/** A rigid transform from three axes and an origin. */
export function basis(x: Vec3, y: Vec3, z: Vec3, o: Vec3): Mat4 {
  return new Float32Array([
    x[0],
    x[1],
    x[2],
    0,
    y[0],
    y[1],
    y[2],
    0,
    z[0],
    z[1],
    z[2],
    0,
    o[0],
    o[1],
    o[2],
    1,
  ]);
}

/** Yaw, then pitch, then roll, at `o`. Positive pitch leans +Y toward +Z. */
export function euler(o: Vec3, pitch: number, yaw: number, roll: number): Mat4 {
  const cx = Math.cos(pitch);
  const sx = Math.sin(pitch);
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const cz = Math.cos(roll);
  const sz = Math.sin(roll);
  // Ry * Rx * Rz
  return basis(
    [cy * cz + sy * sx * sz, cx * sz, -sy * cz + cy * sx * sz],
    [-cy * sz + sy * sx * cz, cx * cz, sy * sz + cy * sx * cz],
    [sy * cx, -sx, cy * cx],
    o,
  );
}

export function transform(m: Mat4, p: Vec3): Vec3 {
  return [
    (m[0] as number) * p[0] +
      (m[4] as number) * p[1] +
      (m[8] as number) * p[2] +
      (m[12] as number),
    (m[1] as number) * p[0] +
      (m[5] as number) * p[1] +
      (m[9] as number) * p[2] +
      (m[13] as number),
    (m[2] as number) * p[0] +
      (m[6] as number) * p[1] +
      (m[10] as number) * p[2] +
      (m[14] as number),
  ];
}

export function rotate(m: Mat4, p: Vec3): Vec3 {
  return [
    (m[0] as number) * p[0] + (m[4] as number) * p[1] + (m[8] as number) * p[2],
    (m[1] as number) * p[0] + (m[5] as number) * p[1] + (m[9] as number) * p[2],
    (m[2] as number) * p[0] +
      (m[6] as number) * p[1] +
      (m[10] as number) * p[2],
  ];
}

/** Clip-space x, y in -1..1 and the view depth w. */
export function projectPoint(vp: Mat4, p: Vec3): [number, number, number] {
  const x =
    (vp[0] as number) * p[0] +
    (vp[4] as number) * p[1] +
    (vp[8] as number) * p[2] +
    (vp[12] as number);
  const y =
    (vp[1] as number) * p[0] +
    (vp[5] as number) * p[1] +
    (vp[9] as number) * p[2] +
    (vp[13] as number);
  const w =
    (vp[3] as number) * p[0] +
    (vp[7] as number) * p[1] +
    (vp[11] as number) * p[2] +
    (vp[15] as number);
  return [x / w, y / w, w];
}

export type Rgb = Vec3;

export function hex(color: string): Rgb {
  const n = Number.parseInt(color.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

export function toHex(c: Rgb): string {
  const b = (v: number) =>
    Math.round(Math.max(0, Math.min(1, v)) * 255)
      .toString(16)
      .padStart(2, "0");
  return `#${b(c[0])}${b(c[1])}${b(c[2])}`;
}

export function mix(a: string, b: string, t: number): string {
  const x = hex(a);
  const y = hex(b);
  return toHex([
    x[0] + (y[0] - x[0]) * t,
    x[1] + (y[1] - x[1]) * t,
    x[2] + (y[2] - x[2]) * t,
  ]);
}

export const clamp = (v: number, a: number, b: number) =>
  Math.max(a, Math.min(b, v));
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
export const smooth = (t: number) => {
  const x = clamp(t, 0, 1);
  return x * x * (3 - 2 * x);
};
