// Pure set-row rules from docs/UI.md, "The set row". Free of React Native so vitest runs them in Node.
import {
  fillSide,
  previousLift,
  type SideName,
  type WeightUnit,
} from "@lite/core";
import {
  asSplit,
  type Checkable,
  isDone,
  isLogged,
  loggedAt,
  nextPart,
  type Part,
  sideToShow,
} from "./parts";

export type WeightReps = {
  weightG: number | null;
  reps: number | null;
};

/** A set's type. Left out, it's a working set. */
type Typed = { type?: string };

export const isWarmup = (set: Typed | undefined) => set?.type === "warmup";

/** A drop belongs to the set above it. With none above, it's a set of its own. */
export const isDrop = (sets: readonly Typed[], index: number) =>
  index > 0 && sets[index]?.type === "drop";

/** An entry's sets, each with the drops after it. They count as one set and share its number. */
export function groupSets<S extends Typed>(sets: readonly S[]): S[][] {
  const groups: S[][] = [];
  sets.forEach((set, i) => {
    if (isDrop(sets, i)) groups.at(-1)?.push(set);
    else groups.push([set]);
  });
  return groups;
}

/**
 * Last time's set to compare the one at `index` with, and its drops: warm-ups
 * line up with warm-ups, and working sets with working sets.
 */
export function lastGroupFor<L extends Typed>(
  index: number,
  lastTime: readonly L[],
  sets: readonly Typed[],
): L[] {
  const mine = groupSets(sets.slice(0, index + 1));
  const warmup = isWarmup(mine.at(-1)?.[0]);
  const alike = (g: readonly Typed[]) => isWarmup(g[0]) === warmup;
  return groupSets(lastTime).filter(alike)[mine.filter(alike).length - 1] ?? [];
}

/** The one in `lastGroupFor` at the same place: the set itself, or its drop with the same number. */
export function lastFor<L extends Typed>(
  index: number,
  lastTime: readonly L[],
  sets: readonly Typed[],
): L | null {
  const place = (groupSets(sets.slice(0, index + 1)).at(-1)?.length ?? 1) - 1;
  return lastGroupFor(index, lastTime, sets)[place] ?? null;
}

/** The next weight down from one, in grams. Null when either way could be down. */
export type Lighter = (grams: number) => number | null;

/** The type a drop takes when it takes its set's place. */
export const headType = (type: string): "normal" | "warmup" | "failure" =>
  type === "warmup" || type === "failure" ? type : "normal";

/**
 * The hint for the set at `index` in an exercise entry: what one tap on its check logs. The first
 * working set takes last time's first one (`lastTime` is that exercise's completed sets from its
 * most recent earlier workout, in position order). Every later one takes the working set above it,
 * its own values or else its hint, so "Add set" repeats the previous set (spec, "Add set").
 * Warm-ups follow warm-ups the same way, so a warm-up never lowers the sets after it. With no
 * working set to go by, a working set takes the set above, or else last time's first. A warm-up
 * takes nothing then, because a working weight is too heavy to warm up with.
 *
 * A drop takes last time's drop at its place if that's lighter than what's above it, or else the
 * next weight down. Sets skip the drops above them, so they start from the last set's own weight.
 */
export function hintFor(
  index: number,
  lastTime: readonly (WeightReps & Typed)[],
  sets: readonly (WeightReps & Typed)[],
  lighter: Lighter = (grams) => grams,
): WeightReps | null {
  /** What the set at `i` shows. */
  const shown = (i: number): WeightReps | null => {
    const hint = hintFor(i, lastTime, sets, lighter);
    const weightG = sets[i]?.weightG ?? hint?.weightG ?? null;
    const reps = sets[i]?.reps ?? hint?.reps ?? null;
    return weightG === null && reps === null ? null : { weightG, reps };
  };
  if (isDrop(sets, index)) {
    const from = shown(index - 1);
    const last = lastFor(index, lastTime, sets);
    if (!from) return last && { weightG: last.weightG, reps: last.reps };
    const reps = last?.reps ?? from.reps;
    if (from.weightG === null) return { weightG: last?.weightG ?? null, reps };
    const next = lighter(from.weightG);
    // Also for an assisted lift, where help is negative. It can be typed without the minus too, so
    // from 0, or when either way could be down, last time after the same weight tells which.
    const same =
      (next === null || from.weightG === 0) &&
      lastFor(index - 1, lastTime, sets)?.weightG === from.weightG;
    const eases =
      last?.weightG != null &&
      (same || (next !== null && last.weightG < from.weightG));
    return { weightG: eases ? last.weightG : (next ?? from.weightG), reps };
  }
  const warmup = isWarmup(sets[index]);
  const alike = (s: Typed) => isWarmup(s) === warmup;
  const above = sets.slice(0, index);
  const before = (test: (s: Typed) => boolean) =>
    above.findLastIndex((s, i) => !isDrop(above, i) && test(s));
  const last = lastTime.find((s, i) => !isDrop(lastTime, i) && alike(s));
  let from = before(alike);
  if (from < 0 && !last) {
    if (warmup) return null;
    from = before(() => true);
  }
  if (from >= 0) return shown(from);
  const first = last ?? lastTime[0];
  return first ? { weightG: first.weightG, reps: first.reps } : null;
}

