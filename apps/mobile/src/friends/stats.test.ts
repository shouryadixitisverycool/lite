import { describe, expect, it } from "vitest";
import {
  calendarWeeks,
  filterRankedEntries,
  groupDigits,
  groupSupersets,
  leader,
  muscleShareRows,
  muscleTags,
  noteText,
  oneRmLabel,
  ordinal,
  routineSavedMessage,
  rpeLabel,
  sharedExerciseLeader,
  shares,
  streakLabel,
  volumeLabel,
} from "./stats";

describe("volumeLabel", () => {
  it("rounds to whole units with thousands separators", () => {
    expect(volumeLabel(5_230_400, "kg")).toBe("5,230 kg");
    expect(volumeLabel(1_000_000, "lb")).toBe("2,205 lb");
    expect(volumeLabel(750_000, "kg")).toBe("750 kg");
  });

  it("hides zero or broken volume", () => {
    expect(volumeLabel(0, "kg")).toBeNull();
    expect(volumeLabel(Number.NaN, "kg")).toBeNull();
  });
});

describe("groupDigits", () => {
  it("groups by thousands and keeps the sign", () => {
    expect(groupDigits(1234567)).toBe("1,234,567");
    expect(groupDigits(-1200)).toBe("-1,200");
    expect(groupDigits(12)).toBe("12");
  });
});

describe("muscleTags", () => {
  it("labels the first few muscles and counts the rest", () => {
    expect(
      muscleTags(["chest", "triceps", "shoulders", "lats", "biceps"]),
    ).toEqual(["Chest", "Triceps", "Shoulders", "+2"]);
    expect(muscleTags(["quadriceps"])).toEqual(["Quadriceps"]);
    expect(muscleTags([])).toEqual([]);
  });

  it("title-cases a muscle from a newer app", () => {
    expect(muscleTags(["rotatorCuff"])).toEqual(["Rotator Cuff"]);
  });
});

describe("rpeLabel and noteText", () => {
  it("shows RPE only when it's set", () => {
    expect(rpeLabel(8)).toBe("RPE 8");
    expect(rpeLabel(8.5)).toBe("RPE 8.5");
    expect(rpeLabel(null)).toBeNull();
    expect(rpeLabel(0)).toBeNull();
  });

  it("drops blank notes", () => {
    expect(noteText("  Paused reps  ")).toBe("Paused reps");
    expect(noteText("   ")).toBeNull();
    expect(noteText(null)).toBeNull();
  });
});

describe("groupSupersets", () => {
  const g = (items: (number | null)[]) =>
    groupSupersets(
      items.map((s, i) => ({ i, s })),
      (x) => x.s,
    ).map((run) => [run.supersetGroup, run.items.map((x) => x.i)]);

  it("groups adjacent entries with the same superset number", () => {
    expect(g([null, 1, 1, null, 2, 2, 2])).toEqual([
      [null, [0]],
      [1, [1, 2]],
      [null, [3]],
      [2, [4, 5, 6]],
    ]);
  });

  it("shows a lone or split superset entry as a plain exercise", () => {
    expect(g([1, null, 1])).toEqual([
      [null, [0]],
      [null, [1]],
      [null, [2]],
    ]);
  });
});

describe("calendarWeeks", () => {
  // Wednesday 16 December 2026, local time.
  const now = new Date(2026, 11, 16, 12).getTime();

  it("lays the window out as Monday-first weeks ending this Sunday", () => {
    const weeks = calendarWeeks(["2026-12-14", "2026-12-01"], 14, now);
    // 3 Dec (Thu) to 16 Dec (Wed): weeks from Mon 30 Nov to Sun 20 Dec.
    expect(weeks).toHaveLength(3);
    expect(weeks.every((w) => w.length === 7)).toBe(true);
    expect(weeks[0]?.[0]?.date).toBe("2026-11-30");
    expect(weeks[2]?.[6]?.date).toBe("2026-12-20");
    const cells = weeks.flat();
    expect(cells.filter((c) => c.inRange)).toHaveLength(14);
    // 1 Dec is before the window, so it isn't drawn as trained.
    expect(cells.find((c) => c.date === "2026-12-01")?.trained).toBe(false);
    expect(cells.find((c) => c.date === "2026-12-14")?.trained).toBe(true);
    expect(cells.find((c) => c.isToday)?.date).toBe("2026-12-16");
    expect(cells.find((c) => c.date === "2026-12-17")?.inRange).toBe(false);
  });

  it("covers 90 days in 13 or 14 columns", () => {
    const weeks = calendarWeeks([], 90, now);
    expect(weeks.flat().filter((c) => c.inRange)).toHaveLength(90);
    expect(weeks.length).toBeGreaterThanOrEqual(13);
    expect(weeks.length).toBeLessThanOrEqual(14);
  });

  it("returns empty for non-positive day counts", () => {
    expect(calendarWeeks(["2026-12-16"], 0, now)).toEqual([]);
    expect(calendarWeeks(["2026-12-16"], -5, now)).toEqual([]);
  });
});

