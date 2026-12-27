// From one of their clips to the numbers of a motion, before any fitting.
import { type Vec3, v3 } from "../../src/stage/math";
import {
  ONE_SIDED,
  sampleTrack,
  type Track,
  TWO_SIDED,
} from "../../src/stage/motion/format";
import type { Clip, SourcePose } from "./clip";

/** Pitch, yaw and roll of a turn, the way `euler` in math.ts makes one. */
function angles(turn: (v: Vec3) => Vec3): Vec3 {
  const x = turn([1, 0, 0]);
  const y = turn([0, 1, 0]);
  const z = turn([0, 0, 1]);
  // Lying down, pitch goes past a right angle, where yaw and roll could flip.
  // Nobody in these exercises faces backwards, so pitch keeps the whole turn.
  if (Math.abs(x[0]) > 0.7) {
    const pitch = Math.atan2(y[2], y[1]);
    return [
      pitch,
      Math.asin(-Math.max(-1, Math.min(1, x[2]))) * Math.cos(pitch),
      Math.asin(Math.max(-1, Math.min(1, x[1]))) * Math.cos(pitch),
    ];
  }
  return [
    Math.asin(-Math.max(-1, Math.min(1, z[1]))),
    Math.atan2(z[0], z[2]),
    Math.atan2(x[1], y[1]),
  ];
}
const near = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

/** One pose as the numbers of format.ts, on both sides. */
function row(p: SourcePose, ankleZ: number): number[] {
  const [hips, chest, head] = (["pelvis", "chest", "head"] as const).map((j) =>
    angles(p.turn(j)),
  ) as [Vec3, Vec3, Vec3];
  const d = (a: Vec3, b: Vec3) => a.map((v, i) => near(v - (b[i] as number)));
  const bend = d(chest, hips);
  const nod = d(head, chest);
  const out = [...hips, ...bend, nod[0] as number, nod[1] as number];
  for (const s of [1, -1] as const) {
    const j = p.side(s);
    const way = (a: Vec3, b: Vec3) => v3.norm(v3.sub(b, a));
    out.push(
      ...way(j.hip, j.knee),
      ...way(j.knee, j.ankle),
      ...j.foot,
      ...way(j.shoulder, j.elbow),
      ...way(j.elbow, j.wrist),
      // Their first axis runs along a held bar toward -x on both sides.
      ...v3.scale(j.thumb, -s),
      ...p.turn(s === 1 ? "gripR" : "gripL")([0, 1, 0]),
      j.ankle[0],
      0,
      j.ankle[2] + ankleZ,
    );
  }
  return out;
}

/** Every step of a form, evenly in time. The last pose is the first one again. */
export function rowsOf(
  clip: Clip,
  form: string,
  ankleZ: number,
  /** Both sides do the same, though their solver left them a little apart. */
  mirror = false,
): Float32Array[] {
  const path = clip.paths[form];
  if (!path) throw new Error(`There is no ${form}`);
  const depth = clip.timings[form] ?? clip.depth;
  const poses = path.map((p) => row(p, ankleZ));
  const steps = Math.min(250, path.length > 1 ? path.length - 1 : 1);
  const both = Array.from({ length: steps }, (_, i) => {
    const f = (i / steps) * depth.length;
    const a = depth[Math.floor(f)] as number;
    const b = depth[Math.floor(f) + 1] ?? (a > 0.5 ? 1 : 0);
    const at = (a + (b - a) * (f % 1)) * (path.length - 1);
    const lo = poses[Math.min(path.length - 1, Math.floor(at))] as number[];
    const hi = poses[Math.min(path.length - 1, Math.floor(at) + 1)] as number[];
    return Float32Array.from(
      lo,
      (v, c) => v + ((hi[c] as number) - v) * (at % 1),
    );
  });
  return mirror || both.every(symmetric)
    ? both.map((r) => r.slice(0, ONE_SIDED))
    : both;
}

/** Within 2 degrees and 12 mm, one side stands for both. */
function symmetric(r: Float32Array): boolean {
  const v = (i: number) => r[i] as number;
  if ([1, 2, 4, 5, 7].some((i) => Math.abs(v(i)) > 0.02)) return false;
  const n = TWO_SIDED - ONE_SIDED;
  for (let i = 0; i < n; i += 3) {
    const [a, b] = [8 + i, 8 + n + i];
    const far = Math.hypot(
      v(a) + v(b),
      v(a + 1) - v(b + 1),
      v(a + 2) - v(b + 2),
    );
    if (far > (i === n - 3 ? 0.012 : 0.035)) return false;
  }
  return true;
}

/** The fewest moments that keep every step within its tolerance, one for each column. */
export function thin(
  rows: readonly Float32Array[],
  tolerance: readonly number[],
): Track {
  const steps = rows.length;
  const width = (rows[0] as Float32Array).length;
  const out = new Float32Array(width);
  const make = (keys: number[]): Track => ({
    width,
    steps,
    keys: Uint8Array.from(keys),
    values: Float32Array.from(
      keys.flatMap((k) => [...(rows[k] as Float32Array)]),
    ),
  });
  const keys = [0];
  for (;;) {
    const track = make(keys);
    let worst = 1;
    let where = -1;
    for (let i = 0; i < steps; i++) {
      sampleTrack(track, i / steps, out);
      for (let c = 0; c < width; c++) {
        const off =
          Math.abs((out[c] as number) - (rows[i]?.[c] as number)) /
          (tolerance[c] as number);
        if (off > worst && !keys.includes(i)) {
          worst = off;
          where = i;
        }
      }
    }
    if (where < 0) return track;
    keys.push(where);
    keys.sort((a, b) => a - b);
  }
}
/** Two degrees, and 3 mm for where an ankle stands. */
export const MOVE_TOLERANCE = Array.from({ length: TWO_SIDED }, (_, c) =>
  c >= 8 && (c - 8) % 24 >= 21 ? 0.003 : 0.035,
);
export const FIT_TOLERANCE = [0.002, 0.002, 0.002, 0.01, 0.002];
