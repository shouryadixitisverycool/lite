import { describe, expect, it } from "vitest";
import {
  ALL_LIBRARY_EXERCISES,
  getLibraryExercise,
  libraryExerciseId,
  mergeExerciseCatalog,
  NS_LIBRARY,
  resolveDefaultSides,
  resolveEffectiveSides,
  resolveExercise,
  type Sides,
  type StoredCustomExercise,
  setVolumeG,
  type Uuid,
  uuidv5,
} from "../index.ts";
import { EVEN_SET } from "../sync/store.ts";

const CUSTOM: Uuid = "0193c8a1-0000-7000-8000-000000000101";
const UNKNOWN: Uuid = "0193c8a1-0000-7000-8000-000000000102";
const CURL = libraryExerciseId("Dumbbell_Bicep_Curl");
const SQUAT = libraryExerciseId("Barbell_Squat");

const custom: StoredCustomExercise = {
  id: CUSTOM,
  ownerId: "0193c8a1-0000-7000-8000-000000000001",
  updatedAt: null,
  name: "Landmine press",
  kind: "weightReps",
  equipment: "barbell",
  primaryMuscles: [],
  secondaryMuscles: [],
  archived: true,
  sides: 2,
  syncError: false,
};

describe("library sides", () => {
  it("keeps every ID that shipped with libraryVersion 1", () => {
    const ids = ALL_LIBRARY_EXERCISES.map((e) => e.id).sort();
    expect(ids).toHaveLength(897);
    // uuidv5 doubles as a digest of the sorted ID list.
    expect(uuidv5(NS_LIBRARY, ids.join("\n"))).toBe(
      "7c173832-9457-5cd4-949a-4749933e44fd",
    );
  });

  it("marks only weightReps exercises, and only with 2", () => {
    const marked = ALL_LIBRARY_EXERCISES.filter((e) => "sides" in e);
    expect(marked).toHaveLength(188);
    for (const e of marked) {
      expect(e.sides, e.name).toBe(2);
      expect(e.kind, e.name).toBe("weightReps");
    }
  });

  it.each([
    "Dumbbell_Bicep_Curl",
    "Alternate_Hammer_Curl",
    "Dumbbell_Bench_Press",
    "Dumbbell_Flyes",
    "Side_Lateral_Raise",
    "One-Arm_Dumbbell_Row",
    "Bent_Over_Two-Dumbbell_Row",
    "Dumbbell_Shrug",
    "Dumbbell_Lunges",
    "Dumbbell_Squat",
    "Split_Squat_with_Dumbbells",
    "Cable_Crossover",
    "Standing_One-Arm_Cable_Curl",
    "Single-Leg_Leg_Extension",
    "Double_Kettlebell_Jerk",
    "One-Arm_Kettlebell_Row",
    // Filed under barbell, done with a dumbbell in each hand.
    "Incline_Bench_Pull",
  ])("counts %s twice", (sourceId) => {
    expect(resolveDefaultSides(libraryExerciseId(sourceId))).toBe(2);
  });

  it.each([
    "Barbell_Squat",
    "Barbell_Lunge",
    "Barbell_Side_Split_Squat",
    "EZ-Bar_Curl",
    "Goblet_Squat",
    "Plie_Dumbbell_Squat",
    "Straight-Arm_Dumbbell_Pullover",
    // One dumbbell in both hands, though the name doesn't say so.
    "Seated_Triceps_Press",
    "Standing_Dumbbell_Triceps_Extension",
    "Triceps_Pushdown",
    "Seated_Cable_Rows",
    "Leg_Press",
    "Leg_Extensions",
    "Leverage_Iso_Row",
    "Kettlebell_Pistol_Squat",
    "Dumbbell_Side_Bend",
    "Bent_Press",
    "Kettlebell_Dead_Clean",
    "Kettlebell_Hang_Clean",
  ])("counts %s once", (sourceId) => {
    const id = libraryExerciseId(sourceId);
    expect(getLibraryExercise(id), sourceId).not.toBeNull();
    expect(resolveDefaultSides(id)).toBe(1);
  });
});

describe("resolveEffectiveSides & setVolumeG", () => {
  it("takes the override, then the library, then the custom exercise, then 1", () => {
    expect(resolveEffectiveSides({ exerciseId: CURL, sides: null })).toBe(2);
    expect(resolveEffectiveSides({ exerciseId: CURL, sides: 1 })).toBe(1);
    expect(resolveEffectiveSides({ exerciseId: SQUAT })).toBe(1);
    expect(resolveEffectiveSides({ exerciseId: SQUAT, sides: 2 })).toBe(2);
    expect(resolveEffectiveSides({ exerciseId: CUSTOM }, [custom])).toBe(2);
    expect(
      resolveEffectiveSides(
        { exerciseId: CUSTOM },
        new Map([[CUSTOM, custom]]),
      ),
    ).toBe(2);
    expect(resolveEffectiveSides({ exerciseId: CUSTOM })).toBe(1);
    expect(resolveEffectiveSides({ exerciseId: UNKNOWN }, [custom])).toBe(1);
  });

  it("puts the default on catalog items", () => {
    expect(resolveExercise(CURL)?.sides).toBe(2);
    expect(resolveExercise(SQUAT)?.sides).toBe(1);
    expect(
      mergeExerciseCatalog([custom], { includeArchived: true }).find(
        (e) => e.id === CUSTOM,
      )?.sides,
    ).toBe(2);
  });

  it("multiplies positive weight x reps and returns 0 for anything else", () => {
    const volumeG = (
      weightG: number | null,
      reps: number | null,
      sides: Sides,
    ) =>
      setVolumeG(
        { ...EVEN_SET, weightG, reps, completedAt: "2026-12-20T09:00:00.000Z" },
        sides,
      );
    expect(volumeG(10_000, 12, 2)).toBe(240_000);
    expect(volumeG(10_000, 12, 1)).toBe(120_000);
    expect(volumeG(null, 12, 2)).toBe(0);
    expect(volumeG(10_000, null, 2)).toBe(0);
    expect(volumeG(-10_000, 12, 2)).toBe(0);
    expect(volumeG(10_000, 0, 2)).toBe(0);
  });
});
