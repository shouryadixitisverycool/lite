// Loading a set's weight by hand: plates onto a bar, a pick from the shelf, a
// pin in the stack. This keeps what's on the equipment and saves it.
import { gramsToUnit, type WeightUnit } from "@lite/core";
import { type RefObject, useEffect, useMemo, useRef, useState } from "react";
import { useColorScheme } from "@/ui/color-scheme";
import { Haptic } from "@/ui/haptic";
import { useOnLeave } from "@/ui/use-on-leave";
import { barFor, keepBar, pickBar, useKit } from "./gym";
import {
  addPlate,
  type BarLoad,
  bare,
  barTotal,
  loadBar,
  rackSizes,
  removePlate,
  rigFor,
  stepBar,
  toGrams,
} from "./load";
import { Controls } from "./loader-controls";
import {
  buildNodes,
  type Loaded,
  type LoaderBox,
  place,
  shelfNodes,
} from "./scene";
import { Slider } from "./slider";
import { stage } from "./stage";

/** Ten plates on and off is one change to save, not ten. */
const SETTLE_MS = 450;
/** How long after a touch a landing plate still clicks. */
const TOUCHED_MS = 2000;

let serial = 0;
const newKey = () => `mine-${++serial}`;

export interface LoaderProps {
  exerciseId: string | null;
  /** The set being loaded. A new id starts over from `grams`. */
  id: string;
  equipment: string | null;
  /** How the exercise is logged, like `weightReps`. */
  kind: string | null;
  unit: WeightUnit;
  grams: number;
  /** `grams` is still being typed, so it gets a place on the shelf only for now. */
  typing?: boolean;
  /** Last time's weight. Passing through it clicks. */
  lastGrams: number | null;
  /** Every weight this person has used here, in grams. They get a place on the shelf. */
  ownGrams: readonly number[];
  /** More weight here is more help, as on an assisted pull-up machine. */
  help?: boolean;
  /** Between sets the bar rests in a rack's hooks. You can still load it there. */
  racked: boolean;
  box: LoaderBox;
  origin: RefObject<{ x: number; y: number }>;
  /** The weight on the bar, on every change. Null when it ends up as it was. */
  onLive: (grams: number | null) => void;
  /** Saves it, once the plates settle. False if it couldn't. Until that lands, the store's old value is ignored. */
  onWeight: (grams: number) => Promise<boolean>;
  /** A finger starts or stops sliding the tray. */
  onSlide?: (sliding: boolean) => void;
}

interface Shelf {
  /** Light to heavy. */
  sizes: readonly number[];
  slider: Slider;
}

/** The shelf and where it has slid to. It follows `total` when that changes by anything but a finger on it. */
function useShelf(
  shape: string | null,
  unit: WeightUnit,
  sizes: readonly number[],
  total: number,
): Shelf {
  const kind = `${shape} ${unit}`;
  const key = `${kind} ${sizes.join(" ")}`;
  const at = Math.max(0, sizes.indexOf(total));
  const [shelf, setShelf] = useState(() => ({
    kind,
    key,
    sizes,
    slider: new Slider(at),
  }));
  // Another place on the shelf moves the ones after it. The same weight stays in front, and slides on from there.
  let now = shelf;
  if (shelf.key !== key) {
    const front = shelf.sizes[Math.round(shelf.slider.x)];
    const from =
      shelf.kind === kind && front !== undefined ? sizes.indexOf(front) : -1;
    now = { kind, key, sizes, slider: new Slider(from < 0 ? at : from) };
    setShelf(now);
  }
  const { slider } = now;
  useEffect(() => {
    if (slider.held || slider.to === at) return;
    slider.settle(at);
    stage.wake();
  }, [slider, at]);
  return now;
}

