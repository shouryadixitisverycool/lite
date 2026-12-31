import {
  basis,
  clamp,
  euler,
  type Mat4,
  multiply,
  smooth,
  transform,
  type Vec3,
  v3,
} from "../math";
import { type Figure, JOINTS } from "./figure-data";

// Bones along the middle, then the left side's, then the right side's in the
// same order. The order matches scripts/figure/export.py.
//
// A joint that only blends two bones caves in when it bends far. So shoulders,
// elbows, hips and knees have a bone of their own that turns half as far, and
// the twist of an arm is spread along it.
const SIDE = [
  "clav",
  "armHalf",
  "armSwing",
  "arm",
  "elbow",
  "fore",
  "twist",
  "hand",
  "f1",
  "f2",
  "f3",
  "th1",
  "th2",
  "hipHalf",
  "thigh",
  "knee",
  "shin",
  "foot",
  "toe",
] as const;
export const BONE = {
  pelvis: 0,
  spine: 1,
  chest: 2,
  head: 3,
  neck: 4,
} as const;
const LEFT = 5;
export const SIDE_BONES = SIDE.length;
const RIGHT = LEFT + SIDE_BONES;
export const BONES = RIGHT + SIDE_BONES;
const S = Object.fromEntries(SIDE.map((n, i) => [n, i])) as Record<
  (typeof SIDE)[number],
  number
>;

/** The middle joints are the same on both bodies, so a pose means the same on both. */
const J = JOINTS.male as Record<keyof typeof BONE, Vec3>;
/** Ankle height with the foot flat. */
export const ANKLE = 0.09;

/**
 * A pose, as numbers the stage can spring one by one. Hands and feet are
 * places, and the elbows and knees solve themselves, so a hand on a bar stays
 * on the bar while the body moves under it. A hand is the middle of its grip. It
 * turns so the thumb points along `g`, the way a held bar runs, and its fingers
 * follow the forearm unless `w` points them somewhere else. `c` closes the fist.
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
  "glx",
  "gly",
  "glz",
  "grx",
  "gry",
  "grz",
  "wlx",
  "wly",
  "wlz",
  "wrx",
  "wry",
  "wrz",
  "cl",
  "cr",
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
  glx: -0.35,
  gly: 0,
  glz: 1,
  grx: 0.35,
  gry: 0,
  grz: 1,
  wlx: 0,
  wly: 0,
  wlz: 0,
  wrx: 0,
  wry: 0,
  wrz: 0,
  cl: 0.18,
  cr: 0.18,
};

/** A pose from the few numbers that differ from standing. Side values given as `hand`, `foot`, `elbow`, `knee`, `thumb` and `fingers` mirror. */
export function pose(
  p: Partial<Pose> & {
    hand?: Vec3;
    foot?: Vec3;
    elbow?: Vec3;
    knee?: Vec3;
    toe?: number;
    thumb?: Vec3;
    fingers?: Vec3;
    curl?: number;
  } = {},
): Pose {
  const { hand, foot, elbow, knee, toe, thumb, fingers, curl, ...rest } = p;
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
  if (thumb) {
    [out.glx, out.gly, out.glz] = thumb;
    [out.grx, out.gry, out.grz] = [-thumb[0], thumb[1], thumb[2]];
  }
  if (fingers) {
    [out.wlx, out.wly, out.wlz] = fingers;
    [out.wrx, out.wry, out.wrz] = [-fingers[0], fingers[1], fingers[2]];
  }
  if (curl !== undefined) out.cl = out.cr = curl;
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
  let side = square(pole, dir);
  if (v3.len(side) < 0.05) side = square([0, -1, 0.01], dir);
  side = v3.norm(side);
  const along = (l1 * l1 - l2 * l2 + d * d) / (2 * d);
  const out = Math.sqrt(Math.max(0, l1 * l1 - along * along));
  return {
    mid: v3.add(a, v3.add(v3.scale(dir, along), v3.scale(side, out))),
    end: v3.add(a, v3.scale(dir, d)),
    side,
  };
}

// --- turns -----------------------------------------------------------------

/** A turn, as where it sends x, y and z. */
type Turn = readonly [Vec3, Vec3, Vec3];

/** What is left of `v` at a right angle to the unit vector `n`. */
const square = (v: Vec3, n: Vec3): Vec3 => v3.sub(v, v3.scale(n, v3.dot(v, n)));

