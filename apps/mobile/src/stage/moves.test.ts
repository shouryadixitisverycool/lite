import { LIBRARY_EXERCISES, MUSCLES } from "@lite/core";
import { describe, expect, it } from "vitest";
import { rigFor } from "../iron/load";
import {
  moveFor,
  moveOf,
  ownMoveFor,
  shownMoveFor,
  swapTool,
  toolFor,
} from "./moves";

describe("showing how an exercise goes", () => {
  const shown = (name: string) => {
    const e = LIBRARY_EXERCISES.find((x) => x.name === name);
    if (!e) throw new Error(name);
    return shownMoveFor(e, rigFor(e.equipment, "kg", e.kind));
  };

  it.each([
    ["Barbell Squat", "squat"],
    ["Pullups", "pullup"],
    ["Clean Deadlift", "deadlift"],
    ["Snatch Pull", "deadlift"],
    ["Side Lateral Raise", "raise"],
    ["Hill Sprints", "run"],
    ["Russian Twist", "twist"],
    // In a workout these get a move from their muscle, and here from their name.
    ["Standing Dumbbell Press", "press"],
    ["Standing Military Press", "press"],
    ["Cable Shoulder Press", "press"],
    ["Dumbbell One-Arm Shoulder Press", "press"],
    ["Butt Kicks", "run"],
    ["Split Squat with Dumbbells", "lunge"],
    ["Dumbbell Bicep Curl", "curl"],
    ["Smith Machine Bench Press", "bench"],
    ["Incline Dumbbell Press", "bench"],
    ["Rack Pulls", "deadlift"],
  ] as const)("shows %s as %s", (name, move) => {
    expect(shown(name)).toBe(move);
  });

  it("goes by the names of your own exercises too", () => {
    const own = (
      name: string,
      kind: "distanceDuration" | "duration",
      muscle: string,
    ) =>
      shownMoveFor(
        { name, kind, primaryMuscles: [muscle] },
        rigFor("bodyweight", "kg", kind),
      );
    expect(own("Morning run", "distanceDuration", "quadriceps")).toBe("run");
    expect(own("Hill sprint", "distanceDuration", "quadriceps")).toBe("run");
    for (const name of [
      "Bike Sprint",
      "Rowing sprint",
      "Swim sprint",
      "Elliptical sprint",
      "Stair sprint",
    ])
      expect(own(name, "distanceDuration", "quadriceps")).toBeNull();
    expect(own("Plank", "duration", "abdominals")).toBe("plank");
    for (const name of ["Side Plank", "Reverse Plank", "Copenhagen Plank"])
      expect(own(name, "duration", "abdominals")).toBeNull();
    expect(own("L-Sit", "duration", "abdominals")).toBeNull();
    const machine = (name: string, muscle: string) =>
      shownMoveFor(
        { name, kind: "weightReps", primaryMuscles: [muscle] },
        rigFor("machine", "kg", "weightReps"),
      );
    expect(machine("Shoulder Press (Machine)", "shoulders")).toBeNull();
    expect(machine("Chest Press (Machine)", "chest")).toBeNull();
    expect(machine("Lateral Raise (Machine)", "shoulders")).toBeNull();
    expect(machine("Chest Fly (Machine)", "chest")).toBeNull();
    expect(machine("Pec Deck", "chest")).toBeNull();
    expect(machine("Bench Press (Smith Machine)", "chest")).toBe("bench");
  });

  it.each([
    // The name doesn't say.
    "Atlas Stones",
    "90/90 Hamstring",
    // The name fits a move that looks nothing like it.
    "Swimming, Freestyle",
    "Rowing, Stationary",
    "Bicycling",
    "Star Jump",
    "Front Leg Raises",
    "Rear Leg Raises",
    "Side Leg Raises",
    "Hanging Bar Good Morning",
    "Clean and Jerk",
    "Snatch Balance",
    "Standing Cable Chest Press",
    "Cable Crossover",
    "Gorilla Chin/Crunch",
    "Side Bridge",
    "Monster Walk",
    "Reverse Lunge with Torso Rotation",
    "Leg Press",
    "Shoulder Raise",
    "Handstand Push-Ups",
    "Cable Wrist Curl",
    "Ab Roller",
    "Seated Cable Rows",
    "Elevated Cable Rows",
    "Low Pulley Row To Neck",
    "Cable Chest Press",
    "Leverage Chest Press",
    "Machine Bench Press",
    "Reverse Crunch",
    "Dip Machine",
    "Ball Leg Curl",
    "Scapular Pull-Up",
    "Muscle Up",
    "Hack Squat",
    "Seated Dumbbell Press",
    "Leverage Shoulder Press",
    "Dumbbell Shoulder Press",
    "Barbell Shoulder Press",
    "Arnold Dumbbell Press",
    "Smith Machine Overhead Shoulder Press",
    "Seated Dumbbell Curl",
    "Incline Dumbbell Curl",
    "Preacher Curl",
    "Concentration Curls",
    "Machine Bicep Curl",
    "Seated Triceps Press",
    "Seated Side Lateral Raise",
    "Side Hop-Sprint",
    "Kettlebell Pistol Squat",
    "Single-Leg High Box Squat",
    "One Leg Barbell Squat",
    "Kettlebell One-Legged Deadlift",
    "Double Leg Butt Kick",
    "Shotgun Row",
    "Bodyweight Mid Row",
    "Floor Press",
    "Close-Grip Dumbbell Press",
    "Vertical Swing",
    "Sled Overhead Triceps Extension",
    "Glute Kickback",
    "Cable Russian Twists",
    "Overhead Squat",
    "Hyperextensions (Back Extensions)",
  ])("only stands for %s", (name) => {
    expect(shown(name)).toBeNull();
  });
});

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

