// What a weight is as equipment. Pure, so vitest runs it in Node.
import { gramsToUnit, unitToGrams, type WeightUnit } from "@lite/core";
import { MAX_HELP_G } from "../workout/help";
import { PLATES } from "./plates";

/** What there is to load a bar with, each list heaviest first and never empty. */
export interface Kit {
  barbell: readonly number[];
  ez: readonly number[];
  /** As many of each as you like. */
  plates: readonly number[];
}

/** What a gym usually has, until you change it in Settings. */
export const USUAL: Record<WeightUnit, Kit> = {
  kg: {
    barbell: [20, 15, 10],
    ez: [10, 7.5],
    plates: PLATES.kg.map((p) => p.value),
  },
  lb: {
    barbell: [45, 35, 15],
    ez: [25, 15],
    plates: PLATES.lb.map((p) => p.value),
  },
};

/** How a piece of equipment takes weight, which decides the control. */
export type Rig =
  | {
      kind: "bar";
      ez?: true;
      bars: readonly number[];
      plates: readonly number[];
    }
  /** Your own weight. Added weight is typed. */
  | { kind: "body" }
  | { kind: "pick"; shape: "dumbbell" | "kettlebell" | "ball" | "band" }
  | { kind: "stack" };

/**
 * `kind` is how the exercise is logged. It decides only when the equipment says nothing.
 * `kit` is yours for a bar you load. Without it, as for a friend, it's the usual one.
 */
export function rigFor(
  equipment: string | null,
  unit: WeightUnit,
  kind: string | null = null,
  kit: Kit = USUAL[unit],
): Rig {
  const { plates } = kit;
  switch (equipment) {
    case "barbell":
      return { kind: "bar", bars: kit.barbell, plates };
    case "ez_bar":
      return { kind: "bar", ez: true, bars: kit.ez, plates };
    case "bodyweight":
      return { kind: "body" };
    case "dumbbell":
      return { kind: "pick", shape: "dumbbell" };
    case "kettlebell":
      return { kind: "pick", shape: "kettlebell" };
    case "machine":
    case "cable":
      return { kind: "stack" };
    case "bands":
      return { kind: "pick", shape: "band" };
    case "medicine_ball":
    case "exercise_ball":
    case "foam_roll":
      return { kind: "pick", shape: "ball" };
    // No equipment set, or something this app doesn't know: a bar takes any weight.
    default:
      // Dips and pull-ups.
      if (kind === "repsOnly" || kind?.endsWith("Bodyweight"))
        return { kind: "body" };
      return { kind: "bar", bars: [...kit.barbell, 0], plates };
  }
}

export interface BarLoad {
  bar: number;
  /** One side, inside out. */
  plates: number[];
  /** What no plate covers, for the whole bar. Kept so a stored weight is never rounded by looking at it. */
  odd: number;
}

const round = (n: number) => Math.round(n * 1000) / 1000;

type BarRig = Pick<Extract<Rig, { kind: "bar" }>, "bars" | "plates">;

const EPS = 1e-6;
const sum = (plates: readonly number[]) => plates.reduce((a, b) => a + b, 0);

/** More than this on one end and the rest stays a number. The usual plates never get here, and a gym with only 0.5 kg plates would. */
const MOST = 40;

/** Every amount a set of plates can make on one end, and the fewest plates for it. */
class Makes {
  private readonly plates: readonly number[];
  /** Amounts count in steps of this many hundredths, which every plate is a multiple of. */
  private readonly step: number;
  /** For each amount, how many plates it takes, and the biggest one to start with. It grows as needed. */
  private readonly count = [0];
  private readonly first = [0];

  constructor(plates: readonly number[]) {
    this.plates = plates;
    const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));
    this.step = plates.map((p) => Math.round(p * 100)).reduce(gcd, 0);
  }

  private can(n: number): boolean {
    for (let i = this.count.length; i <= n; i++) {
      let best = Number.POSITIVE_INFINITY;
      let first = 0;
      for (const p of this.plates) {
        const less = this.count[i - Math.round((p * 100) / this.step)];
        if (less === undefined || less + 1 >= best) continue;
        best = less + 1;
        first = p;
      }
      this.count.push(best);
      this.first.push(first);
    }
    return Number.isFinite(this.count[n]);
  }

  /** The closest amount to `side` that isn't over it, heaviest plate first. */
  upTo(side: number): number[] {
    let n = Math.floor((side * 100) / this.step + EPS);
    while (!this.can(n)) n--;
    const plates: number[] = [];
    while (n > 0) {
      const p = this.first[n] as number;
      plates.push(p);
      n -= Math.round((p * 100) / this.step);
    }
    return plates.sort((a, b) => b - a);
  }

  /** The next amount up or down from `side`. */
  next(side: number, by: 1 | -1): number {
    let n = Math.round((side * 100) / this.step) + by;
    while (n > 0 && !this.can(n)) n += by;
    return (Math.max(0, n) * this.step) / 100;
  }
}

