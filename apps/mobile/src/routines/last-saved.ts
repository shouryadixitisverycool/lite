import type { Uuid } from "@lite/core";

let saved: Uuid | null = null;

/** The editor saved this one, so the Routines page under it turns to it. */
export function routineSaved(id: Uuid) {
  saved = id;
}

/** The routine that was just saved, once. Null while `ids` doesn't have it yet. */
export function takeSaved(has: (id: Uuid) => boolean): Uuid | null {
  if (saved === null || !has(saved)) return null;
  const id = saved;
  saved = null;
  return id;
}
