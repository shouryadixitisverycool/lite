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
import { compose, toScreen, type V3 } from "./math";
import { EZ_SHAFT, HOOK, type Model, SHAFT, SLEEVE } from "./models";
import { plateSpec } from "./plates";
import type { Slider } from "./slider";
import { EYE, type NodeSpec, type Track } from "./stage";
import { plain, type Turntable, type View } from "./turntable";

/** The right end comes at you, so every plate shows its face or its rim. */
export const BAR_ROT: V3 = [0.06, -0.95, 0.05];
/** A curl bar lies flatter across the view, so its bends show. */
const EZ_ROT: V3 = [0.06, -0.75, 0.04];
/** Mixed into dark things on a dark screen. */
const PALE: V3 = [0.75, 0.78, 0.82];
/** The width of a place on the shelf, in layout pixels. */
export const SLOT = 44;
/** How far down the shelf is, and how far back. */
export const SHELF_Y = 60;
const SHELF_Z = -130;
/** Halfway between two weights both are off the shelf, and this much farther apart than there, so they swap without touching. */
const SWING = 40;
/** Kept clear above the bar's name once a bar is turned, since its plates can come anywhere then. */
const NAME = 24;
/** Where a rack's hooks hold the bar, in from its sleeves. */
const HOOK_AT = 1.25;
/** Room around a bar, so nothing touches the edges. */
const MARGIN = 8;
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
  /** One per plate, so each keeps its identity while others come and go. */
  keys: string[];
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
const shaftOf = (rig: Rig) => (isEz(rig) ? EZ_SHAFT : SHAFT);

/** Which way a model's X axis points once turned by `rot`. Plates sit along it. */
const axisOf = (rot: V3): V3 => {
  const m = compose([0, 0, 0], rot, 1);
  return [m[0], m[1], m[2]] as unknown as V3;
};

const axesOf = (rot: V3): [V3, V3, V3] => {
  const m = compose([0, 0, 0], rot, 1);
  return [0, 4, 8].map((c) => [m[c], m[c + 1], m[c + 2]]) as unknown as [
    V3,
    V3,
    V3,
  ];
};

/** Where you look from, in the space the scene is laid out in. */
const eyeOf = (box: LoaderBox, view: View): V3 =>
  view.unturned([box.width / 2, box.height / 2, EYE]);

/** A box around the middle, turned by `rot`. */
export function corners(rot: V3, x: number, y: number, z: number): V3[] {
  const m = compose([0, 0, 0], rot, 1);
  const out: V3[] = [];
  for (const a of [-x, x])
    for (const b of [-y, y])
      for (const c of [-z, z])
        out.push(
          [0, 1, 2].map(
            (i) =>
              (m[i] as number) * a +
              (m[4 + i] as number) * b +
              (m[8 + i] as number) * c,
          ) as unknown as V3,
        );
  return out;
}

/** The outside of a loaded bar in model units, turned by `rot`. */
function barEnds(rot: V3, shaft: number, end: number, racked: boolean): V3[] {
  const turn = compose([0, 0, 0], rot, 1);
  const points: V3[] = [];
  const add = (x: number, y: number, z: number) =>
    points.push(
      [0, 1, 2].map(
        (i) =>
          (turn[i] as number) * x +
          (turn[4 + i] as number) * y +
          (turn[8 + i] as number) * z,
      ) as unknown as V3,
    );
  const disc = (x: number, r: number) => {
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2;
      add(x, Math.cos(a) * r, Math.sin(a) * r);
    }
  };
  const loadedTo = Math.max(0.6, end);
  const tip = Math.max(SLEEVE, end) + 0.05;
  for (const x of [0, loadedTo, -shaft, -shaft - loadedTo]) disc(x, 1);
  for (const x of [tip, -shaft - tip]) disc(x, 0.2);
  if (racked)
    for (const at of [-HOOK_AT, HOOK_AT - shaft])
      for (const x of [-HOOK.x, HOOK.x])
        for (const y of [HOOK.top, HOOK.bottom])
          for (const z of [HOOK.back, HOOK.front]) add(at + x, y, z);
  return points;
}