const made = new WeakMap<readonly number[], Makes>();
const makes = (plates: readonly number[]): Makes => {
  const known = made.get(plates) ?? new Makes(plates);
  made.set(plates, known);
  return known;
};

/**
 * One end's plates for `side`, or for as much of it as they can make. The
 * heaviest go on first, as people load a bar. Without some of the usual sizes
 * that can fall short or take a pile of small ones. Then it's the fewest plates.
 */
function fill(side: number, sizes: readonly number[]): number[] {
  const plates: number[] = [];
  let left = side;
  for (const p of sizes)
    while (left >= p - EPS && plates.length < MOST) {
      plates.push(p);
      left -= p;
    }
  const best = makes(sizes).upTo(side);
  const better =
    sum(best) > sum(plates) + EPS || best.length <= plates.length - 2;
  return better ? best.slice(0, MOST) : plates;
}

/**
 * The bar and plates for `total`. It's the bar `picked` for the exercise, if you
 * have it and it isn't too heavy. Otherwise it's the heaviest bar that makes the
 * total exactly, or else the heaviest that fits.
 */
export function loadBar(
  total: number,
  { bars, plates }: BarRig,
  picked: number | null = null,
): BarLoad {
  const on = (bar: number): BarLoad => {
    const side = fill(Math.max(0, (total - bar) / 2), plates);
    return { bar, plates: side, odd: round(total - bar - sum(side) * 2) };
  };
  if (picked !== null && bars.includes(picked) && (picked <= total || !total))
    return on(picked);
  const fits = bars.filter((b) => b <= total).map(on);
  // Nothing planned yet starts from the usual bar. Lighter than the lightest bar shows that bar with nothing on it.
  const none = (total > 0 ? bars.at(-1) : bars[0]) ?? 0;
  return fits.find((l) => l.odd === 0) ?? fits[0] ?? on(none);
}

/** The next total up or down that the plates on this bar can make. What they don't cover stays. */
export function stepBar(
  total: number,
  by: 1 | -1,
  rig: BarRig,
  picked: number | null = null,
): number {
  const { plates, odd } = loadBar(total, rig, picked);
  // Under the bar's own weight there are no plates to go by.
  if (odd < 0 || (by < 0 && plates.length === 0))
    return Math.max(0, round(total + by * 2 * (rig.plates.at(-1) ?? 1)));
  const side = sum(plates);
  return round(total + (makes(rig.plates).next(side, by) - side) * 2);
}

export function barTotal(load: BarLoad, sides: 1 | 2): number {
  return Math.max(0, round(load.bar + sum(load.plates) * sides + load.odd));
}

/** Biggest inside, the way a bar is loaded so small plates come off first. */
export function addPlate(load: BarLoad, value: number): BarLoad {
  const at = load.plates.findIndex((p) => p < value);
  const plates = [...load.plates];
  plates.splice(at < 0 ? plates.length : at, 0, value);
  // A weight under the bar's own isn't real. With plates on, the bar counts.
  return { ...load, plates, odd: Math.max(0, load.odd) };
}

export function removePlate(load: BarLoad, index: number): BarLoad {
  return { ...load, plates: load.plates.filter((_, i) => i !== index) };
}

export type PickShape = Extract<Rig, { kind: "pick" }>["shape"];

/** Steps of `by` up to and including each end: [[10, 1], [50, 2]] is 1 to 10, then 12 to 50. */
const steps = (...runs: readonly (readonly [to: number, by: number])[]) => {
  const out: number[] = [];
  let v = 0;
  for (const [to, by] of runs)
    while (v + by <= to + 1e-6) {
      v = round(v + by);
      out.push(v);
    }
  return out;
};

