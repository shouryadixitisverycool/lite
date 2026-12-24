import type { SetSide, Timestamp, Uuid } from "../protocol/types.ts";
import { compareByPosition } from "./order.ts";
import { hasTwoSides } from "./split-sets.ts";

// Which drops belong to which set. `SET_GROUP_SQL` in `sqlite/volume.ts` is the same rule for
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

/** What counting needs of a set. Without the side fields it's an even one. */
interface Loggable {
  completedAt: Timestamp | null;
  side?: SetSide | null;
  otherCompletedAt?: Timestamp | null;
}

const isLogged = ({ completedAt, side, otherCompletedAt }: Loggable) =>
  completedAt !== null ||
  (otherCompletedAt != null && hasTwoSides({ side: side ?? null }));

/** How many sets have something logged, also just one side, each with its drops as one. */
export const countLogged = (groups: readonly (readonly Loggable[])[]): number =>
  groups.filter((g) => g.some(isLogged)).length;

interface CountedSet extends Loggable {
  id: Uuid;
  entryId: Uuid;
  position: number;
  type: string;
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
