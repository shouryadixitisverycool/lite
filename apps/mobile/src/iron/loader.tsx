// Loading a set's weight by hand: plates onto a bar, a pick from the dumbbell
// rack, a pin in the stack. Every drag has a tap that does the same, and the
// weight can still be typed on the deck's number pad.
import type { WeightUnit } from "@lite/core";
import { type RefObject, useEffect, useMemo, useRef, useState } from "react";
import { View } from "react-native";
import { Haptic } from "@/ui/haptic";
import { Icon } from "@/ui/icon";
import { Pressable } from "@/ui/pressable";
import { Text, themedStyles, useColors } from "@/ui/theme";
import {
  addPlate,
  type BarLoad,
  bare,
  barTotal,
  heft,
  loadBar,
  loadBelt,
  PLATES,
  plateSpec,
  type Rig,
  rackSizes,
  removePlate,
  rigFor,
  STACK,
  toGrams,
  toUnit,
} from "./load";
import { axisOf, type V3 } from "./math";
import type { Model } from "./models";
import { EYE, type NodeSpec, stage } from "./stage";
import { usePan } from "./use-pan";

/** The right end comes at you, so every plate shows its face or its rim. */
export const BAR_ROT: V3 = [0.06, -0.95, 0.05];
const AXIS = axisOf(BAR_ROT);
const REP_ROLL = 0.42;
/** How much of a machine's stack shows at once. */
const ROWS = 6;
const PX_PER_PICK = 30;
/** Ten plates on and off is one change to save, not ten. */
const SETTLE_MS = 450;

export interface LoaderBox {
  width: number;
  height: number;
  /** How much of the width the equipment may use, from the left. */
  gear: number;
}

/** The plates to pick from, along the bottom. */
const TRAY = 68;

interface Loaded {
  load: BarLoad;
  /** One per plate, so a plate keeps its identity while others come and go. */
  keys: string[];
}

let serial = 0;
const newKey = () => `plate-${++serial}`;

// A plate you put on clicks when it lands. The ones already on the bar when a
// set opens, or that a sync brought, land silently.
let touchedMs = 0;
const seated = () => {
  if (Date.now() - touchedMs < 2000) Haptic.click();
};

export interface LoaderProps {
  /** The set being loaded. A new id starts over from `grams` and `reps`. */
  id: string;
  equipment: string | null;
  unit: WeightUnit;
  grams: number;
  /** Rolls the bar a little with every rep. */
  reps: number;
  /** Last time's weight. Passing through it clicks. */
  lastGrams: number | null;
  /** Nothing on the floor while the figure has it. */
  hidden: boolean;
  box: LoaderBox;
  origin: RefObject<{ x: number; y: number }>;
  /** The weight on the bar, on every change. */
  onLive: (grams: number) => void;
  /** Once the plates settle. May return its save. Until that lands, the store's old value is ignored. */
  onWeight: (grams: number) => unknown;
}

