import { describe, expect, it } from "vitest";
import { moveFor } from "./moves";

describe("exercise names", () => {
  it.each([
    ["Barbell Deadlift", "deadlift"],
    ["Romanian Deadlift", "hinge"],
    ["Kettlebell Thruster", "squat"],
    ["Barbell Hack Squat", "squat"],
    ["Cable Rear Delt Fly", "raise"],
    ["Dumbbell Flyes", "fly"],
    ["Incline Dumbbell Flyes - With A Twist", "fly"],
    ["Bent Over Barbell Row", "row"],
    ["Narrow Stance Squats", "squat"],
    ["Weighted Pull Ups", "pullup"],
    ["Side To Side Chins", "pullup"],
    ["Mixed Grip Chin", "pullup"],
    ["Barbell Step Ups", "lunge"],
    ["Parallel Bar Dip", "dip"],
    ["Bench Dips", "dip"],
    ["Hanging Leg Raise", "hang"],
    ["Knee/Hip Raise On Parallel Bars", "hang"],
    ["Step-up with Knee Raise", "lunge"],
    ["Inverted Row", "under"],
    ["Calf-Machine Shoulder Shrug", "carry"],
    ["Clean Shrug", "carry"],
    ["Close-Grip EZ-Bar Press", "bench"],
    ["JM Press", "bench"],
    ["Dumbbell Raise", "raise"],
    ["Smith Machine Hip Raise", "thrust"],
    ["Lying Close-Grip Barbell Triceps Press To Chin", "extension"],
    ["Hamstring Stretch", "idle"],
    ["Child's Pose", "idle"],
    ["Reverse Machine Flyes", "raise"],
    ["Jerk Dip Squat", "squat"],
  ] as const)("%s", (name, move) => {
    expect(moveFor({ name, primaryMuscles: [], kind: "weightReps" })).toBe(
      move,
    );
  });

  it.each([
    ["Lying Crossover", "abductors", "lunge"],
    ["Cable Crossover", "chest", "fly"],
    ["Heavy Bag Thrust", "chest", "bench"],
    ["Lower Back Curl", "abdominals", "crunch"],
  ] as const)("%s, by its muscle", (name, muscle, move) => {
    expect(
      moveFor({ name, primaryMuscles: [muscle], kind: "weightReps" }),
    ).toBe(move);
  });

  it("tells a leg kickback from an arm kickback", () => {
    const kick = (muscle: string) =>
      moveFor({
        name: "Cable Kickback",
        primaryMuscles: [muscle],
        kind: "weightReps",
      });
    expect(kick("glutes")).toBe("thrust");
    expect(kick("triceps")).toBe("pushdown");
  });
});
