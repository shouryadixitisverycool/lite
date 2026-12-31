// Keeps a figure and what it holds in view from every angle. It takes the
// places they reach over a whole rep, so the view doesn't move with the rep.

import { joints, type Pose, solveRig } from "./body";
import type { FigureSpec } from "./engine";
import { heldWeights } from "./held";
import { transform, type Vec3 } from "./math";
import { moveOf, type Prop, swapTool } from "./moves";

/** A ball that has to stay in view: its middle and its radius. */
export type Reach = readonly [x: number, y: number, z: number, r: number];

/** How many moments of a rep it looks at. */
const MOMENTS = 7;
/** Skin and clothes around a joint. */
const BODY = 0.13;

const ROUND = Array.from({ length: 8 }, (_, i) => {
  const a = (i / 8) * 2 * Math.PI;
  return [Math.cos(a), Math.sin(a)] as const;
});

/** Everything someone reaches, in their own space. Only what they'd be cut off without. */
export function reachOf(
  spec: Pick<
    FigureSpec,
    "person" | "move" | "motion" | "hold" | "tool" | "load"
  >,
  light: NonNullable<FigureSpec["load"]>,
): Reach[] {
  const out: Reach[] = [];
  const move = moveOf(spec.move ?? "idle");
  const { figure } = spec.person;
  const lifts = spec.motion === "reps" || move.once || move.seconds;
  const n = lifts ? MOMENTS : 1;
  for (let i = 0; i < n; i++) {
    const rig = solveRig(
      move.at(n === 1 ? (spec.hold ?? 0) : i / (n - 1)) as Pose,
      figure,
    );
    for (const [x, y, z] of joints(rig, figure)) out.push([x, y, z, BODY]);
    if (!move.prop) continue;
    const { handL, handR } = rig;
    const y = (handL[1] + handR[1]) / 2;
    const z = (handL[2] + handR[2]) / 2;
    /** A bar across the body. */
    const bar = (half: number, y: number, z: number) =>
      out.push([-half, y, z, 0.02], [half, y, z, 0.02]);
    const prop: Prop = swapTool(move.prop, spec.tool);
    if (prop === "pulley") bar(0.525, y, z);
    if (prop === "low") bar(0.65, y, z);
    if (prop === "high" || prop === "band") bar(0.65, 2.09, 0.03);
    if (prop === "parallel")
      for (const x of [-0.3, 0.3])
        for (const z of [-0.4, 0.4]) out.push([x, y, z, 0.03]);
    if (prop?.startsWith("bench"))
      for (const x of [-0.15, 0.15])
        for (const z of [-0.775, 0.375]) out.push([x, 0.4, z, 0.03]);
    heldWeights(prop, rig, spec.load ?? light, (piece, at) => {
      const add = (p: Vec3, r: number) => out.push([...transform(at, p), r]);
      if (piece.kind === "plate")
        for (const [c, s] of ROUND)
          for (const x of [0, piece.spec.t])
            add([x, c * piece.spec.r, s * piece.spec.r], 0.01);
      else if (piece.kind === "sleeve") add([piece.length, 0, 0], 0.03);
      else if (piece.kind === "handWeight")
        for (const x of [-1, 1])
          add([x * (0.06 + (0.045 + piece.heavy * 0.05) * 0.9), 0, 0], 0.1);
      else if (piece.kind === "handBell")
        add([0, 0.125 + piece.heavy * 0.045, 0], 0.12);
    });
  }
  return out;
}

/** What the camera needs to know of the free part of the screen, 0 to 1 of its width and height. */
export interface Lens {
  /** 1 / tan of half the field of view, from top to bottom. */
  focal: number;
  aspect: number;
  freeW: number;
  freeH: number;
}

/**
 * How far away the eye has to be to see all of it. The points are relative to
 * what the camera looks at, already turned.
 */
export function distanceFor(
  points: Iterable<Reach>,
  pitch: number,
  { focal, aspect, freeW, freeH }: Lens,
): number {
  const [c, s] = [Math.cos(pitch), Math.sin(pitch)];
  const across = focal / (aspect * freeW);
  const down = focal / freeH;
  let far = 0;
  for (const [x, y, z, r] of points) {
    const near = y * s + z * c;
    const up = y * c - z * s;
    far = Math.max(
      far,
      near + (Math.abs(x) + r) * across,
      near + (Math.abs(up) + r) * down,
    );
  }
  return far;
}
