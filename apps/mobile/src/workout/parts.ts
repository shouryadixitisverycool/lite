// A part is what the deck, a value in a row and a check are about: a set, or one side of a split
// one. Free of React Native so vitest runs it in Node.
import {
  betterLift,
  isAnySideLogged,
  isSetDone,
  isSplit,
  lastLoggedAt,
  lastLoggedSide,
  loggedSides,
  openSides,
  readSide,
  type SideName,
  type SplitFields,
  sidesOf,
  sideUpNext,
} from "@lite/core";

/** What these rules need of a set. Without the side fields it's an even one. */
export type Checkable = Pick<SplitFields, "completedAt"> & Partial<SplitFields>;

export interface Part {
  setId: string;
  /** Null for an even set. */
  side: SideName | null;
}

/** The set with every side field, as core's rules take it. */
export const asSplit = (set: Checkable): SplitFields => ({
  weightG: set.weightG ?? null,
  reps: set.reps ?? null,
  completedAt: set.completedAt,
  side: set.side ?? null,
  otherWeightG: set.otherWeightG ?? null,
  otherReps: set.otherReps ?? null,
  otherCompletedAt: set.otherCompletedAt ?? null,
});

/** Nothing left to do. A split set needs every side it has. */
export const isDone = (set: Checkable): boolean => isSetDone(asSplit(set));

/** Something in it is logged, which is what Finish keeps. */
export const isLogged = (set: Checkable): boolean =>
  isAnySideLogged(asSplit(set));

/** The later of a set's two times. */
export const loggedAt = (set: Checkable): string | null =>
  lastLoggedAt(asSplit(set));

/** A split set's sides, left first, or one null for an even set. */
export const partsOf = (set: Checkable): (SideName | null)[] =>
  isSplit(asSplit(set)) ? sidesOf(asSplit(set)) : [null];

/** The logged side with the better lift, where a split set's record shows. Null for an even set. */
export function bestSide(set: Checkable): SideName | null {
  const full = asSplit(set);
  const best = betterLift(full);
  return (
    loggedSides(full).find((side) => {
      const lift = readSide(full, side);
      return lift?.weightG === best.weightG && lift.reps === best.reps;
    }) ?? null
  );
}

/** The set with one side's numbers and time as its own. An even set stays as it is. */
export function onSide<S extends Checkable>(set: S, side: SideName | null): S {
  if (side === null) return set;
  return { ...set, ...readSide(asSplit(set), side) };
}

/** Names a part where only one string fits, as a key or for the 3D weight. */
export const partKey = ({ setId, side }: Part): string =>
  side === null ? setId : `${setId} ${side}`;

export function parsePartKey(key: string): Part {
  const [setId = "", side] = key.split(" ");
  return { setId, side: side === "left" || side === "right" ? side : null };
}

/**
 * The side of a set to show: the one you picked, the open one, the one up next, or with both
 * done the one logged last. Null for an even set.
 */
export function sideToShow(
  sets: readonly Checkable[],
  set: Checkable,
  picked: SideName | null = null,
): SideName | null {
  const full = asSplit(set);
  const sides = sidesOf(full);
  if (picked !== null && sides.includes(picked)) return picked;
  const open = openSides(full);
  if (open.length === 2) return sideUpNext(sets.map(asSplit));
  return open[0] ?? lastLoggedSide(full) ?? null;
}

/**
 * What comes next in an exercise. After a side, that's the other side, on its first set that isn't
 * done. Otherwise it's the first set that isn't. Null once everything is.
 */
export function nextPart<S extends Checkable & { id: string }>(
  sets: readonly S[],
): Part | null {
  const full = sets.map(asSplit);
  const even = full.findIndex((s) => !isSplit(s) && !isSetDone(s));
  const side = sideUpNext(full);
  const sided =
    side === null ? -1 : full.findIndex((s) => openSides(s).includes(side));
  let last: SplitFields | null = null;
  for (const s of full)
    if ((lastLoggedAt(s) ?? "") > ((last && lastLoggedAt(last)) ?? ""))
      last = s;
  // A warm-up you skipped doesn't come between the two sides of a set.
  const between = last !== null && openSides(last).length > 0;
  const useSide = sided >= 0 && (even < 0 || sided < even || between);
  const set = sets[useSide ? sided : even];
  return set ? { setId: set.id, side: useSide ? side : null } : null;
}

/**
 * Whether a new set starts split: when the set before it is. Drops and sets with one side don't
 * say. Null when none of them do.
 */
export function followsSplit(
  sets: readonly (Checkable & { type?: string })[],
): boolean | null {
  const last = sets.findLast(
    (s) => s.type !== "drop" && partsOf(s).length === (s.side ? 2 : 1),
  );
  return last ? !!last.side : null;
}
