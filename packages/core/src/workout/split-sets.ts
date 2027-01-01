import type { SetPatch, SetSide, Timestamp } from "../protocol/types.ts";
import { EVEN_SET, type StoredWorkoutSet } from "../sync/store.ts";

// The one place that knows how a left and a right side fit into a set's row.
// "Split sets" in docs/sync/data-model.md has the layout. Everything else asks
// these functions for a side by name.

export type SideName = "left" | "right";

/** The fields that hold a set's sides. */
export type SplitFields = Pick<
  StoredWorkoutSet,
  | "weightG"
  | "reps"
  | "completedAt"
  | "side"
  | "otherWeightG"
  | "otherReps"
  | "otherCompletedAt"
>;

export interface SideLift {
  weightG: number | null;
  reps: number | null;
}

export interface SideValues extends SideLift {
  completedAt: Timestamp | null;
}

/** What a set can be made of. "both" is a left and a right side. */
export type SideChoice = "even" | "both" | "leftOnly" | "rightOnly";

/** Thrown by a change that would throw away a side that's already logged. */
export class SideLoggedError extends Error {
  constructor() {
    super("Untick the logged side first");
    this.name = "SideLoggedError";
  }
}

/** Thrown when a split set is logged without saying which side. */
export class SideMissingError extends Error {
  constructor() {
    super("This set has sides, so say which one");
    this.name = "SideMissingError";
  }
}

/** Thrown when a change names a side the set doesn't have, such as after it was joined. */
export class SideNotFoundError extends Error {
  constructor(side: SideName) {
    super(`This set has no ${side} side`);
    this.name = "SideNotFoundError";
  }
}

/** Thrown when a change would give sides to a drop set, or to one that isn't counted in reps. */
export class SetStaysEvenError extends Error {
  constructor() {
    super("This set can't have sides");
    this.name = "SetStaysEvenError";
  }
}

/** Throws unless `side` is one to log or untick on this set: null for an even set, a side it has for a split one. */
export function assertSideOf(
  set: Pick<SplitFields, "side">,
  side: SideName | null,
): void {
  if (side === null) {
    if (isSplit(set)) throw new SideMissingError();
  } else if (!sidesOf(set).includes(side)) throw new SideNotFoundError(side);
}

export function oppositeSide(side: SideName): SideName {
  return side === "left" ? "right" : "left";
}

/** Null for an even set. */
function firstSide({ side }: Pick<SplitFields, "side">): SideName | null {
  if (side === null) return null;
  return side === "left" || side === "leftOnly" ? "left" : "right";
}

/** True for a set with a left and a right side, false for an even or one-sided one. */
export function hasTwoSides({ side }: Pick<SplitFields, "side">): boolean {
  return side === "left" || side === "right";
}

export function isSplit({ side }: Pick<SplitFields, "side">): boolean {
  return side !== null;
}

/** The sides a set has, left first. Empty for an even set. */
export function sidesOf(set: Pick<SplitFields, "side">): SideName[] {
  if (hasTwoSides(set)) return ["left", "right"];
  const only = firstSide(set);
  return only === null ? [] : [only];
}

function swap(set: SplitFields): SplitFields {
  return {
    side: set.side === "left" ? "right" : "left",
    weightG: set.otherWeightG,
    reps: set.otherReps,
    completedAt: set.otherCompletedAt,
    otherWeightG: set.weightG,
    otherReps: set.reps,
    otherCompletedAt: set.completedAt,
  };
}

/**
 * The set as the layout means it. When only the other side is logged, the two
 * swap, so `completedAt` has a value whenever a side is done. An old app's
 * untick, or two phones, can leave a row that breaks that.
 */
export function settleSides(set: SplitFields): SplitFields {
  return hasTwoSides(set) &&
    set.completedAt === null &&
    set.otherCompletedAt !== null
    ? swap(set)
    : set;
}

/** One side's numbers and time, or null when the set doesn't have that side. An even set answers for both. */
export function readSide(set: SplitFields, side: SideName): SideValues | null {
  const first = firstSide(set);
  if (first === null || first === side) {
    const { weightG, reps, completedAt } = set;
    return { weightG, reps, completedAt };
  }
  if (!hasTwoSides(set)) return null;
  return {
    weightG: set.otherWeightG,
    reps: set.otherReps,
    completedAt: set.otherCompletedAt,
  };
}

