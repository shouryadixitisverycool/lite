import type { DoneAs } from "./types.ts";

const DONE_AS: ReadonlySet<unknown> = new Set<DoneAs>([
  "once",
  "each",
  "leftRight",
  "left",
  "right",
]);

/** Reads how an exercise is done from outside this build. Null when it isn't one we know. */
export function normalizeDoneAs(value: unknown): DoneAs | null {
  return DONE_AS.has(value) ? (value as DoneAs) : null;
}
