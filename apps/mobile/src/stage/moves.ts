// How a body moves for each kind of lift. A move is a pose for every point of
// a rep: t = 0 is where the rep starts, t = 1 is the far end of it.
import type { ExerciseItem } from "@lite/core";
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
  | "bench"
  | "benchBar"
  | "benchDumbbells"
  | "seat"
  | "pulley"
  | "high"
  | "kettlebell"
  | null;

export interface Move {
  /** Pose at `t` (0..1). `cycle` moves (running) get a free-running phase instead. */
  at(t: number): Pose;
  prop: Prop;
  /** The turn that shows the lift best, in radians. */
  yaw: number;
  /** How far up the figure reaches, so the camera can frame it. */
  tall?: number;
  /** Runs around instead of back and forth. */
  cycle?: boolean;
  /** Seconds for one rep. */
  seconds?: number;
}

const HALF = Math.PI / 2;

/** A point fixed to the chest, for a bar on the back or hands on the head. */
function onChest(p: Pose, at: Vec3): Vec3 {
  const pelvis = euler([p.px, p.py, p.pz], p.pitch, p.yaw, p.roll);
  const spine = multiply(
    new Float32Array(16),
    pelvis,
    euler([0, 0.1, 0], p.bend / 2, p.twist / 2, p.lean / 2),
  );
  const chest = multiply(
    new Float32Array(16),
    spine,
    euler([0, 0.14, 0], p.bend / 2, p.twist / 2, p.lean / 2),
  );
  return transform(chest, v3.sub(at, [0, 1.19, 0]));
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

const stance: Vec3 = [0.17, ANKLE, 0.02];

const lying = (t: Partial<Parameters<typeof pose>[0]>): Pose =>
  pose({
    py: 0.52,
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
        hand: [0.285, 0.845 + t * 0.004, 0.07],
        elbow: [0.5, 0, -1],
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
        hand: [0.175, 0.985, 0.045],
        elbow: [1, 0, -0.35],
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
        foot: stance,
        knee: [0.55, 0, 1],
        elbow: [0.35, -1, -0.45],
      });
      return hold(p, [0.33, 1.43, -0.075]);
    },
    prop: "bar",
    yaw: -0.75,
  },
  hinge: {
    at: (t) => {
      const p = pose({
        py: lerp(0.94, 0.82, t),
        pz: lerp(0, -0.22, t),
        pitch: lerp(0, 1.12, t),
        bend: lerp(0, 0.05, t),
        nod: lerp(0, -0.35, t),
        foot: [0.13, ANKLE, 0],
        knee: [0.25, 0, 1],
        elbow: [0.4, 0, -1],
      });
      const y = lerp(0.845, 0.4, t);
      return {
        ...p,
        hlx: 0.24,
        hly: y,
        hlz: 0.1,
        hrx: -0.24,
        hry: y,
        hrz: 0.1,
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
        hand: [lerp(0.3, 0.36, t), lerp(1.1, 0.74, t), lerp(-0.24, -0.13, t)],
        elbow: [1, -0.7, 0.45],
      }),
    prop: "benchBar",
    yaw: -1.05,
    tall: 1.35,
  },
  fly: {
    at: (t) =>
      lying({
        hand: [lerp(0.66, 0.1, t), lerp(0.62, 1.08, t), -0.2],
        elbow: [0.4, -1, 0.2],
      }),
    prop: "benchDumbbells",
    yaw: -0.8,
    tall: 1.35,
  },
  press: {
    at: (t) =>
      pose({
        foot: stance,
        bend: lerp(-0.06, 0, t),
        hand: [lerp(0.29, 0.27, t), lerp(1.46, 1.99, t), lerp(0.13, 0.0, t)],
        elbow: [0.75, -1, 0.25],
      }),
    prop: "bar",
    yaw: -0.45,
    tall: 2.12,
  },
  row: {
    at: (t) => {
      const p = pose({
        py: 0.83,
        pz: -0.2,
        pitch: 0.98,
        nod: -0.3,
        foot: [0.14, ANKLE, 0],
        knee: [0.25, 0, 1],
        elbow: [0.45, 1, -0.7],
      });
      const y = lerp(0.52, 0.86, t);
      const z = lerp(0.24, 0.1, t);
      return { ...p, hlx: 0.27, hly: y, hlz: z, hrx: -0.27, hry: y, hrz: z };
    },
    prop: "bar",
    yaw: -0.95,
  },
  pullup: {
    at: (t) =>
      pose({
        py: lerp(1.05, 1.36, t),
        pz: lerp(0, -0.05, t),
        bend: lerp(0, -0.16, t),
        nod: lerp(0, -0.25, t),
        foot: [0.09, lerp(0.21, 0.56, t), lerp(-0.12, -0.24, t)],
        toe: 0.7,
        hand: [0.36, 2.08, 0.03],
        elbow: [1, -0.7, -0.25],
      }),
    prop: "high",
    yaw: Math.PI - 0.5,
    tall: 2.2,
  },
  pulldown: {
    at: (t) =>
      seated({
        pitch: lerp(-0.06, -0.2, t),
        hand: [lerp(0.4, 0.36, t), lerp(1.55, 1.1, t), lerp(0.05, 0.1, t)],
        elbow: [1, -0.8, -0.3],
      }),
    prop: "pulley",
    yaw: Math.PI - 0.55,
    tall: 1.7,
  },
  curl: {
    at: (t) => {
      const a = lerp(0.12, 2.35, t);
      return pose({
        foot: stance,
        bend: lerp(0, -0.05, t),
        hand: [0.24, 1.13 - Math.cos(a) * 0.31, 0.02 + Math.sin(a) * 0.31],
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
        foot: stance,
        hand: [0.17, 1.14 - Math.cos(a) * 0.31, 0.1 + Math.sin(a) * 0.31],
        elbow: [0.2, -0.3, -1],
      });
    },
    prop: null,
    yaw: -0.75,
  },
  extension: {
    // Overhead triceps extension.
    at: (t) => {
      const a = lerp(2.3, 0.05, t);
      return pose({
        foot: stance,
        hand: [0.1, 1.68 + Math.cos(a) * 0.31, -0.02 - Math.sin(a) * 0.3],
        elbow: [0.35, 0.4, 1],
      });
    },
    prop: null,
    yaw: -0.9,
    tall: 2.1,
  },
  raise: {
    at: (t) => {
      const a = lerp(0.14, 1.52, t);
      return pose({
        foot: stance,
        hand: [0.2 + Math.sin(a) * 0.57, 1.41 - Math.cos(a) * 0.57, 0.07],
        elbow: [0.2, 0.25, -1],
      });
    },
    prop: "dumbbells",
    yaw: 0,
  },
  lunge: {
    at: (t) =>
      pose({
        py: lerp(0.9, 0.56, t),
        pz: 0.02,
        flx: 0.11,
        flz: 0.36,
        frx: -0.11,
        frz: -0.42,
        fry: 0.16,
        tr: 0.85,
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
  },
  legcurl: {
    at: (t) =>
      pose({
        py: 0.56,
        pz: 0,
        pitch: HALF,
        nod: -0.35,
        foot: [0.12, lerp(0.55, 0.92, t), lerp(-0.84, -0.42, t)],
        knee: [0.05, -1, 0],
        toe: 1.6,
        hand: [0.24, 0.36, 0.62],
        elbow: [1, -0.4, 0],
      }),
    prop: "bench",
    yaw: -1.2,
    tall: 1.2,
  },
  calf: {
    at: (t) =>
      pose({
        py: 0.945 + t * 0.075,
        foot: [0.12, ANKLE + t * 0.075, 0],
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
        py: 0.37 + t * 0.006,
        pitch: 1.33,
        nod: -0.2,
        foot: [0.1, 0.1, -0.8],
        toe: 1.25,
        knee: [0, -1, 0.2],
        hand: [0.2, 0.05, 0.62],
        elbow: [0.6, 0, -1],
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
        pitch: lerp(1.28, 1.52, t),
        nod: -0.25,
        foot: [0.1, 0.1, -0.8],
        toe: 1.25,
        knee: [0, -1, 0.2],
        hand: [0.3, 0.04, 0.42],
        elbow: [0.9, 0.4, -0.7],
      }),
    prop: null,
    yaw: -1.05,
    tall: 0.95,
  },
  thrust: {
    at: (t) =>
      pose({
        py: lerp(0.14, 0.42, t),
        pz: 0.05,
        pitch: lerp(-HALF, -HALF - 0.5, t),
        bend: lerp(0, 0.1, t),
        nod: 0.2,
        foot: [0.15, ANKLE, 0.58],
        knee: [0.2, 1, 0.3],
        hand: [0.34, 0.05, 0.1],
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
      pose({ py: 0.945 + t * 0.012, hand: [0.27, 0.82 + t * 0.03, 0.03] }),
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
        py: 0.93 + Math.abs(c) * 0.03,
        pitch: 0.13,
        twist: s * 0.16,
        flx: 0.09,
        fly: ANKLE + Math.max(0, c) * 0.24,
        flz: s * 0.36,
        frx: -0.09,
        fry: ANKLE + Math.max(0, -c) * 0.24,
        frz: -s * 0.36,
        tl: Math.max(0, -s) * 0.7,
        tr: Math.max(0, s) * 0.7,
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
        fly: ANKLE + t * 0.07,
        fry: ANKLE + t * 0.07,
        tl: t * 0.5,
        tr: t * 0.5,
        bend: -0.16,
        nod: -0.22,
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
        hlx: 0.285,
        hly: 0.85,
        hlz: 0.07,
        hrx: -0.36,
        hry: 1.66 + t * 0.025,
        hrz: 0.27,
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
  /** The slap itself. */
  five: {
    at: (t) =>
      pose({
        lean: -0.1,
        twist: 0.3 * t,
        hlx: 0.285,
        hly: 0.85,
        hlz: 0.07,
        hrx: -0.34,
        hry: lerp(1.5, 1.68, t),
        hrz: lerp(0.05, 0.46, t),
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
  [/plank|hold|l-sit|hollow/, "plank"],
  [/russian twist|twist|woodchop|pallof|rotation/, "twist"],
  [
    /crunch|sit-?up|leg raise|knee raise|ab roller|rollout|v-up|jackknife|air bike/,
    "crunch",
  ],
  [/push-?up/, "pushup"],
  [/calf|calves/, "calf"],
  [/lunge|split squat|step-?up|pistol/, "lunge"],
  [/leg extension|leg press|hack/, "legext"],
  [/leg curl|hamstring curl|nordic|ham raise/, "legcurl"],
  [/thrust|bridge|kickback.*glute|glute kick/, "thrust"],
  [
    /deadlift|good morning|hyperextension|back extension|pull through|clean|snatch/,
    "hinge",
  ],
  [/squat|thruster|wall sit/, "squat"],
  [/pull-?up|chin-?up|muscle up/, "pullup"],
  [/pulldown|pull-down/, "pulldown"],
  [/pushdown|push-down|kickback/, "pushdown"],
  [/skull|triceps? ext|french press|overhead ext|triceps press/, "extension"],
  [/fly|flye|pec deck|crossover|butterfly|pullover/, "fly"],
  [/bench press|chest press|floor press|dip/, "bench"],
  [/military|shoulder press|overhead press|arnold|push press|jerk/, "press"],
  [/lateral|side raise|front raise|rear delt|face pull|upright/, "raise"],
  [/curl/, "curl"],
  [/row/, "row"],
  [/shrug|carry|walk|farmer/, "carry"],
  [
    /run|jog|sprint|bike|cycling|elliptical|treadmill|skip|jump|stair|cardio/,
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

/** The move that looks like an exercise: by its name, then its main muscle, then its kind. */
export function moveFor(
  exercise:
    | Pick<ExerciseItem, "name" | "primaryMuscles" | "kind">
    | null
    | undefined,
): MoveName {
  if (!exercise) return "idle";
  if (exercise.kind === "distanceDuration") return "run";
  const name = exercise.name.toLowerCase();
  for (const [rule, move] of RULES) if (rule.test(name)) return move;
  return BY_MUSCLE[exercise.primaryMuscles[0] ?? ""] ?? "idle";
}

type Tool = "bar" | "dumbbells" | "none";

/** A press or a curl looks the same with a bar or with dumbbells, so the exercise's equipment decides. */
export function toolFor(equipment: string | null): Tool | undefined {
  if (equipment === "barbell" || equipment === "ez_bar") return "bar";
  if (equipment === "dumbbell") return "dumbbells";
  if (equipment === "kettlebell") return undefined;
  return "none";
}

export function swapTool(prop: Prop, tool: Tool | undefined): Prop {
  const bench = prop === "benchBar" || prop === "benchDumbbells";
  if (!tool || !(bench || prop === "bar" || prop === "dumbbells")) return prop;
  if (tool === "none") return bench ? "bench" : null;
  if (tool === "bar") return bench ? "benchBar" : "bar";
  return bench ? "benchDumbbells" : "dumbbells";
}
