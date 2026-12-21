import { describe, expect, it } from "vitest";
import { getLibraryExercise, LIBRARY_EXERCISES } from "../library/catalog.ts";
import {
  createHevyLibraryMapper,
  HEVY_CURATED_EXERCISE_MAP,
} from "./library-mapper.ts";

describe("createHevyLibraryMapper", () => {
  const mapExercise = createHevyLibraryMapper();

  it("validates every curated entry targets an existing visible library exercise", () => {
    const names = new Set(LIBRARY_EXERCISES.map((ex) => ex.name));
    for (const [hevyTitle, libraryName] of Object.entries(
      HEVY_CURATED_EXERCISE_MAP,
    )) {
      expect(names.has(libraryName), `${hevyTitle} -> ${libraryName}`).toBe(
        true,
      );
      const id = mapExercise(hevyTitle);
      expect(id, `curated title "${hevyTitle}" must resolve`).not.toBeNull();
      expect(getLibraryExercise(id as string)?.name).toBe(libraryName);
    }
  });

  it("maps representative real Hevy titles across all equipment types", () => {
    const cases: Array<[string, string]> = [
      // Barbell
      ["Bench Press (Barbell)", "Barbell Bench Press - Medium Grip"],
      [
        "Incline Bench Press (Barbell)",
        "Barbell Incline Bench Press - Medium Grip",
      ],
      ["Squat (Barbell)", "Barbell Squat"],
      ["Deadlift (Barbell)", "Barbell Deadlift"],
      ["Overhead Press (Barbell)", "Standing Military Press"],
      ["Bent Over Row (Barbell)", "Bent Over Barbell Row"],
      ["Hip Thrust (Barbell)", "Barbell Hip Thrust"],
      ["Romanian Deadlift (Barbell)", "Romanian Deadlift"],

      // Dumbbell
      ["Bench Press (Dumbbell)", "Dumbbell Bench Press"],
      ["Romanian Deadlift (Dumbbell)", "Stiff-Legged Dumbbell Deadlift"],
      ["Bicep Curl (Dumbbell)", "Dumbbell Bicep Curl"],
      ["Lateral Raise (Dumbbell)", "Side Lateral Raise"],
      ["Hammer Curl (Dumbbell)", "Hammer Curls"],
      ["Bulgarian Split Squat (Dumbbell)", "Split Squat with Dumbbells"],

      // Cable
      ["Lat Pulldown (Cable)", "Wide-Grip Lat Pulldown"],
      ["Seated Row (Cable)", "Seated Cable Rows"],
      ["Triceps Pushdown (Cable)", "Triceps Pushdown"],
      ["Face Pull", "Face Pull"],
      ["Cable Crunch", "Cable Crunch"],

      // Machine & Smith Machine
      ["Leg Press (Machine)", "Leg Press"],
      ["Leg Extension (Machine)", "Leg Extensions"],
      ["Seated Leg Curl (Machine)", "Seated Leg Curl"],
      ["Hack Squat (Machine)", "Hack Squat"],
      ["Squat (Smith Machine)", "Smith Machine Squat"],
      ["Bench Press (Smith Machine)", "Smith Machine Bench Press"],

      // Bodyweight
      ["Pull Up", "Pullups"],
      ["Chin Up", "Chin-Up"],
      ["Push Up", "Pushups"],
      ["Plank", "Plank"],
      ["Hanging Leg Raise", "Hanging Leg Raise"],

      // Kettlebell
      ["One Arm Kettlebell Swing", "One-Arm Kettlebell Swings"],
      ["Goblet Squat", "Goblet Squat"],
      ["Pistol Squat (Kettlebell)", "Kettlebell Pistol Squat"],

      // EZ Bar, Core & Cardio
      ["EZ Bar Biceps Curl", "EZ-Bar Curl"],
      ["Skullcrusher (EZ Bar)", "EZ-Bar Skullcrusher"],
      ["Pallof Press", "Pallof Press"],
      ["Running", "Running, Outdoor"],
      ["Walking", "Walking, Outdoor"],
      ["Walking (Treadmill)", "Walking, Treadmill"],
      ["Rowing Machine", "Rowing, Stationary"],
    ];

    for (const [hevyTitle, expectedName] of cases) {
      const id = mapExercise(hevyTitle);
      expect(
        id,
        `"${hevyTitle}" should map to "${expectedName}"`,
      ).not.toBeNull();
      expect(getLibraryExercise(id as string)?.name).toBe(expectedName);
    }
  });

  it("handles case, hyphens, and extra whitespace deterministically", () => {
    const a = mapExercise("Bench Press (Barbell)");
    const b = mapExercise("  bench press (barbell)  ");
    const c = mapExercise("PULL-UP");
    expect(a).not.toBeNull();
    expect(b).toBe(a);
    expect(c).toBe(mapExercise("Pull Up"));
  });

  it("maps uncurated library titles via exact normalized name and equipment", () => {
    const direct = mapExercise("Arnold Dumbbell Press");
    expect(direct).not.toBeNull();
    expect(getLibraryExercise(direct as string)?.name).toBe(
      "Arnold Dumbbell Press",
    );

    const parenthetical = mapExercise("Good Morning (Barbell)");
    expect(parenthetical).not.toBeNull();
    expect(getLibraryExercise(parenthetical as string)?.name).toBe(
      "Good Morning",
    );

    // Uncurated library exercise using parenthetical equipment form
    const cableCross = mapExercise("Standing Cable Lift (Cable)");
    expect(cableCross).not.toBeNull();
    expect(getLibraryExercise(cableCross as string)?.name).toBe(
      "Standing Cable Lift",
    );
  });

  it("returns null cleanly for custom/unrecognized exercises and mismatched equipment", () => {
    expect(mapExercise("")).toBeNull();
    expect(mapExercise("   ")).toBeNull();
    expect(mapExercise("Weird Custom Thing")).toBeNull();
    expect(mapExercise("My Home Gym Belt Squat")).toBeNull();
    expect(mapExercise("Bench Press (Kettlebell)")).toBeNull();
    expect(mapExercise("Squat (Custom Rig)")).toBeNull();
    // Variant-ambiguous titles fall through to custom exercises instead of
    // attaching to a different movement variant.
    expect(mapExercise("Kettlebell Swing")).toBeNull();
    expect(mapExercise("Shrug (Smith Machine)")).toBeNull();
    expect(mapExercise("Back Extension")).toBeNull();
    expect(mapExercise("Lateral Raise (Cable)")).toBeNull();
    expect(mapExercise("Chest Fly (Cable)")).toBeNull();
    expect(mapExercise("Split Squat (Dumbbell)")).toBeNull();
  });

  it("refuses to fall through when a direct equipment key is ambiguous", () => {
    const customMapper = createHevyLibraryMapper([
      {
        id: "0193c8a1-0000-7000-8000-000000000101",
        name: "Cable Fly",
        kind: "weightReps",
        equipment: "cable",
        primaryMuscles: ["chest"],
        secondaryMuscles: [],
        instructions: [],
      },
      {
        id: "0193c8a1-0000-7000-8000-000000000102",
        name: "Cable Flyes",
        kind: "weightReps",
        equipment: "cable",
        primaryMuscles: ["chest"],
        secondaryMuscles: [],
        instructions: [],
      },
      {
        id: "0193c8a1-0000-7000-8000-000000000103",
        name: "Fly",
        kind: "weightReps",
        equipment: "cable",
        primaryMuscles: ["chest"],
        secondaryMuscles: [],
        instructions: [],
      },
    ]);
    // Both "Cable Fly" and "Cable Flyes" collide on direct `"cable fly\0cable"`.
    // Even if `"fly\0cable"` existed uniquely on another key, the direct collision
    // must return `null` instead of falling through.
    expect(customMapper("Cable Fly (Cable)")).toBeNull();
  });
});