export function useLoader(p: LoaderProps) {
  const { unit, equipment, box } = p;
  const rig = useMemo(() => rigFor(equipment, unit), [equipment, unit]);
  const make = (grams: number): Loaded => {
    const total = toUnit(grams, unit);
    const load =
      rig.kind === "bar"
        ? loadBar(total, rig.bars, unit)
        : rig.kind === "belt"
          ? loadBelt(total, unit)
          : { bar: total, plates: [], odd: 0 };
    return { load, keys: load.plates.map(newKey) };
  };
  const [loaded, setLoaded] = useState<Loaded>(() => make(p.grams));
  const [flying, setFlying] = useState<{ key: string; value: number } | null>(
    null,
  );
  const sides = rig.kind === "bar" ? 2 : 1;
  const total = barTotal(loaded.load, sides);
  // The stored grams while they show the same number, so looking at a pound weight never rewrites it.
  const grams =
    toUnit(p.grams, unit) === total ? p.grams : toGrams(total, unit);

  const now = useRef({ grams, p });
  now.current = { grams, p };
  const saved = useRef(p.grams);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saving = useRef(0);
  const lastSave = useRef<unknown>(true);
  const track = (save: unknown) => {
    if (!(save instanceof Promise)) return;
    saving.current++;
    lastSave.current = save;
    void save.finally(() => saving.current--);
  };
  const flush = useRef(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    const { grams, p } = now.current;
    // Already saved, or still on its way.
    if (grams === saved.current) return lastSave.current;
    saved.current = grams;
    track(p.onWeight(grams));
    return lastSave.current;
  }).current;
  const later = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(flush, SETTLE_MS);
  };
  // Follow the store only when it changes itself. Between our save and the
  // re-read it still shows the old value, and going by that would undo the
  // plate you just put on.
  const seen = useRef({
    id: p.id,
    equipment,
    unit,
    grams: p.grams,
  });
  const swapped =
    seen.current.id !== p.id ||
    seen.current.equipment !== equipment ||
    seen.current.unit !== unit;
  const moved = seen.current.grams !== p.grams;
  if (swapped || moved) {
    const rigSame =
      seen.current.equipment === equipment && seen.current.unit === unit;
    seen.current = { id: p.id, equipment, unit, grams: p.grams };
    // Our own save coming back, or a drag still going, leaves the bar alone.
    const ours =
      !swapped &&
      (timer.current !== null ||
        saving.current > 0 ||
        p.grams === saved.current);
    if (!ours) {
      saved.current = p.grams;
      // An earlier failed save is over, so it mustn't block the next tick.
      lastSave.current = true;
      // The same load for the next set stays on the bar, as it would in the gym.
      if (!rigSame || toUnit(p.grams, unit) !== total) setLoaded(make(p.grams));
    }
  }
  useEffect(
    () => () => {
      flush();
      touchedMs = 0;
    },
    [flush],
  );

  const change = (next: Loaded) => {
    touchedMs = Date.now();
    const from = total;
    const to = barTotal(next.load, sides);
    setLoaded(next);
    now.current.grams = toGrams(to, unit);
    p.onLive(now.current.grams);
    later();
    const last = p.lastGrams === null ? null : toUnit(p.lastGrams, unit);
    return last !== null && to === last && from !== last;
  };
  const put = (value: number, key = newKey()) => {
    const load = addPlate(loaded.load, value);
    const at = load.plates.lastIndexOf(value);
    const keys = [...loaded.keys];
    keys.splice(at, 0, key);
    change({ load, keys });
  };
  const take = (index: number) => {
    const value = loaded.load.plates[index];
    if (value === undefined) return;
    Haptic.tap();
    change({
      load: removePlate(loaded.load, index),
      keys: loaded.keys.filter((_, i) => i !== index),
    });
  };
  const set = (value: number) => {
    const next = make(toGrams(value, unit));
    // Reuse the plates that stay, so only the difference moves.
    const pool = loaded.load.plates.map((v, i) => ({
      v,
      k: loaded.keys[i] as string,
    }));
    const keys = next.load.plates.map((v, i) => {
      const j = pool.findIndex((x) => x.v === v);
      return j < 0
        ? (next.keys[i] as string)
        : (pool.splice(j, 1)[0]?.k as string);
    });
    return change({ load: next.load, keys });
  };
  const cycleBar = () => {
    if (rig.kind !== "bar") return;
    const i = rig.bars.indexOf(loaded.load.bar);
    const bar = rig.bars[(i + 1) % rig.bars.length] ?? rig.bars[0] ?? 0;
    Haptic.tick();
    change({ ...loaded, load: { ...loaded.load, bar, odd: 0 } });
  };
  const layout = place(rig, box, loaded, unit);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `layout` follows from the rest
  const nodes = useMemo(
    () =>
      p.hidden
        ? NOTHING
        : buildNodes({
            rig,
            box,
            loaded,
            unit,
            total,
            reps: p.reps,
            flying,
            layout,
          }),
    [p.hidden, rig, box, loaded, unit, total, p.reps, flying],
  );

  return {
    nodes,
    /** The weight on the bar now. */
    grams,
    /** One side's plates, for the bar the figure holds. */
    plates: loaded.load.plates,
    /** Saves what's on the bar now, and returns that save. Call it before anything that reads the set. */
    flush,
    controls: p.hidden ? null : (
      <Controls
        rig={rig}
        box={box}
        loaded={loaded}
        unit={unit}
        total={total}
        layout={layout}
        setFlying={setFlying}
        put={put}
        take={take}
        set={set}
        cycleBar={cycleBar}
        origin={p.origin}
        exact={bare(grams, unit)}
      />
    ),
  };
}

const NOTHING: readonly NodeSpec[] = [];

