// Where the equipment goes in its box, for each way of taking weight. Pure, so
// vitest runs it in Node. The controls ask the same functions where things are.
import type { WeightUnit } from "@lite/core";
import {
  type BarLoad,
  heft,
  type PickShape,
  type Rig,
  STACK,
  toGrams,
} from "./load";
import { axisOf, type V3 } from "./math";
import { EZ_SHAFT, type Model, SHAFT } from "./models";
import { PLATES, plateSpec } from "./plates";
import { EYE, type NodeSpec } from "./stage";

/** The right end comes at you, so every plate shows its face or its rim. */
export const BAR_ROT: V3 = [0.06, -0.95, 0.05];
/** A curl bar lies flatter across the view, so its bends show. */
const EZ_ROT: V3 = [0.06, -0.62, 0.04];
/** Mixed into dark things on a dark screen. */
const PALE: V3 = [0.75, 0.78, 0.82];
/** The width of a place on the shelf, in layout pixels. */
export const SLOT = 44;
/** How far down the shelf is, and how far back. */
export const SHELF_Y = 58;
const SHELF_Z = -130;
const REP_ROLL = 0.42;
/** How much of a machine's stack shows at once. */
const ROWS = 6;
/** The plates to pick from, or the step buttons, along the bottom. */
export const TRAY = 68;

export interface LoaderBox {
  width: number;
  height: number;
}

export interface Loaded {
  load: BarLoad;
  /** One per plate, or one for the picked weight, so each keeps its identity while others come and go. */
  keys: string[];
  /** Which place on the shelf the picked weight came from, counted from the middle. */
  slot: number;
}

export interface Layout {
  cx: number;
  cy: number;
  size: number;
  /** Where each plate seats along the bar, in model units. */
  seats: number[];
  end: number;
  rot: V3;
  axis: V3;
}

const isEz = (rig: Rig) => rig.kind === "bar" && rig.ez === true;

export function place(
  rig: Rig,
  box: LoaderBox,
  loaded: Loaded,
  unit: WeightUnit,
  racked: boolean,
): Layout {
  const room = box.height - TRAY;
  const ez = isEz(rig);
  const rot = ez ? EZ_ROT : BAR_ROT;
  const axis = axisOf(rot);
  if (rig.kind === "stack") {
    return {
      cx: box.width / 2,
      cy: room / 2 + 2,
      size: Math.min(
        (room - 16) / (ROWS + 0.4) / 0.31,
        (box.width - 24) / 2.62,
      ),
      seats: [],
      end: 0,
      rot,
      axis,
    };
  }
  // Far enough back to see the bends of a curl bar, or the rack around a bar.
  const size = ez
    ? Math.min(box.width * 0.175, room * 0.4)
    : racked
      ? Math.min(box.width * 0.138, room * 0.33)
      : rig.kind === "pick"
        ? // What's left under the shelf.
          Math.min(box.width * 0.38, (room - 40) * 0.58)
        : Math.min(box.width * 0.38, room * 0.44, 170);
  const cy =
    rig.kind === "pick" ? room - size * 0.77 : room * (racked ? 0.6 : 0.5);
  let x = 0.012;
  const seats = loaded.load.plates.map((v) => {
    const at = x;
    x += plateSpec(v, unit).t + 0.012;
    return at;
  });
  return {
    cx:
      box.width * (rig.kind !== "bar" ? 0.5 : ez ? 0.71 : racked ? 0.56 : 0.36),
    cy,
    size,
    seats,
    end: x,
    rot,
    axis,
  };
}

export const along = (l: Layout, at: number, lift = 0): V3 => [
  l.cx + l.axis[0] * at * l.size,
  l.cy + l.axis[1] * at * l.size + lift,
  l.axis[2] * at * l.size,
];

