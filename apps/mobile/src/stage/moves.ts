// How a body moves for each kind of lift. A move is a pose for every point of
// a rep: t = 0 is where the rep starts, t = 1 is the far end of it.
import type { ExerciseItem } from "@lite/core";
import type { Rig } from "../iron/load";
import { ANKLE, type Pose, pose } from "./body";
import {
  euler,
  lerp,
  multiply,
  smooth,
  transform,
  type Vec3,
  v3,
} from "./math";

export type Prop =
  | "bar"
  | "dumbbells"
  | "kettlebells"
  | "bench"
  | "benchBar"
  | "benchDumbbells"
  | "seat"
  | "pulley"
  | "handle"
  | "high"
  | "band"
  | "low"
  | "parallel"
  | "kettlebell"
  | null;

export interface Move {
  /** Pose at `t` (0..1). `cycle` moves (running) get a free-running phase instead. */
  at(t: number): Pose;
  prop: Prop;
  /** The turn that shows the lift best, in radians. */
  yaw: number;
  /** How far the camera looks down, when level would hide what works. */
  pitch?: number;
  /** How far up the figure reaches, so the camera can frame it. */
  tall?: number;
  /** Metres from side to side with the body in the middle, for moves that reach out further than most. */
  wide?: number;
  /** Runs around instead of back and forth. */
  cycle?: boolean;
  /** Seconds for one rep. */
  seconds?: number;
  /** Plays when someone takes it up, and they stay in the last pose. */
  once?: boolean;
}

const HALF = Math.PI / 2;

/** A point fixed to the chest, for a bar on the back or hands on the head. */
function onChest(p: Pose, at: Vec3): Vec3 {
  const pelvis = euler([p.px, p.py, p.pz], p.pitch, p.yaw, p.roll);
  const spine = multiply(
    new Float32Array(16),
    pelvis,
    euler([0, 0.11, -0.005], p.bend / 2, p.twist / 2, p.lean / 2),
  );
  const chest = multiply(
    new Float32Array(16),
    spine,
    euler([0, 0.14, -0.005], p.bend / 2, p.twist / 2, p.lean / 2),
  );
  return transform(chest, v3.sub(at, [0, 1.2, -0.01]));
}
function hold(p: Pose, at: Vec3): Pose {
  const l = onChest(p, at);
  const r = onChest(p, [-at[0], at[1], at[2]]);
  return {
    ...p,
    hlx: l[0],
    hly: l[1],
    hlz: l[2],
    hrx: r[0],
    hry: r[1],
    hrz: r[2],
  };
}

// How hands hold things. Thumbs point along the handle.
const OVER = { thumb: [-1, 0, 0] as Vec3, curl: 1 };
const UNDER = { thumb: [1, 0, 0] as Vec3, curl: 1 };
const NEUTRAL = { thumb: [-0.12, 0, 1] as Vec3, curl: 1 };
/** Palm on the floor, fingers forward. */
const FLAT = {
  thumb: [-1, 0, 0] as Vec3,
  fingers: [0.1, 0, 1] as Vec3,
  curl: -0.12,
};

const HIPS = {
  thumb: [-0.1, 1, 0.2] as Vec3,
  fingers: [-0.35, -0.35, 1] as Vec3,
  curl: 0.25,
  elbow: [1, 0, -0.35] as Vec3,
};

/** The ankle of a foot that stands at (x, z) and lifts its heel by `angle`. The ball stays where it is. */
function heelUp(x: number, z: number, angle: number): Vec3 {
  const [y0, z0] = [-0.068, 0.125];
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return [x, ANKLE + y0 - (c * y0 - s * z0), z + z0 - (s * y0 + c * z0)];
}

const stance: Vec3 = [0.17, ANKLE, 0.02];

const lying = (t: Partial<Parameters<typeof pose>[0]>): Pose =>
  pose({
    py: 0.55,
    pz: 0.22,
    pitch: -HALF,
    nod: 0.1,
    foot: [0.24, ANKLE, 0.62],
    knee: [0.35, 1, 0.25],
    ...t,
  });

const seated = (t: Partial<Parameters<typeof pose>[0]>): Pose =>
  pose({
    py: 0.56,
    pz: -0.12,
    pitch: -0.06,
    foot: [0.17, ANKLE, 0.36],
    knee: [0.25, 0.6, 1],
    ...t,
  });

