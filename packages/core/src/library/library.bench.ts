import { afterAll, describe, expect, it } from "vitest";
import {
  libraryExerciseId,
  mergeExerciseCatalog,
  type StoredCustomExercise,
  searchExercises,
  type Uuid,
} from "../index.ts";

const OWNER_ID: Uuid = "0193c8a1-0000-7000-8000-000000000001";
const SAMPLES = 200;
const BUDGET_SEARCH_MS = 10;

function p95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b);
  return sorted[Math.ceil(sorted.length * 0.95) - 1] ?? Number.NaN;
}

const customExercises: StoredCustomExercise[] = Array.from(
  { length: 50 },
  (_, i) => ({
    id: `0193c8a1-0000-7000-8000-${String(i + 1).padStart(12, "0")}`,
    ownerId: OWNER_ID,
    updatedAt: "2026-12-15T09:00:00.000Z",
    name: `Custom Lift ${i + 1}`,
    kind: "weightReps",
    equipment: i % 2 === 0 ? "barbell" : "dumbbell",
    primaryMuscles: [i % 2 === 0 ? "chest" : "lats"],
    secondaryMuscles: ["triceps"],
    archived: false,
    sides: 1,
    syncError: false,
  }),
);

const catalog = mergeExerciseCatalog(customExercises);
const recentIds: Uuid[] = [
  libraryExerciseId("Barbell_Squat"),
  libraryExerciseId("Barbell_Bench_Press_-_Medium_Grip"),
  libraryExerciseId("Barbell_Deadlift"),
  libraryExerciseId("Standing_Military_Press"),
  libraryExerciseId("Bent_Over_Barbell_Row"),
  libraryExerciseId("Pullups"),
  libraryExerciseId("Dumbbell_Bicep_Curl"),
  libraryExerciseId("Leg_Press"),
];

const timings: Record<string, number> = {};

afterAll(() => {
  console.log(
    `Exercise library search p95 over ${SAMPLES} runs (${catalog.length} items): ${JSON.stringify(timings)}`,
  );
});

describe("Exercise library search speed", () => {
  it(`multi-token query over ${catalog.length} exercises, p95 < ${BUDGET_SEARCH_MS} ms`, () => {
    const queries = [
      "bench press",
      "pull up",
      "barbell squat",
      "dumbbell chest",
      "ez bar curl",
      "lat pull",
    ];
    const samples: number[] = [];
    for (let i = 0; i < SAMPLES; i++) {
      const query = queries[i % queries.length];
      const started = performance.now();
      const res = searchExercises(catalog, { query, recentIds });
      samples.push(performance.now() - started);
      expect(res.length).toBeGreaterThan(0);
    }
    timings.multiTokenQueryMs = Number(p95(samples).toFixed(3));
    expect(p95(samples)).toBeLessThan(BUDGET_SEARCH_MS);
  });

  it(`muscle + equipment + recent filter over ${catalog.length} exercises, p95 < ${BUDGET_SEARCH_MS} ms`, () => {
    const samples: number[] = [];
    for (let i = 0; i < SAMPLES; i++) {
      const started = performance.now();
      const res = searchExercises(catalog, {
        muscle: "chest",
        equipment: "barbell",
        recentIds,
      });
      samples.push(performance.now() - started);
      expect(res.length).toBeGreaterThan(0);
    }
    timings.filteredListMs = Number(p95(samples).toFixed(3));
    expect(p95(samples)).toBeLessThan(BUDGET_SEARCH_MS);
  });
});