/**
 * The numbers to fill `side` from `source`, an earlier set. A source without
 * that side gives those of the side it has.
 */
export function fillSide(source: SplitFields, side: SideName | null): SideLift {
  const { weightG, reps } =
    (side === null ? null : readSide(source, side)) ?? source;
  return { weightG, reps };
}

/** The sides that are logged, in the order they're stored. Empty for an even set. */
export function loggedSides(set: SplitFields): SideName[] {
  return sidesOf(set).filter((s) => readSide(set, s)?.completedAt != null);
}

/** The sides still to do. Empty for an even set, done or not. */
export function openSides(set: SplitFields): SideName[] {
  return sidesOf(set).filter((s) => readSide(set, s)?.completedAt == null);
}

/** Nothing left to do. A split set needs every side it has. */
export function isSetDone(set: SplitFields): boolean {
  return isSplit(set) ? openSides(set).length === 0 : set.completedAt !== null;
}

/** True once any part of the set is logged. This is what Finish keeps. */
export function isAnySideLogged(set: SplitFields): boolean {
  return (
    set.completedAt !== null ||
    (hasTwoSides(set) && set.otherCompletedAt !== null)
  );
}

function timeOf(value: Timestamp | null): number {
  const ms = Date.parse(value ?? "");
  // An unparsable time sorts before every real one.
  return Number.isFinite(ms) ? ms : Number.NEGATIVE_INFINITY;
}

/** When the set was last logged: the later of its two times. */
export function lastLoggedAt(set: SplitFields): Timestamp | null {
  if (!hasTwoSides(set) || set.otherCompletedAt === null)
    return set.completedAt;
  if (set.completedAt === null) return set.otherCompletedAt;
  return timeOf(set.otherCompletedAt) > timeOf(set.completedAt)
    ? set.otherCompletedAt
    : set.completedAt;
}

/** The side logged last, or null for an even set and one with nothing logged. */
export function lastLoggedSide(set: SplitFields): SideName | null {
  const logged = loggedSides(set);
  if (logged.length < 2) return logged[0] ?? null;
  const first = firstSide(set) as SideName;
  return lastLoggedAt(set) === set.completedAt ? first : oppositeSide(first);
}

/**
 * The lifts a set stands for: one, or two when both sides are done. An open
 * side's numbers are a plan, so they're left out, even when it's the first one
 * and `settleSides` hasn't swapped the row yet. A set with nothing logged gives
 * its first numbers.
 */
export function liftsOf(set: SplitFields): [SideLift] | [SideLift, SideLift] {
  const first = { weightG: set.weightG, reps: set.reps };
  if (!hasTwoSides(set) || set.otherCompletedAt === null) return [first];
  const other = { weightG: set.otherWeightG, reps: set.otherReps };
  return set.completedAt === null ? [other] : [first, other];
}

/** Reps of a logged set. With both sides done it's the higher one, as an even 8 on both sides is 8. */
export function setReps(set: SplitFields): number | null {
  const reps = liftsOf(set).flatMap((l) => (l.reps === null ? [] : [l.reps]));
  return reps.length === 0 ? null : Math.max(...reps);
}

/** Sorts the better lift first, by the order `BEST_SET_SCORE_EXPR` in sqlite/compare.ts scores them. */
export function compareLifts(a: SideLift, b: SideLift): number {
  const key = ({ weightG, reps }: SideLift): number[] => {
    const w = weightG ?? 0;
    const r = reps ?? 0;
    if (w > 0 && r > 0) return [4, r === 1 ? w * 30 : w * (30 + r), w, r];
    if (w > 0) return [3, w, 0, 0];
    if (r > 0) return w === 0 ? [2, r, 0, 0] : [1, w, r, 0];
    return [0, 0, 0, 0];
  };
  const ka = key(a);
  const kb = key(b);
  for (let i = 0; i < ka.length; i++) {
    const diff = (kb[i] as number) - (ka[i] as number);
    if (diff !== 0) return diff;
  }
  return 0;
}

/** The better lift of a logged set, by estimated 1RM, then weight, then reps. */
export function betterLift(set: SplitFields): SideLift {
  const [first, second] = liftsOf(set);
  return second !== undefined && compareLifts(second, first) < 0
    ? second
    : first;
}

