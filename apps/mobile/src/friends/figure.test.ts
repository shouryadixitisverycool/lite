import {
  type FriendBody,
  type FriendOverview,
  LIBRARY_EXERCISES,
  MUSCLES,
} from "@lite/core";
import { describe, expect, it } from "vitest";
import {
  friendAtRest,
  friendLifting,
  friendSpec,
  heatOfWork,
  LIFTING_MS,
  mostWorked,
} from "./figure";
import { floorOf, inOrder } from "./floor-plan";

const DAY = 86_400_000;
const work = (primary: string[], sets: number, days = 0) =>
  ({
    primaryMuscles: primary,
    secondaryMuscles: [],
    sets,
    ageMs: days * DAY,
  }) as FriendBody["work"][number];
const heatOf = (heat: readonly number[], muscle: string) =>
  heat[MUSCLES.indexOf(muscle as (typeof MUSCLES)[number])] ?? 0;

const lifting = (name: string, ageMs: number, weightG: number | null) => {
  const exercise = LIBRARY_EXERCISES.find((e) => e.name === name);
  if (!exercise) throw new Error(name);
  return {
    work: [work(["chest"], 6)],
    lift: {
      workoutId: "w",
      exercise,
      set: { type: "normal", weightG, reps: 5 },
      ageMs,
    },
  } as unknown as FriendBody;
};

describe("what a friend worked lately", () => {
  it("counts recent sets more than old ones", () => {
    const heat = heatOfWork([work(["chest"], 6), work(["quadriceps"], 6, 1)]);
    expect(heatOf(heat, "chest")).toBeGreaterThan(heatOf(heat, "quadriceps"));
    expect(heatOf(heat, "quadriceps")).toBeGreaterThan(0);
  });

  it("leaves out what did little beside the rest", () => {
    const heat = heatOfWork([work(["chest"], 10), work(["biceps"], 2)]);
    expect(heatOf(heat, "biceps")).toBe(0);
    expect(mostWorked(heat)).toEqual(["chest"]);
  });

  it("is nothing for someone who hasn't trained", () => {
    expect(mostWorked(friendAtRest(undefined).heat)).toEqual([]);
  });
});

describe("the lift a friend is on", () => {
  it("repeats it with their plates", () => {
    const f = friendLifting(lifting("Barbell Squat", 60_000, 100_000), "kg");
    expect(f).toMatchObject({ lifting: true, tool: "bar" });
    expect(f.load).toBeDefined();
    expect(friendSpec(f, true)).toMatchObject({ motion: "reps" });
  });

  it("stands still a while after the last set, with the same muscles", () => {
    const body = lifting("Barbell Squat", LIFTING_MS, 100_000);
    const f = friendLifting(body, "kg");
    expect(f).toMatchObject({ lifting: false, move: "idle", tool: "none" });
    expect(heatOf(f.heat, "quadriceps")).toBeGreaterThan(0);
  });

  it("shows recent work before the first set", () => {
    const body = { ...lifting("Barbell Squat", 0, 0), lift: null };
    expect(friendLifting(body, "kg")).toEqual(friendAtRest(body));
  });
});

describe("who stands where", () => {
  const friend = (id: string, kind: string, startedAt = "") =>
    ({
      owner: { userId: id },
      activity: { kind, workout: { startedAt } },
    }) as unknown as FriendOverview;

  it("puts training first, then the latest, and four at most", () => {
    const { shown, more } = inOrder([
      friend("never", "none"),
      friend("old", "last_workout", "2026-06-01T10:00:00Z"),
      friend("new", "last_workout", "2026-06-10T10:00:00Z"),
      friend("live", "training_now", "2026-05-01T10:00:00Z"),
      friend("mid", "last_workout", "2026-06-05T10:00:00Z"),
    ]);
    expect(shown.map((f) => f.owner.userId)).toEqual([
      "live",
      "new",
      "mid",
      "old",
    ]);
    expect(more).toBe(1);
  });

  it.each([1, 2, 3, 4])("keeps %i people inside the width", (n) => {
    const { spots } = floorOf(Array(n).fill("squat"), 324, 226);
    const total = spots.reduce((a, s) => a + s.width, 0);
    expect(total).toBeLessThanOrEqual(324.001);
    expect((spots[0]?.x ?? 0) + (spots.at(-1)?.x ?? 0)).toBeCloseTo(0);
  });
});
