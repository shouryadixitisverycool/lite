import { describe, expect, it } from "vitest";
import {
  hevyCustomExerciseId,
  hevyExerciseEntryId,
  hevySetId,
  hevyWorkoutId,
  NS_HEVY,
} from "../protocol/ids.ts";
import { cleanText, kindFromRow, mapSetType, parseNumber } from "./fields.ts";
import { customExerciseIdFor, groupHevyRows } from "./group.ts";
import { hevyRow } from "./testing.ts";
import { parseHevyTimestamp } from "./time.ts";
import type { HevyCsvRow } from "./types.ts";

const USER = "0193c8a1-0000-7000-8000-00000000abcd";
const UTC = { userId: USER, timeZone: "UTC" };

// Computed independently with Python's uuid.uuid5 (see the PR description).
// If one of these changes, every imported row on every server changes ID and
// re-importing duplicates history. Never update them to make a test pass.
const GOLDEN = {
  workout0: "36abfdd9-cb39-5482-ad54-a1b54120e1b6",
  workout1: "b482b511-c8bb-566b-95c0-5dd5c6f876bf",
  workoutUntrimmed: "653ed016-902a-551b-ab6b-ea4760b77a5e",
  workoutUnicode: "f84c310a-00f7-5253-9703-e452b235eec6",
  entry0: "a8161058-7634-50f7-aba5-47c44ebd0457",
  entry2: "cbc468ec-0a37-56a4-9c4f-6a218a65e314",
  set0: "d7cd19b0-6528-5a44-9a6d-3b640eb66193",
  set0dup1: "b25fa347-3268-51ae-bbd4-3d71ada76a2d",
  set0dup2: "12e1cd4b-da96-59c0-8dcb-6bd951d79ca3",
  setUntrimmed: "98505193-8fbb-52cb-8afb-f5c97dd024a4",
  custom: "6acfd143-905a-504d-be21-5fc6ea8beb82",
  customUntrimmed: "6c4ac60c-bc70-50d1-a02e-edf065a27803",
};

describe("Hevy deterministic IDs: golden vectors", () => {
  it("pins NS_HEVY", () => {
    expect(NS_HEVY).toBe("7d3e9a14-5c2b-4f86-a1d4-9b6c3e8f2a02");
  });

  it("matches the vectors for every row kind", () => {
    const w0 = hevyWorkoutId(USER, "2024-01-15 07:30:00", "Push Day", 0);
    expect(w0).toBe(GOLDEN.workout0);
    expect(hevyWorkoutId(USER, "2024-01-15 07:30:00", "Push Day", 1)).toBe(
      GOLDEN.workout1,
    );
    expect(hevyWorkoutId(USER, "15 Jan 2024, 07:30", " Leg Day  ", 0)).toBe(
      GOLDEN.workoutUntrimmed,
    );
    expect(hevyWorkoutId(USER, "2024-03-01 18:00:00", "Grüße 💪", 0)).toBe(
      GOLDEN.workoutUnicode,
    );
    const e0 = hevyExerciseEntryId(w0, 0);
    expect(e0).toBe(GOLDEN.entry0);
    expect(hevyExerciseEntryId(w0, 2)).toBe(GOLDEN.entry2);
    expect(hevySetId(e0, "0")).toBe(GOLDEN.set0);
    expect(hevySetId(e0, "0", 1)).toBe(GOLDEN.set0dup1);
    expect(hevySetId(e0, "0", 2)).toBe(GOLDEN.set0dup2);
    expect(hevySetId(e0, " 1 ")).toBe(GOLDEN.setUntrimmed);
    expect(hevyCustomExerciseId(USER, "Bench Press (Barbell)")).toBe(
      GOLDEN.custom,
    );
    expect(hevyCustomExerciseId(USER, " Cable Fly ")).toBe(
      GOLDEN.customUntrimmed,
    );
  });

  it("lowercases the user ID before hashing", () => {
    expect(
      hevyWorkoutId(USER.toUpperCase(), "2024-01-15 07:30:00", "Push Day", 0),
    ).toBe(GOLDEN.workout0);
    expect(
      customExerciseIdFor(USER.toUpperCase(), "Bench Press (Barbell)"),
    ).toBe(GOLDEN.custom);
  });

  it("assigns the golden IDs when grouping, from raw untrimmed strings", async () => {
    const grouped = await groupHevyRows(
      [
        hevyRow({ set_index: "0" }),
        hevyRow({ set_index: "0" }),
        hevyRow({ set_index: "0" }),
        hevyRow({ set_index: " 1 " }),
      ],
      { userId: USER.toUpperCase(), timeZone: "UTC" },
    );
    const w = grouped.workouts[0];
    expect(w?.id).toBe(GOLDEN.workout0);
    expect(w?.entries[0]?.id).toBe(GOLDEN.entry0);
    expect(w?.entries[0]?.sets.map((s) => s.id)).toEqual([
      GOLDEN.set0,
      GOLDEN.set0dup1,
      GOLDEN.set0dup2,
      GOLDEN.setUntrimmed,
    ]);
    expect(w?.entries[0]?.sets.map((s) => s.position)).toEqual([0, 1, 2, 3]);

    const untrimmed = await groupHevyRows(
      [hevyRow({ title: " Leg Day  ", start_time: "15 Jan 2024, 07:30" })],
      UTC,
    );
    expect(untrimmed.workouts[0]?.id).toBe(GOLDEN.workoutUntrimmed);
    expect(untrimmed.workouts[0]?.title).toBe("Leg Day");
  });
});

