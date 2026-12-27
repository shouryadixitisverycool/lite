// Reads the clips of talktofit-3d-exercises: how 19 joints move, and where the
// bar is. It takes numbers only, never their meshes. Their files are data from
// someone else, so every length is checked before it is used.
import { readFileSync } from "node:fs";
import type { Vec3 } from "../../src/stage/math.ts";

export const JOINTS = [
  "pelvis",
  "chest",
  "head",
  "thighL",
  "shinL",
  "footL",
  "upperL",
  "fore0L",
  "fore1L",
  "fore2L",
  "gripL",
  "thighR",
  "shinR",
  "footR",
  "upperR",
  "fore0R",
  "fore1R",
  "fore2R",
  "gripR",
] as const;
export type Joint = (typeof JOINTS)[number];

/** Their male body standing: joint middles in metres, from motions/rig.py and motions/body.py. The left side of the body, which is +x. */
const H = 1.82;
const REST = {
  hip: [0.092, 0.955, -0.015],
  knee: [0.126, 0.53, -0.045],
  ankle: [0.145, 0.085, -0.066],
  waist: [0, 1.1, -0.02],
  neck: [0, 1.525, -0.055],
  shoulder: [0.106 * H, 0.782 * H, -0.029 * H],
  elbow: [0.162 * H, 0.641 * H, -0.032 * H],
  wrist: [0.212 * H, 0.52 * H, -0.004 * H],
} satisfies Record<string, Vec3>;

/** One pose, as places and turns in the world. `m` is a row-major 3x4. */
export interface SourcePose {
  turn(joint: Joint): (v: Vec3) => Vec3;
  /** Joint middles of one side: 1 is the left of the body. */
  side(
    s: 1 | -1,
  ): Record<
    "hip" | "knee" | "ankle" | "shoulder" | "elbow" | "wrist" | "grip",
    Vec3
  > & { thumb: Vec3; foot: Vec3 };
  waist: Vec3;
  neck: Vec3;
  bar: Vec3 | null;
}

export interface Clip {
  fps: number;
  /** Where each frame is on the path, 0 to 1. */
  depth: Float32Array;
  timings: Record<string, Float32Array>;
  paths: Record<string, SourcePose[]>;
}

export function readClip(file: string): Clip {
  const raw = readFileSync(file);
  const bytes = new Uint8Array(raw).slice();
  const view = new DataView(bytes.buffer);
  if (new TextDecoder().decode(bytes.subarray(0, 4)) !== "TTF1")
    throw new Error(`${file} is not a clip`);
  const start = view.getUint32(4, true);
  if (start % 16 !== 0 || start > bytes.length)
    throw new Error(`${file} has a bad header`);
  const header = JSON.parse(new TextDecoder().decode(bytes.subarray(8, start)));
  const floats = (name: string): Float32Array => {
    const [offset, size] = header.layout[name] as [number, number];
    const end = start + offset + size;
    if (offset < 0 || size % 4 !== 0 || end > bytes.length)
      throw new Error(`${file} has a bad ${name}`);
    const out = new Float32Array(bytes.buffer.slice(start + offset, end));
    if (!out.every(Number.isFinite)) throw new Error(`${name} isn't numbers`);
    return out;
  };
  const paths: Record<string, SourcePose[]> = {};
  for (const [form, name] of Object.entries(
    header.paths as Record<string, string>,
  )) {
    const poses = floats(name);
    const each = JOINTS.length * 12;
    const bars = header.layout[`${name}Bar`] ? floats(`${name}Bar`) : null;
    paths[form] = Array.from({ length: poses.length / each }, (_, i) =>
      sourcePose(
        poses.subarray(i * each, (i + 1) * each),
        bars && ([...bars.subarray(i * 3, i * 3 + 3)] as Vec3),
      ),
    );
  }
  const timings: Record<string, Float32Array> = {};
  for (const [form, name] of Object.entries(
    (header.timings ?? {}) as Record<string, string>,
  ))
    timings[form] = floats(name);
  return { fps: header.fps, depth: floats("depth"), timings, paths };
}

function sourcePose(m: Float32Array, bar: Vec3 | null): SourcePose {
  const row = (j: Joint) => JOINTS.indexOf(j) * 12;
  const turn = (j: Joint) => {
    const o = row(j);
    const at = (n: number) => m[o + n] as number;
    return (v: Vec3): Vec3 => [
      at(0) * v[0] + at(1) * v[1] + at(2) * v[2],
      at(4) * v[0] + at(5) * v[1] + at(6) * v[2],
      at(8) * v[0] + at(9) * v[1] + at(10) * v[2],
    ];
  };
  const place = (j: Joint, v: Vec3): Vec3 => {
    const o = row(j);
    const t = turn(j)(v);
    return [0, 1, 2].map(
      (k) => (t[k] as number) + (m[o + 3 + k * 4] as number),
    ) as Vec3;
  };
  return {
    turn,
    waist: place("chest", REST.waist),
    neck: place("head", REST.neck),
    bar,
    side(s) {
      // Their L is -x, the right hand of the body.
      const k = s === 1 ? "R" : "L";
      const rest = (v: Vec3): Vec3 => [s * v[0], v[1], v[2]];
      return {
        hip: place("pelvis", rest(REST.hip)),
        knee: place(`thigh${k}`, rest(REST.knee)),
        ankle: place(`shin${k}`, rest(REST.ankle)),
        shoulder: place(`upper${k}`, rest(REST.shoulder)),
        elbow: place(`upper${k}`, rest(REST.elbow)),
        wrist: place(`fore0${k}`, rest(REST.wrist)),
        grip: place(`grip${k}`, [0, 0, 0]),
        // A grip's own axes are across the palm, along the fingers, and out of it.
        thumb: turn(`grip${k}`)([1, 0, 0]),
        foot: turn(`foot${k}`)([0, 0, 1]),
      };
    },
  };
}