/**
 * The patch that stores `next`. A swap and the first log of a split set write
 * all seven fields, because the row may have changed on another phone and half
 * a swap would mix up the sides. Everything else writes what changed.
 */
function patchTo(set: SplitFields, next: SplitFields): SetPatch {
  const whole =
    set.side !== next.side ||
    (hasTwoSides(next) &&
      set.completedAt === null &&
      next.completedAt !== null);
  const patch: SetPatch = {};
  if (whole) patch.side = next.side;
  if (whole || set.weightG !== next.weightG) patch.weightG = next.weightG;
  if (whole || set.reps !== next.reps) patch.reps = next.reps;
  if (whole || set.completedAt !== next.completedAt)
    patch.completedAt = next.completedAt;
  if (whole || set.otherWeightG !== next.otherWeightG)
    patch.otherWeightG = next.otherWeightG;
  if (whole || set.otherReps !== next.otherReps)
    patch.otherReps = next.otherReps;
  if (whole || set.otherCompletedAt !== next.otherCompletedAt)
    patch.otherCompletedAt = next.otherCompletedAt;
  return patch;
}

/** Settles the row, and puts the left first when nothing is logged. */
function layOut(set: SplitFields): SplitFields {
  const settled = settleSides(set);
  return settled.side === "right" && settled.completedAt === null
    ? swap(settled)
    : settled;
}

function changeSide(
  set: SplitFields,
  side: SideName,
  values: Partial<SideValues>,
): SetPatch {
  assertSideOf(set, side);
  const settled = settleSides(set);
  const next: SplitFields = { ...settled };
  if (firstSide(settled) === side) {
    if (values.weightG !== undefined) next.weightG = values.weightG;
    if (values.reps !== undefined) next.reps = values.reps;
    if (values.completedAt !== undefined) next.completedAt = values.completedAt;
  } else {
    if (values.weightG !== undefined) next.otherWeightG = values.weightG;
    if (values.reps !== undefined) next.otherReps = values.reps;
    if (values.completedAt !== undefined)
      next.otherCompletedAt = values.completedAt;
  }
  return patchTo(set, layOut(next));
}

/** Logs one side of a split set, with its final numbers. A side that's already logged takes the new time. */
export function logSide(
  set: SplitFields,
  side: SideName,
  values: SideValues & { completedAt: Timestamp },
): SetPatch {
  return changeSide(set, side, values);
}

/** Unticks one side of a split set. Its numbers stay. */
export function unlogSide(set: SplitFields, side: SideName): SetPatch {
  return changeSide(set, side, { completedAt: null });
}

/** Changes the numbers of one side of a split set. */
export function editSide(
  set: SplitFields,
  side: SideName,
  values: Partial<SideLift>,
): SetPatch {
  return changeSide(set, side, values);
}

/**
 * Splits, joins or makes a set one-sided. New sides take the numbers there are.
 * Splitting a logged even set logs both sides, since that's what it said.
 * Throws `SideLoggedError` when a logged side would be lost.
 */
export function chooseSides(set: SplitFields, choice: SideChoice): SetPatch {
  const from = settleSides(set);
  const { weightG, reps, completedAt } = from;
  const current: SideChoice = !isSplit(from)
    ? "even"
    : hasTwoSides(from)
      ? "both"
      : (from.side as "leftOnly" | "rightOnly");
  if (choice === current) return patchTo(set, from);

  if (choice === "both") {
    const both: SplitFields = {
      ...from,
      side: firstSide(from) ?? "left",
      otherWeightG: weightG,
      otherReps: reps,
      otherCompletedAt: current === "even" ? completedAt : null,
    };
    return patchTo(set, layOut(both));
  }
  if (choice === "even") {
    if (isAnySideLogged(from)) throw new SideLoggedError();
    return patchTo(set, { ...from, ...EVEN_SET });
  }
  const keep: SideName = choice === "leftOnly" ? "left" : "right";
  if (
    current === "both" &&
    readSide(from, oppositeSide(keep))?.completedAt != null
  )
    throw new SideLoggedError();
  // An even or one-sided set keeps its numbers under the new name.
  const kept = readSide(from, keep) ?? { weightG, reps, completedAt };
  return patchTo(set, { ...kept, ...EVEN_SET, side: choice });
}

/**
 * What Finish stores for a set with a side still open: a set with only the
 * side that was done. Null when there's nothing to change, which includes a
 * set with nothing logged.
 */
