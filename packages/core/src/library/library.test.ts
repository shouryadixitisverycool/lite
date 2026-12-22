import { describe, expect, it } from "vitest";
import {
  ALL_LIBRARY_EXERCISES,
  createLocalWriter,
  customExerciseNameResolver,
  defaultExerciseNameResolver,
  EQUIPMENT,
  EQUIPMENT_LABELS,
  EXERCISE_KIND_LABELS,
  EXERCISE_KINDS,
  EXERCISE_LIBRARY_VERSION,
  type ExerciseItem,
  equipmentLabel,
  exerciseKindLabel,
  getLibraryExercise,
  getLibraryExerciseName,
  isEquipment,
  isExerciseKind,
  isMuscle,
  isValidUuid,
  LIBRARY_EXERCISES,
  libraryExerciseId,
  MemorySyncStore,
  MUSCLE_LABELS,
  MUSCLES,
  mergeExerciseCatalog,
  muscleLabel,
  normalizeSearchText,
  resolveExercise,
  resolveExerciseName,
  type StoredCustomExercise,
  searchExercises,
  stepSizes,
  type Uuid,
} from "../index.ts";

const OWNER_ID: Uuid = "0193c8a1-0000-7000-8000-000000000001";
const CUSTOM_ID_1: Uuid = "0193c8a1-0000-7000-8000-000000000101";
const CUSTOM_ID_2: Uuid = "0193c8a1-0000-7000-8000-000000000102";
const CUSTOM_ID_3: Uuid = "0193c8a1-0000-7000-8000-000000000103";

function makeCustom(
  overrides: Partial<StoredCustomExercise> & { id: Uuid; name: string },
): StoredCustomExercise {
  return {
    ownerId: OWNER_ID,
    updatedAt: "2026-12-15T09:00:00.000Z",
    kind: "weightReps",
    equipment: "barbell",
    primaryMuscles: ["chest"],
    secondaryMuscles: [],
    archived: false,
    sides: 1,
    syncError: false,
    ...overrides,
  };
}

describe("taxonomy", () => {
  it("defines unique canonical lists with human-readable labels for every entry", () => {
    expect(new Set(MUSCLES).size).toBe(MUSCLES.length);
    expect(new Set(EQUIPMENT).size).toBe(EQUIPMENT.length);
    expect(new Set(EXERCISE_KINDS).size).toBe(EXERCISE_KINDS.length);

    for (const m of MUSCLES) {
      expect(isMuscle(m)).toBe(true);
      expect(muscleLabel(m)).toBe(MUSCLE_LABELS[m]);
      expect(muscleLabel(m).length).toBeGreaterThan(0);
    }
    for (const eq of EQUIPMENT) {
      expect(isEquipment(eq)).toBe(true);
      expect(equipmentLabel(eq)).toBe(EQUIPMENT_LABELS[eq]);
      expect(equipmentLabel(eq).length).toBeGreaterThan(0);
    }
    for (const kind of EXERCISE_KINDS) {
      expect(isExerciseKind(kind)).toBe(true);
      expect(exerciseKindLabel(kind)).toBe(EXERCISE_KIND_LABELS[kind]);
      expect(exerciseKindLabel(kind).length).toBeGreaterThan(0);
    }
  });

  it("handles null and unknown open-string labels gracefully", () => {
    expect(equipmentLabel(null)).toBe("None");
    expect(isMuscle("hip_flexors")).toBe(false);
    expect(muscleLabel("hip_flexors")).toBe("Hip Flexors");
    expect(isEquipment("trap_bar")).toBe(false);
    expect(equipmentLabel("trap_bar")).toBe("Trap Bar");
    expect(isExerciseKind("customMode")).toBe(false);
    expect(exerciseKindLabel("customMode")).toBe("Custom Mode");
  });

  it("aligns barbell, dumbbell, and machine equipment keys with stepSizes", () => {
    expect(isEquipment("barbell")).toBe(true);
    expect(isEquipment("dumbbell")).toBe(true);
    expect(isEquipment("machine")).toBe(true);
    expect(stepSizes("barbell")).toEqual({ small: 2.5, big: 5 });
    expect(stepSizes("dumbbell")).toEqual({ small: 2, big: 4 });
    expect(stepSizes("machine")).toEqual({ small: 5, big: 10 });
    expect(stepSizes("kettlebell")).toEqual({ small: 2.5, big: 5 });
    expect(stepSizes("ez_bar")).toEqual({ small: 2.5, big: 5 });
  });
});

