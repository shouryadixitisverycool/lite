// The set control. You don't type a weight, you load it: plates onto a bar,
// a pick from the dumbbell rack, a pin in the stack. Reps are the same thumb
// rolling the bar. The workout and the routine editor both use it.
import type { WeightUnit } from "@lite/core";
import { useEffect, useMemo, useRef, useState } from "react";
import { AccessibilityInfo, Animated, Pressable, View } from "react-native";
import { useReduceMotion } from "@/friends/components";
import { Haptic } from "@/ui/haptic";
import { Text, themedStyles, useColors } from "@/ui/theme";
import { Glyph } from "./glyph";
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
import { NumberPad } from "./number-pad";
import { EYE, type NodeSpec, stage } from "./stage";
import { usePan } from "./use-pan";

/** The right end comes at you, so every plate shows its face or its rim. */
export const BAR_ROT: V3 = [0.06, -0.95, 0.05];
const AXIS = axisOf(BAR_ROT);
const REP_ROLL = 0.42;
const REPS_COLUMN = 104;
/** How much of a machine's stack shows at once. */
const ROWS = 9;
const PX_PER_REP = 22;
const PX_PER_PICK = 30;
/** Ten plates on and off is one change to save, not ten. */
const SETTLE_MS = 450;

export type LoaderMode =
  /** In your hands: load it. */
  | "front"
  /** Behind the rest plate, out of focus. */
  | "back"
  /** On the hooks. */
  | "racked";

export interface LoaderBox {
  width: number;
  /** The top of the 3D area and the middle of the tray, in window pixels. */
  top: number;
  tray: number;
}

interface Loaded {
  load: BarLoad;
  /** One per plate, so a plate keeps its identity while others come and go. */
  keys: string[];
}

let serial = 0;
const newKey = () => `plate-${++serial}`;

export interface LoaderProps {
  /** The set being loaded. A new id starts over from `grams` and `reps`. */
  id: string;
  equipment: string | null;
  unit: WeightUnit;
  grams: number;
  reps: number;
  /** Last time's weight. Passing through it clicks. */
  lastGrams: number | null;
  mode: LoaderMode;
  box: LoaderBox;
  /** May return its save. Until that lands, the store's old value is ignored. */
  onWeight: (grams: number) => unknown;
  /** The change in reps since the last call. */
  onReps: (delta: number) => unknown;
  /** Touching anything while it's in the back brings it forward. */
  onTouch?: () => void;
}