const apply = (t: Turn, v: Vec3): Vec3 => [
  t[0][0] * v[0] + t[1][0] * v[1] + t[2][0] * v[2],
  t[0][1] * v[0] + t[1][1] * v[1] + t[2][1] * v[2],
  t[0][2] * v[0] + t[1][2] * v[1] + t[2][2] * v[2],
];
const after = (a: Turn, b: Turn): Turn => [
  apply(a, b[0]),
  apply(a, b[1]),
  apply(a, b[2]),
];
const back = (t: Turn): Turn => [
  [t[0][0], t[1][0], t[2][0]],
  [t[0][1], t[1][1], t[2][1]],
  [t[0][2], t[1][2], t[2][2]],
];
/** Axes with y along `up` and z as near `front` as it can be. */
function axes(up: Vec3, front: Vec3): Turn {
  const y = v3.norm(up);
  const z = v3.norm(square(front, y));
  return [v3.cross(y, z), y, z];
}
/** Turning by `angle` around the unit vector `n`. */
function around(n: Vec3, angle: number): Turn {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const row = (v: Vec3): Vec3 =>
    v3.add(
      v3.add(v3.scale(v, c), v3.scale(v3.cross(n, v), s)),
      v3.scale(n, v3.dot(n, v) * (1 - c)),
    );
  return [row([1, 0, 0]), row([0, 1, 0]), row([0, 0, 1])];
}
/** The shortest turn that takes the unit vector `a` to `b`. */
function shortest(a: Vec3, b: Vec3): Turn {
  const n = v3.cross(a, b);
  const s = v3.len(n);
  if (s < 1e-6) return STILL;
  return around(v3.scale(n, 1 / s), Math.atan2(s, v3.dot(a, b)));
}
/** Part of the way between two turns. */
function between(a: Turn, b: Turn, k = 0.5): Turn {
  const m = (i: 0 | 1 | 2) =>
    v3.add(v3.scale(a[i], 1 - k), v3.scale(b[i], k)) as Vec3;
  const y = v3.norm(m(1));
  const x = v3.norm(square(m(0), y));
  return [x, y, v3.cross(x, y)];
}
const STILL: Turn = [
  [1, 0, 0],
  [0, 1, 0],
  [0, 0, 1],
];
const turnOf = (m: Mat4): Turn =>
  [0, 4, 8].map((c) => [m[c], m[c + 1], m[c + 2]]) as unknown as Turn;

/** The matrix that turns a bone about its joint and carries the joint to `at`. */
function bone(t: Turn, joint: Vec3, at: Vec3): Mat4 {
  return basis(t[0], t[1], t[2], v3.sub(at, apply(t, joint)));
}

// --- the body as it was modelled ---------------------------------------------

type Side = 1 | -1;
const flip = (v: Vec3): Vec3 => [-v[0], v[1], v[2]];

/** One side's joints and the axes its bones have in the mesh. */
function sideRest(figure: Figure, side: Side) {
  const j = (name: string): Vec3 => {
    const p = JOINTS[figure][name] as Vec3;
    return side === 1 ? p : flip(p);
  };
  const shoulder = j("shoulder");
  const elbow = j("elbow");
  const wrist = j("wrist");
  const hip = j("hip");
  const knee = j("knee");
  const ankle = j("ankle");
  const ball = j("ball");
  const reach = v3.norm(v3.sub(wrist, shoulder));
  // Which way the inside of the elbow faces.
  const pit = v3.scale(v3.norm(square(v3.sub(elbow, shoulder), reach)), -1);
  const thumb = v3.norm(v3.sub(j("index"), j("little")));
  const fingers = v3.norm(square(v3.sub(j("f1"), wrist), thumb));
  const palm = v3.scale(v3.cross(thumb, fingers), -side);
  return {
    clav: j("clav"),
    shoulder,
    elbow,
    wrist,
    hip,
    knee,
    ankle,
    ball,
    f: [j("f1"), j("f2"), j("f3")] as const,
    th: [j("th1"), j("th2")] as const,
    tip: j("tip"),
    armDir: v3.norm(v3.sub(elbow, shoulder)),
    arm: back(axes(v3.sub(shoulder, elbow), pit)),
    fore: back(axes(v3.sub(elbow, wrist), pit)),
    thigh: back(axes(v3.sub(hip, knee), [0, 0, 1])),
    shin: back(axes(v3.sub(knee, ankle), [0, 0, 1])),
    thumb,
    fingers,
    palm,
    hand: back([thumb, fingers, v3.cross(thumb, fingers)]),
    /** From the wrist to the middle of whatever is held. */
    grip: v3.add(
      v3.sub(j("f1"), wrist),
      v3.add(v3.scale(palm, 0.03), v3.scale(fingers, 0.004)),
    ),
    upper: v3.len(v3.sub(elbow, shoulder)),
    lower: v3.len(v3.sub(wrist, elbow)),
    thighLength: v3.len(v3.sub(knee, hip)),
    shinLength: v3.len(v3.sub(ankle, knee)),
    /** The way the foot points in the mesh. */
    splay: Math.atan2(ball[0] - ankle[0], ball[2] - ankle[2]),
  };
}
type SideRest = ReturnType<typeof sideRest>;
const restOf = (f: Figure) =>
  ({ 1: sideRest(f, 1), [-1]: sideRest(f, -1) }) as Record<Side, SideRest>;