describe("seeded exercise library", () => {
  it("has valid schema, unique UUIDs, and canonical taxonomy across all entries", () => {
    expect(EXERCISE_LIBRARY_VERSION).toBe(2);
    expect(ALL_LIBRARY_EXERCISES.length).toBeGreaterThanOrEqual(880);
    expect(LIBRARY_EXERCISES.length).toBe(ALL_LIBRARY_EXERCISES.length);

    const seenIds = new Set<Uuid>();
    for (const ex of ALL_LIBRARY_EXERCISES) {
      expect(isValidUuid(ex.id)).toBe(true);
      expect(seenIds.has(ex.id)).toBe(false);
      seenIds.add(ex.id);
      expect(ex.name.trim().length).toBeGreaterThan(0);
      expect(isExerciseKind(ex.kind)).toBe(true);
      if (ex.equipment !== null) {
        expect(isEquipment(ex.equipment)).toBe(true);
      }
      expect(ex.primaryMuscles.length).toBeGreaterThan(0);
      for (const m of ex.primaryMuscles) {
        expect(isMuscle(m)).toBe(true);
      }
      for (const m of ex.secondaryMuscles) {
        expect(isMuscle(m)).toBe(true);
        expect(ex.primaryMuscles).not.toContain(m);
      }
      expect(Array.isArray(ex.instructions)).toBe(true);
    }
  });

  it("preserves all 8 existing mobile seed exercise IDs with exact UUIDs", () => {
    const existingMobileExercises = [
      {
        sourceId: "Barbell_Squat",
        kind: "weightReps",
        equipment: "barbell",
        primaryMuscle: "quadriceps",
      },
      {
        sourceId: "Barbell_Bench_Press_-_Medium_Grip",
        kind: "weightReps",
        equipment: "barbell",
        primaryMuscle: "chest",
      },
      {
        sourceId: "Barbell_Deadlift",
        kind: "weightReps",
        equipment: "barbell",
        primaryMuscle: "hamstrings",
      },
      {
        sourceId: "Standing_Military_Press",
        kind: "weightReps",
        equipment: "barbell",
        primaryMuscle: "shoulders",
      },
      {
        sourceId: "Bent_Over_Barbell_Row",
        kind: "weightReps",
        equipment: "barbell",
        primaryMuscle: "middle_back",
      },
      {
        sourceId: "Pullups",
        kind: "weightedBodyweight",
        equipment: "bodyweight",
        primaryMuscle: "lats",
      },
      {
        sourceId: "Dumbbell_Bicep_Curl",
        kind: "weightReps",
        equipment: "dumbbell",
        primaryMuscle: "biceps",
      },
      {
        sourceId: "Leg_Press",
        kind: "weightReps",
        equipment: "machine",
        primaryMuscle: "quadriceps",
      },
    ] as const;

    for (const expected of existingMobileExercises) {
      const uuid = libraryExerciseId(expected.sourceId);
      const ex = getLibraryExercise(uuid);
      expect(ex, expected.sourceId).not.toBeNull();
      expect(ex?.id).toBe(uuid);
      expect(ex?.kind).toBe(expected.kind);
      expect(ex?.equipment).toBe(expected.equipment);
      expect(ex?.primaryMuscles).toContain(expected.primaryMuscle);
      expect(getLibraryExerciseName(uuid)).toBe(ex?.name);
    }
  });

  it("classifies well-known exercises accurately across all 7 ExerciseKinds", () => {
    const spotChecks = [
      ["Barbell_Squat", "weightReps"],
      ["Pushups", "repsOnly"],
      ["Pullups", "weightedBodyweight"],
      ["Chin-Up", "weightedBodyweight"],
      ["Dips_-_Chest_Version", "weightedBodyweight"],
      ["Band_Assisted_Pull-Up", "assistedBodyweight"],
      ["Plank", "duration"],
      ["Farmers_Walk", "weightDuration"],
      ["Running_Treadmill", "distanceDuration"],
    ] as const;

    for (const [sourceId, expectedKind] of spotChecks) {
      const ex = getLibraryExercise(libraryExerciseId(sourceId));
      expect(ex, sourceId).not.toBeNull();
      expect(ex?.kind, sourceId).toBe(expectedKind);
    }

    expect(
      getLibraryExercise("0193c8a1-0000-7000-8000-ffffffffffff"),
    ).toBeNull();
    expect(
      getLibraryExerciseName("0193c8a1-0000-7000-8000-ffffffffffff"),
    ).toBeNull();
  });
});

