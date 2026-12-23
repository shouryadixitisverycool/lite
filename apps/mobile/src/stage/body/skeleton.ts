import {
  basis,
  euler,
  type Mat4,
  multiply,
  transform,
  type Vec3,
  v3,
} from "../math";

// Bone order matches scripts/build-figure.mjs.
export const BONES = 14;
export const BONE = {
  pelvis: 0,
  spine: 1,
  chest: 2,
  head: 3,
  armL: 4,
  foreL: 5,
  armR: 6,
  foreR: 7,
  thighL: 8,
  shinL: 9,
  footL: 10,
  thighR: 11,
  shinR: 12,
  footR: 13,
} as const;

const J = {
  pelvis: [0, 0.95, 0] as Vec3,
  spine: [0, 1.05, 0] as Vec3,
  chest: [0, 1.19, 0] as Vec3,
  head: [0, 1.485, 0] as Vec3,
  shoulder: [0.205, 1.41, -0.005] as Vec3,
  elbow: [0.205, 1.125, -0.005] as Vec3,
  hip: [0.098, 0.915, 0] as Vec3,
  knee: [0.098, 0.49, 0] as Vec3,
  ankle: [0.098, 0.085, -0.012] as Vec3,
};
const UPPER_ARM = 0.285;
/** Elbow to the middle of the palm. */
const FOREARM = 0.315;
const THIGH = 0.425;
const SHIN = 0.405;
/** Ankle height with the foot flat. */
export const ANKLE = 0.085;

/**
 * A pose, as numbers the stage can spring one by one. Hands and feet are
 * places, and the elbows and knees solve themselves, so a hand on a bar stays
 * on the bar while the body moves under it.
 */
export const POSE_KEYS = [
  "px",
  "py",
  "pz",
  "pitch",
  "yaw",
  "roll",
  "bend",
  "twist",
  "lean",
  "nod",
  "look",
  "hlx",
  "hly",
  "hlz",
  "hrx",
  "hry",
  "hrz",
  "elx",
  "ely",
  "elz",
  "erx",
  "ery",
  "erz",
  "flx",
  "fly",
  "flz",
  "frx",
  "fry",
  "frz",
  "tl",
  "tr",
  "klx",
  "kly",
  "klz",
  "krx",
  "kry",
  "krz",
] as const;
export type PoseKey = (typeof POSE_KEYS)[number];
export type Pose = Record<PoseKey, number>;
export const POSE_SIZE = POSE_KEYS.length;

const REST: Pose = {
  px: 0,
  py: 0.945,
  pz: 0,
  pitch: 0,
  yaw: 0,
  roll: 0,
  bend: 0,
  twist: 0,
  lean: 0,
  nod: 0,
  look: 0,
  hlx: 0.29,
  hly: 0.83,
  hlz: 0.05,
  hrx: -0.29,
  hry: 0.83,
  hrz: 0.05,
  elx: 0.35,
  ely: 0,
  elz: -1,
  erx: -0.35,
  ery: 0,
  erz: -1,
  flx: 0.125,
  fly: ANKLE,
  flz: 0,
  frx: -0.125,
  fry: ANKLE,
  frz: 0,
  tl: 0,
  tr: 0,
  klx: 0.18,
  kly: 0,
  klz: 1,
  krx: -0.18,
  kry: 0,
  krz: 1,
};

/** A pose from the few numbers that differ from standing. Side values given as `hand`, `foot`, `elbow` and `knee` mirror. */
export function pose(
  p: Partial<Pose> & {
    hand?: Vec3;
    foot?: Vec3;
    elbow?: Vec3;
    knee?: Vec3;
    toe?: number;
  } = {},
): Pose {
  const { hand, foot, elbow, knee, toe, ...rest } = p;
  const out: Pose = { ...REST };
  if (hand) {
    [out.hlx, out.hly, out.hlz] = hand;
    [out.hrx, out.hry, out.hrz] = [-hand[0], hand[1], hand[2]];
  }
  if (foot) {
    [out.flx, out.fly, out.flz] = foot;
    [out.frx, out.fry, out.frz] = [-foot[0], foot[1], foot[2]];
  }
  if (elbow) {
    [out.elx, out.ely, out.elz] = elbow;
    [out.erx, out.ery, out.erz] = [-elbow[0], elbow[1], elbow[2]];
  }
  if (knee) {
    [out.klx, out.kly, out.klz] = knee;
    [out.krx, out.kry, out.krz] = [-knee[0], knee[1], knee[2]];
  }
  if (toe !== undefined) out.tl = out.tr = toe;
  return Object.assign(out, rest);
}

/** Where the middle joint of a two-bone limb goes, bending toward `pole`. */
function solve(a: Vec3, target: Vec3, l1: number, l2: number, pole: Vec3) {
  const to = v3.sub(target, a);
  const reach = v3.len(to);
  const d = Math.min(
    Math.max(reach, Math.abs(l1 - l2) + 0.02),
    (l1 + l2) * 0.998,
  );
  const dir = v3.scale(to, 1 / (reach || 1));
  // The pole, flattened onto the plane the limb bends in.
  let side = v3.sub(pole, v3.scale(dir, v3.dot(pole, dir)));
  if (v3.len(side) < 0.05)
    side = v3.sub([0, -1, 0.01], v3.scale(dir, v3.dot([0, -1, 0.01], dir)));
  side = v3.norm(side);
  const along = (l1 * l1 - l2 * l2 + d * d) / (2 * d);
  const out = Math.sqrt(Math.max(0, l1 * l1 - along * along));
  return {
    mid: v3.add(a, v3.add(v3.scale(dir, along), v3.scale(side, out))),
    end: v3.add(a, v3.scale(dir, d)),
    side,
  };
}

