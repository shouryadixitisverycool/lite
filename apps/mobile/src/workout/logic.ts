// Pure set-row rules from docs/UI.md, "The set row". Free of React Native so vitest runs them in Node.

export type WeightReps = {
  weightG: number | null;
  reps: number | null;
};

/**
 * Last time's values for the set at `index` in an exercise entry. `lastTime` is that exercise's
 * completed sets from its most recent earlier workout, in position order. Past their count there's no hint.
 */
export function hintFor(
  index: number,
  lastTime: readonly WeightReps[],
): WeightReps | null {
  const set = lastTime[index];
  return set ? { weightG: set.weightG, reps: set.reps } : null;
}

type Source = "last time" | "your last set";
export type Suggestion = WeightReps & {
  from: { weight: Source; reps: Source };
};

/**
 * What an empty set logs, each number on its own. That's last time's set in the same place, or if
 * that has no such number, the nearest set of the same type you did just before it.
 */
export function suggestionFor(
  index: number,
  sets: readonly (WeightReps & { type: string; completedAt: string | null })[],
  lastTime: readonly WeightReps[],
): Suggestion | null {
  const last = hintFor(index, lastTime);
  const type = sets[index]?.type;
  const before = sets
    .slice(0, Math.max(0, index))
    .findLast((s) => s.completedAt !== null && s.type === type);
  if (!last && !before) return null;
  return {
    weightG: last?.weightG ?? before?.weightG ?? null,
    reps: last?.reps ?? before?.reps ?? null,
    from: {
      weight: last?.weightG != null ? "last time" : "your last set",
      reps: last?.reps != null ? "last time" : "your last set",
    },
  };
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