describe("groupHevyRows", () => {
  it("splits workouts on (title, start_time) and numbers repeats by occurrence", async () => {
    const a = { title: "Push Day", start_time: "2024-01-15 07:30:00" };
    const b = { title: "Pull Day", start_time: "2024-01-16 07:30:00" };
    const grouped = await groupHevyRows(
      [
        hevyRow({ ...a, set_index: "0" }),
        hevyRow({ ...a, set_index: "1" }),
        hevyRow({ ...b }),
        hevyRow({ ...a, set_index: "0" }),
        hevyRow({ ...b }),
        hevyRow({ ...a, set_index: "0" }),
      ],
      UTC,
    );
    expect(
      grouped.workouts.map((w) => [w.rawTitle, w.occurrence, w.fileOrder]),
    ).toEqual([
      ["Push Day", 0, 0],
      ["Pull Day", 0, 1],
      ["Push Day", 1, 2],
      ["Pull Day", 1, 3],
      ["Push Day", 2, 4],
    ]);
    expect(grouped.workouts[0]?.id).toBe(GOLDEN.workout0);
    expect(grouped.workouts[2]?.id).toBe(GOLDEN.workout1);
    expect(grouped.rowCount).toBe(6);
  });

  it("treats the same title with a different start_time, or vice versa, as different workouts", async () => {
    const grouped = await groupHevyRows(
      [
        hevyRow({ title: "A", start_time: "2024-01-15 07:30:00" }),
        hevyRow({ title: "A ", start_time: "2024-01-15 07:30:00" }),
        hevyRow({ title: "A", start_time: "2024-01-15 07:30" }),
      ],
      UTC,
    );
    expect(grouped.workouts).toHaveLength(3);
    expect(new Set(grouped.workouts.map((w) => w.id)).size).toBe(3);
    expect(grouped.workouts.map((w) => w.occurrence)).toEqual([0, 0, 0]);
  });

  it("does not confuse workouts whose title and start_time join to the same string", async () => {
    const grouped = await groupHevyRows(
      [
        hevyRow({ title: "b,c", start_time: "a" }),
        hevyRow({ title: "c", start_time: "a,b" }),
      ],
      UTC,
    );
    expect(grouped.workouts).toHaveLength(2);
  });

  it("starts a new entry when exercise_title or superset_id changes: bench, rows, bench is three entries", async () => {
    const grouped = await groupHevyRows(
      [
        hevyRow({ exercise_title: "Bench", set_index: "0" }),
        hevyRow({ exercise_title: "Bench", set_index: "1" }),
        hevyRow({ exercise_title: "Row", set_index: "0" }),
        hevyRow({ exercise_title: "Bench", set_index: "0" }),
        hevyRow({ exercise_title: "Bench", superset_id: "7", set_index: "1" }),
      ],
      UTC,
    );
    const entries = grouped.workouts[0]?.entries ?? [];
    expect(
      entries.map((e) => [e.rawExerciseTitle, e.index, e.sets.length]),
    ).toEqual([
      ["Bench", 0, 2],
      ["Row", 1, 1],
      ["Bench", 2, 1],
      ["Bench", 3, 1],
    ]);
    // Same set_index in different entries is not a duplicate.
    expect(entries[0]?.sets[0]?.idName).toBe("0");
    expect(entries[2]?.sets[0]?.idName).toBe("0");
    expect(new Set(entries.map((e) => e.id)).size).toBe(4);
  });

  it("numbers superset groups by first appearance in each workout, empty is null", async () => {
    const grouped = await groupHevyRows(
      [
        hevyRow({ exercise_title: "A", superset_id: "" }),
        hevyRow({ exercise_title: "B", superset_id: "42" }),
        hevyRow({ exercise_title: "C", superset_id: "42" }),
        hevyRow({ exercise_title: "D", superset_id: "3" }),
        hevyRow({ exercise_title: "E", superset_id: "  " }),
        hevyRow({ exercise_title: "F", superset_id: "42" }),
        hevyRow({ title: "Other", exercise_title: "A", superset_id: "3" }),
      ],
      UTC,
    );
    expect(grouped.workouts[0]?.entries.map((e) => e.supersetGroup)).toEqual([
      null,
      0,
      0,
      1,
      null,
      0,
    ]);
    expect(grouped.workouts[1]?.entries.map((e) => e.supersetGroup)).toEqual([
      0,
    ]);
  });

  it("gives a duplicate set_index the next free #k, even when a raw value looks like a suffix", async () => {
    const grouped = await groupHevyRows(
      [
        hevyRow({ set_index: "1" }),
        hevyRow({ set_index: "1#1" }),
        hevyRow({ set_index: "1" }),
        hevyRow({ set_index: "1" }),
        hevyRow({ set_index: "" }),
        hevyRow({ set_index: "" }),
      ],
      UTC,
    );
    const sets = grouped.workouts[0]?.entries[0]?.sets ?? [];
    expect(sets.map((s) => s.idName)).toEqual([
      "1",
      "1#1",
      "1#2",
      "1#3",
      "",
      "#1",
    ]);
    expect(new Set(sets.map((s) => s.id)).size).toBe(6);
  });

  it("maps fields per the table", async () => {
    const grouped = await groupHevyRows(
      [
        hevyRow({
          title: "   ",
          description: "  notes \u0000here  ",
          end_time: "",
          exercise_notes: "",
          set_type: "dropset",
          weight_kg: "102.5",
          reps: "8.0",
          rpe: "8.3",
        }),
        hevyRow({
          title: "   ",
          set_index: "1",
          set_type: "superset-ish",
          weight_kg: "",
          weight_lbs: "225",
          reps: "abc",
          distance_km: "",
          distance_miles: "1",
          duration_seconds: "90.4",
          rpe: "11",
        }),
        hevyRow({
          title: "   ",
          set_index: "2",
          set_type: " Warmup ",
          weight_kg: "5000",
          reps: "-3",
          duration_seconds: "1e9",
          rpe: "0.8",
        }),
      ],
      UTC,
    );
    const w = grouped.workouts[0];
    expect(w?.title).toBe("Workout");
    expect(w?.notes).toBe("notes here");
    expect(w?.startedAtMs).toBe(Date.UTC(2024, 0, 15, 7, 30));
    expect(w?.finishedAtMs).toBe(w?.startedAtMs);
    const sets = w?.entries[0]?.sets ?? [];
    expect(sets[0]).toMatchObject({
      type: "drop",
      weightG: 102_500,
      reps: 8,
      rpe: 8.5,
      durationS: null,
      distanceM: null,
    });
    expect(sets[1]).toMatchObject({
      type: "normal",
      weightG: 102_058,
      reps: null,
      distanceM: 1609,
      durationS: 90,
      rpe: null,
    });
    expect(sets[2]).toMatchObject({
      type: "warmup",
      weightG: 1_000_000,
      reps: 0,
      durationS: 86_400,
      rpe: 1,
    });
  });

  it("cuts long text without splitting a surrogate pair and marks unparseable start_time", async () => {
    const long = `${"x".repeat(99)}💪tail`;
    const grouped = await groupHevyRows(
      [
        hevyRow({ title: long }),
        hevyRow({ title: "Bad", start_time: "yesterday" }),
        hevyRow({ title: "Feb 30", start_time: "2024-02-30 10:00:00" }),
      ],
      UTC,
    );
    expect(grouped.workouts[0]?.title).toBe("x".repeat(99));
    expect(grouped.workouts[1]?.id).toBeNull();
    expect(grouped.workouts[2]?.id).toBeNull();
  });

  it("uses the start when end_time is before it", async () => {
    const grouped = await groupHevyRows(
      [hevyRow({ end_time: "2024-01-15 06:00:00" })],
      UTC,
    );
    expect(grouped.workouts[0]?.finishedAtMs).toBe(
      grouped.workouts[0]?.startedAtMs,
    );
  });

  it("picks a custom exercise kind from the first row with any number, file-wide", async () => {
    const t = (exercise_title: string, o: Partial<HevyCsvRow>) =>
      hevyRow({
        exercise_title,
        weight_kg: "",
        reps: "",
        duration_seconds: "",
        distance_km: "",
        ...o,
      });
    const grouped = await groupHevyRows(
      [
        t("Run", {}),
        t("Run", { distance_km: "5", duration_seconds: "1500" }),
        t("Plank", { duration_seconds: "60" }),
        t("Carry", { weight_kg: "20", duration_seconds: "60" }),
        t("Pullup", { reps: "10" }),
        t("Pullup", { weight_kg: "10", reps: "5" }),
        t("Ghost", {}),
        t("Sled", { weight_kg: "50" }),
        t("Hang", { reps: "3", duration_seconds: "30" }),
      ],
      UTC,
    );
    expect(Object.fromEntries(grouped.kindByExerciseTitle)).toEqual({
      Run: "distanceDuration",
      Plank: "duration",
      Carry: "weightDuration",
      Pullup: "repsOnly",
      Ghost: "weightReps",
      Sled: "weightReps",
      Hang: "repsOnly",
    });
  });

  it("reads help from the word assisted in a title", async () => {
    const t = (exercise_title: string, o: Partial<HevyCsvRow> = {}) =>
      hevyRow({ exercise_title, ...o });
    const { kindByExerciseTitle } = await groupHevyRows(
      [
        t("Pull Up (Assisted)"),
        t("Assisted Dip", { weight_kg: "" }),
        t("Unassisted Dip"),
        t("Non-Assisted Dip"),
        t("Assisted Stretch", {
          weight_kg: "",
          reps: "",
          duration_seconds: "30",
        }),
      ],
      UTC,
    );
    expect(Object.fromEntries(kindByExerciseTitle)).toEqual({
      "Pull Up (Assisted)": "assistedBodyweight",
      "Assisted Dip": "assistedBodyweight",
      "Unassisted Dip": "weightReps",
      "Non-Assisted Dip": "weightReps",
      "Assisted Stretch": "duration",
    });
  });

  it("takes the custom kind from the oldest workout, whatever the row order", async () => {
    const t = (start_time: string, o: Partial<HevyCsvRow>) =>
      hevyRow({
        title: start_time,
        start_time,
        exercise_title: "Plank",
        weight_kg: "",
        reps: "",
        duration_seconds: "",
        ...o,
      });
    const newestFirst = [
      t("2024-03-01 10:00", { weight_kg: "10", reps: "5" }),
      t("2024-02-01 10:00", {}),
      t("2024-01-01 10:00", { duration_seconds: "60" }),
      t("not a date", { reps: "3" }),
    ];
    for (const rows of [newestFirst, [...newestFirst].reverse()]) {
      const grouped = await groupHevyRows(rows, UTC);
      expect(grouped.kindByExerciseTitle.get("Plank")).toBe("duration");
    }
  });

  it("reads an end time in the repeated hour as the second pass when the first is before the start", async () => {
    const grouped = await groupHevyRows(
      [
        hevyRow({
          start_time: "2024-11-03 01:45",
          end_time: "2024-11-03 01:15",
        }),
      ],
      { userId: USER, timeZone: "America/New_York" },
    );
    const w = grouped.workouts[0];
    expect(w?.startedAtMs).toBe(Date.UTC(2024, 10, 3, 5, 45));
    // Second 01:15 is EST (UTC-5).
    expect(w?.finishedAtMs).toBe(Date.UTC(2024, 10, 3, 6, 15));
  });

  it("drops the second of two parseable workouts whose names collide", async () => {
    const grouped = await groupHevyRows(
      [
        hevyRow({ title: "Push", start_time: "2024-01-15 07:30:00" }),
        hevyRow({ title: "00:Push", start_time: "2024-01-15 07:30" }),
      ],
      UTC,
    );
    expect(grouped.workouts[0]?.id).not.toBeNull();
    expect(grouped.workouts[1]?.startedAtMs).not.toBeNull();
    expect(grouped.workouts[1]?.id).toBeNull();
  });

  it("reads async iterables", async () => {
    async function* rows() {
      yield hevyRow();
      yield hevyRow({ set_index: "1" });
    }
    const grouped = await groupHevyRows(rows(), UTC);
    expect(grouped.workouts[0]?.entries[0]?.sets).toHaveLength(2);
  });
});