export function closeOpenSide(set: SplitFields): SetPatch | null {
  if (!hasTwoSides(set) || !isAnySideLogged(set)) return null;
  const settled = settleSides(set);
  if (settled.otherCompletedAt !== null) return null;
  const side: SetSide = settled.side === "left" ? "leftOnly" : "rightOnly";
  return patchTo(set, { ...settled, ...EVEN_SET, side });
}

/** `set` with a patch's side fields on it. */
export function applySidePatch<T extends SplitFields>(
  set: T,
  patch: SetPatch,
): T {
  const next: T = { ...set };
  if (patch.side !== undefined) next.side = patch.side;
  if (patch.weightG !== undefined) next.weightG = patch.weightG;
  if (patch.reps !== undefined) next.reps = patch.reps;
  if (patch.completedAt !== undefined) next.completedAt = patch.completedAt;
  if (patch.otherWeightG !== undefined) next.otherWeightG = patch.otherWeightG;
  if (patch.otherReps !== undefined) next.otherReps = patch.otherReps;
  if (patch.otherCompletedAt !== undefined)
    next.otherCompletedAt = patch.otherCompletedAt;
  return next;
}

/** The set logged last, by its later side. Null when none is. */
function lastLoggedOf<S extends SplitFields>(sets: readonly S[]): S | null {
  let last: S | null = null;
  for (const set of sets) {
    if (!isAnySideLogged(set)) continue;
    if (
      last === null ||
      timeOf(lastLoggedAt(set)) >= timeOf(lastLoggedAt(last))
    )
      last = set;
  }
  return last;
}

/**
 * Which side comes next in an exercise: the other one from the side logged
 * last. If that side has nothing left, it stays on the same side. Null when no
 * split set has an open side. `sets` are the exercise's sets in order.
 */
export function sideUpNext(sets: readonly SplitFields[]): SideName | null {
  const open = new Set(sets.flatMap(openSides));
  if (open.size === 0) return null;
  const last = lastLoggedOf(sets.filter(isSplit));
  const lastSide = last === null ? null : lastLoggedSide(last);
  const next = lastSide === null ? "left" : oppositeSide(lastSide);
  return open.has(next) ? next : oppositeSide(next);
}

/**
 * The side to show for each set in `sets`, or null where none is open. A set
 * with one open side shows that one. One with both open shows the side it'll
 * start with if you keep alternating.
 */
export function sidesToShow(
  sets: readonly SplitFields[],
): Array<SideName | null> {
  let next = sideUpNext(sets);
  return sets.map((set) => {
    const open = openSides(set);
    if (open.length === 0 || next === null) return null;
    if (open.length === 2) return next;
    const only = open[0] as SideName;
    if (hasTwoSides(set)) next = oppositeSide(only);
    return only;
  });
}

/**
 * What comes next in an exercise. After a set that's done, that's what is still
 * open in it and its drops. After a side, it's the other side, on its first set
 * that isn't done. Otherwise it's the first set that isn't, with
 * `side` null for an even one. Null once everything is done. `sets` are the
 * exercise's sets in order.
 */
export function nextPart<S extends SplitFields & { type?: string | undefined }>(
  sets: readonly S[],
): { set: S; side: SideName | null } | null {
  const last = lastLoggedOf(sets);
  if (last !== null && isSetDone(last)) {
    let start = sets.indexOf(last);
    while (start > 0 && sets[start]?.type === "drop") start--;
    for (let i = start; i === start || sets[i]?.type === "drop"; i++) {
      const set = sets[i];
      if (!set || isSetDone(set)) continue;
      const open = openSides(set);
      // With both open it's the next side now, not the one it'd start with after the sets above.
      const side = open.length === 2 ? sideUpNext(sets) : open[0];
      return { set, side: side ?? null };
    }
  }
  const even = sets.findIndex((s) => !isSplit(s) && !isSetDone(s));
  const side = sideUpNext(sets);
  const sided =
    side === null ? -1 : sets.findIndex((s) => openSides(s).includes(side));
  // A warm-up you skipped doesn't come between the two sides of a set.
  const between = last !== null && openSides(last).length > 0;
  const useSide = sided >= 0 && (even < 0 || sided < even || between);
  const set = sets[useSide ? sided : even];
  return set ? { set, side: useSide ? side : null } : null;
}
