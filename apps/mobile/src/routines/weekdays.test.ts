import type { RoutineSummary, Weekday } from "@lite/core";
import { describe, expect, it } from "vitest";
import {
  routinesOn,
  spokenWeekdays,
  toggleWeekday,
  WEEKDAYS,
  weekdayAt,
} from "./weekdays";

const routine = (
  id: string,
  folderId: string | null,
  weekdays: Weekday[],
): RoutineSummary => ({
  id,
  name: id,
  folderId,
  position: 0,
  notes: null,
  updatedAt: null,
  exerciseCount: 0,
  setCount: 0,
  exerciseIds: [],
  weekdays,
  syncError: false,
});

describe("weekdays", () => {
  it("runs Monday to Sunday with ISO numbers", () => {
    expect(WEEKDAYS.map((d) => `${d.day}${d.letter} ${d.short}`)).toEqual([
      "1M Mon",
      "2T Tue",
      "3W Wed",
      "4T Thu",
      "5F Fri",
      "6S Sat",
      "7S Sun",
    ]);
    expect(WEEKDAYS[6]?.name).toBe("Sunday");
  });

  it("reads the day from the local date, right up to midnight", () => {
    // Local time on purpose: Sunday 14 June 2026.
    const lastMoment = new Date(2026, 5, 14, 23, 59, 59, 999).getTime();
    expect(weekdayAt(lastMoment)).toBe(7);
    expect(weekdayAt(lastMoment + 1)).toBe(1);
  });

  it("toggles a day and keeps the stored order", () => {
    expect(toggleWeekday([], 4)).toEqual([4]);
    expect(toggleWeekday([4], 1)).toEqual([1, 4]);
    expect(toggleWeekday(toggleWeekday([1, 4], 1), 1)).toEqual([1, 4]);
    expect(toggleWeekday([7], 7)).toEqual([]);
  });

  it("says the days in full, and whether one is today", () => {
    expect(spokenWeekdays([], 1)).toBeNull();
    expect(spokenWeekdays([1, 4], 2)).toBe("Monday, Thursday");
    expect(spokenWeekdays([1, 4], 4)).toBe("Monday, Thursday, today");
    expect(spokenWeekdays([1, 2, 3, 4, 5, 6, 7], 3)).toBe("Every day, today");
  });

  it("picks a day's routines in the Routines tab's order", () => {
    const list = {
      folders: [
        {
          id: "f",
          name: "PPL",
          position: 0,
          updatedAt: null,
          routineCount: 2,
          syncError: false,
        },
      ],
      routines: [
        routine("loose", null, [1]),
        routine("push", "f", [1, 4]),
        routine("pull", "f", [2]),
        routine("unplanned", null, []),
      ],
    };
    expect(routinesOn(list, 1).map((r) => r.id)).toEqual(["push", "loose"]);
    expect(routinesOn(list, 7)).toEqual([]);
  });
});
