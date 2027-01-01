import type { RoutineFolderView, RoutineSummary } from "@lite/core";
import { describe, expect, it } from "vitest";
import { tabForPath } from "../ui/tab-paths";
import {
  addSet,
  addSetOfType,
  changedFields,
  changeSetType,
  checkDraft,
  type DraftExercise,
  type DraftSet,
  draftFromRoutine,
  EMPTY_DRAFT,
  exercisePreview,
  groupRoutines,
  keptLeft,
  newExercise,
  newSet,
  notePreview,
  planFor,
  type RoutineDraft,
  removeSet,
  restLabel,
  routineCounts,
  sameDraft,
  setFields,
  setTypeName,
  splitSets,
  typeInSet,
  validationMessage,
} from "./logic";

const EX_A = "0193c8a1-0000-7000-8000-00000000aaa1";
const EX_B = "0193c8a1-0000-7000-8000-00000000aaa2";

const summary = (
  id: string,
  folderId: string | null,
  over: Partial<RoutineSummary> = {},
): RoutineSummary => ({
  id,
  name: id,
  folderId,
  position: 0,
  notes: null,
  updatedAt: null,
  exerciseCount: 0,
  setCount: 0,
  exerciseIds: [],
  weekdays: [],
  syncError: false,
  ...over,
});
const folder = (id: string, routineCount = 0): RoutineFolderView => ({
  id,
  name: id,
  position: 0,
  updatedAt: null,
  routineCount,
  syncError: false,
});

const exercise = (sets: [string, string][], over = {}): DraftExercise => ({
  ...newExercise(EX_A),
  sets: sets.map(([weight, reps]) => ({ ...newSet(), weight, reps })),
  ...over,
});
const draft = (over: Partial<RoutineDraft> = {}): RoutineDraft => ({
  ...EMPTY_DRAFT,
  name: "Push",
  ...over,
});

describe("tabForPath", () => {
  it("maps the four top-level paths and hides on everything else", () => {
    expect(tabForPath("/")).toBe("workout");
    expect(tabForPath("/routines")).toBe("routines");
    expect(tabForPath("/routines/")).toBe("routines");
    expect(tabForPath("/friends")).toBe("friends");
    expect(tabForPath("/settings")).toBe("settings");
    for (const p of [
      "/routines/edit",
      "/exercises",
      "/exercises/abc",
      "/friend/abc",
      "/friend-workout/abc",
      "/compare/abc",
      "/leaderboards",
      "/add-friend",
      "/invite",
      "/history",
      "/history/abc",
      "/settings/import-hevy",
    ])
      expect(tabForPath(p)).toBeNull();
  });
});

describe("labels", () => {
  it("names set types, with unknown ones as Set", () => {
    expect(setTypeName("warmup")).toBe("Warm-up");
    expect(setTypeName("drop")).toBe("Drop set");
    expect(setTypeName("cluster")).toBe("Set");
  });

  it("formats rest and keeps an odd saved value among the presets", () => {
    expect(restLabel(null)).toBe("Default");
    expect(restLabel(90)).toBe("1:30");
    expect(restLabel(45)).toBe("0:45");
    expect(restLabel(0)).toBe("Off");
  });

  it("counts exercises and sets", () => {
    expect(routineCounts({ exerciseCount: 1, setCount: 1 })).toBe(
      "1 exercise, 1 set",
    );
    expect(routineCounts({ exerciseCount: 4, setCount: 12 })).toBe(
      "4 exercises, 12 sets",
    );
  });

  it("previews exercise names and cuts after three", () => {
    const names: Record<string, string> = { a: "Squat", b: "Bench", c: "Row" };
    const nameOf = (id: string) => names[id];
    expect(exercisePreview([], nameOf)).toBe("No exercises yet");
    expect(exercisePreview(["a", "b"], nameOf)).toBe("Squat, Bench");
    expect(exercisePreview(["a", "b", "c", "d", "e"], nameOf)).toBe(
      "Squat, Bench, Row +2 more",
    );
    expect(exercisePreview(["zzz"], nameOf)).toBe("Exercise");
  });

  it("previews the first non-blank note line", () => {
    expect(notePreview(null)).toBeNull();
    expect(notePreview("  \n")).toBeNull();
    expect(notePreview("\n  Go heavy \nthen light")).toBe("Go heavy");
  });

  it("asks for a time only when that's all there is, and for no distance", () => {
    expect(setFields("weightReps")).toEqual(["weight", "reps"]);
    expect(setFields("repsOnly")).toEqual(["reps"]);
    expect(setFields("weightDuration")).toEqual(["weight"]);
    expect(setFields("duration")).toEqual(["durationS"]);
    expect(setFields("distanceDuration")).toEqual([]);
    expect(setFields("somethingNew")).toEqual(["weight", "reps"]);
  });
});

describe("groupRoutines", () => {
  it("puts routines under their folders in order and keeps unfiled apart", () => {
    const g = groupRoutines({
      folders: [folder("f1", 1), folder("f2")],
      routines: [
        summary("r1", null),
        summary("r2", "f1"),
        summary("r3", "gone"),
      ],
    });
    expect(
      g.folders.map((f) => [f.folder.id, f.routines.map((r) => r.id)]),
    ).toEqual([
      ["f1", ["r2"]],
      ["f2", []],
    ]);
    expect(g.unfiled.map((r) => r.id)).toEqual(["r1", "r3"]);
  });
});