/**
 * The biggest a whole bar can be in the box, both loaded ends in view. It
 * leaves room for the biggest plate, so putting one on moves nothing. Only a
 * load that reaches the end of the sleeve makes it smaller.
 */
function fitBar(
  rot: V3,
  shaft: number,
  end: number,
  racked: boolean,
  box: LoaderBox,
) {
  // A rack's feet reach across the middle, so they stay above the bar's name.
  const room = box.height - TRAY - (racked ? 10 : 0);
  const points = barEnds(rot, shaft, end, racked);
  let [cx, cy, size] = [box.width / 2, room / 2, 50];
  // Perspective makes the near end bigger, so this closes in on the answer.
  for (let i = 0; i < 12; i++) {
    let [x0, x1, y0, y1] = [1e9, -1e9, 1e9, -1e9];
    for (const p of points) {
      const at = toScreen(
        [cx + p[0] * size, cy + p[1] * size, p[2] * size],
        box.width,
        box.height,
        EYE,
      );
      x0 = Math.min(x0, at.x);
      x1 = Math.max(x1, at.x);
      y0 = Math.min(y0, at.y);
      y1 = Math.max(y1, at.y);
    }
    cx += box.width / 2 - (x0 + x1) / 2;
    cy += room / 2 - (y0 + y1) / 2;
    size *= Math.min(
      (box.width - 2 * MARGIN) / (x1 - x0),
      (room - 2 * MARGIN) / (y1 - y0),
    );
  }
  return { cx, cy, size };
}

export function place(
  rig: Rig,
  box: LoaderBox,
  loaded: Loaded,
  unit: WeightUnit,
  racked: boolean,
): Layout {
  const room = box.height - TRAY;
  const rot = isEz(rig) ? EZ_ROT : BAR_ROT;
  const axis = axisOf(rot);
  const flat = { seats: [], end: 0, rot, axis, cx: box.width / 2 };
  if (rig.kind === "stack")
    return {
      ...flat,
      cy: room / 2 + 2,
      size: Math.min(
        (room - 16) / (ROWS + 0.4) / 0.31,
        (box.width - 24) / 2.62,
      ),
    };
  if (rig.kind === "pick") {
    // What's left under the shelf.
    const size = Math.min(box.width * 0.38, (room - 40) * 0.58);
    return { ...flat, cy: room - size * 0.77, size };
  }
  if (rig.kind === "body") return { ...flat, cy: room / 2, size: 1 };
  let x = 0.012;
  const seats = loaded.load.plates.map((v) => {
    const at = x;
    x += plateSpec(v, unit).t + 0.012;
    return at;
  });
  return {
    ...fitBar(rot, shaftOf(rig), x, racked, box),
    seats,
    end: x,
    rot,
    axis,
  };
}