export function useLoader(p: LoaderProps) {
  const { unit, equipment, box, mode } = p;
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
  const [reps, setReps] = useState(p.reps);
  const [flying, setFlying] = useState<{ key: string; value: number } | null>(
    null,
  );
  /** The number pad is up. It draws over everything, but its touches still pass through here. */
  const [typing, setTyping] = useState(false);
  /** Goes up each time a set without reps was refused. */
  const [asked, setAsked] = useState(0);
  const sides = rig.kind === "bar" ? 2 : 1;
  const total = barTotal(loaded.load, sides);
  // The stored grams while they show the same number, so looking at a pound weight never rewrites it.
  const grams =
    toUnit(p.grams, unit) === total ? p.grams : toGrams(total, unit);

  const now = useRef({ grams, reps, p });
  now.current = { grams, reps, p };
  const saved = useRef({ grams: p.grams, reps: p.reps });
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saving = useRef(0);
  const track = (save: unknown) => {
    if (!(save instanceof Promise)) return;
    saving.current++;
    void save.finally(() => saving.current--);
  };
  const flush = useRef(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    const { grams, reps, p } = now.current;
    if (grams !== saved.current.grams) {
      saved.current.grams = grams;
      track(p.onWeight(grams));
    }
    if (reps !== saved.current.reps) {
      const delta = reps - saved.current.reps;
      saved.current.reps = reps;
      track(p.onReps(delta));
    }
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
    reps: p.reps,
  });
  const swapped =
    seen.current.id !== p.id ||
    seen.current.equipment !== equipment ||
    seen.current.unit !== unit;
  const moved = seen.current.grams !== p.grams || seen.current.reps !== p.reps;
  if (swapped || moved) {
    const rigSame =
      seen.current.equipment === equipment && seen.current.unit === unit;
    seen.current = { id: p.id, equipment, unit, grams: p.grams, reps: p.reps };
    // Our own save coming back, or a drag still going, leaves the bar alone.
    const ours =
      !swapped &&
      (timer.current !== null ||
        saving.current > 0 ||
        (p.grams === saved.current.grams && p.reps === saved.current.reps));
    if (swapped && asked > 0) setAsked(0);
    if (!ours) {
      saved.current = { grams: p.grams, reps: p.reps };
      // The same load for the next set stays on the bar, as it would in the gym.
      if (!rigSame || toUnit(p.grams, unit) !== total) setLoaded(make(p.grams));
      if (reps !== p.reps) setReps(p.reps);
    }
  }
  useEffect(() => flush, [flush]);

  const touch = () => p.onTouch?.();
  const change = (next: Loaded) => {
    const from = total;
    const to = barTotal(next.load, sides);
    setLoaded(next);
    later();
    const last = p.lastGrams === null ? null : toUnit(p.lastGrams, unit);
    return last !== null && to === last && from !== last;
  };
  const put = (value: number, key = newKey()) => {
    touch();
    const load = addPlate(loaded.load, value);
    const at = load.plates.lastIndexOf(value);
    const keys = [...loaded.keys];
    keys.splice(at, 0, key);
    change({ load, keys });
  };
  const take = (index: number) => {
    touch();
    const value = loaded.load.plates[index];
    if (value === undefined) return;
    Haptic.plateOff(heft(toGrams(value * 4, unit)));
    change({
      load: removePlate(loaded.load, index),
      keys: loaded.keys.filter((_, i) => i !== index),
    });
  };
  const set = (value: number) => {
    touch();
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
    Haptic.lift(0.3);
    change({ ...loaded, load: { ...loaded.load, bar, odd: 0 } });
  };
  const addReps = (by: number) => {
    touch();
    const next = Math.min(1000, Math.max(0, now.current.reps + by));
    if (next === now.current.reps) {
      Haptic.stop();
      return;
    }
    now.current.reps = next;
    setReps(next);
    Haptic.tick();
    later();
  };

  const layout = place(rig, box, loaded, unit, total);
  const nodes = buildNodes({
    rig,
    box,
    loaded,
    unit,
    total,
    reps,
    mode,
    flying,
    layout,
  });

  return {
    nodes,
    grams,
    reps,
    /** Saves what's on the bar now. Call it before anything that reads the set. */
    flush,
    rig,
    addReps,
    typing,
    /** Points at the reps: a set can't be done with none. */
    askReps: () => {
      Haptic.stop();
      setAsked((n) => n + 1);
      AccessibilityInfo.announceForAccessibility("Set the reps first");
    },
    controls: (
      <Controls
        rig={rig}
        box={box}
        loaded={loaded}
        unit={unit}
        total={total}
        reps={reps}
        layout={layout}
        flying={flying}
        setFlying={setFlying}
        put={put}
        take={take}
        set={set}
        cycleBar={cycleBar}
        addReps={addReps}
        touch={touch}
        exact={bare(grams, unit)}
        typing={typing}
        setTyping={setTyping}
        asked={reps === 0 ? asked : 0}
      />
    ),
  };
}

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
  _total: number,
): Layout {
  const room = box.tray - 58 - box.top;
  if (rig.kind === "stack") {
    // Under the number and left of the reps, whatever the screen's shape.
    const head = box.top + 104;
    const deep = box.tray - 52 - head;
    const wide = box.width - REPS_COLUMN - 14;
    return {
      cx: 10 + wide / 2,
      cy: head + deep / 2,
      size: Math.min(deep / (ROWS + 0.4) / 0.31, wide / 2.62),
      seats: [],
      end: 0,
    };
  }
  const size = Math.min(box.width * 0.38, room * 0.44, 170);
  const cy = box.top + room * 0.52;
  let x = 0.012;
  const seats = loaded.load.plates.map((v) => {
    const at = x;
    x += plateSpec(v, unit).t + 0.012;
    return at;
  });
  return {
    cx: box.width * (rig.kind === "bar" ? 0.36 : 0.42),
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
  mode,
  flying,
  layout: l,
}: {
  rig: Rig;
  box: LoaderBox;
  loaded: Loaded;
  unit: WeightUnit;
  total: number;
  reps: number;
  mode: LoaderMode;
  flying: { key: string; value: number } | null;
  layout: Layout;
}): NodeSpec[] {
  const roll = -reps * REP_ROLL;
  const mass = heft(toGrams(total, unit));
  const back = mode === "back";
  const drop = mode === "racked" ? 44 : 0;
  // Out of focus: further away and higher, where the fog dims it.
  const shift = (v: V3): V3 =>
    back ? [v[0] + 30, v[1] - 90, v[2] - 1100] : [v[0], v[1] + drop, v[2]];
  const floor = l.cy + l.size * 1.12 + 26;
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
      pos: shift([l.cx, l.cy, 0]),
      rot: BAR_ROT,
      size: l.size,
      roll,
      heft: mass,
      from: { pos: away },
      exit: { pos: away, fade: 1 },
      shadow: back ? undefined : { y: floor, w: l.size * 1.5 },
    });
    loaded.load.plates.forEach((v, i) => {
      nodes.push({
        id: loaded.keys[i] as string,
        model: { kind: "plate", spec: plateSpec(v, unit) },
        pos: shift(along(l, l.seats[i] as number)),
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
        pos: shift(along(l, l.end)),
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
      pos: shift([l.cx, l.cy + s * 0.55, 0]),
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
        pos: shift([l.cx, l.cy + s * 0.62, z * s]),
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
      nodes.push({
        id: `pick-${w}`,
        model: pickModel(rig.shape, w, unit),
        pos: shift([
          l.cx + d * box.width * 0.46,
          l.cy - (near ? 0 : 26),
          -Math.abs(d) * 420,
        ]),
        rot:
          rig.shape === "dumbbell" ? [-0.24, -0.72, 0.04] : [-0.14, -0.25, 0],
        size: l.size * (rig.shape === "dumbbell" ? 0.86 : 0.98),
        roll: near && rig.shape === "dumbbell" ? roll : 0,
        fade: Math.abs(d) === 2 ? 0 : 1,
        heft: heft(toGrams(w, unit)) * 0.6,
        from: { pos: [l.cx + d * box.width, l.cy, -900], fade: 0 },
        exit: {
          pos: [l.cx + Math.sign(d || 1) * box.width, l.cy, -900],
          fade: 0,
        },
        shadow:
          near && !back
            ? { y: floor - l.size * 0.14, w: l.size * 1.15 }
            : undefined,
      });
    }
  } else nodes.push(...stackNodes(l, unit, total, shift, away));

  if ((rig.kind === "bar" || rig.kind === "belt") && !back) {
    const list = PLATES[unit];
    const step = (box.width - 32) / list.length;
    list.forEach((spec, i) => {
      nodes.push({
        id: `tray-${spec.value}`,
        model: { kind: "plate", spec },
        pos: [16 + step * (i + 0.42), box.tray, 0],
        rot: [0, -0.72, 0],
        size: step * 0.7,
        from: { pos: [16 + step * (i + 0.42), box.tray + 200, 0] },
        exit: { pos: [16 + step * (i + 0.42), box.tray + 240, 0], fade: 1 },
        heft: 0.2,
      });
    });
  }
  if (flying) {
    const { x } = traySpot(flying.value, unit, box);
    nodes.push({
      id: flying.key,
      model: { kind: "plate", spec: plateSpec(flying.value, unit) },
      pos: [x, box.tray - 60, 160],
      rot: BAR_ROT,
      size: l.size * 0.8,
      from: { pos: [x, box.tray, 0], size: 40, rot: [0, -0.72, 0] },
      exit: { pos: [x, box.tray, 0], size: 40, fade: 0 },
    });
  }
  return nodes;
}

function traySpot(value: number, unit: WeightUnit, box: LoaderBox) {
  const list = PLATES[unit];
  const step = (box.width - 32) / list.length;
  const i = list.findIndex((p) => p.value === value);
  return { x: 16 + step * (i + 0.42), size: step * 0.7 };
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
    exit: { pos: [x, box.tray, 0], size, rot: [0, -0.72, 0], fade: 0 },
    onSeat: () => Haptic.plateOn(heft(toGrams(value * 4, unit))),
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
  shift: (v: V3) => V3,
  away: V3,
): NodeSpec[] {
  const v = stackView(l, unit, total);
  const rot: V3 = [-0.16, -0.42, 0];
  const nodes: NodeSpec[] = [-0.62, 0.62].map((dx, i) => ({
    id: `rod-${i}`,
    model: { kind: "rod" as const, length: ROWS * 0.17 },
    pos: shift([l.cx + dx * v.s * 0.9, l.cy, -30]),
    size: v.s,
    from: { pos: away },
    exit: { pos: away, fade: 0 },
  }));
  for (let n = v.first; n < v.first + ROWS; n++) {
    nodes.push({
      id: `slab-${n}`,
      model: { kind: "slab", label: String(n * v.slab), on: n <= v.count },
      pos: shift([l.cx, v.y(n), 0]),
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
      pos: shift([l.cx, v.y(v.first) - v.gap * 0.8, 0]),
      rot,
      size: v.s * 0.72,
      from: { pos: [l.cx + 260, v.y(v.first) - 60, 0] },
      exit: { pos: [l.cx + 260, v.y(v.first) - 60, 0], fade: 0 },
      onSeat: () => Haptic.plateOn(0.2),
    });
  if (v.count > 0)
    nodes.push({
      id: "pin",
      model: { kind: "pin" },
      // The hole is at the slab's front face, off to the right by the turn.
      pos: shift([l.cx - v.s * 0.17, v.y(v.count) + 2, v.s * 0.42]),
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
  reps,
  layout: l,
  flying,
  setFlying,
  put,
  take,
  set,
  cycleBar,
  addReps,
  touch,
  exact,
  typing,
  setTyping,
  asked,
}: {
  rig: Rig;
  box: LoaderBox;
  loaded: Loaded;
  unit: WeightUnit;
  total: number;
  reps: number;
  layout: Layout;
  flying: { key: string; value: number } | null;
  setFlying: (f: { key: string; value: number } | null) => void;
  put: (value: number, key?: string) => void;
  take: (index: number) => void;
  /** True when the new load is last time's weight. */
  set: (value: number) => boolean;
  cycleBar: () => void;
  addReps: (by: number) => void;
  touch: () => void;
  exact: string;
  typing: boolean;
  setTyping: (on: boolean) => void;
  asked: number;
}) {
  const styles = useStyles();
  const c = useColors();
  const reduce = useReduceMotion() !== false;
  const nod = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (asked === 0 || reduce) return;
    nod.setValue(1);
    Animated.spring(nod, {
      toValue: 0,
      stiffness: 700,
      damping: 9,
      mass: 1,
      useNativeDriver: true,
    }).start();
  }, [asked, reduce, nod]);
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
      next = Math.max(0, total + by * small * 2);
    }
    if (next === total) return Haptic.stop();
    if (set(next)) return Haptic.confirm();
    if (rig.kind === "stack") Haptic.click();
    else Haptic.tick();
  };
  const latest = useRef({ nudge, addReps });
  latest.current = { nudge, addReps };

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
    axis: rig.kind === "pick" ? "x" : rig.kind === "stack" ? "y" : "any",
    claim: (x, y) =>
      // The rack runs the whole width, under the reps.
      rig.kind === "pick" ||
      (x < box.width - REPS_COLUMN &&
        (rig.kind === "stack" || plateAt(x, y) >= 0)),
    onTap: (x, y) => {
      if (rig.kind === "bar" || rig.kind === "belt") return take(plateAt(x, y));
      if (rig.kind === "pick") {
        if (Math.abs(x - l.cx) > box.width * 0.2)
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
      touch();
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

  // The right-hand column: roll the bar.
  const rolled = useRef(0);
  const roller = usePan({
    axis: "y",
    onStart: () => {
      touch();
      rolled.current = 0;
    },
    onMove: ({ dy }) => {
      const at = Math.trunc(-dy / PX_PER_REP);
      if (at === rolled.current) return;
      const by = at - rolled.current;
      rolled.current = at;
      latest.current.addReps(by);
    },
  });

  // The tray: pick a plate up and carry it to the bar.
  const carried = useRef<{ key: string; value: number } | null>(null);
  const tray = usePan({
    axis: "any",
    onStart: ({ x0 }) => {
      touch();
      const value = plates[Math.floor((x0 - 16) / step)]?.value;
      if (value === undefined) return;
      const f = { key: newKey(), value };
      carried.current = f;
      Haptic.lift(heft(toGrams(value * 2, unit)));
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
      if (!f || cancelled || y > box.tray - 40) return;
      put(f.value, f.key);
      // After the plate has its seat, let it go there.
      setTimeout(() => stage.release(f.key), 0);
    },
  });
  void flying;

  return (
    <>
      <View
        {...area}
        style={[styles.area, { top: box.top, height: box.tray - 56 - box.top }]}
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel="Weight"
        accessibilityValue={{ text: `${exact} ${unit}` }}
        accessibilityActions={[
          { name: "increment" },
          { name: "decrement" },
          { name: "activate", label: "Type a weight" },
        ]}
        onAccessibilityAction={(e) => {
          const a = e.nativeEvent.actionName;
          if (a === "increment") nudge(1);
          else if (a === "decrement") nudge(-1);
          else setTyping(true);
        }}
      />
      <Pressable
        onPress={() => {
          touch();
          setTyping(true);
        }}
        accessibilityRole="button"
        accessibilityLabel={`${exact} ${unit}`}
        accessibilityHint="Type an exact weight"
        style={[styles.weight, { top: box.top - 26 }]}
      >
        <Text
          style={styles.big}
          numberOfLines={1}
          maxFontSizeMultiplier={1.1}
          accessibilityLiveRegion="polite"
        >
          {exact}
        </Text>
        <Text style={styles.unit}>{unit}</Text>
      </Pressable>
      {rig.kind === "bar" && rig.bars.length > 1 && (
        <Pressable
          onPress={cycleBar}
          accessibilityRole="button"
          accessibilityLabel={`${loaded.load.bar} ${unit} bar`}
          accessibilityHint="Swaps the bar"
          style={[styles.barTag, { top: box.tray - 112 }]}
        >
          <Glyph name="bar" size={22} color={c.muted} />
          <Text style={styles.barText}>{loaded.load.bar}</Text>
        </Pressable>
      )}
      <View
        {...roller}
        style={[
          styles.reps,
          {
            top: box.top - 20,
            height: rig.kind === "pick" ? 190 : box.tray - 60 - box.top,
          },
        ]}
      >
        <Pressable
          onPress={() => addReps(1)}
          accessibilityRole="button"
          accessibilityLabel="One rep more"
          style={styles.repStep}
        >
          <Glyph name="up" size={30} color={c.muted} weight={3} />
        </Pressable>
        <Animated.View
          style={{
            transform: [
              {
                translateX: nod.interpolate({
                  inputRange: [-1, 1],
                  outputRange: [-14, 14],
                }),
              },
            ],
          }}
        >
          <Text
            style={[styles.repCount, asked > 0 && { color: c.error }]}
            numberOfLines={1}
            adjustsFontSizeToFit
            maxFontSizeMultiplier={1.1}
            accessibilityLabel={`${reps} reps`}
            accessibilityLiveRegion="polite"
          >
            <Text style={styles.times}>×</Text>
            {reps}
          </Text>
        </Animated.View>
        <Pressable
          onPress={() => addReps(-1)}
          accessibilityRole="button"
          accessibilityLabel="One rep less"
          style={styles.repStep}
        >
          <Glyph name="down" size={30} color={c.muted} weight={3} />
        </Pressable>
      </View>
      {(rig.kind === "bar" || rig.kind === "belt") && (
        <View {...tray} style={[styles.tray, { top: box.tray - 44 }]}>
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
        <View style={[styles.steps, { top: box.tray - 32 }]}>
          <Step glyph="minus" label="Lighter" onPress={() => nudge(-1)} />
          {rig.kind === "stack" && (
            <Step
              text={`+${addOn}`}
              label={`Add-on ${addOn} ${unit}`}
              onPress={() => {
                const base = Math.floor(total / slab + 1e-6) * slab;
                set(total === base ? base + addOn : base);
                if (total !== base) Haptic.plateOff(0.2);
              }}
            />
          )}
          <Step glyph="plus" label="Heavier" onPress={() => nudge(1)} />
        </View>
      )}
      <NumberPad
        visible={typing}
        value={exact}
        unit={unit}
        onClose={() => setTyping(false)}
        onDone={(v) => {
          if (set(v)) Haptic.confirm();
        }}
      />
    </>
  );
}

function Step({
  glyph,
  text,
  label,
  onPress,
}: {
  glyph?: "plus" | "minus";
  text?: string;
  label: string;
  onPress: () => void;
}) {
  const styles = useStyles();
  const c = useColors();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={({ pressed }) => [styles.step, pressed && styles.sunk]}
    >
      {glyph && <Glyph name={glyph} size={30} color={c.text} weight={3} />}
      {text && <Text style={styles.stepText}>{text}</Text>}
    </Pressable>
  );
}

