// Works out one figure's pose from a motion. Joint angles come from the
// motion, bone lengths from the figure. Then whatever touches something is put
// exactly there, and the arms and legs solve themselves to it (solveRig).
import { ANKLE, type Figure, type Pose, pose } from "../body";
import { JOINTS } from "../body/figure-data";
import {
  euler,
  type Mat4,
  multiply,
  rotate,
  transform,
  type Vec3,
  v3,
} from "../math";
import {
  FIT,
  type Form,
  LEFT,
  type Motion,
  ONE_SIDED,
  SIDE,
  sampleTrack,
  TWO_SIDED,
} from "./format";

/** Where `engine.ts` draws the equipment that stands still. */
export const PULLUP_BAR = { y: 2.09, z: 0.03 };
export const BENCH = { top: 0.42, half: 0.15, head: -0.775, foot: 0.375 };
/** Between the shoulder blades, which lies on the bench, and where on the bench that is. */
const BLADES: Vec3 = [0, 1.36, 0];
const BLADES_Z = -0.2;

const MID = JOINTS.male as Record<string, Vec3>;
const J = (name: string) => MID[name] as Vec3;

interface Limbs {
  hip: Vec3;
  shoulder: Vec3;
  thigh: number;
  shin: number;
  upper: number;
  lower: number;
  /** Wrist to the middle of the grip, along the thumb, along the fingers and out of the palm. */
  grip: Vec3;
}

function limbsOf(figure: Figure): Limbs {
  const j = (name: string) => JOINTS[figure][name] as Vec3;
  const long = (a: string, b: string) => v3.len(v3.sub(j(a), j(b)));
  const thumb = v3.norm(v3.sub(j("index"), j("little")));
  const out = v3.sub(j("f1"), j("wrist"));
  const along = v3.sub(out, v3.scale(thumb, v3.dot(out, thumb)));
  // The same grip as `sideRest` in skeleton.ts.
  return {
    hip: j("hip"),
    shoulder: j("shoulder"),
    thigh: long("hip", "knee"),
    shin: long("knee", "ankle"),
    upper: long("shoulder", "elbow"),
    lower: long("elbow", "wrist"),
    grip: [v3.dot(out, thumb), v3.len(along) + 0.004, 0.03],
  };
}
const LIMBS = { male: limbsOf("male"), female: limbsOf("female") };

const at = (c: Float32Array, i: number): Vec3 => [
  c[i] as number,
  c[i + 1] as number,
  c[i + 2] as number,
];
const flip = (v: Vec3): Vec3 => [-v[0], v[1], v[2]];

/** One side of the body, the way a motion stores it. */
function sideOf(c: Float32Array, side: 1 | -1) {
  const mirrored = side === -1 && c.length === ONE_SIDED;
  const from = side === 1 || mirrored ? LEFT : LEFT + SIDE;
  const v = (i: number) => {
    const d = at(c, from + i * 3);
    return mirrored ? flip(d) : d;
  };
  const way = (i: number) => v3.norm(v(i));
  return {
    thigh: way(0),
    shin: way(1),
    foot: way(2),
    upper: way(3),
    fore: way(4),
    thumb: way(5),
    fingers: way(6),
    ankle: v(7),
  };
}

/** Which way a limb bends: from the line between its ends to its middle joint. */
function bendOf(a: Vec3, b: Vec3): Vec3 {
  const line = v3.norm(v3.add(a, b));
  return v3.norm(v3.sub(a, v3.scale(line, v3.dot(a, line))));
}

/** The chest, for hips turned like `p` with their middle at (0, 0, 0). */
function chestOf(p: Pose): Mat4 {
  const half = [p.bend / 2, p.twist / 2, p.lean / 2] as const;
  const next = (m: Mat4, a: string, b: string) =>
    multiply(new Float32Array(16), m, euler(v3.sub(J(b), J(a)), ...half));
  const hips = euler([0, 0, 0], p.pitch, p.yaw, p.roll);
  return next(next(hips, "pelvis", "spine"), "spine", "chest");
}

const moves = {
  [ONE_SIDED]: new Float32Array(ONE_SIDED),
  [TWO_SIDED]: new Float32Array(TWO_SIDED),
} as Record<number, Float32Array>;
const fits = new Float32Array(FIT);

export function poseAt(
  motion: Motion,
  form: Form,
  figure: Figure,
  u: number,
): Pose {
  const c = moves[form.moves.width] as Float32Array;
  sampleTrack(form.moves, u, c);
  sampleTrack(form.fits[figure], u, fits);
  return solvePose(motion, figure, c, fits);
}