/** A bone running down from `from` to `to`, with its front facing `front`. */
function limb(from: Vec3, to: Vec3, front: Vec3): Mat4 {
  const y = v3.norm(v3.sub(from, to));
  const z = v3.norm(v3.sub(front, v3.scale(y, v3.dot(front, y))));
  return basis(v3.cross(y, z), y, z, from);
}

export interface Rig {
  /** World matrix of each bone, times the inverse of its rest position. Ready for the shader. */
  skin: Mat4[];
  /** Grip points, in the figure's own space. */
  handL: Vec3;
  handR: Vec3;
}

const unrest = (m: Mat4, joint: Vec3): Mat4 => {
  // m * translate(-joint)
  const t = transform(m, [-joint[0], -joint[1], -joint[2]]);
  const out = new Float32Array(m);
  out[12] = t[0];
  out[13] = t[1];
  out[14] = t[2];
  return out;
};
const flip = (v: Vec3): Vec3 => [-v[0], v[1], v[2]];

/** Solves a pose into bone matrices, all in the figure's own space. */
export function solveRig(p: Pose): Rig {
  const skin: Mat4[] = new Array(BONES);
  const tmp = new Float32Array(16);
  const child = (
    parent: Mat4,
    from: Vec3,
    to: Vec3,
    x: number,
    y: number,
    z: number,
  ) =>
    new Float32Array(multiply(tmp, parent, euler(v3.sub(to, from), x, y, z)));

  const pelvis = euler([p.px, p.py, p.pz], p.pitch, p.yaw, p.roll);
  const spine = child(
    pelvis,
    J.pelvis,
    J.spine,
    p.bend * 0.5,
    p.twist * 0.5,
    p.lean * 0.5,
  );
  const chest = child(
    spine,
    J.spine,
    J.chest,
    p.bend * 0.5,
    p.twist * 0.5,
    p.lean * 0.5,
  );
  const head = child(chest, J.chest, J.head, p.nod, p.look, 0);
  skin[BONE.pelvis] = unrest(pelvis, J.pelvis);
  skin[BONE.spine] = unrest(spine, J.spine);
  skin[BONE.chest] = unrest(chest, J.chest);
  skin[BONE.head] = unrest(head, J.head);

  const arm = (
    side: 1 | -1,
    hand: Vec3,
    pole: Vec3,
    up: number,
    fore: number,
  ) => {
    const rest = side === 1 ? J.shoulder : flip(J.shoulder);
    const shoulder = transform(chest, v3.sub(rest, J.chest));
    const s = solve(shoulder, hand, UPPER_ARM, FOREARM, pole);
    const front = v3.scale(s.side, -1);
    skin[up] = unrest(limb(shoulder, s.mid, front), rest);
    skin[fore] = unrest(
      limb(s.mid, s.end, front),
      side === 1 ? J.elbow : flip(J.elbow),
    );
    return s.end;
  };
  const handL = arm(
    1,
    [p.hlx, p.hly, p.hlz],
    [p.elx, p.ely, p.elz],
    BONE.armL,
    BONE.foreL,
  );
  const handR = arm(
    -1,
    [p.hrx, p.hry, p.hrz],
    [p.erx, p.ery, p.erz],
    BONE.armR,
    BONE.foreR,
  );

  const leg = (
    side: 1 | -1,
    foot: Vec3,
    pole: Vec3,
    tilt: number,
    a: number,
    b: number,
    c: number,
  ) => {
    const rest = side === 1 ? J.hip : flip(J.hip);
    const hip = transform(pelvis, v3.sub(rest, J.pelvis));
    const s = solve(hip, foot, THIGH, SHIN, pole);
    skin[a] = unrest(limb(hip, s.mid, s.side), rest);
    skin[b] = unrest(
      limb(s.mid, s.end, s.side),
      side === 1 ? J.knee : flip(J.knee),
    );
    // Feet point where the knees do, flattened to the floor unless the body lies down.
    const heading = Math.atan2(pole[0], Math.max(0.2, pole[2]));
    skin[c] = unrest(
      euler(s.end, tilt, heading * 0.8, 0),
      side === 1 ? J.ankle : flip(J.ankle),
    );
  };
  leg(
    1,
    [p.flx, p.fly, p.flz],
    [p.klx, p.kly, p.klz],
    p.tl,
    BONE.thighL,
    BONE.shinL,
    BONE.footL,
  );
  leg(
    -1,
    [p.frx, p.fry, p.frz],
    [p.krx, p.kry, p.krz],
    p.tr,
    BONE.thighR,
    BONE.shinR,
    BONE.footR,
  );

  return { skin, handL, handR };
}