export function buildNodes({
  rig,
  box,
  loaded,
  unit,
  total,
  reps,
  flying,
  layout: l,
  racked,
  dark,
  sizes,
  onSeat,
}: {
  rig: Rig;
  box: LoaderBox;
  loaded: Loaded;
  unit: WeightUnit;
  total: number;
  reps: number;
  racked: boolean;
  dark: boolean;
  flying: { key: string; value: number } | null;
  layout: Layout;
  /** What's on the shelf, the picked weight too. */
  sizes: readonly number[];
  /** A plate landed. */
  onSeat: () => void;
}): NodeSpec[] {
  const ez = isEz(rig);
  // The bends of a curl bar stay upright.
  const roll = ez ? 0 : -reps * REP_ROLL;
  const mass = heft(toGrams(total, unit));
  const floor = l.cy + l.size * 1.08;
  const nodes: NodeSpec[] = [];
  const away: V3 = [l.cx - 60, l.cy - 700, 0];

  if (rig.kind === "bar") {
    nodes.push({
      id: "bar",
      model: {
        kind: "bar",
        ez,
        label: String(loaded.load.bar),
      },
      pos: [l.cx, l.cy, 0],
      rot: l.rot,
      size: l.size,
      roll,
      heft: mass,
      from: { pos: away },
      exit: { pos: away, fade: 1 },
      shadow: racked ? undefined : { y: floor, w: l.size * 1.5 },
    });
    loaded.load.plates.forEach((v, i) => {
      nodes.push({
        id: loaded.keys[i] as string,
        model: { kind: "plate", spec: plateSpec(v, unit) },
        pos: along(l, l.seats[i] as number),
        rot: l.rot,
        size: l.size,
        roll,
        heft: mass,
        ...plateTravel(v, unit, box, along(l, 2.6)),
        onSeat,
      });
    });
    if (loaded.load.plates.length > 0)
      nodes.push({
        id: "clip",
        model: { kind: "clip" },
        pos: along(l, l.end),
        rot: l.rot,
        size: l.size,
        roll,
        heft: mass,
        from: { pos: along(l, 3) },
        exit: { pos: along(l, 3), fade: 0 },
      });
    const shaft = ez ? EZ_SHAFT : SHAFT;
    // From farther back the other end is in view too, so it's loaded the same.
    if (ez || racked)
      loaded.load.plates.forEach((v, i) => {
        const spec = plateSpec(v, unit);
        const pos = along(l, -shaft - (l.seats[i] as number) - spec.t);
        const out: V3 = [pos[0] - 160, pos[1], pos[2]];
        nodes.push({
          id: `${loaded.keys[i]}-far`,
          model: { kind: "plate", spec },
          pos,
          rot: l.rot,
          size: l.size,
          roll,
          heft: mass,
          from: { pos: out, fade: 0 },
          exit: { pos: out, fade: 0 },
        });
      });
    if (racked)
      for (const at of [-1.7, 1.7 - shaft]) {
        const pos = along(l, at);
        nodes.push({
          id: `hook${at}`,
          model: { kind: "hook" },
          tint: dark ? PALE : null,
          tintAmount: 0.05,
          pos,
          rot: l.rot,
          size: l.size,
          heft: 0.5,
          from: { pos: [pos[0], pos[1] - 50, pos[2]], fade: 0 },
          exit: { pos: [pos[0], pos[1] - 50, pos[2]], fade: 0 },
        });
      }
  } else if (rig.kind === "belt") {
    const s = l.size * 0.86;
    nodes.push({
      id: "belt",
      model: { kind: "belt" },
      pos: [l.cx, l.cy + s * 0.55, 0],
      size: s,
      rot: [-0.16, 0, 0],
      from: { pos: away },
      exit: { pos: away, fade: 0 },
    });
    let z = 0;
    loaded.load.plates.forEach((v, i) => {
      const spec = plateSpec(v, unit);
      nodes.push({
        id: loaded.keys[i] as string,
        model: { kind: "plate", spec },
        pos: [l.cx, l.cy + s * 0.62, z * s],
        rot: [0.1, -1.22, 0],
        size: s * 0.8,
        roll,
        heft: mass,
        ...plateTravel(v, unit, box, [l.cx, l.cy, 300]),
        onSeat,
      });
      z += spec.t * 0.8;
    });
  } else if (rig.kind === "pick") {
    const at = sizes.indexOf(total);
    const reach = Math.ceil(l.cx / SLOT);
    // Farther back is also nearer the middle of the view, so this undoes that.
    const k = (EYE - SHELF_Z) / EYE;
    const back = (x: number, y: number): V3 => [
      box.width / 2 + (x - box.width / 2) * k,
      box.height / 2 + (y - box.height / 2) * k,
      SHELF_Z,
    ];
    nodes.push({
      id: "shelf",
      tint: dark ? PALE : null,
      tintAmount: 0.05,
      model: {
        kind: "shelf",
        length: (box.width + 60) / 60,
        // The ends stand clear of the weight in front.
        ends: [-2.55, 2.55],
      },
      pos: back(box.width / 2, SHELF_Y),
      size: 60 * k,
      from: { fade: 0 },
      exit: { fade: 0 },
    });
    // Black rubber on a black screen needs some light.
    const light = {
      tint: dark && rig.shape === "dumbbell" ? PALE : null,
      tintAmount: 0.05,
    };
    const lying = rig.shape === "dumbbell";
    /** A weight on the shelf, `d` places from the middle. */
    const shelved = (w: number, d: number) => {
      const model = pickModel(rig.shape, w, unit);
      const { r, foot } = reachOf(model);
      // Every size fits its slot, and heavier still looks bigger.
      const small = 30 * Math.sqrt(0.63 / r);
      return {
        model,
        r,
        pos: back(l.cx + d * SLOT, SHELF_Y - foot * small),
        rot: (lying ? [0, -1.4, 0] : [-0.1, 0, 0]) as V3,
        size: small * k,
      };
    };
    for (let d = -reach; d <= reach; d++) {
      const w = sizes[at + d];
      // The one in front leaves its place empty.
      if (w === undefined || d === 0) continue;
      const { model, pos, rot, size } = shelved(w, d);
      // At the ends they roll in and out of view. In between, one comes back to its place.
      const end =
        Math.abs(d) === reach
          ? { pos: shelved(w, d + Math.sign(d)).pos }
          : { fade: 0 };
      nodes.push({
        id: `pick-${w}`,
        model,
        pos,
        rot,
        size,
        ...light,
        heft: 0.2,
        from: end,
        exit: { fade: 0 },
      });
    }
    // Every pick is a new object: it comes off the shelf while the last one
    // drops away, so the two never pass through each other.
    const from = shelved(total, Math.max(-reach, Math.min(reach, loaded.slot)));
    nodes.push({
      id: loaded.keys[0] as string,
      model: from.model,
      pos: [l.cx, l.cy, 0],
      rot: lying ? [-0.24, -0.72, 0.04] : [-0.1, -0.25, 0],
      size: l.size * Math.min(1, Math.sqrt(0.63 / from.r)) * 0.9,
      ...light,
      heft: mass * 0.6,
      from: { pos: from.pos, rot: from.rot, size: from.size },
      exit: { pos: [l.cx, l.cy + 170, 0], fade: 0 },
      shadow: { y: box.height - TRAY - 6, w: l.size * 1.15 },
    });
  } else nodes.push(...stackNodes(l, unit, total, away, dark, onSeat));

  if (rig.kind === "bar" || rig.kind === "belt") {
    const list = PLATES[unit];
    const step = (box.width - 32) / list.length;
    list.forEach((spec, i) => {
      nodes.push({
        id: `tray-${spec.value}`,
        model: { kind: "plate", spec },
        pos: [16 + step * (i + 0.42), trayAt(box), 0],
        rot: [0, -0.72, 0],
        size: traySize(spec.r, step),
        from: { pos: [16 + step * (i + 0.42), trayAt(box) + 90, 0] },
        exit: { pos: [16 + step * (i + 0.42), trayAt(box) + 90, 0], fade: 1 },
        heft: 0.2,
      });
    });
  }
  if (flying) {
    const { x } = traySpot(flying.value, unit, box);
    nodes.push({
      id: flying.key,
      model: { kind: "plate", spec: plateSpec(flying.value, unit) },
      pos: [x, trayAt(box) - 60, 160],
      rot: BAR_ROT,
      size: l.size * 0.8,
      from: { pos: [x, trayAt(box), 0], size: 40, rot: [0, -0.72, 0] },
      exit: { pos: [x, trayAt(box), 0], size: 40, fade: 0 },
    });
  }
  return nodes;
}

