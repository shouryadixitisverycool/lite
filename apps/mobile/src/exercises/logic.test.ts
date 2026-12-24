import {
  type ExerciseItem,
  LIBRARY_EXERCISES,
  libraryExerciseId,
  mergeExerciseCatalog,
  type StoredCustomExercise,
  type Uuid,
} from "@lite/core";
import { describe, expect, it } from "vitest";
import {
  checkDraft,
  createFields,
  draftFrom,
  emptyDraft,
  exerciseA11yLabel,
  exerciseSubtitle,
  NO_FILTER,
  type PickerFilter,
  patchFields,
  pickerSections,
  RECENT_IN_PICKER,
  toggleMuscle,
} from "./logic";

const ME: Uuid = "0193c8a1-0000-7000-8000-000000000001";
const SQUAT = libraryExerciseId("Barbell_Squat");
const BENCH = libraryExerciseId("Barbell_Bench_Press_-_Medium_Grip");
const PULLUPS = libraryExerciseId("Pullups");
const LEG_PRESS = libraryExerciseId("Leg_Press");

function custom(
  id: string,
  name: string,
  extra: Partial<StoredCustomExercise> = {},
): StoredCustomExercise {
  return {
    id,
    ownerId: ME,
    updatedAt: null,
    name,
    kind: "weightReps",
    equipment: "barbell",
    primaryMuscles: ["quadriceps"],
    secondaryMuscles: ["glutes"],
    archived: false,
    sides: 1,
    syncError: false,
    ...extra,
  };
}

const ZERCHER = custom(
  "0193c8a1-0000-7000-8000-0000000000d1",
  "Zercher carry",
  {
    equipment: "barbell",
    primaryMuscles: ["abdominals"],
    secondaryMuscles: ["biceps"],
  },
);
const OLD = custom("0193c8a1-0000-7000-8000-0000000000d2", "Old sled push", {
  equipment: "other",
  primaryMuscles: ["quadriceps"],
  archived: true,
});
const CATALOG = mergeExerciseCatalog([ZERCHER, OLD], { includeArchived: true });
const filter = (f: Partial<PickerFilter>): PickerFilter => ({
  ...NO_FILTER,
  ...f,
});
const names = (items: readonly ExerciseItem[]) => items.map((e) => e.name);