describe("field helpers", () => {
  it("parses numbers strictly", () => {
    expect(parseNumber("")).toBeNull();
    expect(parseNumber("  ")).toBeNull();
    expect(parseNumber("0x10")).toBeNull();
    expect(parseNumber("Infinity")).toBeNull();
    expect(parseNumber("12,5")).toBe(12.5);
    expect(parseNumber("1,000")).toBeNull();
    expect(parseNumber(" 8.0 ")).toBe(8);
    expect(parseNumber(".5")).toBe(0.5);
    expect(parseNumber("-2")).toBe(-2);
  });

  it("maps set types without reading inherited properties", () => {
    for (const raw of [
      "constructor",
      "__proto__",
      "toString",
      "hasOwnProperty",
    ]) {
      expect(mapSetType(raw)).toBe("normal");
    }
    expect(mapSetType(" DropSet ")).toBe("drop");
  });

  it("cleans text", () => {
    expect(cleanText("  hi  ", 100)).toBe("hi");
    expect(cleanText("\u0000", 100)).toBeNull();
    expect(cleanText("abc   def", 4)).toBe("abc");
    expect(cleanText("💪", 1)).toBeNull();
  });

  it("finds no kind in a row without numbers", () => {
    expect(
      kindFromRow(hevyRow({ weight_kg: "", reps: "", rpe: "9" })),
    ).toBeNull();
  });
});