/** What a finger turns, for everything but the tray and the shelf. */
export function turntable(
  rig: Rig,
  box: LoaderBox,
  l: Layout,
  racked: boolean,
  subject: string,
): Turntable {
  const frame = {
    left: MARGIN,
    right: box.width - MARGIN,
    top: MARGIN,
    bottom: box.height - TRAY,
  };
  if (rig.kind !== "bar")
    return {
      subject,
      box,
      frame,
      pivot: [l.cx, l.cy, 0],
      points: corners(
        SLAB_ROT,
        1.31 * l.size,
        ((ROWS + 0.6) / 2) * 0.31 * l.size,
        0.45 * l.size,
      ),
    };
  const middle = shaftOf(rig) / 2;
  return {
    subject,
    box,
    frame: { ...frame, bottom: frame.bottom - NAME },
    pivot: along(l, -middle),
    points: barEnds(l.rot, shaftOf(rig), l.end, racked).map(
      (p) =>
        p.map(
          (v, i) => (v + (l.axis[i] as number) * middle) * l.size,
        ) as unknown as V3,
    ),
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
  flying,
  layout: l,
  racked,
  dark,
  tray,
  onSeat,
  subject = "",
}: {
  rig: Rig;
  box: LoaderBox;
  loaded: Loaded;
  unit: WeightUnit;
  total: number;
  racked: boolean;
  dark: boolean;
  flying: { key: string; value: number } | null;
  layout: Layout;
  /** How many plates the tray has slid past. */
  tray: Slider;
  /** A plate landed. */
  onSeat: () => void;
  /** What it's for. Another subject starts at its own angle. */
  subject?: string;
}): NodeSpec[] {
  const ez = isEz(rig);
  const mass = heft(toGrams(total, unit));
  const floor = l.cy + l.size * 1.08;
  const nodes: NodeSpec[] = [];
  const away: V3 = [l.cx - 60, l.cy - 700, 0];
  const sizes = rig.kind === "bar" ? rig.plates : [];
  const { step, slides } = trayFit(sizes.length, box);
  // The largest labelled plate sets the space below the entire row. Count
  // offscreen plates too, so the row stays level as the tray slides.
  let labelled = 0;
  for (const value of sizes)
    if (!Number.isInteger(value))
      labelled = Math.max(labelled, plateSpec(value, unit).r ** 0.65);
  const caption = 21;
  const scale = Math.min(
    step * 0.56,
    TRAY_PLATE,
    (TRAY - 3 - caption) / (1 + labelled),
  );
  const rowY = Math.min(trayAt(box), box.height - caption - scale * labelled);
  const traySize = (r: number) => scale / r ** 0.35;
  const traySpot = (value: number) => {
    const i = sizes.indexOf(value) - (slides ? tray.x : 0);
    const x = 16 + step * (i + 0.42);
    return {
      x: Math.min(box.width + step, Math.max(-step, x)),
      size: traySize(plateSpec(value, unit).r),
      y: rowY,
    };
  };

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
      heft: mass,
      from: { pos: away },
      exit: { pos: away, fade: 1 },
    });
    // One shadow under each loaded end.
    const shadow = racked ? undefined : { y: floor, w: l.size * 1.5 };
    loaded.load.plates.forEach((v, i) => {
      nodes.push({
        id: loaded.keys[i] as string,
        model: { kind: "plate", spec: plateSpec(v, unit) },
        pos: along(l, l.seats[i] as number),
        rot: l.rot,
        size: l.size,
        heft: mass,
        ...plateTravel(traySpot(v), along(l, 2.6)),
        shadow: i === 0 ? shadow : undefined,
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
        heft: mass,
        from: { pos: along(l, 3) },
        exit: { pos: along(l, 3), fade: 0 },
      });
    // The other end is loaded the same.
    loaded.load.plates.forEach((v, i) => {
      const spec = plateSpec(v, unit);
      const pos = along(l, farSeat(rig, l, i, spec.t));
      const out: V3 = [pos[0] - 160, pos[1], pos[2]];
      nodes.push({
        id: farId(loaded.keys[i] as string),
        model: { kind: "plate", spec },
        pos,
        rot: l.rot,
        size: l.size,
        heft: mass,
        from: { pos: out, fade: 0 },
        exit: { pos: out, fade: 0 },
        shadow: i === 0 ? shadow : undefined,
      });
    });
    if (racked)
      for (const at of [-HOOK_AT, HOOK_AT - shaftOf(rig)]) {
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
  } else if (rig.kind === "stack")
    nodes.push(...stackNodes(l, unit, total, away, dark, onSeat));

  // The tray stays where it is.
  if (nodes.length > 0) {
    const table = turntable(rig, box, l, racked, subject);
    for (const n of nodes) n.turntable = table;
  }

  sizes.forEach((value, i) => {
    const spec = plateSpec(value, unit);
    const pos: V3 = [16 + step * (i + 0.42), rowY, 0];
    const size = traySize(spec.r);
    const rot: V3 = [0, -0.72, 0];
    const at: Track["at"] = (d) => {
      const x = 16 + step * (d + 0.42);
      if (x < -step || x > box.width + step) return null;
      return { pos: [x, pos[1], 0], rot, size, fade: 1, shadow: 0 };
    };
    const below: V3 = slides ? [0, 90, 0] : [pos[0], pos[1] + 90, 0];
    nodes.push({
      id: `tray-${value}`,
      model: { kind: "plate", spec },
      // Riding on the slider, so sliding builds no new nodes.
      ...(slides
        ? { track: { slider: tray, index: i, at }, pos: [0, 0, 0] }
        : { pos, rot, size }),
      from: { pos: below },
      exit: { pos: below, fade: 1 },
      heft: 0.2,
    });
  });
  if (flying) {
    const { x, y } = traySpot(flying.value);
    nodes.push({
      id: flying.key,
      model: { kind: "plate", spec: plateSpec(flying.value, unit) },
      pos: [x, y - 60, 160],
      rot: BAR_ROT,
      size: l.size * CARRIED,
      from: { pos: [x, y, 0], size: 40, rot: [0, -0.72, 0] },
      exit: { pos: [x, y, 0], size: 40, fade: 0 },
    });
  }
  return nodes;
}

/** The id of a plate's twin on the other end. */
export const farId = (key: string) => `${key}-far`;

/** Where the twin of plate `i` seats along the bar. */
const farSeat = (rig: Rig, l: Layout, i: number, t: number) =>
  -shaftOf(rig) - (l.seats[i] as number) - t;

/** How far from a plate a finger still gets it. */
const NEAR_PX = 14;

/** How far a finger is from the line between two places on the screen. */
function offLine(
  x: number,
  y: number,
  a: { x: number; y: number },
  b: { x: number; y: number },
) {
  const [dx, dy] = [b.x - a.x, b.y - a.y];
  const long = dx * dx + dy * dy || 1;
  const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / long));
  return Math.hypot(x - a.x - dx * t, y - a.y - dy * t);
}

