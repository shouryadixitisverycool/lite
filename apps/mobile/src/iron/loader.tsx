// Loading a set's weight by hand: plates onto a bar, a pick from the shelf, a
// pin in the stack. This keeps what's on the equipment and saves it.
import { gramsToUnit, type WeightUnit } from "@lite/core";
import { type RefObject, useEffect, useMemo, useRef, useState } from "react";
import { useColorScheme } from "@/ui/color-scheme";
import { Haptic } from "@/ui/haptic";
import {
  addPlate,
  bare,
  barTotal,
  loadBar,
  loadBelt,
  rackSizes,
  removePlate,
  rigFor,
  toGrams,
} from "./load";
import { Controls } from "./loader-controls";
import { buildNodes, type Loaded, type LoaderBox, place } from "./scene";

/** Ten plates on and off is one change to save, not ten. */
const SETTLE_MS = 450;
/** How long after a touch a landing plate still clicks. */
const TOUCHED_MS = 2000;

let serial = 0;
const newKey = () => `mine-${++serial}`;

export interface LoaderProps {
  exerciseId: string | null;
  /** The set being loaded. A new id starts over from `grams` and `reps`. */
  id: string;
  equipment: string | null;
  /** How the exercise is logged, like `weightReps`. */
  kind: string | null;
  unit: WeightUnit;
  grams: number;
  /** Rolls the bar a little with every rep. */
  reps: number;
  /** Last time's weight. Passing through it clicks. */
  lastGrams: number | null;
  /** Every weight this person has used here, in grams. They get a place on the shelf. */
  ownGrams: readonly number[];
  /** Between sets the bar rests in a rack's hooks. You can still load it there. */
  racked: boolean;
  box: LoaderBox;
  origin: RefObject<{ x: number; y: number }>;
  /** The weight on the bar, on every change. Null when it ends up as it was. */
  onLive: (grams: number | null) => void;
  /** Saves it, once the plates settle. False if it couldn't. Until that lands, the store's old value is ignored. */
  onWeight: (grams: number) => Promise<boolean>;
}

