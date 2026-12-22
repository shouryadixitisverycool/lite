import { describe, expect, it } from "vitest";
import {
  clockLabel,
  dayLetters,
  distanceLabel,
  durationLabel,
  elapsedLabel,
  expiresLabel,
  namesLabel,
  prKindLabel,
  reactionSummary,
  setsLabel,
  setValueLabel,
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

describe("elapsedLabel", () => {
  const MIN = 60_000;
  const now = at(16, 10);

  it("says Just started under one minute and for small future clock skew", () => {
    expect(elapsedLabel(now, now)).toBe("Just started");
    expect(elapsedLabel(now - 59_999, now)).toBe("Just started");
    expect(elapsedLabel(now + 30_000, now)).toBe("Just started");
    expect(elapsedLabel(now + 5 * MIN, now)).toBe("Just started");
  });

  it("formats elapsed minutes, hours, and hours + minutes", () => {
    expect(elapsedLabel(now - MIN, now)).toBe("1 min");
    expect(elapsedLabel(now - 12 * MIN, now)).toBe("12 min");
    expect(elapsedLabel(now - 60 * MIN, now)).toBe("1 h");
    expect(elapsedLabel(now - 65 * MIN, now)).toBe("1 h 5 min");
    expect(elapsedLabel(now - 120 * MIN, now)).toBe("2 h");
  });

  it("returns null for NaN, non-finite inputs, or timestamps > 5 min in the future", () => {
    expect(elapsedLabel(Number.NaN, now)).toBeNull();
    expect(elapsedLabel(now, Number.NaN)).toBeNull();
    expect(elapsedLabel(Number.POSITIVE_INFINITY, now)).toBeNull();
    expect(elapsedLabel(now + 5 * MIN + 1, now)).toBeNull();
  });
});

describe("reactionSummary", () => {
  const names = {
    "u-self": "Sam",
    "u-ria": "Ria",
    "u-jun": "Jun",
    "u-blank": "   ",
  };

  it("returns zeroed summary when empty or all removed", () => {
    expect(reactionSummary([], "u-self", names)).toEqual({
      count: 0,
      reactedByMe: false,
      names: [],
    });
    expect(
      reactionSummary(
        [
          { ownerId: "u-self", removed: true },
          { ownerId: "u-ria", removed: true },
        ],
        "u-self",
        names,
      ),
    ).toEqual({
      count: 0,
      reactedByMe: false,
      names: [],
    });
  });

  it("counts active reactions, flags self, and resolves display names", () => {
    expect(
      reactionSummary(
        [
          { ownerId: "u-ria" },
          { ownerId: "u-jun", removed: true },
          { ownerId: "u-self", removed: false },
          { ownerId: "u-unknown" },
          { ownerId: "u-blank" },
        ],
        "u-self",
        names,
      ),
    ).toEqual({
      count: 4,
      reactedByMe: true,
      names: ["Ria", "You", "Friend", "Friend"],
    });
  });

  it("does not leak Object.prototype properties as owner names", () => {
    expect(reactionSummary([{ ownerId: "toString" }], "u-self", names)).toEqual(
      {
        count: 1,
        reactedByMe: false,
        names: ["Friend"],
      },
    );
  });
});

describe("prKindLabel", () => {
  it("names known kinds and falls back for new ones", () => {
    expect(prKindLabel("weight")).toBe("Weight PR");
    expect(prKindLabel("oneRm")).toBe("1RM PR");
    expect(prKindLabel("power")).toBe("PR");
  });
});

describe("expiresLabel", () => {
  const now = at(16, 9);
  it("counts local calendar days", () => {
    expect(expiresLabel(new Date(at(16, 20)).toISOString(), now)).toBe(
      "Expires today",
    );
    expect(expiresLabel(new Date(at(17, 1)).toISOString(), now)).toBe(
      "Expires tomorrow",
    );
    expect(expiresLabel(new Date(at(23, 9)).toISOString(), now)).toBe(
      "Expires in 7 days",
    );
  });
  it("handles past and unparsable times", () => {
    expect(expiresLabel(new Date(at(15, 9)).toISOString(), now)).toBe(
      "Expired",
    );
    expect(expiresLabel("soon", now)).toBeNull();
  });
});

describe("namesLabel", () => {
  it("joins names in reading order", () => {
    expect(namesLabel([])).toBe("");
    expect(namesLabel(["You"])).toBe("You");
    expect(namesLabel(["Mira", "You"])).toBe("Mira and You");
    expect(namesLabel(["Mira", "Jun", "You"])).toBe("Mira, Jun and You");
  });
});

describe("setValueLabel", () => {
  const blank = { weightG: null, reps: null, durationS: null, distanceM: null };
  it("formats weight and reps in the viewer's unit", () => {
    expect(setValueLabel({ ...blank, weightG: 65000, reps: 5 }, "kg")).toBe(
      "65 kg × 5",
    );
    expect(setValueLabel({ ...blank, reps: 1 }, "kg")).toBe("1 rep");
    expect(setValueLabel({ ...blank, reps: 12 }, "kg")).toBe("12 reps");
  });
  it("adds time and distance", () => {
    expect(setValueLabel({ ...blank, durationS: 125 }, "kg")).toBe("2:05");
    expect(
      setValueLabel({ ...blank, weightG: 20000, durationS: 60 }, "kg"),
    ).toBe("20 kg · 1:00");
    expect(setValueLabel({ ...blank, distanceM: 800 }, "kg")).toBe("800 m");
    // An import can store 0 for "none".
    expect(
      setValueLabel(
        { weightG: 100000, reps: 5, durationS: 0, distanceM: 0 },
        "kg",
      ),
    ).toBe("100 kg × 5");
  });
});