const REST_OF = { male: restOf("male"), female: restOf("female") };

export interface Rig {
  /** World matrix of each bone, times the inverse of its rest position. Ready for the shader. */
  skin: Mat4[];
  /** Grip points, in the figure's own space. */
  handL: Vec3;
  handR: Vec3;
  /** Which way a handle in each hand runs. */
  gripL: Vec3;
  gripR: Vec3;
}

interface Hand {
  at: Vec3;
  pole: Vec3;
  thumb: Vec3;
  /** Zero to follow the forearm. */
  fingers: Vec3;
  curl: number;
}

/** The hand's turn, for a forearm that points along `fore`. */
function handTurn(r: SideRest, h: Hand, fore: Vec3): Turn {
  const free = v3.len(h.fingers);
  // A free wrist stays straight. A hand on a bar turns with the bar.
  const hold = clamp(h.curl * 1.6 - 0.6, 0, 1);
  let thumb = v3.norm(h.thumb);
  if (free < 0.5) {
    const loose = square(thumb, fore);
    thumb = v3.norm(v3.add(v3.scale(thumb, hold), v3.scale(loose, 1 - hold)));
  }
  const aim = v3.add(v3.scale(fore, Math.max(0, 1 - free)), h.fingers);
  const fingers = v3.norm(square(aim, thumb));
  return after([thumb, fingers, v3.cross(thumb, fingers)], r.hand);
}

