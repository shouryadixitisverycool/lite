// Pure set-row rules from docs/UI.md, "The set row". Free of React Native so vitest runs them in Node.
import type { WeightUnit } from "@lite/core";

export type WeightReps = {
  weightG: number | null;
  reps: number | null;
};

/** A set's type. Left out, it's a working set. */
type Typed = { type?: string };

const isWarmup = (set: Typed | undefined) => set?.type === "warmup";

/** Last time's set to compare the one at `index` with: warm-ups line up with warm-ups, and working sets with working sets. */
export function lastFor<L extends Typed>(
  index: number,
  lastTime: readonly L[],
  sets: readonly Typed[],
): L | null {
  const warmup = isWarmup(sets[index]);
  const alike = (s: Typed) => isWarmup(s) === warmup;
  return (
    lastTime.filter(alike)[sets.slice(0, index).filter(alike).length] ?? null
  );
}

/**
 * The hint for the set at `index` in an exercise entry: what one tap on its check logs. The first
 * working set takes last time's first one (`lastTime` is that exercise's completed sets from its
 * most recent earlier workout, in position order). Every later one takes the working set above it,
 * its own values or else its hint, so "Add set" repeats the previous set (spec, "Add set").
 * Warm-ups follow warm-ups the same way, so a warm-up never lowers the sets after it. With no
 * working set to go by, a working set takes the set above, or else last time's first. A warm-up
 * takes nothing then, because a working weight is too heavy to warm up with.
 */
export function hintFor(
  index: number,
  lastTime: readonly (WeightReps & Typed)[],
  sets: readonly (WeightReps & Typed)[],
): WeightReps | null {
  const warmup = isWarmup(sets[index]);
  const alike = (s: Typed) => isWarmup(s) === warmup;
  const above = sets.slice(0, index).findLastIndex(alike);
  const last = lastTime.find(alike);
  if (warmup && above < 0 && !last) return null;
  const from =
    above >= 0
      ? above
      : !last && index > 0
        ? Math.min(index, sets.length) - 1
        : -1;
  const set = sets[from];
  if (!set) {
    const first = last ?? lastTime[0];
    return first ? { weightG: first.weightG, reps: first.reps } : null;
  }
  const hint = hintFor(from, lastTime, sets);
  const weightG = set.weightG ?? hint?.weightG ?? null;
  const reps = set.reps ?? hint?.reps ?? null;
  return weightG === null && reps === null ? null : { weightG, reps };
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
 */
export function timeHint(
  index: number,
  lastTime: readonly (SetTime & Typed)[],
  sets: readonly (SetTime & Typed)[],
): number | null {
  const warmup = isWarmup(sets[index]);
  const alike = (s: Typed) => isWarmup(s) === warmup;
  const above = sets.slice(0, index).reverse();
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
  done: number;
  total: number;
  /** Incomplete sets. Finishing deletes them (decision 11), so the confirm dialog shows this. */
  toDrop: number;
}

export function progress(
  entries: readonly {
    sets: readonly { id: string; completedAt: string | null }[];
  }[],
): Progress {
  const sets = entries.flatMap((e) => e.sets);
  const open = sets.filter((s) => s.completedAt === null);
  return {
    done: sets.length - open.length,
    total: sets.length,
    toDrop: open.length,
  };
}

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

/**
 * Where "Add set" puts a set of `type`: at the end, except that a warm-up goes
 * before the first working set you haven't done.
 */
export function addIndex(
  sets: readonly { type: string; completedAt: string | null }[],
  type: string,
): number {
  const next = sets.findIndex(
    (s) => s.completedAt === null && s.type !== "warmup" && s.type !== "drop",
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
export type Focus = { entryId: string; setId: string | null } | null;

/** The set you ticked last, and its exercise. */
export function lastLogged<
  S extends { completedAt: string | null },
  E extends { sets: readonly S[] },
>(
  entries: readonly (E & { sets: readonly S[] })[],
): { entry: E; set: S } | null {
  let last: { entry: E; set: S } | null = null;
  for (const entry of entries)
    for (const set of entry.sets)
      if ((set.completedAt ?? "") > (last?.set.completedAt ?? ""))
        last = { entry, set };
  return last;
}

/**
 * The open exercise and the set in the deck. A picked set wins. A picked
 * exercise shows its first unlogged set. Once it has none, the deck moves on to
 * the next exercise below with unlogged sets, and from the bottom back up to
 * the first one you skipped. With nothing picked, like after reopening the
 * workout, it goes on from the exercise you logged last. With every set logged,
 * it stays there.
 */
export function deckTarget(
  entries: readonly {
    id: string;
    sets: readonly { id: string; completedAt: string | null }[];
  }[],
  focus: Focus,
): { entryId: string | null; setId: string | null } {
  const picked = entries.find((e) => e.id === focus?.entryId);
  if (picked && focus?.setId && picked.sets.some((s) => s.id === focus.setId))
    return { entryId: picked.id, setId: focus.setId };
  if (picked?.sets.length === 0) return { entryId: picked.id, setId: null };
  const from = picked ?? lastLogged(entries)?.entry;
  const start = from ? entries.indexOf(from) : 0;
  for (const entry of [...entries.slice(start), ...entries.slice(0, start)]) {
    const open = entry.sets.find((s) => s.completedAt === null);
    if (open) return { entryId: entry.id, setId: open.id };
  }
  return { entryId: (from ?? entries.at(-1))?.id ?? null, setId: null };
}
