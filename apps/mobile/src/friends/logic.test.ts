import { describe, expect, it } from "vitest";
import {
  activityDetail,
  agoShort,
  clockLabel,
  dayLetters,
  distanceLabel,
  durationLabel,
  elapsedLabel,
  expiresLabel,
  namesLabel,
  reactedLabel,
  reactionSummary,
  setsLabel,
  setValueLabel,
  spokenSetValue,
  trainingNowLabel,
  whenLabel,
} from "./logic";

// Local times, so the tests pass in any time zone.
const at = (day: number, hour: number) =>
  new Date(2026, 11, day, hour).getTime();
const name = (id: string) => (id === "bench" ? "Bench press" : undefined);

describe("agoShort", () => {
  const now = at(16, 9);

  it.each([
    [now + 5_000, "now"],
    [now - 59_000, "now"],
    [now - 5 * 60_000, "5 min"],
    [at(15, 10), "23 h"],
    // Wednesday 16 December 2026: the same weekday a week back needs its date.
    [at(15, 8), "Tue"],
    [at(10, 12), "Thu"],
    [at(9, 12), "9 Dec"],
    [new Date(2025, 11, 14).getTime(), "14 Dec 2025"],
    [Number.NaN, ""],
  ])("%d is %s", (ms, label) => {
    expect(agoShort(ms, now)).toBe(label);
  });
});

describe("activityDetail", () => {
  const now = at(16, 9);
  const base = {
    id: "a",
    authorId: "b",
    displayName: "Mira",
    workoutId: "c",
    workoutTitle: " ",
    workoutStartedAt: new Date(at(15, 9)).toISOString(),
    at: new Date(now).toISOString(),
    unread: false,
  };

  it("names the workout and its day, or the set and its workout", () => {
    expect(
      activityDetail({ ...base, kind: "comment", text: "Hi" }, "kg", now),
    ).toBe("Workout, Yesterday");
    expect(
      activityDetail(
        {
          ...base,
          workoutTitle: "Core",
          kind: "reaction",
          emoji: "👏",
          set: {
            id: "s",
            exerciseId: "e",
            exerciseName: "Plank",
            weightG: 20_000,
            reps: null,
            durationS: 95,
            distanceM: null,
          },
        },
        "kg",
        now,
      ),
    ).toBe("Plank 20 kg, 1:35, Core");
  });
});

describe("whenLabel", () => {
  const now = at(16, 9);

  it("counts calendar days, not 24-hour blocks", () => {
    expect(whenLabel(at(16, 7), now)).toBe("Today");
    expect(whenLabel(at(15, 23), now)).toBe("Yesterday");
    expect(whenLabel(at(13, 10), now)).toBe("3 days ago");
  });

  it("gives the date from a week back, with the year when it isn't this one", () => {
    expect(whenLabel(at(10, 1), now)).toBe("6 days ago");
    expect(whenLabel(at(9, 23), now)).toBe("9 Dec");
    const newYear = new Date(2027, 0, 3, 9).getTime();
    expect(whenLabel(at(28, 9), newYear)).toBe("6 days ago");
    expect(whenLabel(at(27, 9), newYear)).toBe("27 Dec 2026");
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
      trainingNowLabel(
        { completedSetCount: 0, currentExerciseId: null },
        name,
        true,
      ),
    ).toBe("Just started");
  });

  it("doesn't say Just started when that may be out of date", () => {
    expect(
      trainingNowLabel(
        { completedSetCount: 0, currentExerciseId: null },
        name,
        false,
      ),
    ).toBe("No sets yet");
  });

  it("shows the current exercise and the completed set count", () => {
    expect(
      trainingNowLabel(
        { completedSetCount: 4, currentExerciseId: "bench" },
        name,
        true,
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

  it("leaves out removed reactions", () => {
    const none = { count: 0, mine: null, groups: [] };
    expect(reactionSummary([], "u-self", names)).toEqual(none);
    expect(
      reactionSummary(
        [
          { ownerId: "u-self", emoji: "🔥", removed: true },
          { ownerId: "u-ria", emoji: "👏", removed: true },
        ],
        "u-self",
        names,
      ),
    ).toEqual(none);
  });

  it("groups by emoji with names, and says which one is yours", () => {
    const summary = reactionSummary(
      [
        { ownerId: "u-ria", emoji: "👏" },
        { ownerId: "u-jun", emoji: "🔥", removed: true },
        { ownerId: "u-self", emoji: "🔥", removed: false },
        { ownerId: "u-unknown", emoji: "👏" },
        { ownerId: "u-blank", emoji: "🔥" },
      ],
      "u-self",
      names,
    );
    expect(summary).toEqual({
      count: 4,
      mine: "🔥",
      groups: [
        { emoji: "👏", names: ["Ria", "Someone"] },
        { emoji: "🔥", names: ["You", "Someone"] },
      ],
    });
    expect(reactedLabel(summary.groups)).toBe(
      "Ria and Someone reacted 👏, You and Someone reacted 🔥",
    );
  });

  it("draws text sent as an emoji as a clap, and doesn't read names off Object.prototype", () => {
    expect(
      reactionSummary([{ ownerId: "toString", emoji: "hi" }], "u-self", names)
        .groups,
    ).toEqual([{ emoji: "👏", names: ["Someone"] }]);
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
    ).toBe("20 kg, 1:00");
    expect(setValueLabel({ ...blank, distanceM: 800 }, "kg")).toBe("800 m");
    // An import can store 0 for "none".
    expect(
      setValueLabel(
        { weightG: 100000, reps: 5, durationS: 0, distanceM: 0 },
        "kg",
      ),
    ).toBe("100 kg × 5");
  });
  it("shows the logged sides of a split set, left first", () => {
    const set = {
      ...blank,
      side: "right" as const,
      weightG: 17_500,
      reps: 7,
      completedAt: "2026-12-20T10:00:00.000Z",
      otherWeightG: 20_000,
      otherReps: 8,
      otherCompletedAt: "2026-12-20T10:01:00.000Z",
    };
    expect(setValueLabel(set, "kg")).toBe("L 20 kg × 8, R 17.5 kg × 7");
    expect(spokenSetValue(set, "kg")).toBe("left 20 kg × 8, right 17.5 kg × 7");
    // The left is still planned.
    expect(setValueLabel({ ...set, otherCompletedAt: null }, "kg")).toBe(
      "R 17.5 kg × 7",
    );
    expect(setValueLabel({ ...set, side: "leftOnly" }, "kg")).toBe(
      "L 17.5 kg × 7",
    );
  });
});