/** The same from numbers that are already sampled. The converter fits with this one. */
export function solvePose(
  { stand, hands }: Pick<Motion, "stand" | "hands">,
  figure: Figure,
  c: Float32Array,
  fit: Float32Array,
): Pose {
  const limbs = LIMBS[figure];
  const [fx, fy, fz, extra, back] = fit as unknown as [
    number,
    number,
    number,
    number,
    number,
  ];
  const p = pose({
    pitch: (c[0] as number) + extra,
    yaw: c[1] as number,
    roll: c[2] as number,
    bend: c[3] as number,
    twist: c[4] as number,
    lean: c[5] as number,
    nod: c[6] as number,
    look: c[7] as number,
    curl: 1,
  });
  const sides = { 1: sideOf(c, 1), [-1]: sideOf(c, -1) } as Record<
    1 | -1,
    ReturnType<typeof sideOf>
  >;
  const hips = euler([0, 0, 0], p.pitch, p.yaw, p.roll);
  const chest = chestOf(p);
  const own = (v: Vec3, side: 1 | -1) => (side === 1 ? v : flip(v));
  const hipAt = (side: 1 | -1) =>
    rotate(hips, v3.sub(own(limbs.hip, side), J("pelvis")));
  const legOf = (side: 1 | -1) =>
    v3.add(
      v3.scale(sides[side].thigh, limbs.thigh),
      v3.scale(sides[side].shin, limbs.shin),
    );

  // Where the hips are, for a body that hangs, lies or stands.
  let root: Vec3;
  if (stand === "bar") root = [0, fy, fz];
  else if (stand === "bench") {
    const blades = transform(chest, v3.sub(BLADES, J("chest")));
    root = [0, BENCH.top + back - blades[1], BLADES_Z - blades[2]];
  } else {
    const each = ([1, -1] as const).map((side) =>
      v3.sub(
        v3.sub(
          [sides[side].ankle[0], ANKLE, sides[side].ankle[2]],
          legOf(side),
        ),
        hipAt(side),
      ),
    ) as [Vec3, Vec3];
    root = v3.scale(v3.add(...each), 0.5);
  }
  [p.px, p.py, p.pz] = root;

  for (const side of [1, -1] as const) {
    const s = sides[side];
    const k = side === 1 ? "l" : "r";
    const foot: Vec3 =
      stand === "bar"
        ? v3.add(v3.add(root, hipAt(side)), legOf(side))
        : [s.ankle[0], ANKLE, s.ankle[2]];
    const knee = bendOf(
      v3.scale(s.thigh, limbs.thigh),
      v3.scale(s.shin, limbs.shin),
    );
    [p[`f${k}x`], p[`f${k}y`], p[`f${k}z`]] = foot;
    [p[`k${k}x`], p[`k${k}y`], p[`k${k}z`]] = knee;
    p[`t${k}`] = Math.asin(Math.max(-1, Math.min(1, -s.foot[1])));
    // solveLeg points a foot most of the way to its knee. This one stays where it stands.
    p[`y${k}`] =
      Math.atan2(s.foot[0], s.foot[2]) -
      Math.atan2(knee[0], Math.max(0.2, knee[2])) * 0.8;

    const upper = v3.scale(s.upper, limbs.upper);
    const fore = v3.scale(s.fore, limbs.lower);
    let hand: Vec3;
    let thumb: Vec3 = [Math.sign(s.thumb[0]) || -side, 0, 0];
    if (hands === "fixed") hand = [side * fx, PULLUP_BAR.y, PULLUP_BAR.z];
    else if (hands === "bar") hand = [side * fx, fy, fz];
    else if (hands === "shoulders")
      hand = v3.add(
        root,
        transform(chest, v3.sub([side * fx, fy, fz], J("chest"))),
      );
    else {
      const socket = transform(
        chest,
        v3.sub(own(limbs.shoulder, side), J("chest")),
      );
      thumb = s.thumb;
      const palm = v3.scale(v3.cross(s.thumb, s.fingers), -side);
      const grip = [s.thumb, s.fingers, palm].reduce<Vec3>(
        (sum, axis, i) => v3.add(sum, v3.scale(axis, limbs.grip[i] as number)),
        [0, 0, 0],
      );
      hand = [
        root,
        socket,
        upper,
        fore,
        grip,
        [side * fx, fy, fz] as Vec3,
      ].reduce((a, b) => v3.add(a, b));
      [p[`w${k}x`], p[`w${k}y`], p[`w${k}z`]] = s.fingers;
    }
    [p[`h${k}x`], p[`h${k}y`], p[`h${k}z`]] = hand;
    [p[`g${k}x`], p[`g${k}y`], p[`g${k}z`]] = thumb;
    [p[`e${k}x`], p[`e${k}y`], p[`e${k}z`]] = bendOf(upper, fore);
  }
  return p;
}