describe("what the hands hold", () => {
  it.each([
    ["Barbell Bench Press - Medium Grip", "benchBar"],
    ["Dumbbell Bench Press", "benchDumbbells"],
    ["EZ-Bar Curl", "bar"],
    ["Dumbbell Shoulder Press", "dumbbells"],
    ["Double Kettlebell Push Press", "kettlebells"],
    ["One-Arm Kettlebell Swings", "kettlebell"],
    ["Wide-Grip Lat Pulldown", "pulley"],
  ])("is right for %s", (name, prop) => {
    const e = LIBRARY_EXERCISES.find((x) => x.name === name);
    if (!e) throw new Error(`no ${name}`);
    const tool = toolFor(rigFor(e.equipment, "kg", e.kind));
    expect(swapTool(moveOf(moveFor(e)).prop, tool)).toBe(prop);
  });
});

describe("lifts with your own weight", () => {
  const ownMove = (name: string, muscle: string) =>
    ownMoveFor({ name, primaryMuscles: [muscle], kind: "weightReps" });
  /** What is there besides the person. Bars you hang from or push up on, and a bench to lie on. */
  const allowed = [null, "high", "low", "parallel", "bench"];
  const propOf = (name: string, muscle: string) =>
    swapTool(moveOf(ownMove(name, muscle)).prop, "none");

  it("never show a weight or a machine", () => {
    const own = LIBRARY_EXERCISES.filter(
      (e) => rigFor(e.equipment, "kg", e.kind).kind === "body",
    );
    expect(own.length).toBeGreaterThan(100);
    for (const e of own)
      expect([e.name, allowed]).toEqual([
        e.name,
        expect.arrayContaining([propOf(e.name, e.primaryMuscles[0] ?? "")]),
      ]);
  });

  it("never do for an exercise you made up either", () => {
    for (const muscle of [...MUSCLES, ""])
      for (const name of ["My thing", "Cable press", "Kettlebell swing"])
        expect(allowed).toContain(propOf(name, muscle));
  });

  it.each([
    ["Rope Climb", "lats", "pullup"],
    ["London Bridges", "lats", "pullup"],
    ["Muscle-up", "lats", "pullup"],
    ["Mountain Climbers", "quadriceps", "plank"],
    ["Lateral Cone Hops", "adductors", "run"],
    ["Hurdle Hops", "hamstrings", "run"],
    ["Single Leg Butt Kick", "quadriceps", "run"],
    ["Isometric Wipers", "chest", "pushup"],
    ["Body-Up", "triceps", "pushup"],
    ["Push Up to Side Plank", "chest", "pushup"],
    ["Bent-Knee Hip Raise", "abdominals", "crunch"],
    ["Side Plank Raises", "abdominals", "plank"],
    ["Quick Push-Ups", "chest", "pushup"],
    ["Ring Row", "lats", "under"],
    ["Carioca Quick Step", "adductors", "run"],
    ["Flutter Kicks", "glutes", "flutter"],
    ["Leg Lift", "glutes", "kickback"],
    ["Glute Kickback", "glutes", "kickback"],
    ["Spider Crawl", "abdominals", "plank"],
    ["Moving Claw Series", "hamstrings", "run"],
    ["Platform Hamstring Slides", "hamstrings", "thrust"],
    ["Hyperextensions (Back Extensions)", "lower_back", "airhinge"],
    ["Bodyweight Squat", "quadriceps", "airsquat"],
    ["Pushups", "chest", "pushup"],
    ["My thing", "", "idle"],
  ] as const)("%s", (name, muscle, move) => {
    expect(ownMove(name, muscle)).toBe(move);
  });

  it("run when you log a distance, whatever the name", () => {
    expect(
      ownMoveFor({
        name: "Stair Climb",
        primaryMuscles: ["quadriceps"],
        kind: "distanceDuration",
      }),
    ).toBe("run");
  });
});
