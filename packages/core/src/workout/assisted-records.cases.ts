import type { PrKind } from "../protocol/types.ts";

/** One side: kilos on the signed line, help below zero, then reps. */
export type CaseLift = readonly [kg: number | null, reps: number];

export interface CaseSet {
  lift: CaseLift;
  /** The right side of a split set. `lift` is then the left one. */
  right?: CaseLift;
  warmup?: true;
  records: readonly PrKind[];
}

export interface RecordCase {
  name: string;
  /** Workouts from oldest to newest, each with its sets in the order they were logged. */
  workouts: readonly (readonly CaseSet[])[];
}

const set = (
  kg: number | null,
  reps: number,
  ...records: PrKind[]
): CaseSet => ({ lift: [kg, reps], records });

/**
 * What an assisted exercise's sets earn. The TypeScript rules and the SQL ones
 * both run every case, so they can't drift apart.
 */
export const ASSISTED_RECORD_CASES: readonly RecordCase[] = [
  {
    name: "more help is no record",
    workouts: [[set(-20, 8)], [set(-30, 8)]],
  },
  {
    name: "less help is a weight record, and nothing else",
    workouts: [[set(-30, 8)], [set(-20, 8, "weight")]],
  },
  {
    name: "less help is a weight record even with fewer reps",
    workouts: [[set(-30, 8)], [set(-20, 5, "weight")]],
  },
  {
    name: "more reps with more help is no record",
    workouts: [[set(-20, 8)], [set(-30, 12)]],
  },
  {
    name: "more reps with the same help is a reps record",
    workouts: [[set(-20, 8)], [set(-20, 9, "reps")]],
  },
  {
    name: "the same reps with the same help is no record",
    workouts: [[set(-20, 8)], [set(-20, 8)]],
  },
  {
    name: "reps with more help don't stand in the way of a reps record",
    workouts: [[set(-30, 12)], [set(-20, 8, "weight")], [set(-20, 9, "reps")]],
  },
  {
    name: "more reps than any set with the same or less help is a reps record",
    workouts: [
      [set(-30, 8)],
      [set(-20, 10, "weight")],
      [set(-30, 9)],
      [set(-30, 11, "reps")],
    ],
  },
  {
    name: "the first set with a thicker band is no record, and beating it is",
    workouts: [[set(-20, 8)], [set(-30, 12)], [set(-30, 13, "reps")]],
  },
  {
    name: "help, then none, then added weight is one line",
    workouts: [
      [set(-30, 8)],
      [set(-20, 8, "weight")],
      [set(null, 5, "weight")],
      [set(0, 6, "reps")],
      [set(5, 3, "weight")],
      [set(5, 4, "oneRm", "volume")],
      [set(-10, 5)],
    ],
  },
  {
    name: "sets in one workout count in the order they were logged",
    workouts: [
      [set(-30, 8), set(-20, 8, "weight"), set(-25, 8), set(-20, 9, "reps")],
    ],
  },
  {
    name: "the first added weight is a record after sets without help",
    workouts: [[set(null, 8)], [set(5, 5, "weight")]],
  },
  {
    name: "help after sets without it is no record",
    workouts: [[set(null, 10)], [set(-20, 15)], [set(-20, 16, "reps")]],
  },
  {
    name: "a warm-up neither earns nor sets a record",
    workouts: [
      [set(-30, 8)],
      [{ lift: [-10, 12], warmup: true, records: [] }],
      [set(-20, 8, "weight")],
    ],
  },
  {
    name: "a set without reps isn't on the line until it has added weight",
    workouts: [
      [set(-20, 8)],
      [set(null, 0)],
      [set(-10, 0)],
      [set(-15, 8, "weight")],
    ],
  },
  {
    name: "a split set counts from the side with less help",
    workouts: [
      [{ lift: [-30, 8], right: [-20, 8], records: [] }],
      [set(-20, 8)],
      [{ lift: [-15, 6], right: [-25, 8], records: ["weight"] }],
    ],
  },
  {
    name: "either side of a split set can hold the reps record",
    workouts: [
      [set(-20, 8)],
      [{ lift: [-20, 7], right: [-30, 12], records: [] }],
      [{ lift: [-30, 13], right: [-10, 13], records: ["weight", "reps"] }],
    ],
  },
  {
    name: "the best reps with some help come from either side of any set",
    workouts: [
      [set(-20, 10), { lift: [-30, 6], right: [-20, 8], records: [] }],
      [set(-30, 5), set(-20, 9)],
    ],
  },
];

/** Exercises that aren't assisted keep the rules they had, whatever the sign. */
export const OTHER_RECORD_CASES: readonly RecordCase[] = [
  {
    name: "a first added weight has nothing to beat",
    workouts: [
      [set(null, 8)],
      [set(5, 5)],
      [set(10, 5, "weight", "oneRm", "volume")],
    ],
  },
  {
    name: "a weight below zero is no record, and its reps count as they did",
    workouts: [[set(-20, 8)], [set(-10, 8)], [set(-30, 9, "reps")]],
  },
];