describe("drafts", () => {
  it("round-trips a routine in pounds, keeping duration and superset fields", () => {
    const d = draftFromRoutine(
      {
        name: "Legs",
        folderId: null,
        weekdays: [1, 4],
        notes: null,
        rightSides: [],
        exercises: [
          {
            exerciseId: EX_A,
            supersetGroup: 2,
            restSeconds: 90,
            notes: "Belt",
            sets: [
              {
                type: "warmup",
                weightG: 102058,
                reps: 5,
                durationS: null,
                distanceM: null,
              },
              {
                type: "drop",
                weightG: null,
                reps: null,
                durationS: 30,
                distanceM: null,
              },
            ],
          },
        ],
      },
      "lb",
    );
    expect(d.weekdays).toEqual([1, 4]);
    expect(d.exercises[0]?.sets.map((s) => [s.type, s.weight, s.reps])).toEqual(
      [
        ["warmup", "225", "5"],
        ["drop", "", ""],
      ],
    );
    const check = checkDraft(d, "lb");
    expect(check.ok).toBe(true);
    if (!check.ok) return;
    expect(check.notes).toBeNull();
    expect(check.exercises[0]).toEqual({
      exerciseId: EX_A,
      supersetGroup: 2,
      restSeconds: 90,
      notes: "Belt",
      sets: [
        {
          type: "warmup",
          weightG: 102058,
          reps: 5,
          durationS: null,
          distanceM: null,
        },
        {
          type: "drop",
          weightG: null,
          reps: null,
          durationS: 30,
          distanceM: null,
        },
      ],
    });
  });

  it("asks for a known type on a set from a newer app instead of letting core refuse it", () => {
    const d = draftFromRoutine(
      {
        name: "Legs",
        folderId: null,
        weekdays: [],
        notes: null,
        rightSides: [],
        exercises: [
          {
            exerciseId: EX_A,
            supersetGroup: null,
            restSeconds: null,
            notes: null,
            sets: [
              {
                type: "cluster",
                weightG: null,
                reps: 3,
                durationS: null,
                distanceM: null,
              },
            ],
          },
        ],
      },
      "kg",
    );
    const check = checkDraft(d, "kg");
    expect(check.ok).toBe(false);
    if (check.ok) return;
    expect(check.problems).toEqual([
      {
        field: {
          kind: "set",
          exerciseKey: d.exercises[0]?.key,
          setKey: d.exercises[0]?.sets[0]?.key,
          column: "type",
        },
        message: "Pick a set type for the sets marked in red.",
      },
    ]);
    // A set added after it doesn't copy the unknown type.
    expect(newSet(d.exercises[0]?.sets[0]).type).toBe("normal");
  });

  it("marks text core would refuse in the field it came from", () => {
    const check = checkDraft(
      draft({
        notes: "bad \0 byte",
        exercises: [exercise([], { notes: "lone \ud800" })],
      }),
      "kg",
    );
    expect(check.ok).toBe(false);
    if (check.ok) return;
    expect(check.problems.map((p) => p.field.kind)).toEqual([
      "notes",
      "exercise",
    ]);
  });

  it("keeps an untouched weight's grams in pounds, and converts an edited one", () => {
    const d = draftFromRoutine(
      {
        name: "Bench",
        folderId: null,
        weekdays: [],
        notes: null,
        rightSides: [],
        exercises: [
          {
            exerciseId: EX_A,
            supersetGroup: null,
            restSeconds: null,
            notes: null,
            sets: [
              {
                type: "normal",
                weightG: 100000,
                reps: 5,
                durationS: null,
                distanceM: null,
              },
              {
                type: "normal",
                weightG: 100000,
                reps: 5,
                durationS: null,
                distanceM: null,
              },
            ],
          },
        ],
      },
      "lb",
    );
    const [a, b] = d.exercises[0]?.sets ?? [];
    expect(a?.weight).toBe("220.46");
    const edited: RoutineDraft = {
      ...d,
      exercises: d.exercises.map((e) => ({
        ...e,
        sets: e.sets.map((s) =>
          s.key === b?.key ? { ...s, weight: "225" } : s,
        ),
      })),
    };
    const check = checkDraft(edited, "lb");
    expect(check.ok && check.exercises[0]?.sets.map((s) => s.weightG)).toEqual([
      100000, 102058,
    ]);
  });

  it("marks a pulled rest, time or distance core won't save", () => {
    const bad = exercise([["", ""]], { restSeconds: 4000 });
    const longSet = exercise([["", ""]]);
    const withDuration: DraftExercise = {
      ...longSet,
      sets: longSet.sets.map((s) => ({ ...s, durationS: 90_000 })),
    };
    const check = checkDraft(draft({ exercises: [bad, withDuration] }), "kg");
    expect(check.ok).toBe(false);
    if (check.ok) return;
    expect(
      check.problems.map((p) =>
        p.field.kind === "exercise" ? p.field.part : p.field.kind,
      ),
    ).toEqual(["rest", "sets"]);
    expect(validationMessage("invalid_exercise").message).toMatch(/Remove it/);
    // A new set doesn't copy the bad time from the set before it.
    expect(newSet(withDuration.sets[0]).durationS).toBeNull();
    const superset = checkDraft(
      draft({ exercises: [exercise([], { supersetGroup: 2 ** 40 })] }),
      "kg",
    );
    expect(superset.ok || superset.problems[0]?.message).toMatch(/superset/);
  });

  it("new sets are normal ones with the last one's numbers", () => {
    const last = { ...newSet(), type: "warmup", weight: "40", reps: "10" };
    expect(newSet(last)).toMatchObject({
      type: "normal",
      weight: "40",
      reps: "10",
    });
    const drop = { ...newSet(), type: "drop", weight: "30", reps: "12" };
    expect(newSet(drop)).toMatchObject({ type: "normal", weight: "30" });
    expect(newExercise(EX_B).sets).toHaveLength(3);
  });

  it("converts typed kilograms and accepts a comma or a leading minus", () => {
    const check = checkDraft(
      draft({
        exercises: [
          exercise([
            ["62,5", "8"],
            ["-20", "6"],
            ["", ""],
          ]),
        ],
      }),
      "kg",
    );
    expect(check.ok).toBe(true);
    if (!check.ok) return;
    expect(check.exercises[0]?.sets.map((s) => [s.weightG, s.reps])).toEqual([
      [62500, 8],
      [-20000, 6],
      [null, null],
    ]);
  });

  it("points at every bad field instead of saving", () => {
    const bad = exercise([
      ["abc", "8"],
      ["60", "8.5"],
      ["2000", "-1"],
    ]);
    const check = checkDraft(draft({ name: "  ", exercises: [bad] }), "kg");
    expect(check.ok).toBe(false);
    if (check.ok) return;
    expect(
      check.problems.map((p) => [
        p.field.kind === "set" ? p.field.column : p.field.kind,
        p.message,
      ]),
    ).toEqual([
      ["name", "Give it a name."],
      ["weight", "Weight must be a number."],
      ["reps", "Reps must be a whole number."],
      ["weight", "That weight is out of range."],
      ["reps", "Reps must be a whole number."],
    ]);
  });

  it("enforces the exercise, set, name and notes limits", () => {
    const many = Array.from({ length: 51 }, () => exercise([["", ""]]));
    const tooManySets = exercise(Array.from({ length: 21 }, () => ["", ""]));
    const check = checkDraft(
      draft({
        name: "x".repeat(101),
        notes: "n".repeat(2001),
        exercises: [...many, tooManySets],
      }),
      "kg",
    );
    expect(check.ok).toBe(false);
    if (check.ok) return;
    const kinds = new Set(check.problems.map((p) => p.message));
    expect(kinds).toEqual(
      new Set([
        "Keep the name under 101 characters.",
        "Notes can be up to 2000 characters.",
        "A routine can have up to 50 exercises.",
        "Up to 20 sets per exercise.",
      ]),
    );
  });

  it("trims notes and saves blank ones as null", () => {
    const check = checkDraft(
      draft({ notes: "  ", exercises: [exercise([], { notes: " grip " })] }),
      "kg",
    );
    expect(check.ok && check.notes).toBeNull();
    expect(check.ok && check.exercises[0]?.notes).toBe("grip");
  });

  it("reports only the fields the user changed", () => {
    const initial = draft({
      notes: "Old",
      exercises: [exercise([["60", "8"]])],
    });
    expect(changedFields(initial, initial)).toEqual({
      name: false,
      folderId: false,
      weekdays: false,
      notes: false,
      exercises: false,
    });
    const renamed = { ...initial, name: "Pull" };
    expect(changedFields(initial, renamed)).toEqual({
      name: true,
      folderId: false,
      weekdays: false,
      notes: false,
      exercises: false,
    });
    const reps = {
      ...initial,
      exercises: initial.exercises.map((e) => ({
        ...e,
        sets: e.sets.map((s) => ({ ...s, reps: "10" })),
      })),
    };
    expect(changedFields(initial, reps).exercises).toBe(true);
    const planned: RoutineDraft = { ...initial, weekdays: [1, 4] };
    expect(changedFields(initial, planned)).toEqual({
      name: false,
      folderId: false,
      weekdays: true,
      notes: false,
      exercises: false,
    });
    expect(sameDraft(initial, planned)).toBe(false);
  });

  it("ignores row keys when comparing drafts", () => {
    const a = draft({ exercises: [exercise([["60", "8"]])] });
    const b: RoutineDraft = {
      ...a,
      exercises: a.exercises.map((e) => ({
        ...e,
        key: "other",
        sets: e.sets.map((s) => ({ ...s, key: "other" })),
      })),
    };
    expect(sameDraft(a, b)).toBe(true);
    expect(sameDraft(a, { ...b, name: "Pull" })).toBe(false);
  });

  it("explains every core refusal", () => {
    expect(validationMessage("empty_name").field.kind).toBe("name");
    expect(validationMessage("payload_too_large").message).toMatch(/too big/);
    expect(validationMessage("invalid_set").field.kind).toBe("exercises");
  });
});