interface Layout {
  cx: number;
  cy: number;
  size: number;
  /** Where each plate seats along the bar, in model units. */
  seats: number[];
  end: number;
}

function place(
  rig: Rig,
  box: LoaderBox,
  loaded: Loaded,
  unit: WeightUnit,
): Layout {
  const room = box.height - TRAY;
  if (rig.kind === "stack") {
    const wide = box.gear - 24;
    return {
      cx: box.gear / 2,
      cy: room / 2 + 4,
      size: Math.min((room - 16) / (ROWS + 0.4) / 0.31, wide / 2.62),
      seats: [],
      end: 0,
    };
  }
  const size = Math.min(box.gear * 0.38, room * 0.44, 170);
  const cy = room * 0.5;
  let x = 0.012;
  const seats = loaded.load.plates.map((v) => {
    const at = x;
    x += plateSpec(v, unit).t + 0.012;
    return at;
  });
  return {
    cx: box.gear * (rig.kind === "bar" ? 0.36 : 0.5),
    cy,
    size,
    seats,
    end: x,
  };
}

const along = (l: Layout, at: number, lift = 0): V3 => [
  l.cx + AXIS[0] * at * l.size,
  l.cy + AXIS[1] * at * l.size + lift,
  AXIS[2] * at * l.size,
];

function buildNodes({
  rig,
  box,
  loaded,
  unit,
  total,
  reps,
  flying,
  layout: l,
}: {
  rig: Rig;
  box: LoaderBox;
  loaded: Loaded;
  unit: WeightUnit;
  total: number;
  reps: number;
  flying: { key: string; value: number } | null;
  layout: Layout;
}): NodeSpec[] {
  const roll = -reps * REP_ROLL;
  const mass = heft(toGrams(total, unit));
  const floor = l.cy + l.size * 1.08;
  const nodes: NodeSpec[] = [];
  const away: V3 = [l.cx - 60, l.cy - 700, 0];

  if (rig.kind === "bar") {
    nodes.push({
      id: "bar",
      model: {
        kind: "bar",
        ez: rig.bars[0] === 10 || rig.bars[0] === 25,
        label: String(loaded.load.bar),
      },
      pos: [l.cx, l.cy, 0],
      rot: BAR_ROT,
      size: l.size,
      roll,
      heft: mass,
      from: { pos: away },
      exit: { pos: away, fade: 1 },
      shadow: { y: floor, w: l.size * 1.5 },
    });
    loaded.load.plates.forEach((v, i) => {
      nodes.push({
        id: loaded.keys[i] as string,
        model: { kind: "plate", spec: plateSpec(v, unit) },
        pos: along(l, l.seats[i] as number),
        rot: BAR_ROT,
        size: l.size,
        roll,
        heft: mass,
        ...plateTravel(v, unit, box, along(l, 2.6)),
      });
    });
    if (loaded.load.plates.length > 0)
      nodes.push({
        id: "clip",
        model: { kind: "clip" },
        pos: along(l, l.end),
        rot: BAR_ROT,
        size: l.size,
        roll,
        heft: mass,
        from: { pos: along(l, 3) },
        exit: { pos: along(l, 3), fade: 0 },
      });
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
      });
      z += spec.t * 0.8;
    });
  } else if (rig.kind === "pick") {
    const sizes = pickSizes(rig.shape, unit, total);
    const at = sizes.indexOf(total);
    for (let d = -2; d <= 2; d++) {
      const w = sizes[at + d];
      if (w === undefined) continue;
      const near = d === 0;
      // Farther back is also nearer the middle of the view, so this undoes that
      // and the next sizes stay inside the equipment's own part of the box.
      const back = Math.abs(d) * 700;
      const middle = box.width / 2;
      const x =
        middle + (l.cx + d * box.gear * 0.32 - middle) * (1 + back / EYE);
      nodes.push({
        id: `pick-${w}`,
        model: pickModel(rig.shape, w, unit),
        pos: [near ? l.cx : x, l.cy - (near ? 0 : 44), -back],
        rot:
          rig.shape === "dumbbell" ? [-0.24, -0.72, 0.04] : [-0.14, -0.25, 0],
        size:
          l.size * (rig.shape === "dumbbell" ? 0.86 : 0.76) * (near ? 1 : 0.8),
        roll: near && rig.shape === "dumbbell" ? roll : 0,
        fade: Math.abs(d) === 2 ? 0 : 1,
        heft: heft(toGrams(w, unit)) * 0.6,
        from: { pos: [l.cx + d * box.width, l.cy, -900], fade: 0 },
        exit: {
          pos: [l.cx + Math.sign(d || 1) * box.width, l.cy, -900],
          fade: 0,
        },
        shadow: near
          ? { y: floor - l.size * 0.14, w: l.size * 1.15 }
          : undefined,
      });
    }
  } else nodes.push(...stackNodes(l, unit, total, away));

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

