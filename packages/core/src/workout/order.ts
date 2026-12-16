import type { Uuid } from "../protocol/types.ts";

/** Workout order for entries and sets: `position`, ties by ID. */
export function compareByPosition(
  a: { position: number; id: Uuid },
  b: { position: number; id: Uuid },
): number {
  return a.position - b.position || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}
