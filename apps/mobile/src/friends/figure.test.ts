import { type FriendBody, LIBRARY_EXERCISES, MUSCLES } from "@lite/core";
import { describe, expect, it } from "vitest";
import { figureSpec } from "../stage/person-figure";
import {
  friendAtRest,
  friendLifting,
  heatOfWork,
  LIFTING_MS,
  mostWorked,
} from "./figure";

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

  it("leaves it out after a very big week too", () => {
    const heat = heatOfWork([work(["chest"], 40), work(["biceps"], 6)]);
    expect(mostWorked(heat)).toEqual(["chest"]);
  });

  it("keeps what they trained as much two days earlier", () => {
    const heat = heatOfWork([work(["quadriceps"], 12), work(["chest"], 12, 2)]);
    expect(mostWorked(heat)).toEqual(["quadriceps", "chest"]);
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
    expect(figureSpec(f, true)).toMatchObject({ motion: "reps" });
  });

  it("holds the better side of a set with two", () => {
    const body = lifting("Dumbbell Bench Press", 60_000, 20_000);
    Object.assign(body.lift?.set ?? {}, {
      side: "left",
      otherWeightG: 30_000,
      otherReps: 5,
    });
    const better = lifting("Dumbbell Bench Press", 60_000, 30_000);
    expect(friendLifting(body, "kg").load).toEqual(
      friendLifting(better, "kg").load,
    );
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