const useStyles = themedStyles((c) => ({
  flex: { flex: 1 },
  area: { position: "absolute", left: 0, right: 0 },
  weight: {
    position: "absolute",
    left: 20,
    flexDirection: "row",
    gap: 6,
  },
  big: { fontSize: 116, lineHeight: 118, fontWeight: "800" },
  // Up beside the top of the number, clear of the iron below.
  unit: { fontSize: 26, color: c.muted, paddingTop: 16 },
  barTag: {
    position: "absolute",
    left: 14,
    minHeight: 48,
    paddingHorizontal: 8,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  barText: { fontSize: 20, color: c.muted },
  reps: {
    position: "absolute",
    right: 0,
    width: REPS_COLUMN,
    alignItems: "center",
  },
  repStep: {
    width: REPS_COLUMN,
    height: 48,
    alignItems: "center",
    justifyContent: "center",
  },
  repCount: { fontSize: 72, lineHeight: 74, fontWeight: "800" },
  times: { fontSize: 38, color: c.muted },
  tray: {
    position: "absolute",
    left: 16,
    right: 16,
    height: 88,
    flexDirection: "row",
  },
  steps: {
    position: "absolute",
    left: 20,
    right: 20,
    flexDirection: "row",
    gap: 10,
  },
  step: {
    flex: 1,
    height: 60,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: c.well,
  },
  stepText: { fontSize: 24, fontWeight: "800" },
  sunk: { transform: [{ translateY: 3 }] },
}));
