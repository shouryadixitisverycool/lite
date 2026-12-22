import type { Sides } from "./types.ts";

/**
 * Reads a `sides` value from outside this build: a server or local row that
 * predates the field, or a newer server. Anything but 1 or 2 is null.
 */
export function normalizeSides(value: unknown): Sides | null {
  return value === 1 || value === 2 ? value : null;
}