describe("filling sets from the first one", () => {
  /** Loads sets the way the editor does, as [weight in kg, reps, type]. */
  const load = (
    rows: [number | null, number | null, string?][],
    unit: "kg" | "lb" = "kg",
  ): DraftSet[] =>
    draftFromRoutine(
      {
        name: "Push",
        folderId: null,
        weekdays: [],
        notes: null,
        rightSides: [],
        exercises: [
          {
            exerciseId: EX_A,
            supersetGroup: null,
            restSeconds: null,
            notes: null,
            sets: rows.map(([kg, reps, type = "normal"]) => ({
              type: type as "normal",
              weightG: kg === null ? null : kg * 1000,
              reps,
              durationS: null,
              distanceM: null,
            })),
          },
        ],
      },
      unit,
    ).exercises[0]?.sets ?? [];
  const type = (
    sets: DraftSet[],
    n: number,
    column: "weight" | "reps",
    ...texts: string[]
  ) =>
    texts.reduce(
      (now, text) => typeInSet(now, now[n - 1]?.key ?? "", column, text),
      sets,
    );
  const keyOf = (sets: DraftSet[], n: number) => sets[n - 1]?.key ?? "";
  const weights = (sets: DraftSet[]) => sets.map((s) => s.weight);
  const reps = (sets: DraftSet[]) => sets.map((s) => s.reps);

  it("fills a time from the first set, but not one typed by hand or a warm-up", () => {
    let sets = load([
      [null, null, "warmup"],
      [null, null],
      [null, null],
      [null, null],
    ]);
    const time = (n: number, seconds: number | null) => {
      sets = typeInSet(sets, keyOf(sets, n), "durationS", seconds);
      return sets.map((s) => s.durationS);
    };
    expect(time(2, 60)).toEqual([null, 60, 60, 60]);
    expect(time(3, 45)).toEqual([null, 60, 45, 60]);
    expect(time(2, 90)).toEqual([null, 90, 45, 90]);
    sets = addSet(sets);
    expect(time(2, null)).toEqual([null, null, 45, null, null]);
  });

  it("adds a warm-up under the ones at the top, and other types at the end", () => {
    const sets = load([
      [40, 10, "warmup"],
      [100, 5],
      [100, 5],
    ]);
    const show = (list: DraftSet[]) =>
      list.map((x) => `${x.type} ${x.weight}`).join(", ");
    expect(show(addSetOfType(sets, "warmup"))).toBe(
      "warmup 40, warmup 40, normal 100, normal 100",
    );
    expect(show(addSetOfType(sets, "failure"))).toBe(
      "warmup 40, normal 100, normal 100, failure 100",
    );
    // With none at the top, a warm-up is empty instead of a working weight.
    expect(show(addSetOfType(load([[100, 5]]), "warmup"))).toBe(
      "warmup , normal 100",
    );
    expect(show(addSetOfType([], "warmup"))).toBe("warmup ");
  });

  it("adds an even drop after a split set", () => {
    const [first] = load([[20, 8]]);
    if (!first) throw new Error("no set");
    const split = { ...first, split: true, rightWeight: "18", rightReps: "7" };
    expect(addSetOfType([split], "drop")[1]).toMatchObject({
      type: "drop",
      split: false,
      weight: "20",
      rightWeight: "",
      rightReps: "",
    });
    expect(addSetOfType([split], "normal")[1]).toMatchObject({ split: true });
  });

  it("adds a warm-up that follows the first one only if the one it copies did", () => {
    const more = (sets: DraftSet[]) => addSetOfType(sets, "warmup");
    let sets = type(more(load([[100, 5]])), 1, "weight", "40");
    // The second is typed on its own, so its copy isn't the first one's.
    const own = more(type(more(sets), 2, "weight", "40"));
    expect(weights(type(own, 1, "weight", "50"))).toEqual([
      "50",
      "40",
      "40",
      "100",
    ]);
    // Filled copies keep together when the first one goes.
    sets = type(more(more(sets)), 2, "weight", "50");
    sets = removeSet(sets, keyOf(sets, 1));
    expect(weights(type(sets, 1, "weight", "45"))).toEqual(["45", "45", "100"]);
  });

  it("takes the numbers of the set before a drop, and still follows the first", () => {
    const sets = addSet(
      load([
        [100, 5],
        [60, 10, "drop"],
      ]),
    );
    expect(weights(sets)).toEqual(["100", "60", "100"]);
    expect(weights(type(sets, 1, "weight", "105"))).toEqual([
      "105",
      "60",
      "105",
    ]);
    expect(weights(addSetOfType(sets.slice(0, 2), "drop"))).toEqual([
      "100",
      "60",
      "60",
    ]);
  });

  it("adds a normal set after a set of any other type", () => {
    for (const type of ["warmup", "drop", "failure"])
      expect(
        addSet(load([[80, 5, type]])).map((s) => [s.type, s.weight]),
      ).toEqual([
        [type, "80"],
        ["normal", "80"],
      ]);
  });

  it("fills the other sets on every keystroke, each column on its own", () => {
    let sets = newExercise(EX_A).sets;
    for (const text of ["6", "62", "62.", "62.5"]) {
      sets = type(sets, 1, "weight", text);
      expect(weights(sets)).toEqual([text, text, text]);
    }
    expect(reps(sets)).toEqual(["", "", ""]);
    sets = type(sets, 1, "reps", "8");
    expect(reps(sets)).toEqual(["8", "8", "8"]);
    expect(weights(sets)).toEqual(["62.5", "62.5", "62.5"]);
  });

  it("clears the sets it filled", () => {
    const sets = type(newExercise(EX_A).sets, 1, "weight", "60", "");
    expect(weights(sets)).toEqual(["", "", ""]);
  });

  it("never overwrites a field typed by hand, even one made equal or cleared", () => {
    let sets = type(newExercise(EX_A).sets, 1, "weight", "60");
    sets = type(sets, 2, "weight", "6", "60");
    sets = type(sets, 3, "weight", "");
    sets = type(sets, 1, "weight", "65");
    expect(weights(sets)).toEqual(["65", "60", ""]);
    // Their reps weren't typed, so those still follow.
    expect(reps(type(sets, 1, "reps", "5"))).toEqual(["5", "5", "5"]);
  });

  it("doesn't fill from a later set", () => {
    const sets = type(newExercise(EX_A).sets, 2, "weight", "60");
    expect(weights(sets)).toEqual(["", "60", ""]);
  });

  it("in a saved routine, fills only fields that were empty or equal", () => {
    let sets = load([
      [60, 8],
      [60, 6],
      [6, null],
      [null, 8],
    ]);
    // Passing through "6" doesn't pick up the set that was saved with 6.
    sets = type(sets, 1, "weight", "6", "", "7", "70");
    expect(weights(sets)).toEqual(["70", "70", "6", "70"]);
    sets = type(sets, 1, "reps", "10");
    expect(reps(sets)).toEqual(["10", "6", "10", "10"]);
  });

  it("keeps types apart, with the first set of each type in the lead", () => {
    let sets = load([
      [null, null, "warmup"],
      [null, null, "warmup"],
      [null, null],
      [null, null],
      [null, null, "drop"],
    ]);
    sets = type(sets, 1, "weight", "20");
    expect(weights(sets)).toEqual(["20", "20", "", "", ""]);
    sets = type(sets, 3, "weight", "80");
    expect(weights(sets)).toEqual(["20", "20", "80", "80", ""]);
  });

  it("makes set 2 the lead when set 1 becomes a warm-up", () => {
    let sets = type(newExercise(EX_A).sets, 1, "weight", "20");
    sets = changeSetType(sets, keyOf(sets, 1), "warmup");
    expect(weights(sets)).toEqual(["20", "20", "20"]);
    sets = type(sets, 2, "weight", "80");
    expect(weights(sets)).toEqual(["20", "80", "80"]);
    expect(weights(type(sets, 1, "weight", "30"))).toEqual(["30", "80", "80"]);
  });

  it("changes no values on a retype, and follows the new type only if equal or empty", () => {
    let sets = load([
      [20, 10, "warmup"],
      [80, 5],
      [80, null, "drop"],
    ]);
    sets = changeSetType(sets, keyOf(sets, 3), "warmup");
    expect(weights(sets)).toEqual(["20", "80", "80"]);
    sets = type(type(sets, 1, "weight", "25"), 1, "reps", "12");
    expect(weights(sets)).toEqual(["25", "80", "80"]);
    expect(reps(sets)).toEqual(["12", "5", "12"]);
  });

  it("hands the lead on when the first set goes", () => {
    let sets = type(newExercise(EX_A).sets, 1, "weight", "60");
    sets = removeSet(sets, keyOf(sets, 1));
    expect(weights(sets)).toEqual(["60", "60"]);
    expect(weights(type(sets, 1, "weight", "70"))).toEqual(["70", "70"]);
  });

  it("adds a copy that follows only if the set it copied did", () => {
    let sets = addSet(type(newExercise(EX_A).sets, 1, "weight", "60"));
    expect(weights(type(sets, 1, "weight", "65"))).toEqual(Array(4).fill("65"));
    sets = addSet(type(sets, 4, "weight", "50"));
    expect(weights(type(sets, 1, "weight", "65"))).toEqual([
      "65",
      "65",
      "65",
      "50",
      "50",
    ]);
    // The only set leads, so its copy follows it.
    const one = addSet(load([[60, 8]]));
    expect(weights(type(one, 1, "weight", "70"))).toEqual(["70", "70"]);
    // A warm-up's copy is the first working set.
    const warm = addSet(load([[20, 10, "warmup"]]));
    expect(weights(type(warm, 1, "weight", "30"))).toEqual(["30", "20"]);
    expect(addSet([])).toHaveLength(1);
  });

  it("keeps filled sets following when the first set goes or becomes a warm-up", () => {
    let start = type(newExercise(EX_A).sets, 1, "weight", "20");
    start = type(start, 2, "weight", "80");
    const warm = changeSetType(start, keyOf(start, 1), "warmup");
    expect(weights(warm)).toEqual(["20", "80", "20"]);
    expect(weights(type(warm, 2, "weight", "85"))).toEqual(["20", "85", "85"]);
    const gone = removeSet(start, keyOf(start, 1));
    expect(weights(type(gone, 1, "weight", "85"))).toEqual(["85", "85"]);
  });

  it("keeps saved numbers that differ from the next lead", () => {
    let sets = load([
      [100, 5],
      [90, 5],
      [100, 5],
    ]);
    sets = removeSet(sets, keyOf(sets, 1));
    expect(weights(type(sets, 1, "weight", "95"))).toEqual(["95", "100"]);
  });

  it("doesn't pull filled sets along when another set joins in front", () => {
    let sets = load([
      [20, 10, "warmup"],
      [null, 5],
      [null, 5],
    ]);
    sets = type(sets, 2, "weight", "80");
    sets = changeSetType(sets, keyOf(sets, 1), "normal");
    expect(weights(type(sets, 1, "weight", "25"))).toEqual(["25", "80", "80"]);
  });

  it("lets a copy of a typed set follow that set once it leads", () => {
    let sets = type(
      load([
        [60, 8],
        [60, 8],
      ]),
      2,
      "weight",
      "50",
    );
    sets = addSet(sets);
    sets = removeSet(sets, keyOf(sets, 1));
    expect(weights(type(sets, 1, "weight", "55"))).toEqual(["55", "55"]);
  });

  it("doesn't tie a warm-up's copy to an earlier working set it differs from", () => {
    const sets = addSet(
      load([
        [80, 5],
        [20, 10, "warmup"],
      ]),
    );
    expect(sets.at(-1)?.type).toBe("normal");
    expect(weights(type(sets, 1, "weight", "85"))).toEqual(["85", "20", "20"]);
  });

  it("ties a warm-up's copy to an earlier working set it equals", () => {
    const sets = addSet(
      load([
        [80, 5],
        [80, null, "warmup"],
      ]),
    );
    const typed = type(type(sets, 1, "weight", "85"), 1, "reps", "6");
    expect(weights(typed)).toEqual(["85", "80", "85"]);
    expect(reps(typed)).toEqual(["6", "", "6"]);
  });

  it("treats copies of a typed first set like sets it filled", () => {
    let sets = type(newExercise(EX_A).sets.slice(0, 1), 1, "weight", "20");
    sets = type(addSet(addSet(sets)), 2, "weight", "80");
    sets = changeSetType(sets, keyOf(sets, 1), "warmup");
    expect(weights(type(sets, 2, "weight", "85"))).toEqual(["20", "85", "85"]);
  });

  it("hands reps on apart from weight", () => {
    let sets = type(newExercise(EX_A).sets, 1, "reps", "8");
    sets = type(type(sets, 2, "reps", "5"), 3, "weight", "40");
    sets = removeSet(sets, keyOf(sets, 1));
    sets = type(type(sets, 1, "reps", "6"), 1, "weight", "50");
    expect(reps(sets)).toEqual(["6", "6"]);
    expect(weights(sets)).toEqual(["50", "40"]);
  });

  it("saves the filled values in both units", () => {
    for (const [unit, grams] of [
      ["kg", 62_500],
      ["lb", 28_350],
    ] as const) {
      const sets = type(newExercise(EX_A).sets, 1, "weight", "62.5");
      const check = checkDraft(
        draft({ exercises: [{ ...exercise([]), sets }] }),
        unit,
      );
      expect(
        check.ok && check.exercises[0]?.sets.map((s) => s.weightG),
      ).toEqual([grams, grams, grams]);
    }
  });

  it("saves the stored grams in every set when a pound weight is typed back", () => {
    const sets = type(
      load(
        [
          [100, 5],
          [100, 5],
        ],
        "lb",
      ),
      1,
      "weight",
      "",
      "220.46",
    );
    const check = checkDraft(
      draft({ exercises: [{ ...exercise([]), sets }] }),
      "lb",
    );
    expect(check.ok && check.exercises[0]?.sets.map((s) => s.weightG)).toEqual([
      100_000, 100_000,
    ]);
  });

  it("doesn't count what follows what as a change to save", () => {
    const before = draft({
      exercises: [{ ...exercise([]), sets: load([[60, 8]]) }],
    });
    const after = draft({
      exercises: before.exercises.map((e) => ({
        ...e,
        sets: type(e.sets, 1, "weight", "6", "60"),
      })),
    });
    expect(sameDraft(before, after)).toBe(true);
  });

  it("sees no change once restored weights would save the same", () => {
    const loaded = load([
      [60, null],
      [null, null],
    ]);
    let sets = type(loaded, 1, "weight", "70", "60");
    sets = type(sets, 2, "weight", "");
    const of = (s: DraftSet[]) =>
      draft({ exercises: [{ ...exercise([]), key: "e", sets: s }] });
    expect(sameDraft(of(loaded), of(sets))).toBe(true);
    expect(sameDraft(of(loaded), of(type(sets, 2, "weight", "5")))).toBe(false);
  });

  it("keeps a filled set's own grams for when its weight is put back", () => {
    const loaded = load(
      [
        [100.001, 5],
        [90, 5],
        [100.001, 5],
      ],
      "lb",
    );
    const [first, second] = weights(loaded) as [string, string];
    let sets = type(loaded, 1, "weight", "150");
    sets = changeSetType(sets, keyOf(sets, 1), "warmup");
    sets = type(sets, 2, "weight", "120");
    sets = changeSetType(sets, keyOf(sets, 1), "normal");
    sets = type(sets, 1, "weight", first);
    sets = type(sets, 2, "weight", second);
    sets = type(sets, 3, "weight", first);
    const of = (s: DraftSet[]) =>
      draft({ exercises: [{ ...exercise([]), key: "e", sets: s }] });
    const check = checkDraft(of(sets), "lb");
    expect(check.ok && check.exercises[0]?.sets.map((s) => s.weightG)).toEqual([
      100_001, 90_000, 100_001,
    ]);
    expect(sameDraft(of(loaded), of(sets))).toBe(true);
  });
});

