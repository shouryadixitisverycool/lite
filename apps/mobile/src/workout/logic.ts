// Pure set-row rules from docs/UI.md, "The set row". Free of React Native so vitest runs them in Node.
import type { WeightUnit } from "@lite/core";

export type WeightReps = {
  weightG: number | null;
  reps: number | null;
};

/**
 * The hint for the set at `index` in an exercise entry: what one tap on its check logs. The first
 * set takes last time's first set (`lastTime` is that exercise's completed sets from its most
 * recent earlier workout, in position order). Every later set takes the set above it, its own
 * values or else its hint, so "Add set" repeats the previous set (spec, "Add set").
 */
export function hintFor(
  index: number,
  lastTime: readonly WeightReps[],
  sets: readonly WeightReps[],
): WeightReps | null {
  const first = lastTime[0];
  let hint: WeightReps | null = first
    ? { weightG: first.weightG, reps: first.reps }
    : null;
  for (let i = 1; i <= index; i++) {
    const above = sets[i - 1];
    const weightG = above?.weightG ?? hint?.weightG ?? null;
    const reps = above?.reps ?? hint?.reps ?? null;
    hint = weightG === null && reps === null ? null : { weightG, reps };
  }
  return hint;
}

/**
 * The weight a closed exercise shows: its first working set's, or that set's
 * hint. With only warm-ups, the first warm-up's.
 */
export function shownWeightG(
  lastTime: readonly WeightReps[],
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

/** The hint for a timed set, by the same rule as `hintFor`: the set above, or last time's first set for the first one. */
export function timeHint(
  index: number,
  lastTime: readonly SetTime[],
  sets: readonly SetTime[],
): number | null {
  for (let i = index - 1; i >= 0; i--) {
    const above = sets[i]?.durationS;
    if (above) return above;
  }
  return lastTime[0]?.durationS || null;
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
  /** The first incomplete set, in entry order then set order. It gets the tint. */
  currentSetId: string | null;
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
    currentSetId: open[0]?.id ?? null,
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

/** The five rep counts on the rep strip: centred on `center`, from 1 to `MAX_REPS`, and moved to `current` if it falls outside. */
export function repWindow(center: number, current: number | null): number[] {
  const startAt = (c: number) => Math.min(MAX_REPS - 4, Math.max(1, c - 2));
  let start = startAt(center);
  if (current !== null && (current < start || current > start + 4))
    start = startAt(current);
  return [0, 1, 2, 3, 4].map((i) => start + i);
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

/** What the workout screen has open: the user's pick, else the exercise holding the current set. */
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
 * exercise shows its first unlogged set, and once it has none the screen
 * moves on to the current set, so logging the last set of an exercise
 * carries the deck to the next one. With every set logged, it's the
 * exercise you logged last.
 */
export function deckTarget(
  entries: readonly {
    id: string;
    sets: readonly { id: string; completedAt: string | null }[];
  }[],
  focus: Focus,
  currentSetId: string | null,
): { entryId: string | null; setId: string | null } {
  const picked = entries.find((e) => e.id === focus?.entryId);
  if (picked && focus?.setId && picked.sets.some((s) => s.id === focus.setId))
    return { entryId: picked.id, setId: focus.setId };
  const firstOpen = (e: (typeof entries)[number]) =>
    e.sets.find((s) => s.completedAt === null)?.id ?? null;
  if (picked && (firstOpen(picked) || picked.sets.length === 0))
    return { entryId: picked.id, setId: firstOpen(picked) };
  const current = entries.find((e) =>
    e.sets.some((s) => s.id === currentSetId),
  );
  if (current) return { entryId: current.id, setId: currentSetId };
  const last = lastLogged(entries)?.entry ?? entries.at(-1);
  return { entryId: picked?.id ?? last?.id ?? null, setId: null };
}
