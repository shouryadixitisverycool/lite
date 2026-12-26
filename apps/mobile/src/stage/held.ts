import type { HeldModel } from "../iron/models";
import { BONE, type Rig } from "./body";
import { type FigureLoad, PLATE } from "./figure-load";
import { basis, type Mat4, transform, type Vec3, v3 } from "./math";
import type { Prop } from "./moves";

const down: Vec3 = [0, -1, 0];

/** X follows the fingers' grip axis. The bell hangs perpendicular to it, even
 * on a swing. The loader's positive Y points down, the person's points up. */
function axes(along: Vec3, pull: Vec3) {
  const x = v3.norm(along);
  let front = v3.cross(pull, x);
  if (v3.len(front) < 0.01)
    front = v3.cross(Math.abs(x[1]) < 0.9 ? down : [0, 0, 1], x);
  const z = v3.norm(front);
  const y = v3.cross(x, z);
  return { x, y, z };
}

/** Local matrices only. Neither the actor's yaw nor the camera changes the
 * mesh cache key. The shaft can span a wide pose without widening the grip. */
export function heldWeights(
  prop: Prop,
  rig: Rig,
  load: FigureLoad,
  draw: (piece: HeldModel, local: Mat4) => void,
) {
  const { handL, handR, gripL, gripR } = rig;
  if (prop === "bar" || prop === "benchBar") {
    const center = v3.scale(v3.add(handL, handR), 0.5);
    const across = v3.sub(handL, handR);
    const { x, y, z } = axes(across, down);
    const shoulder = Math.max(0.6, v3.len(across) / 2 + 0.1);
    draw(
      { kind: "shaft", ez: load.ez === true },
      basis(v3.scale(x, shoulder / 0.6), y, z, center),
    );
    for (const side of [-1, 1]) {
      const axis = v3.scale(x, side);
      const at = (distance: number) => v3.add(center, v3.scale(axis, distance));
      let end = 0;
      for (const { spec, t } of load.plates) {
        draw(
          { kind: "plate", spec },
          basis(
            v3.scale(axis, t / spec.t),
            v3.scale(y, PLATE),
            v3.scale(z, side * PLATE),
            at(shoulder + end),
          ),
        );
        end += t + 0.003;
      }
      draw(
        { kind: "sleeve", length: Math.max(0.18, end + 0.06) },
        basis(axis, y, z, at(shoulder)),
      );
    }
    return;
  }
  const dumbbell = prop === "dumbbells" || prop === "benchDumbbells";
  if (!dumbbell && prop !== "kettlebell" && prop !== "kettlebells") return;
  const { heavy, label, color } = load;
  for (const [hand, along] of [
    [handL, gripL],
    [handR, gripR],
  ] as const) {
    let pull = down;
    if (prop === "kettlebell") {
      const top = transform(rig.skin[BONE.chest] as Mat4, [0, 1.41, 0]);
      pull = v3.norm([0, hand[1] - top[1], hand[2] - top[2]]);
    }
    const { x, y, z } = axes(along, pull);
    const flip = z[2] < 0 ? -1 : 1;
    draw(
      dumbbell
        ? { kind: "handWeight", heavy, label }
        : { kind: "handBell", heavy, label, color },
      basis(v3.scale(x, flip), y, v3.scale(z, flip), hand),
    );
    if (prop === "kettlebell") break;
  }
}