describe("mergeExerciseCatalog & resolveExercise", () => {
  it("merges active custom exercises alphabetically and excludes archived by default", () => {
    const active = makeCustom({
      id: CUSTOM_ID_1,
      name: "000 Aardvark Press",
      equipment: "dumbbell",
      primaryMuscles: ["shoulders"],
    });
    const archived = makeCustom({
      id: CUSTOM_ID_2,
      name: "Zebra Curl",
      archived: true,
    });
    const colliding = makeCustom({
      id: libraryExerciseId("Barbell_Squat"),
      name: "Shadowed Squat",
    });

    const merged = mergeExerciseCatalog([active, archived, colliding]);
    expect(merged.length).toBe(LIBRARY_EXERCISES.length + 1);
    expect(merged[0]?.id).toBe(CUSTOM_ID_1);
    expect(merged[0]?.source).toBe("custom");
    expect(merged.some((e) => e.id === CUSTOM_ID_2)).toBe(false);

    // Library wins on ID collision.
    const squat = merged.find(
      (e) => e.id === libraryExerciseId("Barbell_Squat"),
    );
    expect(squat?.source).toBe("library");
    expect(squat?.name).toBe("Barbell Squat");

    const withArchived = mergeExerciseCatalog([active, archived], {
      includeArchived: true,
    });
    expect(withArchived.length).toBe(LIBRARY_EXERCISES.length + 2);
    expect(withArchived.some((e) => e.id === CUSTOM_ID_2 && e.archived)).toBe(
      true,
    );
  });

  it("resolves library exercises first, then custom (including archived), then null", () => {
    const squatId = libraryExerciseId("Barbell_Squat");
    const archived = makeCustom({
      id: CUSTOM_ID_2,
      name: "Archived Lift",
      archived: true,
    });
    const customMap = new Map<Uuid, StoredCustomExercise>([
      [archived.id, archived],
    ]);

    expect(resolveExercise(squatId, [archived])?.source).toBe("library");
    expect(resolveExercise(CUSTOM_ID_2, [archived])?.name).toBe(
      "Archived Lift",
    );
    expect(resolveExercise(CUSTOM_ID_2, customMap)?.archived).toBe(true);
    expect(resolveExercise(CUSTOM_ID_3, [archived])).toBeNull();

    expect(resolveExerciseName(squatId)).toBe("Barbell Squat");
    expect(resolveExerciseName(CUSTOM_ID_2, [archived])).toBe("Archived Lift");
    expect(resolveExerciseName(CUSTOM_ID_2, customMap)).toBe("Archived Lift");
    expect(
      resolveExerciseName(CUSTOM_ID_2, { [CUSTOM_ID_2]: "Friend Custom" }),
    ).toBe("Friend Custom");
    expect(resolveExerciseName(CUSTOM_ID_3, [archived])).toBeNull();
  });
});