export function useLoader(p: LoaderProps) {
  const { unit, equipment, kind, box } = p;
  const kit = useKit(unit);
  const rig = useMemo(
    () => rigFor(equipment, unit, kind, kit),
    [equipment, unit, kind, kit],
  );
  const picked = (total: number) =>
    rig.kind === "bar" ? barFor(p.exerciseId, unit, total, rig.bars) : null;
  /** `on` is the bar it's on now, if that isn't remembered yet. */
  const make = (grams: number, on: number | null = null): Loaded => {
    const total = gramsToUnit(grams, unit);
    const load =
      rig.kind === "bar"
        ? loadBar(
            total,
            rig,
            on !== null && rig.bars.includes(on) ? on : picked(total),
          )
        : { bar: total, plates: [], odd: 0 };
    return { load, keys: load.plates.map(newKey) };
  };
  /** Reuses the plates that stay, so only the difference moves. */
  const reuse = (next: Loaded): Loaded => {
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
    return { ...next, keys };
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
  const unsaved = useRef<{
    grams: number;
    p: LoaderProps;
    keep: () => void;
  } | null>(null);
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
    change.keep();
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
    exerciseId: p.exerciseId,
    rig,
    grams: p.grams,
    typing: p.typing,
  });
  const swapped = seen.current.id !== p.id || seen.current.rig !== rig;
  const moved =
    seen.current.grams !== p.grams || seen.current.typing !== p.typing;
  // A weight that was typed keeps its place on the shelf after you pick another.
  const [typed, setTyped] = useState<readonly number[]>([p.grams]);
  const [typedFor, setTypedFor] = useState(p.exerciseId);
  if (typedFor !== p.exerciseId) {
    setTypedFor(p.exerciseId);
    setTyped([]);
  }
  shownId.current = p.id;
  // Our own save coming back, or a drag still going, leaves the bar alone.
  if (swapped || (moved && !unsaved.current && saving.current === 0)) {
    const { id, exerciseId, rig: before, typing } = seen.current;
    // Your bars or plates changed before the last plate was saved. It stays on, and its save goes on.
    const ours =
      id === p.id && (unsaved.current !== null || saving.current > 0);
    const now = ours ? (unsaved.current?.grams ?? stored.current) : p.grams;
    seen.current = {
      id: p.id,
      exerciseId: p.exerciseId,
      rig,
      grams: ours ? seen.current.grams : p.grams,
      typing: p.typing,
    };
    // Also one that was typed, which keeps its place on the shelf.
    if (!p.typing && (swapped || typing || now !== stored.current))
      setTyped((t) => [...t, now]);
    if (!ours) {
      stored.current = now;
      // An earlier failed save is over, so it mustn't block the next tick.
      lastSave.current = Promise.resolve(true);
    }
    // The same load for the next set stays on the bar, as it would in the gym.
    // Another exercise can have its own bar for it.
    if (
      before !== rig ||
      gramsToUnit(now, unit) !== total ||
      (exerciseId !== p.exerciseId && make(now).load.bar !== loaded.load.bar)
    ) {
      const next = make(
        now,
        ours && unsaved.current?.p.unit === unit ? loaded.load.bar : null,
      );
      setLoaded(!swapped && (p.typing || typing) ? reuse(next) : next);
    }
  }
  // The deck can move on before the plates settle. They still count for the set they were for.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs as the set or its unit goes
  useEffect(() => () => void flush(), [flush, p.id, unit]);
  useOnLeave(flush);
  const shape = rig.kind === "pick" ? rig.shape : null;
  const sizes = useMemo(
    () =>
      shape
        ? rackSizes(shape, unit, [
            ...p.ownGrams.filter((g) => g > 0).map((g) => gramsToUnit(g, unit)),
            // A set with no weight yet has its place too, for as long as the shelf is here.
            ...typed.map((g) => gramsToUnit(g, unit)),
            ...(p.typing ? [gramsToUnit(p.grams, unit)] : []),
          ])
        : [],
    [shape, unit, p.ownGrams, typed, p.typing, p.grams],
  );
  const shelf = useShelf(shape, unit, sizes, total);
  const trayPlates = rig.kind === "bar" ? rig.plates.join(" ") : "";
  /** How far a tray with too many plates to fit has slid. Other plates start it over. */
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new tray for new plates
  const tray = useMemo(() => new Slider(0), [trayPlates]);

  // A plate you put on clicks when it lands. The ones already there when a
  // set opens, or that a sync brought, land silently.
  const touchedMs = useRef(0);
  const [onSeat] = useState(() => () => {
    if (Date.now() - touchedMs.current < TOUCHED_MS) Haptic.click();
  });

  /** Only the total is saved with the set, so a bar it wouldn't come back on is remembered with it. */
  const remember = (load: BarLoad) => {
    const total = barTotal(load, sides);
    if (
      rig.kind === "bar" &&
      loadBar(total, rig, picked(total)).bar !== load.bar
    )
      keepBar(p.exerciseId, unit, total, load.bar);
  };
  /** `draw` is false while a finger slides the shelf. The slider moves that, so only the number has to change. */
  const change = (next: Loaded, draw = true) => {
    touchedMs.current = Date.now();
    const from = total;
    const to = barTotal(next.load, sides);
    if (draw) setLoaded(next);
    // The stored grams for the same number, as above.
    const grams =
      gramsToUnit(stored.current, unit) === to
        ? stored.current
        : toGrams(to, unit);
    unsaved.current = { grams, p, keep: () => remember(next.load) };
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
    change({ load, keys });
  };
  const take = (index: number) => {
    const value = loaded.load.plates[index];
    if (value === undefined) return;
    Haptic.tap();
    const load = removePlate(loaded.load, index);
    change({ load, keys: loaded.keys.filter((_, i) => i !== index) });
  };
  const set = (value: number, sliding = false) => {
    const next = make(toGrams(value, unit));
    return rig.kind === "bar" ? change(reuse(next)) : change(next, !sliding);
  };
  /** The finger let go of the shelf. Returns the weight the set has now, which a failed save or a sync may have changed meanwhile. */
  const rest = () => {
    const now = gramsToUnit(unsaved.current?.grams ?? stored.current, unit);
    if (now !== total) setLoaded(make(toGrams(now, unit)));
    return now;
  };
  const cycleBar = () => {
    if (rig.kind !== "bar") return;
    const i = rig.bars.indexOf(loaded.load.bar);
    // An empty bar that isn't counted yet comes first.
    const next = total === 0 && loaded.load.bar > 0 ? i : i + 1;
    const bar = rig.bars[next % rig.bars.length] ?? 0;
    Haptic.tick();
    pickBar(p.exerciseId, unit, bar);
    change({ ...loaded, load: { ...loaded.load, bar, odd: 0 } });
  };
  const dark = useColorScheme() === "dark";
  const layout = place(rig, box, loaded, unit, p.racked);
  // The shelf moves by its slider, so another weight in front changes nothing here.
  const onShelf = shape ? null : loaded;
  // A turn by hand is for this exercise and its equipment.
  const subject = `${p.exerciseId} ${shape ?? rig.kind}`;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `layout`, `total` and `loaded` follow from the rest
  const nodes = useMemo(
    () =>
      shape
        ? shelfNodes({ shape, box, unit, layout, ...shelf, dark, subject })
        : buildNodes({
            rig,
            box,
            loaded,
            unit,
            total,
            flying,
            layout,
            racked: p.racked,
            dark,
            tray,
            onSeat,
            subject,
          }),
    [
      subject,
      shape,
      shelf,
      p.racked,
      dark,
      rig,
      box,
      onShelf,
      unit,
      flying,
      tray,
    ],
  );

  return {
    nodes,
    /** What's on the equipment now, one end of a bar inside out. */
    plates: loaded.load.plates,
    grams,
    /** Saves what's on the bar now, and returns that save. Call it before anything that reads the set. */
    flush,
    controls: (
      <Controls
        rig={rig}
        box={box}
        loaded={loaded}
        unit={unit}
        total={total}
        shelf={shelf}
        tray={tray}
        onSlide={p.onSlide}
        stepPlates={(total, by) =>
          rig.kind === "bar" ? stepBar(total, by, rig, picked(total)) : total
        }
        layout={layout}
        newKey={newKey}
        setFlying={setFlying}
        put={put}
        take={take}
        set={set}
        rest={rest}
        cycleBar={cycleBar}
        origin={p.origin}
        exact={bare(grams, unit)}
        help={p.help ?? false}
      />
    ),
  };
}
