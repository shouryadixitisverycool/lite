// What a played motion gets wrong, in millimetres and degrees.

import type { Pose } from "../../src/stage/body";
import type { Figure } from "../../src/stage/body/figure-data";
import { type Vec3, v3 } from "../../src/stage/math";
import type { Form, Motion } from "../../src/stage/motion/format";
import { BENCH, PULLUP_BAR, poseAt } from "../../src/stage/motion/play";
import { BACK, BAR, HIGH_BAR, lowest, PLATE, SEATED } from "./fit";
import { insideOf, jointsOf, type Part, skinOf } from "./skin";

export interface Errors {
  /** Hands off the bar, or along it. */
  hands: number;
  /** An ankle that moves while its foot stands. */
  slide: number;
  /** The lowest skin of a standing foot against the floor: under it and over it. */
  floorIn: number;
  floorGap: number;
  /** The back over the bench and into it. */
  backGap: number;
  backIn: number;
  /** Buttocks and thighs into the bench. */
  seatIn: number;
  /** The bar into the body, hands and forearms left out. */
  bar: number;
  /** Dumbbells into the body. */
  bells: number;
  /** Hands and forearms into the trunk or legs. */
  arms: number;
  /** A plate under the floor. */
  plate: number;
  /** The chest's gap to the bar at its lowest. */
  chestGap: number;
  /** How far a thigh, shin, upper arm or forearm turned from the source, at worst and on average. */
  legs: number;
  arm: number;
  fore: number;
  mean: number;
  /** The most a joint bends off its path over a sixtieth of a rep, against the most the source does. 1 is as smooth. */
  rough: number;
}

const SOLID = new Set<Part>(["trunk", "blade", "leg", "foot"]);
const NEAR_BAR = new Set<Part>([...SOLID, "arm"]);
/** How deep a point is, by stepping out of the solid in the nearest of a few directions. */
function depthOf(
  inside: (x: number, y: number, z: number) => boolean,
  p: Vec3,
): number {
  if (!inside(...p)) return 0;
  for (let d = 0.002; d < 0.12; d += 0.002)
    for (let a = 0; a < 8; a++) {
      const t = (a / 8) * Math.PI * 2;
      if (!inside(p[0], p[1] + Math.cos(t) * d, p[2] + Math.sin(t) * d))
        return d;
    }
  return 0.12;
}

