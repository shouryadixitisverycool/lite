// The bars and plates your gym has, and the bar you last used for each
// exercise. On this phone only: the profile that syncs has no fields for them.
import type { Uuid, WeightUnit } from "@lite/core";
import Storage from "expo-sqlite/kv-store";
import { useSyncExternalStore } from "react";
import { inOrder } from "../workout/saved-rest";
import { type Kit, USUAL } from "./load";

type PerUnit<T> = Record<WeightUnit, T>;
/** Only the lists you changed, so the others follow the app. */
type Changes = PerUnit<Partial<Kit>>;
type Bars = PerUnit<Readonly<Record<Uuid, ExerciseBars>>>;
interface ExerciseBars {
  /** The one you swapped to. */
  picked?: number;
  /** Bars you loaded without picking them, by the total they made. */
  loaded?: Readonly<Record<number, number>>;
}

const KIT_KEY = "gym";
const BARS_KEY = "exerciseBars";
const UNITS = ["kg", "lb"] as const;
const LISTS = ["barbell", "ez", "plates"] as const;

/** The heaviest bar or plate you can add. */
export const MAX_SIZE = 100;
/** And the lightest. */
export const MIN_SIZE = 0.1;

let changes: Changes = { kg: {}, lb: {} };
let kits: PerUnit<Kit> = USUAL;
let bars: Bars = { kg: {}, lb: {} };
const listeners = new Set<() => void>();

const show = (next: Changes) => {
  const kit = (unit: WeightUnit) =>
    next[unit] === changes[unit]
      ? kits[unit]
      : { ...USUAL[unit], ...next[unit] };
  kits = { kg: kit("kg"), lb: kit("lb") };
  changes = next;
  for (const listener of listeners) listener();
};

const save = (key: string, value: unknown) =>
  inOrder(() => Storage.setItem(key, JSON.stringify(value))).catch(
    (e: unknown) => console.warn("Couldn't save the bars and plates", e),
  );

const read = async (key: string): Promise<Partial<PerUnit<object>>> => {
  try {
    const value = JSON.parse((await Storage.getItem(key)) ?? "{}");
    return typeof value === "object" && value !== null ? value : {};
  } catch {
    return {};
  }
};

export const isSize = (n: unknown): n is number =>
  typeof n === "number" && n >= MIN_SIZE && n <= MAX_SIZE;

/** Heaviest first, each once. */
const tidy = (sizes: readonly number[]) =>
  [...new Set(sizes)].sort((a, b) => b - a);

/** Call before the workout shows, so a set opens with the right bar on the first frame. */
export const loadGym = (): Promise<void> =>
  inOrder(async () => {
    const [kit, bar] = [await read(KIT_KEY), await read(BARS_KEY)];
    const next: Changes = { kg: {}, lb: {} };
    for (const unit of UNITS)
      for (const list of LISTS) {
        const saved = (kit[unit] as Partial<Record<string, unknown>>)?.[list];
        const sizes = Array.isArray(saved) ? tidy(saved.filter(isSize)) : [];
        if (sizes.length > 0) next[unit][list] = sizes;
      }
    bars = { kg: { ...bar.kg }, lb: { ...bar.lb } };
    show(next);
  });

const subscribe = (onChange: () => void) => {
  listeners.add(onChange);
  return () => listeners.delete(onChange);
};

/** Your bars and plates. The same object until you change them. */
export const useKit = (unit: WeightUnit): Kit =>
  useSyncExternalStore(subscribe, () => kits[unit]);

/** Puts a size on a list, or takes it off. False for the last one, which stays. */
export function setSize(
  unit: WeightUnit,
  list: keyof Kit,
  size: number,
  on: boolean,
): boolean {
  const rest = kits[unit][list].filter((s) => s !== size);
  if (!on && rest.length === 0) return false;
  const sizes = on ? tidy([...rest, size]) : rest;
  show({ ...changes, [unit]: { ...changes[unit], [list]: sizes } });
  void save(KIT_KEY, changes);
  return true;
}

/** The bar to put a total on for an exercise. Null when you never chose. */
export const barFor = (
  exerciseId: Uuid | null,
  unit: WeightUnit,
  total: number,
  /** The bars you have. One you turned off is skipped. */
  have: readonly number[],
): number | null => {
  const yours = exerciseId ? bars[unit][exerciseId] : null;
  const known = [yours?.loaded?.[total], yours?.picked];
  return known.find((bar) => bar !== undefined && have.includes(bar)) ?? null;
};

const saveBars = (exerciseId: Uuid, unit: WeightUnit, next: ExerciseBars) => {
  bars = { ...bars, [unit]: { ...bars[unit], [exerciseId]: next } };
  void save(BARS_KEY, bars);
};

/** You swapped to this bar, so it's for every weight of the exercise. */
export function pickBar(
  exerciseId: Uuid | null,
  unit: WeightUnit,
  bar: number,
): void {
  if (exerciseId) saveBars(exerciseId, unit, { picked: bar });
}

/** You loaded a total on a bar you didn't pick, like the light one of a warm-up. Only that total comes back on it. */
export function keepBar(
  exerciseId: Uuid | null,
  unit: WeightUnit,
  total: number,
  bar: number,
): void {
  if (!exerciseId) return;
  const yours = bars[unit][exerciseId];
  saveBars(exerciseId, unit, {
    ...yours,
    loaded: { ...yours?.loaded, [total]: bar },
  });
}

/** For signing out or in to another account, which starts without them. The gym's bars and plates belong to the phone. */
export const forgetBars = (): Promise<void> => {
  bars = { kg: {}, lb: {} };
  return inOrder(() => Storage.removeItem(BARS_KEY)).then(() => {});
};
