import type { WeightUnit } from "@lite/core";
import {
  heft,
  loadBar,
  loadBelt,
  plateSpec,
  rigFor,
  STACK,
  toGrams,
  toUnit,
} from "./load";
import { BAR_ROT, pickModel } from "./loader";
import type { V3 } from "./math";
import type { NodeSpec } from "./stage";

/** A piece of equipment loaded to `grams`, for looking at rather than for loading. */
export function displayNodes(o: {
  equipment: string | null;
  grams: number;
  unit: WeightUnit;
  pos: V3;
  size: number;
  id?: string;
}): NodeSpec[] {
  const { unit, size } = o;
  const [x, y, z] = o.pos;
  const id = o.id ?? "show";
  const total = toUnit(o.grams, unit);
  const rig = rigFor(o.equipment, unit);
  const mass = heft(o.grams);
  const from = { pos: [x, y - 500, z] as V3 };
  const exit = { pos: [x, y - 600, z] as V3, fade: 0 };
  const shadow = { y: y + size * 1.28, w: size * 1.4 };
  if (rig.kind === "bar" || rig.kind === "belt") {
    const bar = rig.kind === "bar";
    const load = bar ? loadBar(total, rig.bars, unit) : loadBelt(total, unit);
    const out: NodeSpec[] = [
      bar
        ? {
            id: "bar",
            model: {
              kind: "bar",
              ez: o.equipment === "ez_bar",
              label: String(load.bar),
            },
            pos: [x - size * 0.4, y, z],
            rot: BAR_ROT,
            size,
            heft: mass,
            from,
            exit,
            shadow,
          }
        : {
            id: "belt",
            model: { kind: "belt" },
            pos: [x, y + size * 0.4, z],
            rot: [-0.16, 0, 0],
            size: size * 0.86,
            from,
            exit,
          },
    ];
    let at = 0.012;
    const seen = new Map<number, number>();
    for (const v of load.plates) {
      const spec = plateSpec(v, unit);
      const n = seen.get(v) ?? 0;
      seen.set(v, n + 1);
      // Keyed by plate, so scrubbing only moves the plates that change.
      out.push({
        id: `${id}-${v}-${n}`,
        parent: bar ? "bar" : "belt",
        model: { kind: "plate", spec },
        pos: bar ? [at, 0, 0] : [0, 0.05, at],
        rot: bar ? [0, 0, 0] : [-0.06, -1.22, 0],
        from: { pos: bar ? [at + 2.6, 0, 0] : [0, -1, at + 2], fade: 0 },
        exit: { pos: bar ? [at + 2.6, 0, 0] : [0, -1, at + 2], fade: 0 },
      });
      at += spec.t + 0.012;
    }
    return out;
  }
  if (rig.kind === "pick")
    return [
      {
        id: `${id}-${rig.shape}-${total}`,
        model: pickModel(rig.shape, total, unit),
        pos: [x, y + size * 0.1, z],
        rot: rig.shape === "dumbbell" ? [-0.24, -0.72, 0.04] : [-0.14, -0.3, 0],
        size: size * 1.05,
        from: { pos: [x + 300, y, -400], fade: 0 },
        exit: { pos: [x - 300, y, -400], fade: 0 },
        shadow,
      },
    ];
  const { slab } = STACK[unit];
  const count = Math.max(1, Math.round(total / slab));
  const first = Math.max(1, count - 3);
  const s = size * 0.78;
  const rows: NodeSpec[] = Array.from({ length: 7 }, (_, i) => {
    const n = first + i;
    return {
      id: `slab-${n}`,
      model: { kind: "slab", label: String(n * slab), on: n * slab <= total },
      pos: [x, y + (i - 3) * s * 0.31 - (n * slab <= total ? s * 0.2 : 0), z],
      rot: [-0.16, -0.42, 0],
      size: s,
      from: { fade: 0 },
      exit: { fade: 0 },
    };
  });
  // The pin holds the last slab that moves.
  if (count > 0)
    rows.push({
      id: "pin",
      model: { kind: "pin" },
      pos: [
        x - s * 0.17,
        y + (count - first - 3) * s * 0.31 - s * 0.2 + 2,
        z + s * 0.42,
      ],
      rot: [-0.16, -0.42, 0],
      size: s * 0.62,
      from: { fade: 0 },
      exit: { fade: 0 },
    });
  return rows;
}

export const displayGrams = (equipment: string | null, unit: WeightUnit) =>
  // Nothing logged yet: show the lightest thing on the rack.
  rigFor(equipment, unit).kind === "pick"
    ? toGrams(unit === "kg" ? 12 : 25, unit)
    : rigFor(equipment, unit).kind === "stack"
      ? toGrams(unit === "kg" ? 20 : 40, unit)
      : toGrams(unit === "kg" ? 20 : 45, unit);