export const MOVES = {
  /** Standing easy, weight on one hip so a still body doesn't look like a mannequin. */
  idle: {
    at: (t) =>
      pose({
        px: 0.018,
        py: 0.94 + t * 0.004,
        roll: -0.035,
        lean: 0.05,
        look: 0.12,
        bend: 0.02 - t * 0.02,
        foot: [0.13, ANKLE, 0],
        frz: 0.07,
        krx: -0.4,
        hand: [0.262, 0.835 + t * 0.004, 0.06],
        elbow: [0.45, 0, -1],
      }),
    prop: null,
    yaw: 0,
    seconds: 4,
  },
  /** Between sets: hands on hips, breathing. */
  rest: {
    at: (t) =>
      pose({
        py: 0.94,
        bend: 0.05 - t * 0.07,
        nod: 0.06 - t * 0.08,
        foot: [0.16, ANKLE, 0],
        ...HIPS,
        hand: [0.2, 0.985, 0.03],
      }),
    prop: null,
    yaw: 0,
    seconds: 2.6,
  },
  squat: {
    at: (t) => {
      const p = pose({
        py: lerp(0.94, 0.5, t),
        pz: lerp(0, -0.15, t),
        pitch: lerp(0.04, 0.62, t),
        bend: lerp(0, -0.12, t),
        nod: lerp(0, -0.35, t),
        ...OVER,
        foot: stance,
        knee: [0.55, 0, 1],
        elbow: [0.35, -1, -0.45],
      });
      return hold(p, [0.33, 1.466, -0.126]);
    },
    prop: "bar",
    yaw: -0.75,
  },
  /** A squat with nothing on your back: the arms come up in front for balance. */
  airsquat: {
    at: (t) =>
      pose({
        py: lerp(0.94, 0.5, t),
        pz: lerp(0, -0.17, t),
        pitch: lerp(0.02, 0.6, t),
        bend: lerp(0, -0.1, t),
        nod: lerp(0, -0.35, t),
        foot: stance,
        knee: [0.55, 0, 1],
        hand: [
          lerp(0.27, 0.17, t),
          lerp(0.86, 1.03, t),
          lerp(0.1, 0.62, smooth(t)),
        ],
        thumb: [-0.1, lerp(0.2, 1, t), lerp(1, 0.2, t)],
        fingers: [0, lerp(-1, 0, t), lerp(0.1, 1, t)],
        curl: 0.15,
        elbow: [0.6, -0.5, -0.8],
      }),
    prop: null,
    yaw: -0.75,
    wide: 1.3,
  },
  hinge: {
    at: (t) => {
      const p = pose({
        py: lerp(0.94, 0.82, t),
        pz: lerp(0, -0.22, t),
        pitch: lerp(0, 1.12, t),
        bend: lerp(0, 0.05, t),
        nod: lerp(0, -0.35, t),
        ...OVER,
        foot: [0.13, ANKLE, 0],
        knee: [0.25, 0, 1],
        elbow: [0.4, 0, -1],
      });
      const y = lerp(0.83, 0.38, t) + Math.sin(t * Math.PI) * 0.04;
      // The bar slides down the thighs and shins, never through them.
      const z = lerp(0.168, 0.196, t) + Math.sin(t * Math.PI) * 0.035;
      return {
        ...p,
        hlx: 0.24,
        hly: y,
        hlz: z,
        hrx: -0.24,
        hry: y,
        hrz: z,
      };
    },
    prop: "bar",
    yaw: -0.95,
  },
  /** A hinge with nothing to hold: hands by the head. */
  airhinge: {
    at: (t) => {
      const p = pose({
        py: lerp(0.94, 0.85, t),
        pz: lerp(0, -0.2, t),
        pitch: lerp(0, 1.25, t),
        bend: lerp(-0.05, 0.05, t),
        nod: lerp(0, -0.3, t),
        foot: [0.13, ANKLE, 0],
        knee: [0.25, 0, 1],
        thumb: [0, -1, 0],
        fingers: [-1, 0.3, 0],
        curl: 0.2,
        elbow: [1, 0.2, 0],
      });
      return hold(p, [0.13, 1.6, 0.02]);
    },
    prop: null,
    yaw: -0.95,
  },
  /** On one leg, hands on hips, the other leg straight back. */
  kickback: {
    at: (t) => {
      const a = lerp(0, 0.75, t);
      return pose({
        px: 0.05,
        py: 0.94,
        pitch: lerp(0.03, 0.3, t),
        nod: lerp(0, -0.2, t),
        flx: 0.09,
        frx: -0.1,
        fry: 0.94 - Math.cos(a) * 0.84,
        frz: -Math.sin(a) * 0.84,
        tr: lerp(0, 0.9, t),
        ...HIPS,
        hand: [0.2, 0.985, lerp(0.03, 0.05, t)],
      });
    },
    prop: null,
    yaw: -1.2,
  },
  /** Face down on a bench, straight legs up and down in turn. */
  flutter: {
    at: (t) =>
      pose({
        py: 0.58,
        pz: 0,
        pitch: HALF,
        nod: -0.35,
        flx: 0.1,
        fly: lerp(0.61, 0.88, t),
        flz: -0.84,
        frx: -0.1,
        fry: lerp(0.88, 0.61, t),
        frz: -0.84,
        toe: 1.6,
        knee: [0.05, -1, 0],
        ...NEUTRAL,
        thumb: [0, 0, 1],
        hand: [0.185, 0.385, 0.3],
        elbow: [1, 0.3, -0.5],
      }),
    prop: "bench",
    yaw: -1.2,
    tall: 1.2,
    seconds: 1.2,
  },
  /** From the floor: the plates touch down at the far end. */
  deadlift: {
    at: (t) => {
      const p = pose({
        py: lerp(0.94, 0.56, t),
        pz: lerp(0, -0.24, t),
        pitch: lerp(0, 1.1, smooth(t * 0.8) / smooth(0.8)),
        nod: lerp(0, -0.45, t),
        ...OVER,
        foot: [0.13, ANKLE, 0],
        knee: [0.3, 0, 1],
        elbow: [0.4, 0, -1],
      });
      const y = lerp(0.83, 0.175, t) + Math.sin(t * Math.PI) * 0.06;
      const z = lerp(0.168, 0.166, t) + Math.sin(t * Math.PI) * 0.06;
      return {
        ...p,
        hlx: 0.25,
        hly: y,
        hlz: z,
        hrx: -0.25,
        hry: y,
        hrz: z,
      };
    },
    prop: "bar",
    yaw: -0.95,
  },
  swing: {
    // Out in front at chest height, then back between the legs.
    at: (t) => {
      const p = pose({
        py: lerp(0.94, 0.83, t),
        pz: lerp(0.02, -0.24, t),
        pitch: lerp(-0.04, 0.95, t),
        nod: lerp(0, -0.35, t),
        foot: [0.2, ANKLE, 0],
        knee: [0.35, 0, 1],
        elbow: [0.6, -0.6, -0.4],
      });
      const angle = lerp(0.12, 2.0, t);
      const y = lerp(1.41, 1.1, t) - Math.sin(angle) * 0.58;
      const z = lerp(0.02, 0.13, t) + Math.cos(angle) * 0.58;
      // One arm swings, the other goes out to the side for balance.
      return {
        ...p,
        hlx: 0.03,
        hly: y,
        hlz: z,
        hrx: -0.5,
        hry: lerp(1.02, 0.86, t),
        hrz: lerp(0.05, -0.02, t),
      };
    },
    prop: "kettlebell",
    yaw: -0.95,
  },
  bench: {
    at: (t) =>
      lying({
        ...OVER,
        hand: [lerp(0.3, 0.36, t), lerp(1.1, 0.74, t), lerp(-0.24, -0.13, t)],
        elbow: [1, -0.7, 0.45],
      }),
    prop: "benchBar",
    // From above the head, where the chest shows and no plate is in front of it.
    yaw: -2.35,
    pitch: 0.46,
    tall: 1.35,
  },
  fly: {
    at: (t) =>
      lying({
        ...NEUTRAL,
        thumb: [0, 0, -1],
        hand: [lerp(0.66, 0.1, t), lerp(0.62, 1.08, t), -0.2],
        elbow: [0.4, -1, 0.2],
      }),
    prop: "benchDumbbells",
    yaw: -2.35,
    pitch: 0.46,
    tall: 1.35,
  },
  press: {
    at: (t) =>
      pose({
        ...OVER,
        foot: stance,
        bend: lerp(-0.06, 0, t),
        nod: -0.18 * Math.sin(t * Math.PI),
        // Up past the face first, then back over the head.
        hand: [
          lerp(0.29, 0.27, t),
          lerp(1.45, 2.11, t),
          lerp(0.17, -0.01, smooth((t - 0.45) / 0.55)),
        ],
        elbow: [0.75, -1, 0.25],
      }),
    prop: "bar",
    yaw: -0.45,
    tall: 2.28,
  },
  row: {
    at: (t) => {
      const p = pose({
        py: 0.83,
        pz: -0.2,
        pitch: 0.98,
        nod: -0.3,
        ...OVER,
        foot: [0.14, ANKLE, 0],
        knee: [0.25, 0, 1],
        elbow: [0.45, 1, -0.7],
      });
      const y = lerp(0.52, 0.86, t);
      const z = lerp(0.252, 0.13, t);
      return { ...p, hlx: 0.27, hly: y, hlz: z, hrx: -0.27, hry: y, hrz: z };
    },
    prop: "bar",
    yaw: -0.95,
  },
  pullup: {
    at: (t) =>
      pose({
        // Hangs behind the bar, and ends with the chin over it.
        py: lerp(0.98, 1.49, t),
        pz: lerp(-0.06, -0.14, smooth(t * 1.6)),
        pitch: lerp(0, -0.12, t),
        bend: lerp(0, -0.1, t),
        nod: lerp(0, -0.1, t),
        foot: [0.09, lerp(0.19, 0.72, t), lerp(-0.18, -0.34, t)],
        toe: 0.7,
        ...OVER,
        hand: [0.36, 2.09, 0.03],
        elbow: [1, -0.7, -0.25],
      }),
    prop: "high",
    yaw: Math.PI - 0.5,
    tall: 2.42,
  },
  /** A pull-up with both feet in a band. The legs stay in front, so the band never crosses the body. */
  bandpullup: {
    at: (t) =>
      pose({
        py: lerp(0.98, 1.49, t),
        pz: lerp(-0.06, -0.14, smooth(t * 1.6)),
        pitch: lerp(0, -0.05, t),
        bend: lerp(0, -0.1, t),
        nod: lerp(0, -0.1, t),
        foot: [0.09, lerp(0.21, 0.69, t), lerp(0.35, 0.3, t)],
        toe: 0.1,
        ...OVER,
        hand: [0.36, 2.09, 0.03],
        elbow: [1, -0.7, -0.25],
      }),
    prop: "band",
    yaw: Math.PI - 0.5,
    tall: 2.42,
  },
  /** Hangs from the bar and brings straight legs up. */
  hang: {
    at: (t) => {
      const a = lerp(-0.08, 1.5, t);
      return pose({
        py: 0.98,
        pz: lerp(0, -0.1, t),
        pitch: lerp(0, -0.2, t),
        bend: lerp(0, 0.35, t),
        foot: [0.08, 0.98 - Math.cos(a) * 0.82, Math.sin(a) * 0.82 - 0.1 * t],
        toe: lerp(0.7, -0.9, t),
        ...OVER,
        hand: [0.3, 2.09, 0.03],
        elbow: [1, -0.7, -0.25],
      });
    },
    prop: "high",
    yaw: -0.9,
    tall: 2.42,
    wide: 1.4,
  },
  /** Straight arms on two bars, down until the elbows are square, and up. */
  dip: {
    at: (t) =>
      pose({
        py: lerp(1.2, 0.94, t),
        pz: lerp(-0.02, -0.1, t),
        pitch: lerp(0.08, 0.32, t),
        nod: lerp(0, -0.15, t),
        foot: [0.08, lerp(0.52, 0.28, t), lerp(-0.42, -0.52, t)],
        toe: 0.9,
        ...NEUTRAL,
        thumb: [0, 0, 1],
        hand: [0.3, 1.08, 0.03],
        elbow: [0.35, 0.2, -1],
      }),
    prop: "parallel",
    yaw: 0.65,
    tall: 2.12,
  },
  /** Under a low bar on straight legs, chest up to it. */
  under: {
    at: (t) => {
      const a = lerp(0.27, 0.6, t);
      return pose({
        py: ANKLE + Math.sin(a) * 0.86,
        pz: 0.9 - Math.cos(a) * 0.86,
        pitch: a - HALF,
        nod: 0.1,
        foot: [0.09, ANKLE, 0.9],
        toe: -1,
        ...OVER,
        hand: [0.34, 1, -0.17],
        elbow: [0.8, -1, -0.3],
      });
    },
    prop: "low",
    yaw: -1.15,
    tall: 1.35,
  },
  pulldown: {
    at: (t) =>
      seated({
        pitch: lerp(-0.06, -0.2, t),
        ...OVER,
        hand: [lerp(0.4, 0.36, t), lerp(1.55, 1.1, t), lerp(0.05, 0.1, t)],
        elbow: [1, -0.8, -0.3],
      }),
    prop: "pulley",
    yaw: Math.PI - 0.55,
    tall: 1.7,
  },
  curl: {
    at: (t) => {
      const a = lerp(0.5, 2.4, t);
      return pose({
        ...UNDER,
        foot: stance,
        bend: lerp(0, -0.05, t),
        hand: [0.24, 1.14 - Math.cos(a) * 0.33, 0.01 + Math.sin(a) * 0.33],
        elbow: [0.15, -0.35, -1],
      });
    },
    prop: "bar",
    yaw: -0.6,
  },
  pushdown: {
    at: (t) => {
      const a = lerp(1.85, 0.15, t);
      return pose({
        pitch: 0.12,
        ...OVER,
        foot: stance,
        hand: [0.17, 1.14 - Math.cos(a) * 0.31, 0.15 + Math.sin(a) * 0.29],
        elbow: [0.2, -0.3, -1],
      });
    },
    prop: "handle",
    yaw: -0.75,
  },
  extension: {
    // Overhead triceps extension.
    at: (t) => {
      const a = lerp(2.3, 0.05, t);
      return pose({
        ...OVER,
        foot: stance,
        hand: [0.1, 1.72 + Math.cos(a) * 0.35, -0.02 - Math.sin(a) * 0.3],
        elbow: [0.35, 0.4, 1],
      });
    },
    prop: "handle",
    yaw: -0.9,
    tall: 2.1,
  },
  raise: {
    at: (t) => {
      const a = lerp(0.14, 1.52, t);
      return pose({
        ...NEUTRAL,
        foot: stance,
        hand: [0.2 + Math.sin(a) * 0.57, 1.41 - Math.cos(a) * 0.57, 0.07],
        elbow: [0.2, 0.25, -1],
      });
    },
    prop: "dumbbells",
    yaw: 0,
    wide: 1.85,
  },
  lunge: {
    at: (t) =>
      pose({
        ...NEUTRAL,
        py: lerp(0.9, 0.56, t),
        pz: 0.02,
        flx: 0.11,
        flz: 0.36,
        frx: -0.11,
        fry: heelUp(0, -0.45, 0.9)[1],
        frz: heelUp(0, -0.45, 0.9)[2],
        tr: 0.9,
        knee: [0.12, 0, 1],
        hand: [0.27, lerp(0.8, 0.46, t), 0.05],
      }),
    prop: "dumbbells",
    yaw: -1.0,
  },
  legext: {
    at: (t) =>
      seated({
        pitch: -0.22,
        foot: [0.13, lerp(0.14, 0.52, t), lerp(0.3, 0.68, t)],
        toe: lerp(0, -0.9, t),
        hand: [0.26, 0.55, -0.08],
        elbow: [0.6, 0, -1],
      }),
    prop: "seat",
    yaw: -0.95,
    tall: 1.5,
    wide: 1.85,
  },
  legcurl: {
    at: (t) => {
      // The knee stays on the pad and the shin swings around it.
      const a = lerp(0.12, 1.95, t);
      return pose({
        py: 0.58,
        pz: 0,
        pitch: HALF,
        nod: -0.35,
        foot: [0.12, 0.54 + Math.sin(a) * 0.42, -0.43 - Math.cos(a) * 0.42],
        knee: [0.05, -1, 0],
        toe: 1.6,
        ...NEUTRAL,
        thumb: [0, 0, 1],
        // Holding the sides of the pad.
        hand: [0.185, 0.385, 0.3],
        elbow: [1, 0.3, -0.5],
      });
    },
    prop: "bench",
    yaw: -1.2,
    tall: 1.2,
  },
  calf: {
    at: (t) =>
      pose({
        py: 0.945 + t * 0.075,
        ...NEUTRAL,
        foot: heelUp(0.12, 0, t * 0.62),
        toe: t * 0.62,
        hand: [0.27, 0.82 + t * 0.075, 0.04],
      }),
    prop: "dumbbells",
    yaw: -2.4,
  },
  crunch: {
    at: (t) => {
      const p = pose({
        py: 0.12,
        pz: 0.1,
        pitch: -HALF + 0.02,
        bend: lerp(0.05, 1.05, t),
        nod: lerp(0.1, 0.3, t),
        foot: [0.13, ANKLE, 0.62],
        knee: [0.15, 1, 0.3],
        thumb: [0, -1, 0],
        fingers: [-1, 0.3, 0],
        curl: 0.2,
        elbow: [1, 0.2, 0],
      });
      return hold(p, [0.13, 1.6, 0.02]);
    },
    prop: null,
    yaw: -1.15,
    tall: 1.0,
  },
  plank: {
    at: (t) =>
      pose({
        py: 0.235 + t * 0.006,
        pz: 0.035,
        pitch: 1.4,
        nod: -0.2,
        foot: heelUp(0.1, -0.98, 1.3),
        toe: 1.3,
        knee: [0, -1, 0.2],
        thumb: [0, 1, 0],
        fingers: [-0.2, 0, 1],
        curl: 1.05,
        hand: [0.15, 0.045, 0.825],
        elbow: [0.25, -1, -0.2],
      }),
    prop: null,
    yaw: -1.15,
    tall: 0.95,
    seconds: 3.4,
  },
  pushup: {
    at: (t) =>
      pose({
        py: lerp(0.4, 0.2, t),
        pz: lerp(0, 0.04, t),
        pitch: lerp(1.28, 1.52, t),
        nod: -0.25,
        foot: heelUp(0.1, -0.98, 1.3),
        toe: 1.3,
        knee: [0, -1, 0.2],
        ...FLAT,
        hand: [0.3, 0.002, 0.46],
        elbow: [0.9, 0.4, -0.7],
      }),
    prop: null,
    yaw: -1.05,
    tall: 0.95,
  },
  thrust: {
    at: (t) =>
      pose({
        py: lerp(0.165, 0.42, t),
        pz: 0.05,
        pitch: lerp(-HALF, -HALF - 0.5, t),
        bend: lerp(0, 0.1, t),
        nod: 0.2,
        foot: [0.15, ANKLE, 0.58],
        knee: [0.2, 1, 0.3],
        ...FLAT,
        hand: [0.3, 0.012, 0.02],
      }),
    prop: null,
    yaw: -1.15,
    tall: 1.0,
  },
  twist: {
    at: (t) => {
      const p = seated({
        py: 0.14,
        pitch: -0.5,
        twist: lerp(-0.8, 0.8, t),
        foot: [0.09, 0.22, 0.6],
        knee: [0.1, 1, 0.4],
        thumb: [0, 1, 0.2],
        curl: 0.7,
        elbow: [0.6, -0.6, 0],
      });
      return hold(p, [0.05, 1.22, 0.32]);
    },
    prop: null,
    yaw: -0.5,
    tall: 1.05,
  },
  carry: {
    at: (t) =>
      pose({
        ...NEUTRAL,
        py: 0.945 + t * 0.012,
        hand: [0.27, 0.82 + t * 0.03, 0.03],
      }),
    prop: "dumbbells",
    yaw: -0.4,
    seconds: 2,
  },
  run: {
    at: (t) => {
      const a = t * Math.PI * 2;
      const s = Math.sin(a);
      const c = Math.cos(a);
      return pose({
        // Highest in mid-stride, with both feet off the floor.
        py: 0.925 + Math.abs(s) * 0.045,
        pitch: 0.13,
        twist: s * 0.16,
        flx: 0.09,
        fly:
          ANKLE +
          Math.max(0, c) * 0.24 +
          Math.max(0, -s) ** 2 * 0.15 +
          Math.max(0, s) ** 2 * 0.05,
        flz: s * 0.36,
        frx: -0.09,
        fry:
          ANKLE +
          Math.max(0, -c) * 0.24 +
          Math.max(0, s) ** 2 * 0.15 +
          Math.max(0, -s) ** 2 * 0.05,
        frz: -s * 0.36,
        tl: Math.max(0, -s) * 0.7,
        tr: Math.max(0, s) * 0.7,
        thumb: [-0.25, 1, 0.3],
        curl: 1.05,
        hlx: 0.21,
        hly: 1.14 - s * 0.08,
        hlz: 0.14 - s * 0.28,
        hrx: -0.21,
        hry: 1.14 + s * 0.08,
        hrz: 0.14 + s * 0.28,
        elbow: [0.4, -0.3, -1],
      });
    },
    prop: null,
    yaw: -0.8,
    cycle: true,
    seconds: 0.85,
  },
  /** A record. */
  cheer: {
    at: (t) =>
      pose({
        py: 0.92 + t * 0.09,
        fly: heelUp(0, 0, t * 0.5)[1],
        fry: heelUp(0, 0, t * 0.5)[1],
        flz: heelUp(0, 0, t * 0.5)[2],
        frz: heelUp(0, 0, t * 0.5)[2],
        tl: t * 0.5,
        tr: t * 0.5,
        bend: -0.16,
        nod: -0.22,
        thumb: [-1, 0, 0],
        curl: 1.15,
        hand: [lerp(0.38, 0.45, t), lerp(1.76, 1.9, t), 0.05],
        elbow: [1, -0.2, -0.1],
        flx: 0.19,
        frx: -0.19,
      }),
    prop: null,
    yaw: 0,
    tall: 2.12,
    seconds: 0.7,
  },
  /** Right hand up, waiting for a high five. */
  offer: {
    at: (t) =>
      pose({
        lean: -0.05,
        hlx: 0.262,
        hly: 0.835,
        hlz: 0.06,
        hrx: -0.36,
        hry: 1.66 + t * 0.025,
        hrz: 0.27,
        grx: 1,
        gry: 0,
        grz: 0,
        wrx: 0.05,
        wry: 1,
        wrz: 0,
        cr: 0,
        erx: -0.7,
        ery: -1,
        erz: 0,
        foot: [0.14, ANKLE, 0],
      }),
    prop: null,
    yaw: 0,
    tall: 2,
    seconds: 1.6,
  },
  /** The high five itself, up to where the hands meet. */
  five: {
    at: (t) =>
      pose({
        lean: -0.1,
        twist: 0.3 * t,
        hlx: 0.262,
        hly: 0.835,
        hlz: 0.06,
        hrx: -0.34,
        hry: lerp(1.5, 1.68, t),
        hrz: lerp(0.05, 0.46, t),
        grx: 1,
        gry: 0,
        grz: 0,
        wrx: 0.05,
        wry: 1,
        wrz: 0,
        cr: 0,
        erx: -0.8,
        ery: -1,
        erz: 0,
        foot: [0.14, ANKLE, 0],
        frz: 0.12 * t,
      }),
    prop: null,
    yaw: 0,
    tall: 2,
    seconds: 0.5,
    once: true,
  },
} satisfies Record<string, Move>;