describe("pickerSections", () => {
  it("lists every visible library exercise plus custom ones, without archived", () => {
    const [all, ...rest] = pickerSections(CATALOG, NO_FILTER, []);
    expect(rest).toHaveLength(0);
    expect(all?.key).toBe("all");
    expect(all?.data).toHaveLength(LIBRARY_EXERCISES.length + 1);
    expect(names(all?.data ?? [])).toContain("Zercher carry");
    expect(names(all?.data ?? [])).not.toContain("Old sled push");
  });

  it("puts recent exercises first, in order, skipping unknown and archived ids", () => {
    const sections = pickerSections(CATALOG, NO_FILTER, [
      BENCH,
      "0193c8a1-0000-7000-8000-00000000dead",
      OLD.id,
      ZERCHER.id,
      BENCH,
      SQUAT,
    ]);
    expect(sections.map((s) => s.key)).toEqual(["recent", "all"]);
    expect(names(sections[0]?.data ?? [])).toEqual([
      "Barbell Bench Press - Medium Grip",
      "Zercher carry",
      "Barbell Squat",
    ]);
  });

  it(`caps the recent section at ${RECENT_IN_PICKER}`, () => {
    const ids = LIBRARY_EXERCISES.slice(0, 15).map((e) => e.id);
    const [recent] = pickerSections(CATALOG, NO_FILTER, ids);
    expect(recent?.data).toHaveLength(RECENT_IN_PICKER);
    expect(recent?.data[0]?.id).toBe(ids[0]);
  });

  it("searches partial and multi-token queries", () => {
    const [bench] = pickerSections(CATALOG, filter({ query: "bench" }), []);
    expect(bench?.key).toBe("results");
    expect(bench?.data.length).toBeGreaterThan(10);
    expect(bench?.data.every((e) => /bench/i.test(e.name))).toBe(true);
    expect(bench?.title).toBe(`${bench?.data.length} exercises`);

    // "pull up" finds "Pullups" through the compacted name.
    const [pull] = pickerSections(CATALOG, filter({ query: "pull up" }), []);
    expect(names(pull?.data ?? [])).toContain("Pullups");

    const [mine] = pickerSections(CATALOG, filter({ query: "zerch" }), []);
    expect(names(mine?.data ?? [])).toContain("Zercher carry");
  });

  it("moves recent exercises up among equally good matches", () => {
    const at = (recentIds: Uuid[]) =>
      pickerSections(
        CATALOG,
        filter({ query: "press" }),
        recentIds,
      )[0]?.data.findIndex((e) => e.id === LEG_PRESS) ?? -1;
    const plain = at([]);
    const recent = at([LEG_PRESS]);
    expect(plain).toBeGreaterThan(0);
    expect(recent).toBeGreaterThanOrEqual(0);
    expect(recent).toBeLessThan(plain);
  });

  it("filters by muscle and equipment together", () => {
    const [chestBarbell] = pickerSections(
      CATALOG,
      filter({ muscle: "chest", equipment: "barbell" }),
      [],
    );
    const data = chestBarbell?.data ?? [];
    expect(data.length).toBeGreaterThan(0);
    expect(data.every((e) => e.equipment === "barbell")).toBe(true);
    expect(
      data.every(
        (e) =>
          e.primaryMuscles.includes("chest") ||
          e.secondaryMuscles.includes("chest"),
      ),
    ).toBe(true);
    expect(names(data)).toContain("Barbell Bench Press - Medium Grip");

    const [lats] = pickerSections(
      CATALOG,
      filter({ muscle: "lats", query: "pull" }),
      [],
    );
    expect(lats?.data.map((e) => e.id)).toContain(PULLUPS);
  });

  it("says when nothing matches", () => {
    const [none] = pickerSections(CATALOG, filter({ query: "qwxzv" }), []);
    expect(none?.data).toHaveLength(0);
    expect(none?.title).toBe("0 exercises");
  });

  it("shows only custom exercises under Custom, archived ones in their own section", () => {
    const sections = pickerSections(CATALOG, filter({ mine: true }), []);
    expect(sections.map((s) => s.key)).toEqual(["results", "archived"]);
    expect(names(sections[0]?.data ?? [])).toEqual(["Zercher carry"]);
    expect(sections[0]?.title).toBe("1 custom exercise");
    expect(names(sections[1]?.data ?? [])).toEqual(["Old sled push"]);

    const searched = pickerSections(
      CATALOG,
      filter({ mine: true, query: "zercher" }),
      [],
    );
    expect(searched.map((s) => s.key)).toEqual(["results"]);
  });
});

describe("exerciseA11yLabel", () => {
  it("reads the name, custom, muscles and equipment", () => {
    const squat = CATALOG.find((e) => e.id === SQUAT);
    expect(squat && exerciseA11yLabel(squat)).toBe(
      "Barbell Squat, Quadriceps, Barbell",
    );
    const zercher = CATALOG.find((e) => e.id === ZERCHER.id);
    expect(zercher && exerciseA11yLabel(zercher)).toBe(
      "Zercher carry, custom exercise, Abdominals, Barbell",
    );
  });
});

describe("exerciseSubtitle", () => {
  it("puts equipment before the primary muscles", () => {
    const squat = CATALOG.find((e) => e.id === SQUAT);
    expect(squat && exerciseSubtitle(squat)).toBe("Barbell, Quadriceps");
    const bare = mergeExerciseCatalog([
      custom("0193c8a1-0000-7000-8000-0000000000d3", "Thing", {
        equipment: null,
        primaryMuscles: [],
      }),
    ]).find((e) => e.name === "Thing");
    expect(bare && exerciseSubtitle(bare)).toBe("");
  });
});

