import type { Weekday } from "./types.ts";

/** True for a list of different whole numbers from 1 (Monday) to 7 (Sunday). */
export function isWeekdayList(value: unknown): value is Weekday[] {
  return (
    Array.isArray(value) &&
    value.every((day) => Number.isInteger(day) && day >= 1 && day <= 7) &&
    new Set(value).size === value.length
  );
}

export function sortWeekdays(days: readonly Weekday[]): Weekday[] {
  return [...days].sort((a, b) => a - b);
}

/**
 * Reads a routine's `weekdays` from outside this build. Null means the value
 * is missing (a server older than the field) or isn't a valid list.
 */
export function normalizeWeekdays(value: unknown): Weekday[] | null {
  return isWeekdayList(value) ? sortWeekdays(value) : null;
}