export type MoveName = keyof typeof MOVES;
export const moveOf = (name: MoveName): Move => MOVES[name];

/** Slow down, a beat at the bottom, drive up. Reads as lifting, not bobbing. */
export function repCurve(u: number): number {
  const x = u - Math.floor(u);
  if (x < 0.42) return smooth(x / 0.42);
  if (x < 0.5) return 1;
  if (x < 0.78) return 1 - smooth((x - 0.5) / 0.28);
  return 0;
}

const RULES: [RegExp, MoveName][] = [
  [/swing/, "swing"],
  // Nothing here looks like a stretch, and a barbell in one would be wrong.
  [/stretch|\bpose\b|\bsmr\b|foam roll/, "idle"],
  [/shrug/, "carry"],
  [/plank|hold|l-sit|hollow/, "plank"],
  [/(internal|external) rotation|rear delt|\b(reverse|back)\b.*\bfly/, "raise"],
  [/flye/, "fly"],
  [/russian twist|twist|woodchop|pallof|rotation/, "twist"],
  [/\bhanging\b|raise on parallel bars/, "hang"],
  [/(?<!jerk )\bdips?\b(?! squat)/, "dip"],
  [/step[- ]?ups?\b/, "lunge"],
  [
    /crunch|sit-?up|leg raise|knee raise|ab roller|rollout|v-up|jackknife|air bike/,
    "crunch",
  ],
  [/push[- ]?up/, "pushup"],
  [/calf|calves/, "calf"],
  [/lunge|split squat|step[- ]?ups?\b|pistol/, "lunge"],
  [/leg extension|leg press/, "legext"],
  [/leg curl|hamstring curl|nordic|ham raise/, "legcurl"],
  [/squat|thruster|wall sit/, "squat"],
  [/(?<!bag )thrust|bridge|hip raise|kickback.*glute|glute kick/, "thrust"],
  [
    /romanian|stiff|straight-leg|good morning|hyperextension|back extension|pull through/,
    "hinge",
  ],
  [/deadlift|clean|snatch/, "deadlift"],
  [/pull[- ]?ups?\b|(?<!to )\bchins?\b|muscle[- ]?up/, "pullup"],
  [/pulldown|pull-down/, "pulldown"],
  [/pushdown|push-down|kickback/, "pushdown"],
  [
    /skull|triceps? ext|french press|overhead (ext|tricep)|triceps press/,
    "extension",
  ],
  [/fly|pec deck|crossover(?!.*\((legs|glutes)\))|butterfly|pullover/, "fly"],
  [
    /bench press|chest press|floor press|(grip|jm|board).* press|(jm|board) press/,
    "bench",
  ],
  [/military|shoulder press|overhead press|arnold|push press|jerk/, "press"],
  [
    /lateral(?! box| hop| bound)|(side|front|shoulder).*raise|face pull|upright/,
    "raise",
  ],
  [/(?<!back )curl/, "curl"],
  [/\braises?\b/, "raise"],
  [/(inverted|bodyweight|suspended).* row/, "under"],
  [/\brow/, "row"],
  [/carry|walk|farmer/, "carry"],
  [
    /\brun|jog|sprint|bike|cycling|elliptical|treadmill|skip|jump|stair|cardio/,
    "run",
  ],
];
const BY_MUSCLE: Record<string, MoveName> = {
  abdominals: "crunch",
  abductors: "lunge",
  adductors: "squat",
  biceps: "curl",
  calves: "calf",
  chest: "bench",
  forearms: "curl",
  glutes: "thrust",
  hamstrings: "hinge",
  lats: "pulldown",
  lower_back: "hinge",
  middle_back: "row",
  neck: "carry",
  quadriceps: "squat",
  shoulders: "press",
  traps: "carry",
  triceps: "pushdown",
};

