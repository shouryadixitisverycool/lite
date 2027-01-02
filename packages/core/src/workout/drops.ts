import type { Timestamp, Uuid } from "../protocol/types.ts";
import { compareByPosition } from "./order.ts";

// Which drops belong to which set. `COUNT_SET_GROUPS_SQL` in `sqlite/volume.ts` is the same rule for
// queries. Change both together.

/** A drop belongs to the set above it. With none above, it's a set of its own. */
export const isDrop = (sets: readonly { type?: string }[], index: number) =>
  index > 0 && sets[index]?.type === "drop";

/** An entry's sets in workout order, each with the drops after it. They count as one set. */
export function groupSets<S extends { type?: string }>(
  sets: readonly S[],
): S[][] {
  const groups: S[][] = [];
  sets.forEach((set, i) => {
    if (isDrop(sets, i)) groups.at(-1)?.push(set);
    else groups.push([set]);
  });
  return groups;
}

/** How many sets have something logged, each with its drops as one. */
export const countLogged = (
  groups: readonly (readonly { completedAt: string | null }[])[],
): number => groups.filter((g) => g.some((s) => s.completedAt !== null)).length;

interface CountedSet {
  id: Uuid;
  entryId: Uuid;
  position: number;
  type: string;
  completedAt: Timestamp | null;
}

/** `countLogged` for sets of any entries, in any order, by entry ID. */
export function countLoggedByEntry(
  sets: readonly CountedSet[],
): Map<Uuid, number> {
  const byEntry = new Map<Uuid, CountedSet[]>();
  for (const set of sets) {
    const list = byEntry.get(set.entryId);
    if (list) list.push(set);
    else byEntry.set(set.entryId, [set]);
  }
  return new Map(
    Array.from(byEntry, ([entryId, list]) => [
      entryId,
      countLogged(groupSets(list.sort(compareByPosition))),
    ]),
  );
}

/** `countLoggedByEntry`, summed over the entries. */
export function countLoggedSets(sets: readonly CountedSet[]): number {
  let total = 0;
  for (const count of countLoggedByEntry(sets).values()) total += count;
  return total;
}