export function measure(
  motion: Motion,
  form: Form,
  figure: Figure,
  /** The source's own directions: thigh, shin, foot, upper arm, forearm of the left side. */
  source: readonly Float32Array[],
  frames = 60,
  poses: (u: number) => Pose = (u) => poseAt(motion, form, figure, u),
): Errors {
  const e: Errors = {
    hands: 0,
    slide: 0,
    floorIn: 0,
    floorGap: 0,
    backGap: 0,
    backIn: 0,
    seatIn: 0,
    bar: 0,
    bells: 0,
    arms: 0,
    plate: 0,
    chestGap: Infinity,
    legs: 0,
    arm: 0,
    fore: 0,
    mean: 0,
    rough: 0,
  };
  const up = (k: keyof Errors, metres: number) => {
    e[k] = Math.max(e[k], metres * 1000);
  };
  let stood: Record<string, Vec3> | null = null;
  const trail: Vec3[][] = [];
  const theirs: Vec3[][] = [];
  let sum = 0;
  let many = 0;
  for (let i = 0; i < frames; i++) {
    const u = i / frames;
    const p = poses(u);
    const skin = skinOf(p, figure);
    const { rig } = skin;
    const [l, r] = [jointsOf(rig, figure, 1), jointsOf(rig, figure, -1)];
    const to = (a: Vec3, b: Vec3) => v3.norm(v3.sub(b, a));
    trail.push([
      to(l.hip, l.knee),
      to(l.knee, l.ankle),
      to(l.shoulder, l.elbow),
      to(l.elbow, l.wrist),
    ]);
    up("hands", v3.len(v3.sub(rig.handL, [p.hlx, p.hly, p.hlz])));
    up("hands", v3.len(v3.sub(rig.handR, [p.hrx, p.hry, p.hrz])));
    if (motion.stand !== "bar") {
      stood ??= { l: l.ankle, r: r.ankle };
      up("slide", v3.len(v3.sub(l.ankle, stood.l as Vec3)));
      up("slide", v3.len(v3.sub(r.ankle, stood.r as Vec3)));
      let low = Infinity;
      for (let v = 0; v < skin.count; v++)
        if (skin.parts[v] === "foot")
          low = Math.min(low, skin.at[v * 3 + 1] as number);
      up("floorIn", -low);
      up("floorGap", low);
    }
    if (motion.stand === "bench") {
      const low = lowest(skin, BACK);
      up("backGap", low - BENCH.top);
      up("backIn", BENCH.top - low);
      up("seatIn", BENCH.top - lowest(skin, SEATED));
    }
    // Directions against the source's, at the nearest of its steps.
    const f = u * source.length;
    const [ra, rb] = [0, 1].map(
      (k) => source[(Math.floor(f) + k) % source.length],
    ) as [Float32Array, Float32Array];
    const way = (k: number): Vec3 =>
      v3.norm(
        [0, 1, 2].map(
          (d) =>
            (ra[k + d] as number) * (1 - (f % 1)) +
            (rb[k + d] as number) * (f % 1),
        ) as Vec3,
      );
    theirs.push([8, 11, 17, 20].map(way));
    for (const [a, b, k] of [
      [l.hip, l.knee, 8],
      [l.knee, l.ankle, 11],
      [l.shoulder, l.elbow, 17],
      [l.elbow, l.wrist, 20],
    ] as const) {
      const cos = v3.dot(v3.norm(v3.sub(b, a)), way(k));
      const deg = (Math.acos(Math.min(1, cos)) * 180) / Math.PI;
      const limb = k < 17 ? "legs" : k === 17 ? "arm" : "fore";
      e[limb] = Math.max(e[limb], deg);
      sum += deg;
      many++;
    }
    const inside = insideOf(skin, SOLID);
    const bar = motion.hands !== "free";
    if (bar) {
      const radius = motion.hands === "fixed" ? HIGH_BAR : BAR;
      const c: Vec3 =
        motion.hands === "fixed"
          ? [0, PULLUP_BAR.y, PULLUP_BAR.z]
          : v3.scale(v3.add(rig.handL, rig.handR), 0.5);
      // Skin inside the bar, then the bar's middle inside the skin.
      let near = Infinity;
      for (let v = 0; v < skin.count; v++) {
        if (!NEAR_BAR.has(skin.parts[v] as Part)) continue;
        near = Math.min(
          near,
          Math.hypot(
            (skin.at[v * 3 + 1] as number) - c[1],
            (skin.at[v * 3 + 2] as number) - c[2],
          ),
        );
      }
      up("bar", radius - near);
      for (let x = -0.3; x <= 0.3; x += 0.05) {
        const d = depthOf(inside, [x, c[1], c[2]]);
        if (d > 0) up("bar", d + radius);
      }
      e.chestGap = Math.min(e.chestGap, (near - radius) * 1000);
      if (motion.hands === "bar" && motion.stand === "floor")
        up("plate", PLATE - c[1]);
    } else {
      // The heads `iron/models.ts` draws for the weight the trial uses: both ends as cylinders.
      const radius = 0.045 + 0.25 * 0.05;
      for (const [at, along] of [
        [rig.handL, rig.gripL],
        [rig.handR, rig.gripR],
      ] as const)
        for (let v = 0; v < skin.count; v++) {
          if (!SOLID.has(skin.parts[v] as Part)) continue;
          const d = v3.sub(
            [skin.at[v * 3], skin.at[v * 3 + 1], skin.at[v * 3 + 2]] as Vec3,
            at,
          );
          const x = Math.abs(v3.dot(d, along));
          const out = Math.sqrt(Math.max(0, v3.dot(d, d) - x * x));
          if (x > 0.06 && x < 0.06 + radius * 1.4)
            up("bells", Math.min(radius - out, 0.06 + radius * 1.4 - x));
        }
    }
    if (i % 3 === 0)
      for (let v = 0; v < skin.count; v += 7) {
        const part = skin.parts[v] as Part;
        if (part !== "hand" && part !== "fore") continue;
        const q = [
          skin.at[v * 3],
          skin.at[v * 3 + 1],
          skin.at[v * 3 + 2],
        ] as Vec3;
        up("arms", depthOf(inside, q));
      }
  }
  const bend = (all: Vec3[][]) => {
    let most = 0;
    for (let i = 0; i < frames; i++)
      for (let j = 0; j < 4; j++) {
        const g = (k: number) => all[(i + k + frames) % frames]?.[j] as Vec3;
        most = Math.max(
          most,
          v3.len(v3.sub(g(0), v3.scale(v3.add(g(-1), g(1)), 0.5))),
        );
      }
    return most;
  };
  e.rough = bend(trail) / bend(theirs);
  e.mean = sum / many;
  if (motion.stand !== "bench") e.chestGap = 0;
  return e;
}