/** Your own weight, by names that mean something else with equipment. */
const OWN_RULES: [RegExp, MoveName][] = [
  [/mountain climber|spider crawl/, "plank"],
  [/burpee|push[- ]?ups? to side plank/, "pushup"],
  [/bent-knee hip raise/, "crunch"],
  [/flutter kick.*\(glutes\)/, "flutter"],
  [/(kickback|leg lift).*\(glutes\)/, "kickback"],
  [/hamstring slide/, "thrust"],
  [/rope climb|london bridge/, "pullup"],
  [/\brows?\b/, "under"],
  [
    /\bhops?\b|bound\b|leap|quick step|shuffle|butt kick|cone|sprint|stride|start technique|wall drill|arm drill|claw series/,
    "run",
  ],
];
/** Without equipment, a lift is one of these. The rest need something to push or pull. */
const OWN_MOVES = new Set<MoveName>([
  "airhinge",
  "airsquat",
  "calf",
  "crunch",
  "dip",
  "flutter",
  "hang",
  "idle",
  "kickback",
  "legcurl",
  "lunge",
  "plank",
  "pullup",
  "pushup",
  "raise",
  "run",
  "thrust",
  "twist",
  "under",
]);
const OWN_BY_MUSCLE: Record<string, MoveName> = {
  abdominals: "crunch",
  abductors: "lunge",
  adductors: "lunge",
  biceps: "pullup",
  calves: "calf",
  chest: "pushup",
  forearms: "pullup",
  glutes: "thrust",
  hamstrings: "airhinge",
  lats: "pullup",
  lower_back: "airhinge",
  middle_back: "under",
  quadriceps: "airsquat",
  shoulders: "pushup",
  traps: "pullup",
  triceps: "pushup",
};