describe("custom exercise drafts", () => {
  it("keeps a muscle in one slot at a time", () => {
    let d = emptyDraft("Sled push");
    d = toggleMuscle(d, "quadriceps", "primary");
    d = toggleMuscle(d, "glutes", "secondary");
    expect(d.primaryMuscles).toEqual(["quadriceps"]);
    expect(d.secondaryMuscles).toEqual(["glutes"]);
    d = toggleMuscle(d, "glutes", "primary");
    expect(d.primaryMuscles).toEqual(["quadriceps", "glutes"]);
    expect(d.secondaryMuscles).toEqual([]);
    d = toggleMuscle(d, "quadriceps", "primary");
    expect(d.primaryMuscles).toEqual(["glutes"]);
  });

  it("needs a name of 1 to 100 characters, with spaces tidied", () => {
    expect(checkDraft(emptyDraft("   "), [])).toEqual({
      ok: false,
      error: "Give it a name.",
    });
    expect(checkDraft(emptyDraft("x".repeat(101)), []).ok).toBe(false);
    expect(checkDraft(emptyDraft("  Sled   push "), [])).toEqual({
      ok: true,
      name: "Sled push",
    });
  });

  it("refuses a name the user already has, and points at an archived one", () => {
    expect(checkDraft(emptyDraft("zercher CARRY"), [ZERCHER, OLD])).toEqual({
      ok: false,
      error: 'You already have an exercise called "Zercher carry".',
    });
    const archived = checkDraft(emptyDraft("Old sled-push"), [ZERCHER, OLD]);
    expect(archived.ok).toBe(false);
    expect(!archived.ok && archived.archivedMatch?.id).toBe(OLD.id);
    // Editing an exercise may keep its own name.
    expect(checkDraft(draftFrom(ZERCHER), [ZERCHER], ZERCHER.id).ok).toBe(true);
  });

  it("only offers to unarchive when creating, not while editing another one", () => {
    const editing = custom("0193c8a1-0000-7000-8000-0000000000d4", "Sled pull");
    const check = checkDraft(
      { ...draftFrom(editing), name: "Old sled push" },
      [ZERCHER, OLD, editing],
      editing.id,
    );
    expect(check).toEqual({
      ok: false,
      error: 'You already have an archived exercise called "Old sled push".',
    });
  });

  it("tells emoji-only names apart, but still matches them exactly", () => {
    const lift = custom("0193c8a1-0000-7000-8000-0000000000d5", "🏋️");
    expect(checkDraft(emptyDraft("💪"), [lift]).ok).toBe(true);
    // Both end in the invisible emoji variation selector (U+FE0F), which
    // normalizing keeps, so they must not compare by that alone.
    expect(checkDraft(emptyDraft("❤️"), [lift]).ok).toBe(true);
    expect(checkDraft(emptyDraft("🏋️ 💪"), [lift]).ok).toBe(true);
    expect(checkDraft(emptyDraft("---"), [lift]).ok).toBe(true);
    expect(checkDraft(emptyDraft(" 🏋️ "), [lift]).ok).toBe(false);
  });

  it("builds create fields from the form", () => {
    const d = {
      ...emptyDraft(),
      kind: "duration" as const,
      equipment: "bands",
    };
    expect(
      createFields(toggleMuscle(d, "calves", "primary"), "Band walk"),
    ).toEqual({
      name: "Band walk",
      kind: "duration",
      equipment: "bands",
      primaryMuscles: ["calves"],
      secondaryMuscles: [],
      sides: 1,
    });
  });

  it("counts once unless both sides are picked, and only for a kind with volume", () => {
    const both = { ...emptyDraft(), sides: 2 as const };
    expect(createFields(emptyDraft(), "Curl").sides).toBe(1);
    expect(createFields(both, "Curl").sides).toBe(2);
    expect(
      createFields({ ...both, kind: "duration" }, "Side plank").sides,
    ).toBe(1);
  });

  it("patches sides only when they were changed", () => {
    const baseline = draftFrom(custom(ZERCHER.id, ZERCHER.name, { sides: 2 }));
    expect(baseline.sides).toBe(2);
    expect(patchFields(baseline, baseline, ZERCHER.name)).toEqual({});
    expect(
      patchFields(baseline, { ...baseline, sides: 1 }, ZERCHER.name),
    ).toEqual({ sides: 1 });
  });

  it("patches only what changed, and never kind", () => {
    const baseline = draftFrom(ZERCHER);
    expect(patchFields(baseline, baseline, ZERCHER.name)).toEqual({});
    const edited = {
      ...toggleMuscle(baseline, "forearms", "secondary"),
      name: "Zercher hold",
      kind: "duration" as const,
      equipment: null,
    };
    expect(patchFields(baseline, edited, "Zercher hold")).toEqual({
      name: "Zercher hold",
      equipment: null,
      secondaryMuscles: ["biceps", "forearms"],
    });
  });

  it("diffs against what the form opened with, not a row sync replaced since", () => {
    const baseline = draftFrom(ZERCHER);
    // Another phone changed equipment and muscles after the form opened. The
    // user only renamed it, so only the name goes out.
    const renamed = { ...baseline, name: "Zercher walk" };
    expect(patchFields(baseline, renamed, "Zercher walk")).toEqual({
      name: "Zercher walk",
    });
    // Tidying spaces in a name nobody touched sends nothing.
    const spaced = { ...baseline, name: "Zercher  carry" };
    expect(patchFields(spaced, spaced, "Zercher carry")).toEqual({});
  });
});