export function useLoader(p: LoaderProps) {
  const { unit, equipment, kind, box } = p;
  const rig = useMemo(
    () => rigFor(equipment, unit, kind),
    [equipment, unit, kind],
  );
  const make = (grams: number): Loaded => {
    const total = gramsToUnit(grams, unit);
    const load =
      rig.kind === "bar"
        ? loadBar(total, rig.bars, unit)
        : rig.kind === "belt"
          ? loadBelt(total, unit)
          : { bar: total, plates: [], odd: 0 };
    return {
      load,
      keys: rig.kind === "pick" ? [newKey()] : load.plates.map(newKey),
      slot: 0,
    };
  };
  const [loaded, setLoaded] = useState<Loaded>(() => make(p.grams));
  const [flying, setFlying] = useState<{ key: string; value: number } | null>(
    null,
  );
  const sides = rig.kind === "bar" ? 2 : 1;
  const total = barTotal(loaded.load, sides);
  // The stored grams while they show the same number, so looking at a pound weight never rewrites it.
  const grams =
    gramsToUnit(p.grams, unit) === total ? p.grams : toGrams(total, unit);

  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // The weight on the bar that isn't saved yet, with the props of the set it's for.
  const unsaved = useRef<{ grams: number; p: LoaderProps } | null>(null);
  const stored = useRef(p.grams);
  const saving = useRef(0);
  const lastSave = useRef(Promise.resolve(true));
  const shownId = useRef(p.id);
  const [, setSettled] = useState(0);
  const flush = useRef((): Promise<boolean> => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    const change = unsaved.current;
    unsaved.current = null;
    // Already saved, or still on its way.
    if (!change) return lastSave.current;
    const here = shownId.current === change.p.id;
    // A plate on and off again: nothing to save.
    if (here && change.grams === stored.current) {
      change.p.onLive(null);
      return lastSave.current;
    }
    if (here) stored.current = change.grams;
    saving.current++;
    lastSave.current = change.p.onWeight(change.grams).finally(() => {
      saving.current--;
      // A weight that came from elsewhere meanwhile gets its turn now.
      setSettled((n) => n + 1);
    });
    return lastSave.current;
  }).current;
  // Follow the store only when it changes itself. Between our save and the
  // re-read it still shows the old value, and going by that would undo the
  // plate you just put on.
  const seen = useRef({
    id: p.id,
    rig,
    grams: p.grams,
  });
  const swapped = seen.current.id !== p.id || seen.current.rig !== rig;
  const moved = seen.current.grams !== p.grams;
  // A weight that was typed keeps its place on the shelf after you pick another.
  const [typed, setTyped] = useState<readonly number[]>([p.grams]);
  const shelfOf = `${p.exerciseId} ${unit}`;
  const [typedFor, setTypedFor] = useState(shelfOf);
  if (typedFor !== shelfOf) {
    setTypedFor(shelfOf);
    setTyped([]);
  }
  shownId.current = p.id;
  // Our own save coming back, or a drag still going, leaves the bar alone.
  if (swapped || (moved && !unsaved.current && saving.current === 0)) {
    const rigSame = seen.current.rig === rig;
    seen.current = { id: p.id, rig, grams: p.grams };
    // Also one that was typed, which keeps its place on the shelf.
    if (swapped || p.grams !== stored.current) setTyped((t) => [...t, p.grams]);
    stored.current = p.grams;
    // An earlier failed save is over, so it mustn't block the next tick.
    lastSave.current = Promise.resolve(true);
    // The same load for the next set stays on the bar, as it would in the gym.
    if (!rigSame || gramsToUnit(p.grams, unit) !== total)
      setLoaded(make(p.grams));
  }
  // The deck can move on before the plates settle. They still count for the set they were for.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs as the set or its unit goes
  useEffect(() => () => void flush(), [flush, p.id, unit]);
  const own = useMemo(
    () =>
      [...p.ownGrams, ...typed]
        .filter((g) => g > 0)
        .map((g) => gramsToUnit(g, unit)),
    [p.ownGrams, typed, unit],
  );
  const sizes = useMemo(
    () =>
      rig.kind === "pick" ? rackSizes(rig.shape, unit, [...own, total]) : [],
    [rig, unit, own, total],
  );

  // A plate you put on clicks when it lands. The ones already there when a
  // set opens, or that a sync brought, land silently.
  const touchedMs = useRef(0);
  const [onSeat] = useState(() => () => {
    if (Date.now() - touchedMs.current < TOUCHED_MS) Haptic.click();
  });

  const change = (next: Loaded) => {
    touchedMs.current = Date.now();
    const from = total;
    const to = barTotal(next.load, sides);
    setLoaded(next);
    // The stored grams for the same number, as above.
    const grams =
      gramsToUnit(stored.current, unit) === to
        ? stored.current
        : toGrams(to, unit);
    unsaved.current = { grams, p };
    p.onLive(grams);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(flush, SETTLE_MS);
    const last = p.lastGrams === null ? null : gramsToUnit(p.lastGrams, unit);
    return last !== null && to === last && from !== last;
  };
  const put = (value: number, key = newKey()) => {
    const load = addPlate(loaded.load, value);
    const at = load.plates.lastIndexOf(value);
    const keys = [...loaded.keys];
    keys.splice(at, 0, key);
    change({ load, keys, slot: 0 });
  };
  const take = (index: number) => {
    const value = loaded.load.plates[index];
    if (value === undefined) return;
    Haptic.tap();
    change({
      load: removePlate(loaded.load, index),
      keys: loaded.keys.filter((_, i) => i !== index),
      slot: 0,
    });
  };
  const set = (value: number) => {
    const next = make(toGrams(value, unit));
    if (rig.kind === "pick")
      return change({
        ...next,
        slot: sizes.indexOf(value) - sizes.indexOf(total),
      });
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
    return change({ ...next, keys });
  };
  const cycleBar = () => {
    if (rig.kind !== "bar") return;
    const i = rig.bars.indexOf(loaded.load.bar);
    // An empty bar that isn't counted yet comes first.
    const next = total === 0 && loaded.load.bar > 0 ? i : i + 1;
    const bar = rig.bars[next % rig.bars.length] ?? 0;
    Haptic.tick();
    change({ ...loaded, load: { ...loaded.load, bar, odd: 0 } });
  };
  const dark = useColorScheme() === "dark";
  const layout = place(rig, box, loaded, unit, p.racked);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `layout` follows from the rest
  const nodes = useMemo(
    () =>
      buildNodes({
        rig,
        box,
        loaded,
        unit,
        total,
        reps: p.reps,
        flying,
        layout,
        racked: p.racked,
        dark,
        sizes,
        onSeat,
      }),
    [p.racked, dark, rig, box, loaded, unit, total, p.reps, flying, sizes],
  );

  return {
    nodes,
    /** Saves what's on the bar now, and returns that save. Call it before anything that reads the set. */
    flush,
    controls: (
      <Controls
        rig={rig}
        box={box}
        loaded={loaded}
        unit={unit}
        total={total}
        sizes={sizes}
        layout={layout}
        newKey={newKey}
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