const LEGS = new Set(["quadriceps", "abductors", "adductors"]);

/** The name to look for, with the muscle where that decides. */
function named(
  exercise: Pick<ExerciseItem, "name" | "primaryMuscles">,
): string {
  const main = exercise.primaryMuscles[0] ?? "";
  // "Kickback" and "crossover" are arm lifts or leg lifts. The muscle tells which.
  const part =
    main === "glutes" ? " (glutes)" : LEGS.has(main) ? " (legs)" : "";
  return exercise.name.toLowerCase() + part;
}

type Named = Pick<ExerciseItem, "name" | "primaryMuscles" | "kind">;

function byName(exercise: Named): MoveName | null {
  if (exercise.kind === "distanceDuration") return "run";
  const name = named(exercise);
  return RULES.find(([rule]) => rule.test(name))?.[1] ?? null;
}

/** The move that looks like an exercise: by its name, then its main muscle, then its kind. */
export function moveFor(exercise: Named | null | undefined): MoveName {
  if (!exercise) return "idle";
  return (
    byName(exercise) ?? BY_MUSCLE[exercise.primaryMuscles[0] ?? ""] ?? "idle"
  );
}

/** `move` without a bar, a bench press or a machine, if it has a form like that. */
function withoutWeight(move: MoveName): MoveName | null {
  if (move === "squat") return "airsquat";
  if (move === "hinge") return "airhinge";
  return OWN_MOVES.has(move) ? move : null;
}