function solveArm(r: SideRest, side: Side, chest: Mat4, h: Hand, skin: Mat4[]) {
  const body = turnOf(chest);
  const local = (v: Vec3) => apply(back(body), v);
  const inChest = (v: Vec3) => transform(chest, v3.sub(v, J.chest));

  // The collarbone lifts and comes forward once the arm is well up.
  const socket = inChest(r.shoulder);
  const way = local(v3.norm(v3.sub(h.at, socket)));
  const up = clamp(Math.acos(clamp(-way[1], -1, 1)) - 0.7, 0, 2.2);
  const clav = after(
    body,
    after(
      around([0, 1, 0], -side * 0.22 * clamp(way[2], -0.6, 1)),
      around([0, 0, 1], side * up * 0.24),
    ),
  );
  const root = inChest(r.clav);
  const shoulder = v3.add(root, apply(clav, v3.sub(r.shoulder, r.clav)));

  let fore = v3.norm(v3.sub(h.at, shoulder));
  let hand = STILL;
  let s = solve(shoulder, h.at, r.upper, r.lower, h.pole);
  for (let i = 0; i < 4; i++) {
    hand = handTurn(r, h, fore);
    s = solve(
      shoulder,
      v3.sub(h.at, apply(hand, r.grip)),
      r.upper,
      r.lower,
      h.pole,
    );
    fore = v3.norm(v3.sub(s.end, s.mid));
  }

  const pit = v3.scale(s.side, -1);
  const armDir = v3.norm(v3.sub(s.mid, shoulder));
  const full = after(axes(v3.scale(armDir, -1), pit), r.arm);
  // How the shoulder itself turns: out along the shoulder blade, then on to the
  // arm. Going straight there would spin when an arm goes from hanging to overhead.
  const blade: Vec3 = [side * 0.75, -0.1, 0.65];
  const out = v3.norm(blade);
  const swing = after(
    clav,
    after(shortest(out, apply(back(clav), armDir)), shortest(r.armDir, out)),
  );
  const lower = after(axes(v3.scale(fore, -1), pit), r.fore);
  const was = v3.norm(square(apply(lower, r.thumb), fore));
  const is = v3.norm(square(apply(hand, r.thumb), fore));
  const roll = Math.atan2(v3.dot(v3.cross(was, is), fore), v3.dot(was, is));
  const twist = after(around(fore, roll * 0.8), lower);

  const b = side === 1 ? LEFT : RIGHT;
  skin[b + S.clav] = bone(clav, r.clav, root);
  skin[b + S.armHalf] = bone(between(clav, swing), r.shoulder, shoulder);
  skin[b + S.armSwing] = bone(between(swing, full), r.shoulder, shoulder);
  skin[b + S.arm] = bone(full, r.shoulder, shoulder);
  skin[b + S.elbow] = bone(between(full, lower), r.elbow, s.mid);
  skin[b + S.fore] = bone(lower, r.elbow, s.mid);
  skin[b + S.twist] = bone(twist, r.elbow, s.mid);
  skin[b + S.hand] = bone(hand, r.wrist, s.end);

  // Fingers fold toward the palm, joint by joint.
  const fold = -side;
  let turn = hand;
  let at = s.end;
  let from = r.wrist;
  for (const [i, bend] of [1.05, 1.35, 0.75].entries()) {
    const joint = r.f[i as 0 | 1 | 2];
    at = v3.add(at, apply(turn, v3.sub(joint, from)));
    from = joint;
    turn = after(turn, around(r.thumb, fold * bend * h.curl));
    skin[b + S.f1 + i] = bone(turn, joint, at);
  }
  // The thumb goes under the bar and closes over the fingers from the other side.
  const [t1, t2] = r.th;
  const shut = clamp(h.curl, 0, 1);
  const toward = (rest: Vec3, t: number, f: number, p: number) => {
    const goal = v3.norm(
      v3.add(
        v3.add(v3.scale(r.thumb, t), v3.scale(r.fingers, f)),
        v3.scale(r.palm, p),
      ),
    );
    const mix = v3.add(v3.scale(rest, 1 - shut), v3.scale(goal, shut));
    return after(hand, shortest(rest, v3.norm(mix)));
  };
  const low = toward(v3.norm(v3.sub(t2, t1)), 0.3, 0.55, 0.8);
  const base = v3.add(s.end, apply(hand, v3.sub(t1, r.wrist)));
  skin[b + S.th1] = bone(low, t1, base);
  skin[b + S.th2] = bone(
    toward(v3.norm(v3.sub(r.tip, t2)), -0.35, 0.9, 0.15),
    t2,
    v3.add(base, apply(low, v3.sub(t2, t1))),
  );
  return {
    grip: v3.add(s.end, apply(hand, r.grip)),
    along: apply(hand, r.thumb),
  };
}

function solveLeg(
  r: SideRest,
  side: Side,
  pelvis: Mat4,
  foot: Vec3,
  pole: Vec3,
  tilt: number,
  skin: Mat4[],
) {
  const body = turnOf(pelvis);
  const hip = transform(pelvis, v3.sub(r.hip, J.pelvis));
  const s = solve(hip, foot, r.thighLength, r.shinLength, pole);
  const thigh = after(axes(v3.sub(hip, s.mid), s.side), r.thigh);
  const shin = after(axes(v3.sub(s.mid, s.end), s.side), r.shin);
  // Feet point where the knees do, flattened to the floor unless the body lies down.
  const heading = Math.atan2(pole[0], Math.max(0.2, pole[2])) * 0.8;
  const sole = turnOf(euler([0, 0, 0], tilt, heading - r.splay, 0));
  const ball = v3.add(s.end, apply(sole, v3.sub(r.ball, r.ankle)));
  // Toes stay on the floor while the heel lifts, and hang free in the air.
  const down = 1 - smooth((ball[1] - 0.04) / 0.06);
  const toe = after(sole, around([1, 0, 0], -clamp(tilt, 0, 1.2) * down));

  const b = side === 1 ? LEFT : RIGHT;
  skin[b + S.hipHalf] = bone(between(body, thigh), r.hip, hip);
  skin[b + S.thigh] = bone(thigh, r.hip, hip);
  skin[b + S.knee] = bone(between(thigh, shin), r.knee, s.mid);
  skin[b + S.shin] = bone(shin, r.knee, s.mid);
  skin[b + S.foot] = bone(sole, r.ankle, s.end);
  skin[b + S.toe] = bone(toe, r.ball, ball);
}