const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/**
 * How far along a line from the eye it meets a disc, or null when it misses.
 * The disc runs from `from` to `to` along `axis`, measured from `o`.
 */
function meets(
  eye: V3,
  way: V3,
  o: V3,
  axis: V3,
  from: number,
  to: number,
  r: number,
): number | null {
  const e: V3 = [eye[0] - o[0], eye[1] - o[1], eye[2] - o[2]];
  const [ea, wa] = [dot(e, axis), dot(way, axis)];
  const off = (v: V3, a: number): V3 => [
    v[0] - axis[0] * a,
    v[1] - axis[1] * a,
    v[2] - axis[2] * a,
  ];
  const [eo, wo] = [off(e, ea), off(way, wa)];
  const hits: number[] = [];
  if (Math.abs(wa) > 1e-9)
    for (const face of [from, to]) {
      const t = (face - ea) / wa;
      const p: V3 = [eo[0] + wo[0] * t, eo[1] + wo[1] * t, eo[2] + wo[2] * t];
      if (dot(p, p) <= r * r) hits.push(t);
    }
  const [a, b, c] = [dot(wo, wo), dot(eo, wo), dot(eo, eo) - r * r];
  const d = b * b - a * c;
  if (a > 1e-9 && d >= 0) {
    const t = (-b - Math.sqrt(d)) / a;
    const at = ea + wa * t;
    if (at >= from && at <= to) hits.push(t);
  }
  return hits.length > 0 ? Math.min(...hits) : null;
}

/**
 * Which plate is under a finger, on either end: the one you see there, or else
 * the nearest. `view` is how the bar is turned. `seat` is its place before that.
 */