/** What gyms have. 0 is a ball or band that isn't marked with a weight. */
const RACKS: Record<PickShape, Record<WeightUnit, readonly number[]>> = {
  dumbbell: {
    kg: steps([10, 1], [50, 2]),
    lb: steps([15, 2.5], [120, 5]),
  },
  kettlebell: {
    kg: steps([24, 2], [48, 4]).slice(1),
    lb: steps([105, 5]),
  },
  ball: {
    kg: [0, ...steps([10, 1], [30, 2])],
    lb: [0, ...steps([20, 2], [60, 5])],
  },
  band: { kg: [0, ...steps([60, 5])], lb: [0, ...steps([130, 10])] },
};

/** The weights on the shelf, light to heavy: the usual ones and `own`, those this person uses. */
export const rackSizes = (
  shape: PickShape,
  unit: WeightUnit,
  own: readonly number[] = [],
): number[] =>
  [...new Set([...RACKS[shape][unit], ...own])].sort((a, b) => a - b);

/** A machine's slabs: what one adds, and how many there are. */
export const STACK: Record<
  WeightUnit,
  { slab: number; addOn: number; max: number }
> = {
  kg: { slab: 5, addOn: 2.5, max: 250 },
  lb: { slab: 10, addOn: 5, max: 500 },
};

/**
 * The next weight down, for a drop with nothing to go by: the next one on the
 * shelf, a slab off the stack, or a pair of small plates off the bar. A
 * machine that helps you gives more help instead. From an empty bar it's the
 * next bar down, and for equipment the app doesn't know, a small step. With
 * nothing lighter to pick, the weight stays. Null when it can't tell which way
 * is down.
 */
export function nextLighter(
  grams: number,
  equipment: string | null,
  unit: WeightUnit,
  kind: string | null = null,
  kit: Kit = USUAL[unit],
): number | null {
  const value = gramsToUnit(grams, unit);
  const { slab, addOn } = STACK[unit];
  // Help is negative, so more of it is lower. A number above 0 may be help typed without the
  // minus, and then any step could be the wrong way.
  if (kind === "assistedBodyweight")
    return value > 0
      ? null
      : Math.max(-MAX_HELP_G, unitToGrams(value - slab, unit));
  if (value <= 0) return grams;
  const rig = rigFor(equipment, unit, kind, kit);
  const down = (by: number, least = 0) => Math.max(least, value - by);
  // A bar of 0 is equipment the app doesn't know, with no lighter bar to pick.
  const bars = rig.kind === "bar" ? rig.bars.filter((b) => b > 0) : [];
  const known = rig.kind === "bar" && bars.length === rig.bars.length;
  // A weight your plates make goes down to another one they make.
  const onBar = (total: number) =>
    rig.kind === "bar" && loadBar(value, rig).odd === 0
      ? total - Math.max(0, loadBar(total, rig).odd)
      : total;
  const next =
    rig.kind === "pick"
      ? // Under half a kilo is the same weight in the other unit.
        (rackSizes(rig.shape, unit).findLast((s) => s < value - 0.5) ?? value)
      : rig.kind === "bar"
        ? value > (bars[0] ?? 0)
          ? onBar(down(slab * 2, bars[0]))
          : known
            ? (bars.find((b) => b < value) ?? value)
            : down(addOn)
        : down(rig.kind === "stack" ? slab : addOn);
  return unitToGrams(next, unit);
}

/**
 * 0 for a feather, 1 for about 200 kg. Decides how slowly things move and how
 * hard they buzz. Square root, because the jump from 20 to 60 kg is one you
 * feel more than 160 to 200.
 */
export function heft(grams: number): number {
  if (!(grams > 0)) return 0;
  return Math.min(1, Math.sqrt(grams / 200_000));
}

export const toGrams = (value: number, unit: WeightUnit) =>
  Math.min(1_000_000, Math.max(0, unitToGrams(value, unit)));

/** "82.5": the number alone. The unit never changes mid-session, so it's shown once, small. */
export function bare(grams: number, unit: WeightUnit): string {
  return String(round(gramsToUnit(grams, unit)));
}

/** Barbell lifts you take out of a rack, by name: squats, bench presses and presses overhead. */
export const usesRack = (name: string, equipment: string | null): boolean =>
  equipment === "barbell" &&
  /\b(squats?|bench press|(shoulder|military|overhead|push) press)\b/i.test(
    name,
  ) &&
  // These start on the floor.
  !/\b(hack|jefferson|jerk|floor)\b/i.test(name);