describe("compare helpers", () => {
  it("splits a bar by share, and leaves an empty bar empty", () => {
    expect(shares(3, 1)).toEqual([0.75, 0.25]);
    expect(shares(0, 0)).toEqual([0, 0]);
  });

  it("finds the leader, treating missing as last", () => {
    expect(leader(5, 3)).toBe(-1);
    expect(leader(3, 5)).toBe(1);
    expect(leader(4, 4)).toBe(0);
    expect(leader(null, 1)).toBe(1);
    expect(leader(null, null)).toBe(0);
  });

  it("compares muscles as each lifter's share of their own sets", () => {
    const rows = muscleShareRows(
      { chest: 10, quadriceps: 10 },
      { chest: 2, lats: 6 },
    );
    expect(rows.map((r) => r.muscle)).toEqual(["chest", "lats", "quadriceps"]);
    expect(rows[0]).toMatchObject({ label: "Chest", self: 0.5, friend: 0.25 });
    expect(rows[1]).toMatchObject({ self: 0, friend: 0.75 });
  });

  it("rounds an estimated max to a plate step", () => {
    expect(oneRmLabel(116_667, "kg")).toBe("Estimated max 116.5\u00a0kg");
    expect(oneRmLabel(null, "kg")).toBe("");
  });

  it("ranks shared exercises for both weighted and non-weighted sets", () => {
    const make = (
      overrides: Partial<Parameters<typeof sharedExerciseLeader>[0]>,
    ) => ({
      bestWeightG: null,
      bestOneRmG: null,
      bestSet: null,
      completedSetCount: 3,
      lastPerformedAt: "2026-06-15T10:00:00.000Z",
      ...overrides,
    });
    const set = (
      fields: Partial<
        NonNullable<Parameters<typeof sharedExerciseLeader>[0]["bestSet"]>
      >,
    ) => ({
      setId: "s",
      workoutId: "w",
      type: "normal" as const,
      weightG: null,
      reps: null,
      durationS: null,
      distanceM: null,
      rpe: null,
      completedAt: "2026-06-15T10:00:00.000Z",
      ...fields,
    });
    // Weighted e1RM
    expect(
      sharedExerciseLeader(
        make({ bestOneRmG: 120_000, bestWeightG: 100_000 }),
        make({ bestOneRmG: 110_000, bestWeightG: 100_000 }),
      ),
    ).toBe(-1);
    // Weighted tie on (bestOneRmG, bestWeightG) stays tied regardless of reps, matching core leaderboard
    expect(
      sharedExerciseLeader(
        make({
          bestOneRmG: 120_000,
          bestWeightG: 110_000,
          bestSet: set({ weightG: 100_000, reps: 6 }),
        }),
        make({
          bestOneRmG: 120_000,
          bestWeightG: 110_000,
          bestSet: set({ weightG: 90_000, reps: 10 }),
        }),
      ),
    ).toBe(0);
    // Bodyweight reps
    expect(
      sharedExerciseLeader(
        make({ bestSet: set({ reps: 12 }) }),
        make({ bestSet: set({ reps: 18 }) }),
      ),
    ).toBe(1);
    // Assisted bodyweight (less assistance wins)
    expect(
      sharedExerciseLeader(
        make({ bestSet: set({ weightG: -10_000, reps: 8 }) }),
        make({ bestSet: set({ weightG: -20_000, reps: 10 }) }),
      ),
    ).toBe(-1);
    // Timed hold
    expect(
      sharedExerciseLeader(
        make({ bestSet: set({ durationS: 90 }) }),
        make({ bestSet: set({ durationS: 60 }) }),
      ),
    ).toBe(-1);
    // Distance
    expect(
      sharedExerciseLeader(
        make({ bestSet: set({ distanceM: 3000 }) }),
        make({ bestSet: set({ distanceM: 5000 }) }),
      ),
    ).toBe(1);
    // Working set beats warmup-only; two warmup-only tie
    expect(
      sharedExerciseLeader(make({ bestSet: set({ reps: 5 }) }), make({})),
    ).toBe(-1);
    expect(sharedExerciseLeader(make({}), make({}))).toBe(0);
  });

  it("filters hidden friends out of leaderboards while preserving competition ties", () => {
    const entries = [
      { rank: 1, owner: { userId: "jun" } },
      { rank: 2, owner: { userId: "mira" } },
      { rank: 2, owner: { userId: "you" } },
      { rank: 4, owner: { userId: "noa" } },
    ];
    expect(
      filterRankedEntries(entries, new Set(["jun"])).map((e) => [
        e.owner.userId,
        e.rank,
      ]),
    ).toEqual([
      ["mira", 1],
      ["you", 1],
      ["noa", 3],
    ]);
    expect(
      filterRankedEntries(entries, new Set(["mira"])).map((e) => [
        e.owner.userId,
        e.rank,
      ]),
    ).toEqual([
      ["jun", 1],
      ["you", 2],
      ["noa", 3],
    ]);
  });

  it("writes ordinals", () => {
    expect([1, 2, 3, 4, 11, 12, 13, 21, 22, 103].map(ordinal)).toEqual([
      "1st",
      "2nd",
      "3rd",
      "4th",
      "11th",
      "12th",
      "13th",
      "21st",
      "22nd",
      "103rd",
    ]);
    expect(streakLabel(1)).toBe("1 week");
    expect(streakLabel(4)).toBe("4 weeks");
  });
});

describe("routineSavedMessage", () => {
  const base = {
    exerciseCount: 4,
    setCount: 12,
    truncatedExerciseCount: 0,
    truncatedSetCount: 0,
    clonedCustomExerciseIds: [] as string[],
  };

  it("says what was saved", () => {
    expect(routineSavedMessage("Push", base)).toBe(
      '"Push" is in your routines with 4 exercises and 12 sets.',
    );
  });

  it("notes what didn't fit and what was added", () => {
    const msg = routineSavedMessage("Push", {
      ...base,
      truncatedExerciseCount: 2,
      truncatedSetCount: 1,
      clonedCustomExerciseIds: ["a"],
    });
    expect(msg).toContain(
      "A routine has room for 50 exercises of up to 20 sets, so 2 exercises and 1 set didn't fit.",
    );
    expect(msg).toContain("1 custom exercise was added to your exercises.");
  });
});