export function plateUnder(
  rig: Rig,
  l: Layout,
  loaded: Loaded,
  unit: WeightUnit,
  box: LoaderBox,
  x: number,
  y: number,
  view: View = plain,
): { index: number; far: boolean; seat: V3; hit: boolean } | null {
  if (rig.kind !== "bar") return null;
  const all = loaded.load.plates.flatMap((v, index) => {
    const { r, t } = plateSpec(v, unit);
    const near = l.seats[index] as number;
    const other = farSeat(rig, l, index, t);
    return [
      { index, far: false, r, t, at: near },
      { index, far: true, r, t, at: other },
    ];
  });
  const found = (p: (typeof all)[number], hit: boolean) => ({
    index: p.index,
    far: p.far,
    seat: along(l, p.at),
    hit,
  });
  // The line through the finger, in the bar's own space.
  const eye = eyeOf(box, view);
  const to = view.unturned([x, y, 0]);
  const way: V3 = [to[0] - eye[0], to[1] - eye[1], to[2] - eye[2]];
  let best: (typeof all)[number] | null = null;
  let first = Number.POSITIVE_INFINITY;
  for (const p of all) {
    const at = meets(
      eye,
      way,
      [l.cx, l.cy, 0],
      l.axis,
      p.at * l.size,
      (p.at + p.t) * l.size,
      p.r * l.size,
    );
    if (at !== null && at < first) {
      first = at;
      best = p;
    }
  }
  if (best) return found(best, true);
  let gap = NEAR_PX;
  for (const p of all)
    for (const face of [p.at, p.at + p.t]) {
      const c = along(l, face);
      const turn = compose(c, l.rot, l.size * p.r);
      const rim = Array.from({ length: 25 }, (_, i) => {
        const a = (i * Math.PI) / 12;
        const at = [0, 1, 2].map(
          (k) =>
            (c[k] as number) +
            (turn[4 + k] as number) * Math.cos(a) +
            (turn[8 + k] as number) * Math.sin(a),
        ) as unknown as V3;
        return toScreen(view.turned(at), box.width, box.height, EYE);
      });
      for (let i = 1; i < rim.length; i++) {
        const [a, b] = [rim[i - 1], rim[i]];
        if (!a || !b) continue;
        const off = offLine(x, y, a, b);
        if (off < gap) {
          gap = off;
          best = p;
        }
      }
    }
  return best && found(best, false);
}

/** Where the bar's name goes: the gap between the biggest plates, so its button never covers one. */
export function barNameSpan(
  rig: Rig,
  l: Layout,
  box: LoaderBox,
): { left: number; width: number } {
  const edge = (at: number, side: 1 | -1) => {
    const p = along(l, at);
    // The two edges of a turned disc are at different depths. Project the
    // rim itself, not a radius at the centre's depth.
    const turn = compose(p, l.rot, l.size);
    let limit = -Infinity;
    for (let i = 0; i < 24; i++) {
      const a = (i * Math.PI) / 12;
      const x =
        p[0] +
        (turn[4] as number) * Math.cos(a) +
        (turn[8] as number) * Math.sin(a);
      const z =
        p[2] +
        (turn[6] as number) * Math.cos(a) +
        (turn[10] as number) * Math.sin(a);
      limit = Math.max(
        limit,
        side * toScreen([x, 0, z], box.width, box.height, EYE).x,
      );
    }
    return limit * side;
  };
  const left = edge(-shaftOf(rig), 1);
  return { left, width: edge(0, -1) - left };
}

const mix = (a: number, b: number, f: number) => a + (b - a) * f;
const mix3 = (a: V3, b: V3, f: number): V3 => [
  mix(a[0], b[0], f),
  mix(a[1], b[1], f),
  mix(a[2], b[2], f),
];

/**
 * The shelf, light to heavy, with one weight in front. Each weight rides on
 * `slider`, so moving along builds no new nodes.
 */