describe("parseHevyTimestamp", () => {
  it("reads local time in the given zone", () => {
    expect(parseHevyTimestamp("2024-07-01 09:00:00", "Europe/London")).toBe(
      Date.UTC(2024, 6, 1, 8, 0),
    );
    expect(parseHevyTimestamp("2024-01-01 09:00", "Europe/London")).toBe(
      Date.UTC(2024, 0, 1, 9, 0),
    );
    expect(parseHevyTimestamp("2024-01-01 09:00", "Asia/Kolkata")).toBe(
      Date.UTC(2024, 0, 1, 3, 30),
    );
    expect(parseHevyTimestamp("1 Jan 2024, 09:00", "America/New_York")).toBe(
      Date.UTC(2024, 0, 1, 14, 0),
    );
  });

  it("honors an explicit offset", () => {
    expect(
      parseHevyTimestamp("2024-01-01T09:00:00+02:00", "America/New_York"),
    ).toBe(Date.UTC(2024, 0, 1, 7, 0));
    expect(parseHevyTimestamp("2024-01-01T09:00:00.250Z", "Asia/Tokyo")).toBe(
      Date.UTC(2024, 0, 1, 9, 0, 0, 250),
    );
  });

  it("moves a time in the spring-forward gap past the gap", () => {
    // 2024-03-10 02:30 doesn't exist in New York; it reads as 03:30 EDT.
    expect(parseHevyTimestamp("2024-03-10 02:30", "America/New_York")).toBe(
      Date.UTC(2024, 2, 10, 7, 30),
    );
  });

  it("takes the first of two repeated times when clocks go back", () => {
    // 2024-11-03 01:30 happens twice in New York; the first is EDT (UTC-4).
    expect(parseHevyTimestamp("2024-11-03 01:30", "America/New_York")).toBe(
      Date.UTC(2024, 10, 3, 5, 30),
    );
  });

  it("rejects garbage", () => {
    expect(parseHevyTimestamp("", "UTC")).toBeNull();
    expect(parseHevyTimestamp("2024-13-01 10:00", "UTC")).toBeNull();
    expect(parseHevyTimestamp("2024-01-01 24:00", "UTC")).toBeNull();
    expect(parseHevyTimestamp("1 Foo 2024, 10:00", "UTC")).toBeNull();
    expect(parseHevyTimestamp("1969-12-31 10:00", "UTC")).toBeNull();
  });

  it("throws on an unknown zone", async () => {
    const { prepareHevyImport } = await import("./ingest.ts");
    await expect(
      prepareHevyImport([], {
        store: { transaction: async () => undefined as never },
        userId: USER,
        timeZone: "Mars/Olympus",
        mapExercise: () => null,
        computePrKinds: () => [],
        recomputePrKinds: () => [],
      }),
    ).rejects.toThrow(RangeError);
  });
});
