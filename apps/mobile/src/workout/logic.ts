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

interface PlannedSet extends WeightReps {
  id: string;
  completedAt: string | null;
}

/** What the nearest earlier set of this exercise holds, or shows. */
export function carried(
  entry: {
    sets: readonly WeightReps[];
    lastTime: readonly WeightReps[];
  },
  index: number,
): WeightReps | null {
  for (let i = index - 1; i >= 0; i--) {
    const s = entry.sets[i];
    const h = hintFor(i, entry.lastTime);
    const weightG = s?.weightG ?? h?.weightG ?? null;
    const reps = s?.reps ?? h?.reps ?? null;
    if (weightG !== null || reps !== null) return { weightG, reps };
  }
  return null;
}

/**
 * The exercise and set in front of you, and what's on the bar: the ones you
 * picked, or the next set to do. The workout, home and the rail all ask this.
 * An exercise picked without a set holds you while it has sets left, then the
 * workout moves on. To look back at a finished one, pick one of its sets.
 */
export function inFront<
  S extends PlannedSet,
  E extends {
    id: string;
    sets: readonly S[];
    lastTime: readonly WeightReps[];
  },
>(
  entries: readonly E[],
  at: { entryId: string; setId: string | null } | null,
): {
  entry: E | undefined;
  set: E["sets"][number] | undefined;
  setIndex: number;
  hint: WeightReps | null;
  grams: number;
  reps: number;
} {
  const open = (s: S) => s.completedAt === null;
  const picked = entries.find((e) => e.id === at?.entryId);
  const next = entries.find((e) => e.sets.some(open));
  const finished =
    !at?.setId && !!picked?.sets.length && !picked.sets.some(open);
  const entry =
    (finished ? (next ?? picked) : picked) ?? next ?? entries.at(-1);
  const set =
    entry?.sets.find((s) => s.id === at?.setId) ??
    entry?.sets.find(open) ??
    entry?.sets.at(-1);
  const setIndex = entry && set ? entry.sets.indexOf(set) : -1;
  const hint = entry ? hintFor(setIndex, entry.lastTime) : null;
  // No last time for this set: the bar stays as the set before left it.
  const before = entry ? carried(entry, setIndex) : null;
  return {
    entry,
    set,
    setIndex,
    hint,
    grams: set?.weightG ?? hint?.weightG ?? before?.weightG ?? 0,
    reps: set?.reps ?? hint?.reps ?? before?.reps ?? 0,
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