export function shelfNodes({
  shape,
  box,
  unit,
  layout: l,
  sizes,
  slider,
  dark,
  subject = "",
}: {
  shape: PickShape;
  box: LoaderBox;
  unit: WeightUnit;
  layout: Layout;
  sizes: readonly number[];
  slider: Slider;
  dark: boolean;
  /** What it's for. Another subject starts at its own angle. */
  subject?: string;
}): NodeSpec[] {
  const reach = Math.ceil(box.width / 2 / SLOT) + 0.5;
  // Farther back is also nearer the middle of the view, so this undoes that.
  const k = (EYE - SHELF_Z) / EYE;
  const back = (x: number, y: number): V3 => [
    box.width / 2 + (x - box.width / 2) * k,
    box.height / 2 + (y - box.height / 2) * k,
    SHELF_Z,
  ];
  const lying = shape === "dumbbell";
  const shelfRot: V3 = lying ? [0, -1.4, 0] : [-0.1, 0, 0];
  const frontRot: V3 = lying ? [-0.24, -0.72, 0.04] : [-0.1, -0.25, 0];
  const rail: NodeSpec = {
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
  };
  const weights = sizes.map((w, index): NodeSpec => {
    const model = pickModel(shape, w, unit);
    const { r, foot } = reachOf(model);
    // Every size fits its slot, and heavier still looks bigger.
    const fit = Math.sqrt(0.63 / r);
    const small = (shape === "band" ? 26 : 29) * fit;
    const big = l.size * Math.min(1, fit) * 0.9;
    const at: Track["at"] = (d) => {
      if (Math.abs(d) > reach) return null;
      const near = Math.max(0, 1 - Math.abs(d));
      // How far it has come off the shelf.
      const f = near * near * (3 - 2 * near);
      const swing = near > 0 ? Math.sin(Math.PI * d) ** 2 * SWING : 0;
      const x = l.cx + d * SLOT + Math.sign(d) * swing;
      return {
        pos: mix3(back(x, SHELF_Y - foot * small), [x, l.cy, 0], f),
        rot: mix3(shelfRot, frontRot, f),
        size: mix(small * k, big, f),
        fade: 1,
        shadow: f,
        turn: f,
      };
    };
    return {
      id: `pick-${shape}-${w}`,
      model,
      track: { slider, index, at },
      pos: [0, 0, 0],
      // In front it turns around its own middle, and back on the shelf it lies as before.
      turntable: {
        subject,
        box,
        pivot: [l.cx, l.cy, 0],
        points: corners(
          frontRot,
          lying ? wideOf(model) * big : r * big,
          (lying ? r : r * 1.15) * big,
          (shape === "band" ? 0.3 : r) * big,
        ),
        frame: {
          left: MARGIN,
          right: box.width - MARGIN,
          top: SHELF_Y - 24,
          bottom: box.height - TRAY + 6,
        },
      },
      // Black rubber on a black screen needs some light.
      tint: dark && lying ? PALE : null,
      tintAmount: 0.05,
      from: { fade: 0 },
      exit: { fade: 0 },
      shadow: { y: box.height - TRAY - 6, w: l.size * 1.15 },
    };
  });
  return [rail, ...weights];
}

/** How big a plate in your hand is against one on the bar. */
const CARRIED = 0.8;

/** Where a plate in your hand is: above the finger, so you see it, but never past the top. */
export function carriedAt(
  value: number,
  unit: WeightUnit,
  l: Layout,
  x: number,
  y: number,
  box: LoaderBox,
): V3 {
  const z = 160;
  const k = EYE / (EYE - z);
  const r = plateSpec(value, unit).r * l.size * CARRIED;
  const top = box.height / 2 + (4 - box.height / 2) / k + r;
  return [x, Math.max(top, y - 46), z];
}
/** The biggest plate in the tray, so a tray with few plates doesn't draw them over its edges. */
const TRAY_PLATE = (TRAY - 6) / 2;

/** Centre of the touch area, independent of the space needed for captions. */
export const trayAt = (box: LoaderBox) => box.height - TRAY / 2;

