// Where things go in a list you reorder by dragging. No React Native, so Node can run it.

/** Where each key sits from the top, in this order. */
export function topsOf(
  order: readonly string[],
  heights: ReadonlyMap<string, number>,
  gap: number,
): Map<string, number> {
  const tops = new Map<string, number>();
  let y = 0;
  for (const key of order) {
    tops.set(key, y);
    y += (heights.get(key) ?? 0) + gap;
  }
  return tops;
}

/**
 * The order while `key` is held with its top at `top`. It takes a neighbour's
 * place once it's halfway over it, so a tall one doesn't have to be passed whole.
 */
export function orderAt(
  order: readonly string[],
  key: string,
  top: number,
  heights: ReadonlyMap<string, number>,
  gap: number,
): string[] {
  const others = order.filter((k) => k !== key);
  const tops = topsOf(others, heights, gap);
  let to = 0;
  for (const k of others)
    if (top > (tops.get(k) ?? 0) + (heights.get(k) ?? 0) / 2) to += 1;
  return [...others.slice(0, to), key, ...others.slice(to)];
}

/** `next`, keeping the order the user made of what's still there. */
export function keepOrder<T extends string>(
  mine: readonly T[],
  next: readonly T[],
): T[] {
  const has = new Set(next);
  const kept = mine.filter((k) => has.has(k));
  return [...kept, ...next.filter((k) => !kept.includes(k))];
}

/** Neighbours in one superset move together. */
export function unitsOf<T extends { key: string; superset: number | null }>(
  items: readonly T[],
): T[][] {
  const units: T[][] = [];
  for (const item of items) {
    const last = units.at(-1);
    if (item.superset !== null && last?.[0]?.superset === item.superset)
      last.push(item);
    else units.push([item]);
  }
  return units;
}