describe("sets with a left and a right side", () => {
  type Row = [
    left: [number, number],
    right: [number, number] | null,
    type?: string,
  ];
  const routine = (rows: Row[]) => ({
    name: "Arms",
    folderId: null,
    weekdays: [],
    notes: null,
    rightSides: rows.flatMap(([[kg, reps], right], i) =>
      right === null
        ? []
        : [
            {
              exerciseId: EX_A,
              setNumber: i + 1,
              weightG: kg * 1000,
              reps,
              rightWeightG: right[0] * 1000,
              rightReps: right[1],
            },
          ],
    ),
    exercises: [
      {
        exerciseId: EX_A,
        supersetGroup: null,
        restSeconds: null,
        notes: null,
        sets: rows.map(([[kg, reps], , type = "normal"]) => ({
          type: type as "normal",
          weightG: kg * 1000,
          reps,
          durationS: null,
          distanceM: null,
        })),
      },
    ],
  });
  const load = (rows: Row[]) =>
    draftFromRoutine(routine(rows), "kg").exercises[0]?.sets ?? [];
  const keyOf = (sets: DraftSet[], n: number) => sets[n - 1]?.key ?? "";
  const type = (
    sets: DraftSet[],
    n: number,
    column: Parameters<typeof typeInSet>[2],
    text: string,
  ) => typeInSet(sets, keyOf(sets, n), column, text);
  /** "20×8 18×7" for a split set, "20×8" for an even one. */
  const shown = (sets: DraftSet[]) =>
    sets.map((s) =>
      [
        `${s.weight}×${s.reps}`,
        ...(s.split ? [`${s.rightWeight}×${s.rightReps}`] : []),
      ].join(" "),
    );
  const saved = (sets: DraftSet[], unit: "kg" | "lb" = "kg") => {
    const check = checkDraft(
      draft({ exercises: [{ ...exercise([]), exerciseId: EX_A, sets }] }),
      unit,
    );
    if (!check.ok) throw new Error(JSON.stringify(check.problems));
    return check.rightSides;
  };

  it("loads and saves them unchanged, in kg and lb", () => {
    const rows: Row[] = [
      [[20, 8], null],
      [
        [20, 8],
        [17.5, 6],
      ],
      [
        [15, 8],
        [15, 8],
      ],
    ];
    const given = routine(rows);
    for (const unit of ["kg", "lb"] as const) {
      const d = draftFromRoutine(given, unit);
      const check = checkDraft(d, unit);
      expect(check.ok && check.rightSides).toEqual(given.rightSides);
      expect(check.ok && check.exercises).toEqual(given.exercises);
      expect(sameDraft(d, draftFromRoutine(given, unit))).toBe(true);
    }
    expect(shown(load(rows))).toEqual(["20×8", "20×8 17.5×6", "15×8 15×8"]);
  });

  it("splits a set and the later ones with the same numbers, and joins them again", () => {
    let sets = load([
      [[20, 8], null],
      [[22.5, 6], null],
      [[10, 12], null, "drop"],
      [[25, 4], null],
    ]);
    sets = splitSets(sets, keyOf(sets, 2), true);
    expect(shown(sets)).toEqual([
      "20×8",
      "22.5×6 22.5×6",
      "10×12",
      "25×4 25×4",
    ]);
    expect(saved(sets).map((r) => r.setNumber)).toEqual([2, 4]);
    sets = type(sets, 2, "rightWeight", "20");
    sets = splitSets(sets, keyOf(sets, 4), false);
    expect(shown(sets)).toEqual(["20×8", "22.5×6 20×6", "10×12", "25×4"]);
    sets = splitSets(sets, keyOf(sets, 1), false);
    expect(shown(sets)).toEqual(["20×8", "22.5×6", "10×12", "25×4"]);
    expect(saved(sets)).toEqual([]);
  });

  it("brings back what the right had when you split a joined set again", () => {
    let sets = load([
      [
        [20, 8],
        [18, 7],
      ],
      [
        [20, 8],
        [18, 7],
      ],
      [
        [25, 4],
        [25, 4],
      ],
    ]);
    const before = sets;
    sets = planFor(sets, "once");
    expect(shown(sets)).toEqual(["20×8", "20×8", "25×4"]);
    expect(saved(sets)).toEqual([]);
    // Set 3 had the same on both sides, so joining dropped nothing there.
    expect([0, 1, 2].map((i) => keptLeft(sets, i))).toEqual([
      true,
      true,
      false,
    ]);
    // Another even answer keeps what the first one remembered.
    sets = planFor(planFor(sets, "each"), "leftRight");
    expect(shown(sets)).toEqual(shown(before));
    expect(keptLeft(sets)).toBe(false);
    // They follow the first set's right side as before.
    sets = type(sets, 1, "rightWeight", "17");
    expect(shown(sets)).toEqual(["20×8 17×7", "20×8 17×7", "25×4 25×4"]);
  });

  it("brings back only the right's own numbers after you change the left", () => {
    const joined = planFor(
      load([
        [
          [20, 8],
          [20, 6],
        ],
        [
          [20, 8],
          [20, 6],
        ],
        [
          [20, 8],
          [17, 6],
        ],
      ]),
      "once",
    );
    const sets = planFor(type(joined, 1, "weight", "25"), "leftRight");
    // The right's weight only copied the left, except in set 3.
    expect(shown(sets)).toEqual(["25×8 25×6", "25×8 25×6", "25×8 17×6"]);
    // And it still follows.
    expect(shown(type(sets, 1, "weight", "30"))).toEqual([
      "30×8 30×6",
      "30×8 30×6",
      "30×8 17×6",
    ]);
  });

  it("brings back the right's numbers after another set became the first", () => {
    const uneven: [[number, number], [number, number]] = [
      [20, 8],
      [20, 6],
    ];
    const joined = (sets: DraftSet[], n: number) =>
      splitSets(sets, keyOf(sets, n), false);
    const three = joined(load([uneven, uneven, uneven]), 1);
    for (const to of ["warmup", "failure"]) {
      const sets = changeSetType(three, keyOf(three, 1), to);
      const split = splitSets(sets, keyOf(sets, 1), true);
      expect(shown(split)).toEqual(Array(3).fill("20×8 20×6"));
      // Set 3 goes along with set 2 now.
      expect(shown(type(split, 2, "rightReps", "5"))).toEqual([
        "20×8 20×6",
        "20×8 20×5",
        "20×8 20×5",
      ]);
    }
    const dropped = changeSetType(three, keyOf(three, 1), "drop");
    expect(shown(planFor(dropped, "leftRight"))).toEqual([
      "20×8",
      "20×8 20×6",
      "20×8 20×6",
    ]);
    const removed = removeSet(three, keyOf(three, 1));
    expect(shown(planFor(removed, "leftRight"))).toEqual([
      "20×8 20×6",
      "20×8 20×6",
    ]);
    // A side that was even stays even if you change the left.
    expect(
      shown(planFor(type(removed, 1, "weight", "25"), "leftRight")),
    ).toEqual(["25×8 25×6", "25×8 25×6"]);
  });

  it("brings back the right's numbers when the first set stays joined", () => {
    const uneven: [[number, number], [number, number]] = [
      [20, 8],
      [18, 6],
    ];
    const joined = planFor(load([uneven, uneven, uneven]), "once");
    const from2 = splitSets(joined, keyOf(joined, 2), true);
    expect(shown(from2)).toEqual(["20×8", "20×8 18×6", "20×8 18×6"]);
    expect(shown(splitSets(joined, keyOf(joined, 3), true))).toEqual([
      "20×8",
      "20×8",
      "20×8 18×6",
    ]);
    expect(shown(planFor(from2, "leftRight"))).toEqual(
      Array(3).fill("20×8 18×6"),
    );
    // The first set's left doesn't overwrite them.
    expect(shown(type(from2, 1, "reps", "9"))).toEqual([
      "20×9",
      "20×9 18×6",
      "20×9 18×6",
    ]);
  });

  it("gives a set added while joined the right side of the one it copies", () => {
    const uneven: [[number, number], [number, number]] = [
      [20, 8],
      [18, 6],
    ];
    for (const n of [1, 3]) {
      const sets = addSet(planFor(load(Array(n).fill(uneven)), "once"));
      const split = planFor(sets, "leftRight");
      expect(shown(split)).toEqual(Array(n + 1).fill("20×8 18×6"));
      // It follows the first set's, as the others do.
      expect(shown(type(split, 1, "rightReps", "5"))).toEqual(
        Array(n + 1).fill("20×8 18×5"),
      );
    }
  });

  it("never takes the right's numbers from a set it didn't go along with", () => {
    let sets = load([
      [[10, 10], null, "warmup"],
      [
        [20, 8],
        [20, 6],
      ],
      [
        [20, 8],
        [20, 6],
      ],
    ]);
    sets = splitSets(sets, keyOf(sets, 2), false);
    sets = changeSetType(sets, keyOf(sets, 2), "warmup");
    sets = splitSets(sets, keyOf(sets, 2), true);
    expect(shown(sets)).toEqual(["10×10", "20×8 20×6", "20×8 20×6"]);
  });

  it("doesn't call a joined set a change of its own", () => {
    const even = load([[[20, 8], null]]);
    const joined = planFor(planFor(even, "leftRight"), "once");
    const draft = (sets: DraftSet[]) => ({
      ...EMPTY_DRAFT,
      exercises: [{ ...newExercise(EX_A), sets }],
    });
    expect(sameDraft(draft(even), draft(joined))).toBe(true);
    const typed = type(planFor(even, "leftRight"), 1, "rightWeight", "15");
    expect(sameDraft(draft(even), draft(planFor(typed, "once")))).toBe(true);
  });

  it("fills the right from the left until the right has its own numbers", () => {
    let sets = newExercise(EX_A).sets;
    sets = splitSets(sets, keyOf(sets, 1), true);
    for (const text of ["2", "20"]) sets = type(sets, 1, "weight", text);
    sets = type(sets, 1, "reps", "8");
    expect(shown(sets)).toEqual(Array(3).fill("20×8 20×8"));
    sets = type(sets, 1, "rightWeight", "18");
    expect(shown(sets)).toEqual(Array(3).fill("20×8 18×8"));
    sets = type(sets, 1, "weight", "22");
    expect(shown(sets)).toEqual(Array(3).fill("22×8 18×8"));
    // A later set's left fills nothing.
    sets = type(sets, 2, "weight", "25");
    expect(shown(sets)).toEqual(["22×8 18×8", "25×8 18×8", "22×8 18×8"]);
  });

  it("fills both sides of later sets from an even first one", () => {
    let sets = newExercise(EX_A).sets;
    sets = splitSets(sets, keyOf(sets, 2), true);
    sets = type(sets, 1, "weight", "20");
    expect(shown(sets)).toEqual(["20×", "20× 20×", "20× 20×"]);
  });

  it("leaves a right side that differs alone, also once its set leads", () => {
    let sets = load([
      [
        [20, 8],
        [18, 8],
      ],
      [
        [20, 8],
        [18, 8],
      ],
    ]);
    expect(shown(type(sets, 1, "weight", "22"))).toEqual([
      "22×8 18×8",
      "22×8 18×8",
    ]);
    sets = type(sets, 1, "rightWeight", "16");
    sets = removeSet(sets, keyOf(sets, 1));
    expect(shown(type(sets, 1, "weight", "22"))).toEqual(["22×8 16×8"]);
  });

  it("copies both sides to an added set", () => {
    let sets = addSet(
      load([
        [
          [20, 8],
          [18, 7],
        ],
      ]),
    );
    expect(shown(sets)).toEqual(["20×8 18×7", "20×8 18×7"]);
    sets = type(sets, 1, "rightReps", "6");
    expect(shown(sets)).toEqual(["20×8 18×6", "20×8 18×6"]);
  });

  it("joins a set that becomes a drop, and reads a planned drop as even", () => {
    const sets = load([
      [
        [20, 8],
        [18, 7],
      ],
    ]);
    const drop = changeSetType(sets, keyOf(sets, 1), "drop");
    expect(shown(drop)).toEqual(["20×8"]);
    expect(saved(drop)).toEqual([]);
    expect(shown(splitSets(drop, keyOf(drop, 1), true))).toEqual(["20×8"]);
    expect(shown(load([[[20, 8], [18, 7], "drop"]]))).toEqual(["20×8"]);
  });

  it("points at the side a problem is on, and sees a changed right as a change", () => {
    const d = draftFromRoutine(
      routine([
        [
          [20, 8],
          [18, 7],
        ],
      ]),
      "kg",
    );
    const e = d.exercises[0] as DraftExercise;
    const edit = (column: "rightWeight" | "rightReps", text: string) => ({
      ...d,
      exercises: [{ ...e, sets: type(e.sets, 1, column, text) }],
    });
    for (const [column, text] of [
      ["rightWeight", "x"],
      ["rightWeight", "2000"],
      ["rightReps", "1.5"],
      ["rightReps", "5000"],
    ] as const) {
      const check = checkDraft(edit(column, text), "kg");
      expect(!check.ok && check.problems.map((p) => p.field)).toEqual([
        expect.objectContaining({ kind: "set", column }),
      ]);
    }
    expect(changedFields(d, edit("rightReps", "6")).exercises).toBe(true);
    expect(changedFields(d, edit("rightReps", "7")).exercises).toBe(false);
  });
});