/** This many always fit, even on a small phone. */
const TRAY_FITS = 7;
/** The narrowest place in the tray a finger still hits, and a plate's place once the tray slides. */
const TRAY_MIN = 40;
const TRAY_SLOT = 46;

/** How wide each plate's place in the tray is, and whether the tray slides because they don't all fit. */
export function trayFit(count: number, box: LoaderBox) {
  const room = box.width - 32;
  if (count <= Math.max(TRAY_FITS, Math.floor(room / TRAY_MIN)))
    return { step: room / Math.max(1, count), slides: false };
  // The last one in view is cut in half, so you see there are more.
  const inView = Math.floor((box.width - 16) / TRAY_SLOT - 0.5) + 0.5;
  return { step: (box.width - 16) / inView, slides: true };
}

/** A plate comes from its place in the tray and goes back to it. */
function plateTravel(
  { x, size, y }: { x: number; size: number; y: number },
  tip: V3,
): Pick<NodeSpec, "from" | "exit" | "exitsOff"> {
  return {
    from: { pos: tip, size: size * 1.6 },
    exit: { pos: [x, y, 0], size, rot: [0, -0.72, 0], fade: 0 },
    exitsOff: true,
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

/** Half a dumbbell from end to end, in model units. */
const wideOf = (m: Model) =>
  m.kind === "dumbbell" ? 0.46 + 0.34 + m.heavy * 0.62 : 1;

function pickModel(shape: PickShape, w: number, unit: WeightUnit): Model {
  const kg = unit === "kg" ? w : w * 0.4536;
  const heavy = Math.min(1, Math.round((kg / 60) * 40) / 40);
  if (shape === "dumbbell") return { kind: "dumbbell", weight: w, heavy };
  if (shape === "kettlebell")
    return { kind: "kettlebell", kg: Math.round(kg), label: String(w) };
  if (shape === "band") return { kind: "band", heavy };
  return { kind: "ball", weight: w, heavy };
}

/** The slabs come forward a little at the bottom, and to the left. */
const SLAB_ROT: V3 = [-0.16, -0.42, 0];
/** How near the pin a finger gets it, in layout pixels. */
const PIN_PX = 34;
/** From above, slabs are close together on the screen. A step of the pin takes at least this far. */
const PIN_STEP = 14;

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
  // Each slab lies square on the one below it, and that shows from the side.
  const lean = Math.tan(SLAB_ROT[0]);
  const at = (n: number): V3 => [l.cx, y(n), (y(n) - l.cy) * lean];
  return { slab, count, extra, rows, first, s, gap, top, y, at };
}

/** The hole is at a slab's front face, off to the right by the turn. */
const pinIn = ([x, y, z]: V3, s: number): V3 => [
  x - s * 0.17,
  y + 2,
  z + s * 0.42,
];

/** A finger is on the pin, or where it goes in when there's no weight on. */
export function onPin(
  l: Layout,
  unit: WeightUnit,
  total: number,
  box: LoaderBox,
  x: number,
  y: number,
  view: View = plain,
): boolean {
  const v = stackView(l, unit, total);
  const hole = pinIn(v.at(v.count), v.s);
  // From behind, the slabs are in front of it.
  const [eye, out] = [eyeOf(box, view), axesOf(SLAB_ROT)[2]];
  if (dot([eye[0] - hole[0], eye[1] - hole[1], eye[2] - hole[2]], out) <= 0)
    return false;
  const at = toScreen(view.turned(hole), box.width, box.height, EYE);
  return Math.hypot(x - at.x, y - at.y) < PIN_PX;
}

/** How far down the screen a finger takes the pin to the next slab. */
export function pinStep(l: Layout, box: LoaderBox, view: View = plain): number {
  const lean = Math.tan(SLAB_ROT[0]);
  const gap = l.size * 0.31;
  const down = (n: number) =>
    toScreen(
      view.turned([l.cx, l.cy + n * gap, n * gap * lean]),
      box.width,
      box.height,
      EYE,
    ).y;
  return Math.max(PIN_STEP, down(0.5) - down(-0.5));
}

/** How far along a line from the eye it meets a box around `o`, or null when it misses. */
function meetsBox(
  eye: V3,
  way: V3,
  o: V3,
  axes: readonly V3[],
  half: V3,
): number | null {
  const e: V3 = [eye[0] - o[0], eye[1] - o[1], eye[2] - o[2]];
  let [near, far] = [Number.NEGATIVE_INFINITY, Number.POSITIVE_INFINITY];
  axes.forEach((axis, i) => {
    const [at, by, h] = [dot(e, axis), dot(way, axis), half[i] as number];
    // Nudged off zero, a line along a side still gives two ends.
    const k = 1 / (by || 1e-12);
    const ends = [(-h - at) * k, (h - at) * k];
    near = Math.max(near, Math.min(...ends));
    far = Math.min(far, Math.max(...ends));
  });
  return near <= far ? near : null;
}

/** The slab under a finger: the one you see there, or else one right beside it. Null away from the stack. */
export function slabUnder(
  l: Layout,
  unit: WeightUnit,
  total: number,
  box: LoaderBox,
  x: number,
  y: number,
  view: View = plain,
): number | null {
  const v = stackView(l, unit, total);
  const eye = eyeOf(box, view);
  const to = view.unturned([x, y, 0]);
  const way: V3 = [to[0] - eye[0], to[1] - eye[1], to[2] - eye[2]];
  const axes = axesOf(SLAB_ROT);
  const half: V3 = [1.31 * v.s, v.gap / 2, 0.41 * v.s];
  let best: number | null = null;
  let first = Number.POSITIVE_INFINITY;
  for (let n = v.first; n < v.first + v.rows; n++) {
    const at = meetsBox(eye, way, v.at(n), axes, half);
    if (at !== null && at < first) {
      first = at;
      best = n;
    }
  }
  if (best !== null) return best;
  let gap = Number.POSITIVE_INFINITY;
  for (let n = v.first; n < v.first + v.rows; n++) {
    const outline = corners(SLAB_ROT, ...half).map((p) => {
      const c = v.at(n);
      return toScreen(
        view.turned([c[0] + p[0], c[1] + p[1], c[2] + p[2]]),
        box.width,
        box.height,
        EYE,
      );
    });
    const xs = outline.map((p) => p.x);
    const ys = outline.map((p) => p.y);
    if (x < Math.min(...xs) - 10 || x > Math.max(...xs) + 10) continue;
    if (y < Math.min(...ys) - 10 || y > Math.max(...ys) + 10) continue;
    const c = toScreen(view.turned(v.at(n)), box.width, box.height, EYE);
    const off = Math.abs(c.y - y);
    if (off < gap) {
      gap = off;
      best = n;
    }
  }
  return best;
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
  const rot = SLAB_ROT;
  // Through the slabs, so they show in the gap above the pin.
  const across = compose([0, 0, 0], rot, v.s * 0.62);
  const nodes: NodeSpec[] = [-1, 1].map((d, i) => ({
    id: `rod-${i}`,
    model: { kind: "rod" as const, length: ROWS * 0.17 },
    pos: [
      l.cx + d * (across[0] as number),
      l.cy + d * (across[1] as number),
      d * (across[2] as number),
    ],
    rot,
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
      pos: v.at(n),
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
      pos: [l.cx, v.y(v.first) - v.gap * 0.8, v.at(v.first)[2]],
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
      pos: pinIn(v.at(v.count), v.s),
      rot,
      size: v.s * 0.62,
      heft: 0.1,
      from: { pos: [l.cx, l.cy, 500], fade: 0 },
      exit: { pos: [l.cx, l.cy, 500], fade: 0 },
    });
  return nodes;
}