const trayAt = (box: LoaderBox) => box.height - TRAY / 2;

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
): Pick<NodeSpec, "from" | "exit" | "onSeat"> {
  const { x, size } = traySpot(value, unit, box);
  return {
    from: { pos: tip, size: size * 1.6 },
    exit: { pos: [x, trayAt(box), 0], size, rot: [0, -0.72, 0], fade: 0 },
    onSeat: seated,
  };
}

const pickSizes = (
  shape: Extract<Rig, { kind: "pick" }>["shape"],
  unit: WeightUnit,
  total: number,
) => {
  const all = rackSizes(shape, unit);
  // A weight that isn't on the rack (typed in, or from another gym) gets its own place on it.
  return all.includes(total) ? all : [...all, total].sort((a, b) => a - b);
};

export function pickModel(
  shape: Extract<Rig, { kind: "pick" }>["shape"],
  w: number,
  unit: WeightUnit,
): Model {
  const kg = unit === "kg" ? w : w * 0.4536;
  const heavy = Math.min(1, Math.round((kg / 60) * 40) / 40);
  if (shape === "dumbbell") return { kind: "dumbbell", weight: w, heavy };
  if (shape === "kettlebell")
    return { kind: "kettlebell", kg: Math.round(kg), label: String(w) };
  if (shape === "band") return { kind: "band", heavy };
  return { kind: "ball", weight: w, heavy };
}

function stackView(l: Layout, unit: WeightUnit, total: number) {
  const { slab } = STACK[unit];
  const count = Math.floor(total / slab + 1e-6);
  const extra = Math.round((total - count * slab) * 1000) / 1000;
  const first = Math.max(1, count - 4);
  const s = l.size;
  const gap = s * 0.31;
  const top = l.cy - ((ROWS - 1.7) / 2) * gap;
  const lift = -gap * 0.7;
  const y = (n: number) => top + (n - first) * gap + (n <= count ? lift : 0);
  return { slab, count, extra, first, s, gap, top, y };
}