// Big plates stay clear of each other, and small ones are drawn a bit large so you can grab them.
const traySize = (r: number, step: number) => (step * 0.56) / r ** 0.35;

export const trayAt = (box: LoaderBox) => box.height - TRAY / 2;

function traySpot(value: number, unit: WeightUnit, box: LoaderBox) {
  const list = PLATES[unit];
  const step = (box.width - 32) / list.length;
  const i = list.findIndex((p) => p.value === value);
  return { x: 16 + step * (i + 0.42), size: traySize(list[i]?.r ?? 1, step) };
}

/** A plate comes from its place in the tray and goes back to it. */
function plateTravel(
  value: number,
  unit: WeightUnit,
  box: LoaderBox,
  tip: V3,
): Pick<NodeSpec, "from" | "exit"> {
  const { x, size } = traySpot(value, unit, box);
  return {
    from: { pos: tip, size: size * 1.6 },
    exit: { pos: [x, trayAt(box), 0], size, rot: [0, -0.72, 0], fade: 0 },
  };
}

/** Half a weight's width, and how far its middle is above the shelf, in model units. */
function reachOf(m: Model): { r: number; foot: number } {
  if (m.kind === "dumbbell") {
    const r = 0.4 + m.heavy * 0.62;
    return { r, foot: r };
  }
  if (m.kind === "kettlebell") {
    const r = 0.5 + Math.min(1, Math.sqrt(m.kg / 48)) * 0.36;
    return { r, foot: r * 0.9 };
  }
  if (m.kind === "ball") {
    const r = 0.62 + m.heavy * 0.42;
    return { r, foot: r };
  }
  return { r: 0.8, foot: 1.05 };
}