describe("searchExercises", () => {
  const catalog = mergeExerciseCatalog();

  it("normalizes hyphens and punctuation so pull up / pull-up / pullup all match", () => {
    expect(normalizeSearchText("Pull-Up / Chin-Up")).toBe("pull up chin up");

    const pullupsId = libraryExerciseId("Pullups");
    const assistedPullUpId = libraryExerciseId("Band_Assisted_Pull-Up");
    const widePullUpId = libraryExerciseId("Wide-Grip_Rear_Pull-Up");

    for (const q of ["pull up", "pull-up", "pullup", "PULL-UP"]) {
      const results = searchExercises(catalog, { query: q });
      const ids = results.map((e) => e.id);
      expect(ids, `query="${q}"`).toContain(pullupsId);
      expect(ids, `query="${q}"`).toContain(assistedPullUpId);
      expect(ids, `query="${q}"`).toContain(widePullUpId);
      // Prefix match ("Pullups") should rank right at the top.
      expect(results[0]?.id, `query="${q}"`).toBe(pullupsId);
    }
  });

  it("ranks exact > prefix > word-boundary > substring > primary meta > secondary meta", () => {
    const items: ExerciseItem[] = [
      {
        id: "0193c8a1-0000-7000-8000-000000000206",
        name: "Back Raise",
        kind: "repsOnly",
        equipment: "bodyweight",
        primaryMuscles: ["lower_back"],
        secondaryMuscles: ["chest"],
        instructions: [],
        source: "custom",
        archived: false,
        hidden: false,
        sides: 1,
      },
      {
        id: "0193c8a1-0000-7000-8000-000000000205",
        name: "Barbell Bench",
        kind: "weightReps",
        equipment: "barbell",
        primaryMuscles: ["chest"],
        secondaryMuscles: ["triceps"],
        instructions: [],
        source: "custom",
        archived: false,
        hidden: false,
        sides: 1,
      },
      {
        id: "0193c8a1-0000-7000-8000-000000000204",
        name: "Orchestral Pull",
        kind: "weightReps",
        equipment: "cable",
        primaryMuscles: ["lats"],
        secondaryMuscles: [],
        instructions: [],
        source: "custom",
        archived: false,
        hidden: false,
        sides: 1,
      },
      {
        id: "0193c8a1-0000-7000-8000-000000000203",
        name: "Cable Chest Fly",
        kind: "weightReps",
        equipment: "cable",
        primaryMuscles: ["chest"],
        secondaryMuscles: [],
        instructions: [],
        source: "custom",
        archived: false,
        hidden: false,
        sides: 1,
      },
      {
        id: "0193c8a1-0000-7000-8000-000000000202",
        name: "Chest Press",
        kind: "weightReps",
        equipment: "machine",
        primaryMuscles: ["chest"],
        secondaryMuscles: [],
        instructions: [],
        source: "custom",
        archived: false,
        hidden: false,
        sides: 1,
      },
      {
        id: "0193c8a1-0000-7000-8000-000000000201",
        name: "Chest",
        kind: "repsOnly",
        equipment: "bodyweight",
        primaryMuscles: ["chest"],
        secondaryMuscles: [],
        instructions: [],
        source: "custom",
        archived: false,
        hidden: false,
        sides: 1,
      },
    ];

    const ranked = searchExercises(items, { query: "chest" });
    expect(ranked.map((e) => e.name)).toEqual([
      "Chest", // 0: exact
      "Chest Press", // 1: prefix
      "Cable Chest Fly", // 2: word boundary
      "Orchestral Pull", // 4: substring ("chest" in "orchestral")
      "Barbell Bench", // 5: primary muscle match
      "Back Raise", // 6: secondary muscle match
    ]);
  });

  it("supports multi-token queries across name, muscles, and equipment", () => {
    const benchId = libraryExerciseId("Barbell_Bench_Press_-_Medium_Grip");
    const res1 = searchExercises(catalog, { query: "bench barbell" });
    expect(res1.map((e) => e.id)).toContain(benchId);

    const res2 = searchExercises(catalog, { query: "barbell chest press" });
    expect(res2.map((e) => e.id)).toContain(benchId);
  });

  it("preserves non-Latin scripts and folds Latin accents during search", () => {
    const chineseSquat = makeCustom({
      id: CUSTOM_ID_1,
      name: "深蹲",
      equipment: "barbell",
      primaryMuscles: ["quadriceps"],
    });
    const frenchBench = makeCustom({
      id: CUSTOM_ID_2,
      name: "Développé couché",
      equipment: "barbell",
      primaryMuscles: ["chest"],
    });
    const japanesePress = makeCustom({
      id: CUSTOM_ID_3,
      name: "ベンチプレス",
      equipment: "barbell",
      primaryMuscles: ["chest"],
    });

    const merged = mergeExerciseCatalog([
      chineseSquat,
      frenchBench,
      japanesePress,
    ]);

    expect(searchExercises(merged, { query: "深蹲" }).map((e) => e.id)).toEqual(
      [CUSTOM_ID_1],
    );
    expect(searchExercises(merged, { query: "不存在的动作" })).toEqual([]);
    expect(
      searchExercises(merged, { query: "ベンチ" }).map((e) => e.id),
    ).toEqual([CUSTOM_ID_3]);
    expect(
      searchExercises(merged, { query: "developpe" }).map((e) => e.id),
    ).toEqual([CUSTOM_ID_2]);
    expect(
      searchExercises(merged, { query: "Développé" }).map((e) => e.id),
    ).toEqual([CUSTOM_ID_2]);
  });

  it("returns empty results for punctuation or symbol-only queries while keeping whitespace as browse mode", () => {
    expect(searchExercises(catalog, { query: "" })).toHaveLength(
      catalog.length,
    );
    expect(searchExercises(catalog, { query: "   " })).toHaveLength(
      catalog.length,
    );
    for (const q of ["---", "???", "/", "!!!", "🔥"]) {
      expect(searchExercises(catalog, { query: q }), `query="${q}"`).toEqual(
        [],
      );
    }
  });

  it("preserves field boundaries between metadata values when compact-matching", () => {
    const ezBackExercise: ExerciseItem = {
      id: CUSTOM_ID_1,
      name: "Good Morning",
      kind: "weightReps",
      equipment: "ez_bar",
      primaryMuscles: ["lower_back"],
      secondaryMuscles: ["hamstrings"],
      instructions: [],
      source: "custom",
      archived: false,
      hidden: false,
      sides: 1,
    };

    expect(searchExercises([ezBackExercise], { query: "ezbar" })).toEqual([
      ezBackExercise,
    ]);
    expect(searchExercises([ezBackExercise], { query: "lowerback" })).toEqual([
      ezBackExercise,
    ]);
    expect(searchExercises([ezBackExercise], { query: "backez" })).toEqual([]);
  });

  it("filters by muscle (primary ahead of secondary), equipment, customOnly, archived, and hidden", () => {
    const latsResults = searchExercises(catalog, { muscle: "lats" });
    expect(latsResults.length).toBeGreaterThan(20);
    const firstSecondaryIdx = latsResults.findIndex(
      (e) => !e.primaryMuscles.includes("lats"),
    );
    expect(firstSecondaryIdx).toBeGreaterThan(0);
    for (let i = 0; i < firstSecondaryIdx; i++) {
      expect(latsResults[i]?.primaryMuscles).toContain("lats");
    }
    for (let i = firstSecondaryIdx; i < latsResults.length; i++) {
      expect(latsResults[i]?.secondaryMuscles).toContain("lats");
    }

    const kbResults = searchExercises(catalog, { equipment: "kettlebell" });
    expect(kbResults.length).toBeGreaterThan(40);
    expect(kbResults.every((e) => e.equipment === "kettlebell")).toBe(true);

    const customActive = makeCustom({
      id: CUSTOM_ID_1,
      name: "My Custom Squat",
      equipment: "barbell",
      primaryMuscles: ["quadriceps"],
    });
    const customArchived = makeCustom({
      id: CUSTOM_ID_2,
      name: "My Old Squat",
      archived: true,
      equipment: "barbell",
      primaryMuscles: ["quadriceps"],
    });
    const withHidden: ExerciseItem[] = [
      ...mergeExerciseCatalog([customActive, customArchived], {
        includeArchived: true,
      }),
      {
        id: CUSTOM_ID_3,
        name: "Hidden Lift",
        kind: "weightReps",
        equipment: "barbell",
        primaryMuscles: ["chest"],
        secondaryMuscles: [],
        instructions: [],
        source: "library",
        archived: false,
        hidden: true,
        sides: 1,
      },
    ];

    expect(
      searchExercises(withHidden, { customOnly: true }).map((e) => e.id),
    ).toEqual([CUSTOM_ID_1]);
    expect(
      searchExercises(withHidden, {
        customOnly: true,
        includeArchived: true,
      }).map((e) => e.id),
    ).toEqual([CUSTOM_ID_1, CUSTOM_ID_2]);
    expect(searchExercises(withHidden, { query: "hidden lift" })).toHaveLength(
      0,
    );
    expect(
      searchExercises(withHidden, {
        query: "hidden lift",
        includeHidden: true,
      }).map((e) => e.id),
    ).toEqual([CUSTOM_ID_3]);
  });

  it("surfaces recentIds first on empty query and breaks ties within the same match tier", () => {
    const legPressId = libraryExerciseId("Leg_Press");
    const squatId = libraryExerciseId("Barbell_Squat");
    const deadliftId = libraryExerciseId("Barbell_Deadlift");

    const emptyQuery = searchExercises(catalog, {
      recentIds: [legPressId, deadliftId, legPressId, squatId],
    });
    expect(emptyQuery.slice(0, 3).map((e) => e.id)).toEqual([
      legPressId,
      deadliftId,
      squatId,
    ]);

    // Tie-break within the same match tier: both "Barbell Squat" and "Barbell Deadlift"
    // are prefix matches for "barbell ".
    const tieBroken = searchExercises(catalog, {
      query: "barbell ",
      recentIds: [deadliftId, squatId],
    });
    expect(tieBroken.slice(0, 2).map((e) => e.id)).toEqual([
      deadliftId,
      squatId,
    ]);
  });
});

describe("watch exercise name resolvers", () => {
  it("defaultExerciseNameResolver resolves library names first, then custom exercises", async () => {
    const store = new MemorySyncStore();
    const writer = createLocalWriter({ ownerId: OWNER_ID });
    await store.transaction(async (tx) => {
      await writer.createCustomExercise(tx, CUSTOM_ID_1, {
        name: "Zercher Good Morning",
        kind: "weightReps",
        equipment: "barbell",
        primaryMuscles: ["hamstrings"],
      });
    });

    const squatId = libraryExerciseId("Barbell_Squat");
    await store.transaction(async (tx) => {
      expect(await defaultExerciseNameResolver(tx, squatId)).toBe(
        "Barbell Squat",
      );
      expect(await defaultExerciseNameResolver(tx, CUSTOM_ID_1)).toBe(
        "Zercher Good Morning",
      );
      expect(await defaultExerciseNameResolver(tx, CUSTOM_ID_3)).toBeNull();

      // customExerciseNameResolver remains backwards-compatible (custom only).
      expect(await customExerciseNameResolver(tx, squatId)).toBeNull();
      expect(await customExerciseNameResolver(tx, CUSTOM_ID_1)).toBe(
        "Zercher Good Morning",
      );
    });
  });
});