function stackNodes(
  l: Layout,
  unit: WeightUnit,
  total: number,
  away: V3,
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
  for (let n = v.first; n < v.first + ROWS; n++) {
    nodes.push({
      id: `slab-${n}`,
      model: { kind: "slab", label: String(n * v.slab), on: n <= v.count },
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
      model: { kind: "slab", label: String(v.extra), on: true },
      pos: [l.cx, v.y(v.first) - v.gap * 0.8, 0],
      rot,
      size: v.s * 0.72,
      from: { pos: [l.cx + 260, v.y(v.first) - 60, 0] },
      exit: { pos: [l.cx + 260, v.y(v.first) - 60, 0], fade: 0 },
      onSeat: seated,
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

function Controls({
  rig,
  box,
  loaded,
  unit,
  total,
  layout: l,
  setFlying,
  put,
  take,
  set,
  cycleBar,
  origin,
  exact,
}: {
  rig: Rig;
  box: LoaderBox;
  loaded: Loaded;
  unit: WeightUnit;
  total: number;
  layout: Layout;
  setFlying: (f: { key: string; value: number } | null) => void;
  put: (value: number, key?: string) => void;
  take: (index: number) => void;
  /** True when the new load is last time's weight. */
  set: (value: number) => boolean;
  cycleBar: () => void;
  origin: RefObject<{ x: number; y: number }>;
  exact: string;
}) {
  const styles = useStyles();
  const _c = useColors();
  // Taken off screen mid-drag: a plate still in hand goes back to the tray.
  const letGo = useRef(setFlying);
  letGo.current = setFlying;
  useEffect(() => () => letGo.current(null), []);
  const plates = PLATES[unit];
  const step = (box.width - 32) / plates.length;
  const sizes = rig.kind === "pick" ? pickSizes(rig.shape, unit, total) : [];
  const { slab, addOn, max } = STACK[unit];

  // From here on, everything steps through one function, so drags, taps and a screen reader agree.
  const nudge = (by: number) => {
    let next = total;
    if (rig.kind === "pick") {
      const i = sizes.indexOf(total);
      next = sizes[Math.min(sizes.length - 1, Math.max(0, i + by))] ?? total;
    } else if (rig.kind === "stack")
      next = Math.min(
        max,
        Math.max(0, (Math.floor(total / slab + 1e-6) + by) * slab),
      );
    else {
      const small = (plates.at(-1)?.value ?? 1) * (rig.kind === "bar" ? 2 : 1);
      next = Math.max(0, total + by * small);
    }
    if (next === total) return Haptic.reject();
    if (set(next)) return Haptic.confirm();
    if (rig.kind === "stack") Haptic.click();
    else Haptic.tick();
  };
  const latest = useRef({ nudge });
  latest.current = { nudge };

  /** The plate under a finger, outermost first. */
  const plateAt = (x: number, y: number): number => {
    if (rig.kind !== "bar" && rig.kind !== "belt") return -1;
    for (let i = loaded.load.plates.length - 1; i >= 0; i--) {
      const spec = plateSpec(loaded.load.plates[i] as number, unit);
      const at =
        rig.kind === "bar"
          ? along(l, (l.seats[i] as number) + spec.t)
          : ([l.cx, l.cy + l.size * 0.53, 20] as const);
      const k = EYE / (EYE - at[2]);
      const px = box.width / 2 + (at[0] - box.width / 2) * k;
      const py = stage.height / 2 + (at[1] - stage.height / 2) * k;
      const r = spec.r * l.size * k * (rig.kind === "bar" ? 1 : 0.7);
      const rx = r * (rig.kind === "bar" ? 0.82 : 0.95);
      if (((x - px) / rx) ** 2 + ((y - py) / r) ** 2 < 1) return i;
    }
    return -1;
  };

  // The big area: pull a plate off, walk the rack, move the pin.
  const drag = useRef({ plate: -1, stepped: 0 });
  const area = usePan({
    origin,
    axis: rig.kind === "pick" ? "x" : rig.kind === "stack" ? "y" : "any",
    claim: (x, y) =>
      rig.kind === "pick" || rig.kind === "stack" || plateAt(x, y) >= 0,
    onTap: (x, y) => {
      if (rig.kind === "bar" || rig.kind === "belt") return take(plateAt(x, y));
      if (rig.kind === "pick") {
        if (Math.abs(x - l.cx) > box.gear * 0.2)
          latest.current.nudge(x > l.cx ? 1 : -1);
        return;
      }
      const v = stackView(l, unit, total);
      let best = v.count;
      let gap = Number.POSITIVE_INFINITY;
      for (let n = v.first; n < v.first + ROWS; n++) {
        const d = Math.abs(v.y(n) - y);
        if (d < gap) {
          gap = d;
          best = n;
        }
      }
      if (best !== v.count) latest.current.nudge(best - v.count);
    },
    onStart: ({ x0, y0 }) => {
      drag.current = { plate: plateAt(x0, y0), stepped: 0 };
    },
    onMove: ({ dx, dy }) => {
      const d = drag.current;
      if (rig.kind === "bar" || rig.kind === "belt") {
        const key = loaded.keys[d.plate];
        if (!key) return;
        const seat = along(l, l.seats[d.plate] ?? 0);
        stage.hold(key, {
          pos: [seat[0] + dx, seat[1] + dy, seat[2] + 60],
        });
        return;
      }
      const at =
        rig.kind === "pick"
          ? Math.trunc(-dx / PX_PER_PICK)
          : Math.trunc(dy / (l.size * 0.31));
      if (at === d.stepped) return;
      const by = at - d.stepped;
      d.stepped = at;
      latest.current.nudge(by);
    },
    onEnd: ({ dx, dy, vx }, cancelled) => {
      const d = drag.current;
      if (rig.kind === "bar" || rig.kind === "belt") {
        const key = loaded.keys[d.plate];
        if (!key) return;
        if (!cancelled && Math.hypot(dx, dy) > 64) take(d.plate);
        else stage.release(key);
        return;
      }
      // A flick keeps walking down the rack.
      const extra = rig.kind === "pick" ? Math.trunc(-vx * 5) : 0;
      if (!cancelled && extra !== 0) latest.current.nudge(extra);
    },
  });

  // The tray: pick a plate up and carry it to the bar.
  const carried = useRef<{ key: string; value: number } | null>(null);
  const tray = usePan({
    origin,
    axis: "any",
    onStart: ({ x0 }) => {
      const value = plates[Math.floor((x0 - 16) / step)]?.value;
      if (value === undefined) return;
      const f = { key: newKey(), value };
      carried.current = f;
      Haptic.tap();
      setFlying(f);
    },
    onMove: ({ x, y }) => {
      if (carried.current)
        stage.hold(carried.current.key, { pos: [x, y - 46, 160] });
    },
    onEnd: ({ y }, cancelled) => {
      const f = carried.current;
      carried.current = null;
      setFlying(null);
      if (!f || cancelled || y > trayAt(box) - 40) return;
      put(f.value, f.key);
      // After the plate has its seat, let it go there.
      setTimeout(() => stage.release(f.key), 0);
    },
  });

  return (
    <>
      <View
        {...area}
        style={[styles.area, { height: box.height - TRAY }]}
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel="Weight"
        accessibilityValue={{ text: `${exact} ${unit}` }}
        accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
        onAccessibilityAction={(e) => {
          const a = e.nativeEvent.actionName;
          if (a === "increment") nudge(1);
          else if (a === "decrement") nudge(-1);
        }}
      />
      {rig.kind === "bar" && rig.bars.length > 1 && (
        <Pressable
          onPress={cycleBar}
          accessibilityRole="button"
          accessibilityLabel={`${loaded.load.bar} ${unit} bar`}
          accessibilityHint="Swaps the bar"
          style={[
            styles.barTag,
            // With the bar in the middle, the label goes to the free corner.
            box.gear === box.width ? styles.barTagEnd : styles.barTagMid,
          ]}
        >
          <Text role="small" style={styles.barText}>
            {loaded.load.bar} {unit} bar
          </Text>
        </Pressable>
      )}
      {(rig.kind === "bar" || rig.kind === "belt") && (
        <View {...tray} style={styles.tray}>
          {plates.map((spec) => (
            <Pressable
              key={spec.value}
              onPress={() => put(spec.value)}
              accessibilityRole="button"
              accessibilityLabel={`Add ${spec.value} ${unit}${rig.kind === "bar" ? " each side" : ""}`}
              style={styles.flex}
            />
          ))}
        </View>
      )}
      {(rig.kind === "pick" || rig.kind === "stack") && (
        <View style={styles.steps}>
          <Step icon="remove" label="Lighter" onPress={() => nudge(-1)} />
          {rig.kind === "stack" && (
            <Step
              text={`+${addOn}`}
              label={`Add-on ${addOn} ${unit}`}
              onPress={() => {
                const base = Math.floor(total / slab + 1e-6) * slab;
                set(total === base ? base + addOn : base);
                Haptic.tick();
              }}
            />
          )}
          <Step icon="add" label="Heavier" onPress={() => nudge(1)} />
        </View>
      )}
    </>
  );
}

function Step({
  icon,
  text,
  label,
  onPress,
}: {
  icon?: "add" | "remove";
  text?: string;
  label: string;
  onPress: () => void;
}) {
  const styles = useStyles();
  const _c = useColors();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={styles.step}
    >
      {icon && <Icon name={icon} size="medium" color="text" />}
      {text && <Text role="heading">{text}</Text>}
    </Pressable>
  );
}

const useStyles = themedStyles((c) => ({
  flex: { flex: 1 },
  area: { position: "absolute", left: 0, right: 0, top: 0 },
  barTag: {
    position: "absolute",
    bottom: TRAY - 14,
    minHeight: 48,
    paddingHorizontal: 12,
    justifyContent: "center",
  },
  barTagMid: { left: "38%" },
  barTagEnd: { right: 8 },
  barText: { color: c.muted },
  tray: {
    position: "absolute",
    left: 16,
    right: 16,
    bottom: 0,
    height: TRAY,
    flexDirection: "row",
  },
  steps: {
    position: "absolute",
    left: 16,
    right: 16,
    bottom: 6,
    flexDirection: "row",
    gap: 8,
  },
  step: {
    flex: 1,
    height: 52,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: c.secondary,
  },
}));