/** The crown of the head, the same on both bodies. */
const CROWN: Vec3 = [0, 1.7995, 0.0441];

/** Where a figure's ends are, to keep them in view: head, hips, shoulders, elbows, hands, knees and feet. */
export function joints({ skin }: Rig, figure: Figure): Vec3[] {
  const at = (bone: number, p: Vec3) => transform(skin[bone] as Mat4, p);
  const out = [
    at(BONE.head, CROWN),
    at(BONE.head, J.head),
    at(BONE.pelvis, J.pelvis),
  ];
  for (const side of [1, -1] as const) {
    const b = side === 1 ? LEFT : RIGHT;
    const j = (name: string): Vec3 => {
      const p = JOINTS[figure][name] as Vec3;
      return side === 1 ? p : flip(p);
    };
    out.push(
      at(b + S.arm, j("shoulder")),
      at(b + S.fore, j("elbow")),
      at(b + S.hand, j("f3")),
      at(b + S.shin, j("knee")),
      at(b + S.foot, j("ankle")),
      at(b + S.toe, j("ball")),
    );
  }
  return out;
}

/** Under the arch of a foot, at its outer edge, where a band runs around it. */
export function archOf({ skin }: Rig, figure: Figure, side: Side): Vec3 {
  const { ankle, ball } = JOINTS[figure] as Record<"ankle" | "ball", Vec3>;
  return transform(skin[(side > 0 ? LEFT : RIGHT) + S.foot] as Mat4, [
    side * ((ankle[0] + ball[0]) / 2 + 0.065),
    0,
    (ankle[2] + ball[2]) / 2,
  ]);
}

/** Solves a pose into bone matrices, all in the figure's own space. */
export function solveRig(p: Pose, figure: Figure): Rig {
  const rest = REST_OF[figure];
  const skin: Mat4[] = new Array(BONES);
  const child = (
    parent: Mat4,
    from: Vec3,
    to: Vec3,
    x: number,
    y: number,
    z: number,
  ) => multiply(new Float32Array(16), parent, euler(v3.sub(to, from), x, y, z));
  const pelvis = euler([p.px, p.py, p.pz], p.pitch, p.yaw, p.roll);
  const half = [p.bend / 2, p.twist / 2, p.lean / 2] as const;
  const spine = child(pelvis, J.pelvis, J.spine, ...half);
  const chest = child(spine, J.spine, J.chest, ...half);
  const neck = child(chest, J.chest, J.neck, p.nod / 2, p.look / 2, 0);
  const head = child(neck, J.neck, J.head, p.nod / 2, p.look / 2, 0);
  for (const [name, m] of Object.entries({ pelvis, spine, chest, neck, head }))
    skin[BONE[name as "head"]] = bone(
      turnOf(m),
      J[name as "head"],
      transform(m, [0, 0, 0]),
    );

  const l = solveArm(
    rest[1],
    1,
    chest,
    {
      at: [p.hlx, p.hly, p.hlz],
      pole: [p.elx, p.ely, p.elz],
      thumb: [p.glx, p.gly, p.glz],
      fingers: [p.wlx, p.wly, p.wlz],
      curl: p.cl,
    },
    skin,
  );
  const r = solveArm(
    rest[-1],
    -1,
    chest,
    {
      at: [p.hrx, p.hry, p.hrz],
      pole: [p.erx, p.ery, p.erz],
      thumb: [p.grx, p.gry, p.grz],
      fingers: [p.wrx, p.wry, p.wrz],
      curl: p.cr,
    },
    skin,
  );
  solveLeg(
    rest[1],
    1,
    pelvis,
    [p.flx, p.fly, p.flz],
    [p.klx, p.kly, p.klz],
    p.tl,
    skin,
  );
  solveLeg(
    rest[-1],
    -1,
    pelvis,
    [p.frx, p.fry, p.frz],
    [p.krx, p.kry, p.krz],
    p.tr,
    skin,
  );
  return {
    skin,
    handL: l.grip,
    handR: r.grip,
    gripL: l.along,
    gripR: r.along,
  };
}