function ownByName(exercise: Named): MoveName | null {
  const name = named(exercise);
  const own = OWN_RULES.find(([rule]) => rule.test(name))?.[1];
  if (own) return own;
  const move = byName(exercise);
  return move && withoutWeight(move);
}

/** The same for a lift with your own weight. */
export function ownMoveFor(exercise: Named): MoveName {
  return (
    ownByName(exercise) ??
    withoutWeight(moveFor(exercise)) ??
    OWN_BY_MUSCLE[exercise.primaryMuscles[0] ?? ""] ??
    "idle"
  );
}

/** Names that say enough to show, but not enough to pick a move over their muscle in a workout. */
const SHOWN_RULES: [RegExp, string, MoveName][] = [
  [/(standing|kettlebell|see-?saw).* press/, "shoulders", "press"],
  [/(incline|decline).* press/, "chest", "bench"],
  [/rack pull/, "lower_back", "deadlift"],
];
/** These moves cover many exercises that look different. Only these look like them. */
const LIKE: Partial<Record<MoveName, RegExp>> = {
  plank: /^(?!.*(side|reverse|copenhagen)).*plank/,
  raise:
    /^(?!.*(seated|machine|lying|rear|incline|bent over)).*(lateral raise|side laterals?$)/,
  run: /\brunning|runner|shuttle runs|jogging|\bsprints\b|cone sprint|fast skipping|butt kick|\b(run|jog|sprint)$/,
  twist: /^(?!.*cable).*(russian|plate) twist/,
};
/** The names say these moves, but you'd be in another position or move something else. */
const UNLIKE: Partial<Record<MoveName, RegExp>> = {
  airhinge: /hyperextension/,
  airsquat: /kneeling|(single|one)[- ]leg/,
  bench:
    /standing|cable|leverage|floor|close-grip dumbbell|^(?!.*smith).*machine/,
  calf: /seated|press|donkey|reverse/,
  carry: /monster|overhead|middle back|yoke/,
  crunch:
    /^(front|rear|side) |gorilla|roller|rollout|cable|rope|machine|suspended|leg raise|reverse crunch|hip raise/,
  curl: /wrist|finger|lying|prone|high cable|overhead|seated|incline|preacher|concentration|spider|machine/,
  deadlift: /^(?!.*(deadlift|pull)).*(clean|snatch)|(single|one)[- ]leg/,
  dip: /bench|machine/,
  extension:
    /seated|lying|incline|decline|bent-over|skull|kneeling|low cable|machine|pronated|supinated|cable one arm|halo|sled/,
  fly: /crossover|butterfly|bodyweight|pullover|machine|pec deck/,
  hang: /good morning|parallel bars/,
  hinge: /seated|hyperextension|(single|one)[- ]leg/,
  kickback: /glute kickback/,
  legcurl: /ham raise|standing|seated|ball/,
  legext: /leg press/,
  lunge: /turkish|side split|pistol/,
  // You sit for a shoulder press unless its name says otherwise.
  press:
    /jerk|seated|leverage|^(?!.*smith).*machine|^(?!.*(standing|one[- ]arm|cable|kettlebell|band)).*(shoulder press|arnold)/,
  pulldown: /straight-arm/,
  pullup: /rope climb|london|scapular|muscle[- ]?up/,
  pushdown: /kickback|incline/,
  pushup: /handstand|burpee|side plank/,
  row: /shotgun|seated|lying|kneeling|incline|leverage|renegade|elevated|low pulley|rear-delt|sled/,
  run: /leg butt kick|prowler|bench|hop|aqua|elliptical|spin|stair|kayak|bik(e|ing)|cycl|\brow(ing|er)?\b|swim|\bski(ing|erg)?\b|sled|\berg\b/,
  squat:
    /(single|one)[- ]leg|turkish|kneeling|lying|overhead|hack|jefferson|jerk|sissy|thruster/,
  swing: /sledgehammer|vertical/,
  thrust: /side bridge|kickback|hip raise|slide/,
  under: /mid row/,
};