/**
 * `hintFor` for one side of a split set. The numbers come from the same side of the set it follows,
 * now or last time, or from the side that one has. A null `side` is an even set.
 */
export function hintOn(
  side: SideName | null,
  index: number,
  lastTime: readonly (WeightReps & Typed & Checkable)[],
  sets: readonly (WeightReps & Typed & Checkable)[],
  lighter?: Lighter,
): WeightReps | null {
  return hintFor(
    index,
    lastTime.map((s) => ({ ...s, ...previousLift(asSplit(s), side) })),
    sets.map((s) => ({ ...s, ...fillSide(asSplit(s), side) })),
    lighter,
  );
}

/**
 * The weight a closed exercise shows: its first working set's, or that set's
 * hint. With only warm-ups, the first warm-up's.
 */
export function shownWeightG(
  lastTime: readonly (WeightReps & Typed)[],
  sets: readonly (WeightReps & { type: string })[],
): number | null {
  const i = Math.max(
    0,
    sets.findIndex((s) => s.type !== "warmup"),
  );
  if (!sets[i]) return null;
  return sets[i].weightG ?? hintFor(i, lastTime, sets)?.weightG ?? null;
}

/** A set's time in seconds. 0 isn't a time, so it counts as none. */
export type SetTime = { durationS: number | null };

/**
 * The hint for a timed set, by the same rule as `hintFor`: the set above of its kind, or last
 * time's first one. Only a working set falls back on the other kind.
 * Sets skip the drops above them.
 */
export function timeHint(
  index: number,
  lastTime: readonly (SetTime & Typed)[],
  sets: readonly (SetTime & Typed)[],
): number | null {
  const warmup = isWarmup(sets[index]);
  const drop = isDrop(sets, index);
  const alike = (s: Typed) => drop || isWarmup(s) === warmup;
  const above = sets
    .slice(0, index)
    .filter((_, i) => drop || !isDrop(sets, i))
    .reverse();
  const timed = (s: SetTime) => !!s.durationS;
  const own =
    above.find((s) => alike(s) && timed(s))?.durationS ||
    lastTime.find(alike)?.durationS ||
    null;
  if (own || warmup) return own;
  return above.find(timed)?.durationS || lastTime[0]?.durationS || null;
}

/** The patch the check writes before completing a set: each empty field takes the hint's value. */
export function fillFromHint(
  set: WeightReps,
  hint: WeightReps | null,
): Partial<WeightReps> {
  const patch: Partial<WeightReps> = {};
  if (set.weightG === null && hint?.weightG != null)
    patch.weightG = hint.weightG;
  if (set.reps === null && hint?.reps != null) patch.reps = hint.reps;
  return patch;
}

export interface Progress {
  /** Sets that are done. A set and its drops count as one here and in the rest. */
  done: number;
  total: number;
  /** Sets with nothing logged. Finishing deletes them (decision 11), so the confirm dialog shows this. */
  toDrop: number;
  /** Split sets with one side logged. Finishing keeps that side. */
  halfDone: number;
}

type Typable = Checkable & Typed;

export function progress(
  entries: readonly { sets: readonly Typable[] }[],
): Progress {
  const groups = entries.flatMap((e) => groupSets(e.sets));
  return {
    done: countDone(groups),
    total: groups.length,
    toDrop: groups.length - countLogged(groups),
    halfDone: groups.flat().filter((s) => isLogged(s) && !isDone(s)).length,
  };
}

/** How many sets are done, each with its drops as one. With drops, one that's done is enough. */
export const countDone = (groups: readonly (readonly Checkable[])[]): number =>
  groups.filter((g) => g.some(isDone)).length;

/** How many have something logged, also just one side. */
export const countLogged = (
  groups: readonly (readonly Checkable[])[],
): number => groups.filter((g) => g.some(isLogged)).length;

const LETTERS: Record<string, string> = {
  warmup: "W",
  drop: "D",
  failure: "F",
};

/** The row labels for one entry's set types: normal sets count 1, 2, 3, others get a letter. */
export function setLabels(types: readonly string[]): string[] {
  let n = 0;
  return types.map((type) =>
    type === "normal" ? String(++n) : (LETTERS[type] ?? "Set"),
  );
}

/** The number a set at `index` has, or would have as a normal set. */
export const setNumber = (types: readonly string[], index: number): string =>
  String(types.slice(0, index).filter((t) => t === "normal").length + 1);

/** Where another drop goes for the set at `index`: after the drops it has. */
export function dropIndex(sets: readonly Typed[], index: number): number {
  let end = index + 1;
  while (isDrop(sets, end)) end++;
  return end;
}