function pickModel(shape: PickShape, w: number, unit: WeightUnit): Model {
  const kg = unit === "kg" ? w : w * 0.4536;
  const heavy = Math.min(1, Math.round((kg / 60) * 40) / 40);
  if (shape === "dumbbell") return { kind: "dumbbell", weight: w, heavy };
  if (shape === "kettlebell")
    return { kind: "kettlebell", kg: Math.round(kg), label: String(w) };
  if (shape === "band") return { kind: "band", heavy };
  return { kind: "ball", weight: w, heavy };
}

export function stackView(l: Layout, unit: WeightUnit, total: number) {
  const { slab } = STACK[unit];
  const count = Math.floor(total / slab + 1e-6);
  const extra = Math.round((total - count * slab) * 1000) / 1000;
  // The add-on lies on top, so it takes the first slab's room.
  const rows = extra > 0 ? ROWS - 1 : ROWS;
  const first = Math.max(1, count - rows + 2);
  const s = l.size;
  const gap = s * 0.31;
  const top = l.cy - ((ROWS - 1.7) / 2 - (ROWS - rows)) * gap;
  const lift = -gap * 0.7;
  const y = (n: number) => top + (n - first) * gap + (n <= count ? lift : 0);
  return { slab, count, extra, rows, first, s, gap, top, y };
}

function stackNodes(
  l: Layout,
  unit: WeightUnit,
  total: number,
  away: V3,
  dark: boolean,
  onSeat: () => void,
): NodeSpec[] {
  const v = stackView(l, unit, total);
  const rot: V3 = [-0.16, -0.42, 0];
  const nodes: NodeSpec[] = [-0.62, 0.62].map((dx, i) => ({
    id: `rod-${i}`,
    model: { kind: "rod" as const, length: ROWS * 0.17 },
    pos: [l.cx + dx * v.s * 0.9, l.cy, -30],
    size: v.s,
    from: { pos: away },
    exit: { pos: away, fade: 0 },
  }));
  for (let n = v.first; n < v.first + v.rows; n++) {
    nodes.push({
      id: `slab-${n}`,
      model: {
        kind: "slab",
        label: String(n * v.slab),
        on: n <= v.count,
        dark,
      },
      pos: [l.cx, v.y(n), 0],
      rot,
      size: v.s,
      heft: 0.35,
      from: { pos: [l.cx, v.y(n) + (n > v.count ? 400 : -400), 0], fade: 0 },
      exit: { fade: 0 },
    });
  }
  if (v.extra > 0)
    nodes.push({
      id: "add-on",
      model: { kind: "slab", label: String(v.extra), on: true, dark },
      pos: [l.cx, v.y(v.first) - v.gap * 0.8, 0],
      rot,
      size: v.s * 0.72,
      from: { pos: [l.cx + 260, v.y(v.first) - 60, 0] },
      exit: { pos: [l.cx + 260, v.y(v.first) - 60, 0], fade: 0 },
      onSeat,
    });
  if (v.count > 0)
    nodes.push({
      id: "pin",
      model: { kind: "pin" },
      // The hole is at the slab's front face, off to the right by the turn.
      pos: [l.cx - v.s * 0.17, v.y(v.count) + 2, v.s * 0.42],
      rot,
      size: v.s * 0.62,
      heft: 0.1,
      from: { pos: [l.cx, l.cy, 500], fade: 0 },
      exit: { pos: [l.cx, l.cy, 500], fade: 0 },
    });
  return nodes;
}
