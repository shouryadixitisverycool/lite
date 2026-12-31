// What Home leads with. Free of React Native so vitest runs it in Node.
import type { RoutineSummary, Weekday } from "@lite/core";
import { DAYS_LONG } from "../history/logic";
import { routinesOn, weekdayAt } from "../routines/weekdays";
import { planStart, type Routines } from "../workout/start-plan";

export interface NextRoutine {
  routine: RoutineSummary;
  /** The next day it's planned for. Null when no routine has a day. */
  day: Weekday | null;
  /** You've finished a routine before, so this one's turn is no guess. */
  upNext: boolean;
}

/**
 * Today's routines as the start button has them, and what comes after them.
 * That's the first one on the next planned day. When no routine has a day, it's
 * the one on top of the button's drawer.
 */
export function homePlan(
  routines: Routines,
  nowMs: number,
): { today: RoutineSummary[]; next: NextRoutine | null } {
  const { today, others, upNext } = planStart(routines, nowMs);
  const weekday = weekdayAt(nowMs);
  // Up to 7, the same day next week.
  for (let i = 1; i <= 7; i++) {
    const day = (((weekday - 1 + i) % 7) + 1) as Weekday;
    const [routine] = routinesOn(routines.list, day);
    if (routine) return { today, next: { routine, day, upNext: true } };
  }
  const [routine] = others;
  return {
    today,
    next: routine
      ? { routine, day: null, upNext: routine.id === upNext }
      : null,
  };
}

export const dayName = (day: Weekday): string => DAYS_LONG[day % 7] ?? "";