/**
 * The set a drop picked under "Add set" goes on: the one you logged last, or
 * else the last one. A warm-up takes none.
 */
export function dropTarget<S extends Typable>(sets: readonly S[]): S | null {
  const working = groupSets(sets)
    .filter((g) => !isWarmup(g[0]))
    .flat();
  return lastLogged([{ sets: working }])?.set ?? working.at(-1) ?? null;
}

/**
 * Where "Add set" puts a set of `type`: at the end, except that a warm-up goes
 * before the first working set you haven't done.
 */
export function addIndex(
  sets: readonly (Checkable & { type: string })[],
  type: string,
): number {
  const next = sets.findIndex(
    (s) => !isLogged(s) && s.type !== "warmup" && s.type !== "drop",
  );
  return type === "warmup" && next >= 0 ? next : sets.length;
}

const PLATES: Record<WeightUnit, number[]> = {
  kg: [25, 20, 15, 10, 5, 2.5, 1.25],
  lb: [45, 35, 25, 10, 5, 2.5],
};

/**
 * The plates for one side of the bar, heaviest first, and what's left over
 * when the plates can't make `perSide` exactly. Works in hundredths so 2.5
 * and 1.25 add up without float drift.
 */
export function platesFor(
  perSide: number,
  unit: WeightUnit,
): { plates: number[]; rest: number } {
  let left = Math.round(perSide * 100);
  const plates: number[] = [];
  for (const p of PLATES[unit]) {
    const c = Math.round(p * 100);
    while (left >= c) {
      plates.push(p);
      left -= c;
    }
  }
  return { plates, rest: left / 100 };
}

/** The most reps a set can have. */
export const MAX_REPS = 1000;

/** How many rep counts fit on the rep strip. It scrolls to the rest. */
export const REPS_IN_VIEW = 5;

/**
 * The first rep count in view on the rep strip. It stays at `first` while
 * `current` is in view, and otherwise puts `current` in the middle.
 */
export function repStart(first: number, current: number | null): number {
  const inView =
    current === null ||
    (current >= first && current <= first + REPS_IN_VIEW - 1);
  const start = inView ? first : current - Math.floor(REPS_IN_VIEW / 2);
  return Math.min(MAX_REPS - REPS_IN_VIEW + 1, Math.max(1, start));
}

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");

/** When last time was, for a set row: the weekday within the past six days, else "12 Dec". Local time. */
export function lastTimeLabel(thenMs: number, nowMs: number): string {
  const then = new Date(thenMs);
  const midnight = (d: Date) =>
    new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((midnight(new Date(nowMs)) - midnight(then)) / 864e5);
  return days < 7
    ? (DAYS[then.getDay()] ?? "")
    : `${then.getDate()} ${MONTHS[then.getMonth()]}`;
}

/** What the workout screen has open: the user's pick. Null leaves it to `deckTarget`. */
export type Focus = {
  entryId: string;
  setId: string | null;
  /** The side you picked. Without one, `deckTarget` picks. */
  side?: SideName | null;
} | null;

/** The set you ticked last, and its exercise. */
export function lastLogged<
  S extends Checkable,
  E extends { sets: readonly S[] },
>(
  entries: readonly (E & { sets: readonly S[] })[],
): { entry: E; set: S } | null {
  let last: { entry: E; set: S } | null = null;
  for (const entry of entries)
    for (const set of entry.sets)
      if ((loggedAt(set) ?? "") > ((last && loggedAt(last.set)) ?? ""))
        last = { entry, set };
  return last;
}

/**
 * The open exercise, and the set in the deck with its side. A picked set wins.
 * A picked exercise shows what's next in it (`nextPart`). Once it has nothing
 * left, the deck moves on to the next exercise below with something to log, and
 * from the bottom back up to the first one you skipped. With nothing picked,
 * like after reopening the workout, it goes on from the exercise you logged
 * last. With every set logged, it stays there.
 */
export function deckTarget(
  entries: readonly {
    id: string;
    sets: readonly (Checkable & { id: string })[];
  }[],
  focus: Focus,
):
  | { entryId: string | null; setId: null; side: null }
  | (Part & { entryId: string }) {
  const picked = entries.find((e) => e.id === focus?.entryId);
  const set = focus?.setId && picked?.sets.find((s) => s.id === focus.setId);
  if (picked && set)
    return {
      entryId: picked.id,
      setId: set.id,
      side: sideToShow(picked.sets, set, focus.side),
    };
  if (picked?.sets.length === 0)
    return { entryId: picked.id, setId: null, side: null };
  const from = picked ?? lastLogged(entries)?.entry;
  const start = from ? entries.indexOf(from) : 0;
  for (const entry of [...entries.slice(start), ...entries.slice(0, start)]) {
    const next = nextPart(entry.sets);
    if (next) return { entryId: entry.id, ...next };
  }
  return {
    entryId: (from ?? entries.at(-1))?.id ?? null,
    setId: null,
    side: null,
  };
}