/**
 * The move for showing how an exercise goes, next to its instructions. Null
 * when its name doesn't say, or when the closest move is too far from it.
 */
export function shownMoveFor(exercise: Named, rig: Rig): MoveName | null {
  const name = exercise.name.toLowerCase();
  const main = exercise.primaryMuscles[0];
  const move =
    (rig.kind === "body" ? ownByName(exercise) : byName(exercise)) ??
    SHOWN_RULES.find(([rule, m]) => m === main && rule.test(name))?.[2];
  if (!move || UNLIKE[move]?.test(name)) return null;
  return (LIKE[move]?.test(name) ?? true) ? move : null;
}

/** Whether someone is down on the floor or a bench, so wide and not tall. */
export const isLow = (move: MoveName) => (moveOf(move).tall ?? 2) < 1.4;

/** The same lift with a band to help, when the weight is help and nothing else gives it. */
export const helpedMove = (move: MoveName, rig: Rig, grams: number) =>
  move === "pullup" && rig.kind === "body" && grams < 0 ? "bandpullup" : move;

export type Tool = "bar" | "dumbbells" | "kettlebells" | "none";

/** A press or a curl looks the same with a bar, dumbbells or kettlebells, so the exercise's equipment decides. */
export function toolFor(rig: Rig): Tool {
  if (rig.kind === "bar") return "bar";
  if (rig.kind === "pick" && rig.shape === "dumbbell") return "dumbbells";
  if (rig.kind === "pick" && rig.shape === "kettlebell") return "kettlebells";
  return "none";
}

export function swapTool(prop: Prop, tool: Tool | undefined): Prop {
  const bench = prop === "benchBar" || prop === "benchDumbbells";
  if (!tool || !(bench || prop === "bar" || prop === "dumbbells")) return prop;
  if (tool === "none") return bench ? "bench" : null;
  if (tool === "bar") return bench ? "benchBar" : "bar";
  if (bench) return "benchDumbbells";
  return tool;
}
