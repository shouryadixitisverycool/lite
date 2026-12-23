// Objects more than one screen puts on stage.
import type { WeightUnit } from "@lite/core";
import { loadColor, type PlateSpec } from "./load";
import type { V3 } from "./math";
import { discHeight, discRadius, type PegSet } from "./pegs";
import type { NodeSpec } from "./stage";

/** Turns a disc's axis (its local x) to point along `d`. */
export function aimX(d: V3): V3 {
  const l = Math.hypot(d[0], d[1], d[2]) || 1;
  return [0, Math.atan2(-d[2] / l, d[0] / l), Math.asin(d[1] / l)];
}

/**
 * Rest is a plate spun on the floor like a coin. It wobbles lower and faster
 * as time runs out and falls flat when rest is up, so you can read it from
 * the bench with the phone on the ground.
 */
export function restPlate(o: {
  spec: PlateSpec;
  pos: V3;
  size: number;
  endsAt: number;
  totalMs: number;
  /** How far round it is. Kept by the caller, so a new spec carries on from there. */
  spin: { turn: number; last: number };
}): NodeSpec {
  const { spin } = o;
  const VIEW = 0.62;
  const flat = aimX([0, -Math.cos(VIEW), Math.sin(VIEW)]);
  const lean = (left: number) => 0.06 + 0.62 * Math.sqrt(left);
  const pose = (left: number) => {
    const t = left <= 0 ? 0 : lean(left);
    // The axis leans off vertical by t, and the lean goes round.
    const x = Math.sin(t) * Math.cos(spin.turn);
    const z = Math.sin(t) * Math.sin(spin.turn);
    const y = -Math.cos(t);
    const c = Math.cos(VIEW);
    const s = Math.sin(VIEW);
    return { rot: aimX([x, y * c + z * s, z * c - y * s]), rise: Math.sin(t) };
  };
  const leftNow = () =>
    Math.max(0, Math.min(1, (o.endsAt - Date.now()) / Math.max(1, o.totalMs)));
  const resting = leftNow() > 0;
  return {
    id: "rest",
    model: { kind: "plate", spec: o.spec },
    pos: o.pos,
    rot: flat,
    size: o.size,
    heft: 0.2,
    from: { pos: [o.pos[0], o.pos[1] - 620, 0], fade: 1 },
    exit: { pos: [o.pos[0] + 420, o.pos[1] + 40, 0], fade: 0 },
    shadow: { y: o.pos[1] + 14, w: o.size * 1.25, strength: 0.6 },
    drive: resting
      ? (t) => {
          const left = leftNow();
          spin.turn +=
            Math.min(0.1, Math.max(0, t - spin.last)) *
            (4 + 16 * (1 - left) ** 2);
          spin.last = t;
          const p = pose(left);
          return {
            pos: [0, -p.rise * o.size * 0.62, 0],
            rot: [p.rot[0] - flat[0], p.rot[1] - flat[1], p.rot[2] - flat[2]],
          };
        }
      : undefined,
    driveUntil: o.endsAt,
  };
}

/** The gym's PR bell, swinging on its hook until it settles. `rung` restarts the swing. */
export function prBell(o: {
  pos: V3;
  size: number;
  /** When it was last struck, or null for a bell at rest. */
  rungAt: number | null;
  id?: string;
}): NodeSpec {
  const { rungAt } = o;
  const swinging = rungAt !== null && Date.now() - rungAt < 5000;
  return {
    id: o.id ?? "bell",
    model: { kind: "bell" },
    pos: o.pos,
    rot: [0.16, 0.4, 0],
    size: o.size,
    heft: 0.5,
    from: { pos: [o.pos[0], -o.size * 2, 0] },
    exit: { pos: [o.pos[0], -o.size * 2, 0], fade: 1 },
    drive: swinging
      ? () => {
          const t = (Date.now() - rungAt) / 1000;
          const a = 0.62 * Math.exp(-t * 0.75) * Math.sin(t * 6.4);
          return { rot: [0, 0, t >= 5 ? 0 : a] };
        }
      : undefined,
    driveUntil: rungAt === null ? undefined : rungAt + 5000,
  };
}

/** One exercise as a loaded peg, the 3D twin of `Pegs`. */
export function pegNodes(o: {
  id: string;
  sets: readonly PegSet[];
  pos: V3;
  size: number;
  unit: WeightUnit;
  /** Model height of one rep. */
  slice: number;
  turn?: number;
  delay?: number;
  ghost?: boolean;
}): NodeSpec[] {
  const tall = o.sets.reduce((n, s) => n + discHeight(s.reps) * o.slice, 0);
  const nodes: NodeSpec[] = [
    {
      id: o.id,
      model: { kind: "peg", height: Math.round((tall + 0.35) * 10) / 10 },
      pos: o.pos,
      rot: [-0.34, o.turn ?? 0, 0],
      size: o.size,
      from: { pos: [o.pos[0], o.pos[1] + 500, o.pos[2]] },
      exit: { pos: [o.pos[0], o.pos[1] + 600, o.pos[2]], fade: 0 },
      shadow: { y: o.pos[1] + 6, w: o.size * 1.3 },
    },
  ];
  let y = 0;
  o.sets.forEach((s, i) => {
    const t = Math.round(discHeight(s.reps) * o.slice * 100) / 100;
    nodes.push({
      id: `${o.id}-${i}`,
      parent: o.id,
      model: {
        kind: "disc",
        r: Math.round(discRadius(s.weightG) * 50) / 50,
        t: Math.max(0.03, t - 0.015),
        color: s.weightG ? loadColor(s.weightG, o.unit) : "#8B9095",
        ...(s.pr && { brass: true }),
      },
      pos: [0, -y, 0],
      from: { pos: [0, -y - 5 - i * 1.4 - (o.delay ?? 0), 0] },
      heft: 0.7,
    });
    y += t;
  });
  return nodes;
}
