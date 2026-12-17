import { describe, expect, it } from "vitest";
import {
  clockLabel,
  dayLetters,
  distanceLabel,
  durationLabel,
  setsLabel,
  trainingNowLabel,
  whenLabel,
} from "./logic";

// Local times, so the tests pass in any time zone.
const at = (day: number, hour: number) =>
  new Date(2026, 11, day, hour).getTime();
const name = (id: string) => (id === "bench" ? "Bench press" : undefined);

describe("whenLabel", () => {
  const now = at(16, 9);

  it("counts calendar days, not 24-hour blocks", () => {
    expect(whenLabel(at(16, 7), now)).toBe("Today");
    expect(whenLabel(at(15, 23), now)).toBe("Yesterday");
    expect(whenLabel(at(13, 10), now)).toBe("3 days ago");
  });

  it("gives null for a start time that didn't parse", () => {
    expect(whenLabel(Number.NaN, now)).toBeNull();
  });

  it("says Today for a start time a little ahead of the device clock", () => {
    expect(whenLabel(at(16, 10), now)).toBe("Today");
  });
});

describe("durationLabel", () => {
  it("shows minutes, then hours and minutes", () => {
    expect(durationLabel(45 * 60_000)).toBe("45 min");
    expect(durationLabel(65 * 60_000)).toBe("1 h 5 min");
    expect(durationLabel(120 * 60_000)).toBe("2 h");
  });

  it("gives null for an unknown or negative duration", () => {
    expect(durationLabel(null)).toBeNull();
    expect(durationLabel(-1)).toBeNull();
  });
});

describe("setsLabel", () => {
  it("puts the count before the exercise name", () => {
    expect(setsLabel(3, "bench", name)).toBe("3 sets Bench press");
    expect(setsLabel(1, "bench", name)).toBe("1 set Bench press");
  });

  it("names an exercise the app doesn't know", () => {
    expect(setsLabel(2, "custom", name)).toBe("2 sets Unknown exercise");
  });
});

describe("trainingNowLabel", () => {
  it("says Just started before the first completed set", () => {
    expect(
      trainingNowLabel({ completedSetCount: 0, currentExerciseId: null }, name),
    ).toBe("Just started");
  });

  it("shows the current exercise and the completed set count", () => {
    expect(
      trainingNowLabel(
        { completedSetCount: 4, currentExerciseId: "bench" },
        name,
      ),
    ).toBe("Bench press, 4 sets done");
  });
});

describe("dayLetters", () => {
  it("labels each day of the strip by weekday", () => {
    // 2026-12-14 is a Monday.
    const boundaries = [14, 15, 16, 17].map((d) => at(d, 0));
    expect(dayLetters(boundaries)).toEqual(["M", "T", "W"]);
  });
});

describe("clockLabel", () => {
  it("shows seconds, then m:ss, then h:mm:ss", () => {
    expect(clockLabel(45)).toBe("45 s");
    expect(clockLabel(125)).toBe("2:05");
    expect(clockLabel(3725)).toBe("1:02:05");
  });
});

describe("distanceLabel", () => {
  it("shows meters under a kilometer, then km to 10 m", () => {
    expect(distanceLabel(800)).toBe("800 m");
    expect(distanceLabel(5250)).toBe("5.25 km");
    expect(distanceLabel(10_000)).toBe("10 km");
  });
});
