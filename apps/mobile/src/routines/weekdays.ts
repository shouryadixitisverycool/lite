// A routine's days on screen. Free of React Native so vitest runs it in Node.
import type { ReadRoutinesResult, RoutineSummary, Weekday } from "@lite/core";
import { DAYS_LONG, DAYS_SHORT } from "../history/logic";
import { groupRoutines } from "./logic";

export interface WeekdayName {
  day: Weekday;
  letter: string;
  short: string;
  name: string;
}

/** Monday first, like Home's week strip. */
export const WEEKDAYS: readonly WeekdayName[] = (
  [1, 2, 3, 4, 5, 6, 7] as const
).map((day) => {
  // Date's week starts on Sunday, which is 0 there and 7 here.
  const name = DAYS_LONG[day % 7] ?? "";
  return {
    day,
    letter: name.charAt(0),
    short: DAYS_SHORT[day % 7] ?? "",
    name,
  };
});

/** The day of the week on this phone, in its own time zone. */
export function weekdayAt(ms: number): Weekday {
  return (new Date(ms).getDay() || 7) as Weekday;
}

/** Adds or removes a day. Keeps the order core stores, so a day switched off and on again is no change. */
export function toggleWeekday(
  days: readonly Weekday[],
  day: Weekday,
): Weekday[] {
  return WEEKDAYS.map((d) => d.day).filter(
    (d) => days.includes(d) !== (d === day),
  );
}

/** "Monday, Thursday, today" for a screen reader. Null with no days. */
export function spokenWeekdays(
  days: readonly Weekday[],
  today: Weekday,
): string | null {
  if (days.length === 0) return null;
  const names =
    days.length === 7
      ? ["Every day"]
      : WEEKDAYS.filter((d) => days.includes(d.day)).map((d) => d.name);
  if (days.includes(today)) names.push("today");
  return names.join(", ");
}

/** Every routine, in the order the Routines tab lists them. */
export function routinesInOrder(list: ReadRoutinesResult): RoutineSummary[] {
  const { folders, unfiled } = groupRoutines(list);
  return [...folders.flatMap((f) => f.routines), ...unfiled];
}

/** The routines planned for a day, in the order the Routines tab lists them. */
export const routinesOn = (
  list: ReadRoutinesResult,
  day: Weekday,
): RoutineSummary[] =>
  routinesInOrder(list).filter((r) => r.weekdays.includes(day));
