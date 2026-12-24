import type { RoutineRightSide, SetSide } from "./types.ts";

const SET_SIDES: ReadonlySet<unknown> = new Set<SetSide>([
  "left",
  "right",
  "leftOnly",
  "rightOnly",
]);

/** Reads a set's `side` from outside this build. Null means an even set. */
export function normalizeSetSide(value: unknown): SetSide | null {
  return SET_SIDES.has(value) ? (value as SetSide) : null;
}

function isIntOrNull(value: unknown, min: number, max: number): boolean {
  return (
    value === null ||
    (Number.isInteger(value) &&
      (value as number) >= min &&
      (value as number) <= max)
  );
}

function isRightSide(value: unknown): value is RoutineRightSide {
  if (typeof value !== "object" || value === null) return false;
  const item = value as Record<string, unknown>;
  return (
    typeof item.exerciseId === "string" &&
    item.setNumber !== null &&
    isIntOrNull(item.setNumber, 1, 1_000) &&
    isIntOrNull(item.weightG, -500_000, 1_000_000) &&
    isIntOrNull(item.reps, 0, 1_000) &&
    isIntOrNull(item.rightWeightG, -500_000, 1_000_000) &&
    isIntOrNull(item.rightReps, 0, 1_000)
  );
}

/**
 * Reads a routine's `rightSides` from outside this build. Null means the value
 * is missing (a server older than the field) or isn't a valid list.
 */
export function normalizeRightSides(value: unknown): RoutineRightSide[] | null {
  if (!Array.isArray(value) || !value.every(isRightSide)) return null;
  return value.map((item) => ({
    exerciseId: item.exerciseId,
    setNumber: item.setNumber,
    weightG: item.weightG,
    reps: item.reps,
    rightWeightG: item.rightWeightG,
    rightReps: item.rightReps,
  }));
}
