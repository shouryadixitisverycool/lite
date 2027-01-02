import { LIBRARY_EXERCISES, type SelfWorkoutSummary } from "@lite/core";
import { describe, expect, it } from "vitest";
import {
  bestText,
  byMonth,
  nearestMonth,
  type SetRow,
  topOfMonth,
  trainedOf,
} from "./trained";

const idOf = (name: string) => {
  const found = LIBRARY_EXERCISES.find((e) => e.name === name);
  if (!found) throw new Error(name);
  return found.id;
};
const SQUAT = idOf("Barbell Squat");
const PLANK = idOf("Plank");
const workout = (id: string, month: number, day: number) =>
  ({
    id,
    title: id,
    startedAt: new Date(2026, month - 1, day, 18).toISOString(),
  }) as SelfWorkoutSummary;
const set = (w: SelfWorkoutSummary, more: Partial<SetRow>): SetRow => ({
  id: `${w.id}-set`,
  workout_id: w.id,
  started_at_ms: Date.parse(w.startedAt),
  exercise_id: SQUAT,
  weight_g: null,
  reps: 5,
  duration_s: null,
  pr_kinds_json: "[]",
  ...more,
});
const may = workout("May", 5, 20);
const early = workout("Early June", 6, 3);
const late = workout("Late June", 6, 24);
const trained = (sets: SetRow[]) =>
  trainedOf([late, early, may], sets, new Map());

describe("what the list says about a workout", () => {
  it("leads a month with the lift that went up most since the months before", () => {
    const all = trained([
      set(may, { weight_g: 100_000 }),
      set(early, { weight_g: 110_000, pr_kinds_json: '["weight"]' }),
      set(late, { weight_g: 120_000, pr_kinds_json: '["weight"]' }),
    ]);
    const months = byMonth(all);
    expect(months.map((m) => [m.key, m.items.length])).toEqual([
      ["June 2026", 2],
      ["May 2026", 1],
    ]);
    const top = topOfMonth(months[0]?.items ?? []);
    expect([top?.w.title, top?.best.weightG, top?.wasG]).toEqual([
      "Late June",
      120_000,
      100_000,
    ]);
    // With nothing before it, it's only the best one.
    expect(topOfMonth(months[1]?.items ?? [])).toMatchObject({ wasG: 0 });
  });

  it("puts a record before a heavier set that isn't one", () => {
    const all = trained([
      set(late, { id: "heavy", weight_g: 140_000 }),
      set(late, {
        id: "record",
        exercise_id: PLANK,
        reps: null,
        duration_s: 90,
        pr_kinds_json: '["duration"]',
      }),
    ]);
    const best = all[0]?.best;
    expect(best?.setId).toBe("record");
    expect(best && bestText(best, "kg")).toBe("1:30");
  });

  it("takes the heavier side of a split set, and says help as help", () => {
    const both = trained([
      set(late, { weight_g: 20_000 }),
      set(late, { weight_g: 24_000 }),
    ])[0]?.best;
    expect(both?.weightG).toBe(24_000);
    const helped = trained([set(late, { weight_g: -20_000 })])[0]?.best;
    expect(helped && bestText(helped, "kg")).toBe("20\u00a0kg help");
  });

  it("takes the set with the least help, whatever its reps", () => {
    const best = trained([
      set(late, { weight_g: -40_000, reps: 12, pr_kinds_json: '["reps"]' }),
      set(late, { weight_g: -20_000, reps: 8, pr_kinds_json: '["weight"]' }),
    ])[0]?.best;
    expect(best?.weightG).toBe(-20_000);
    expect(
      trained([set(late, { weight_g: null, reps: null })])[0]?.best,
    ).toBeNull();
  });

  it("doesn't lead a month with a gain that's only rounding", () => {
    const all = trained([
      set(may, { weight_g: 102_058 }),
      set(late, { weight_g: 102_060 }),
    ]);
    expect(topOfMonth(all.slice(0, 2))).toMatchObject({ wasG: 0 });
  });

  it("stays at the closest month when the one you're at is gone", () => {
    const at = (m: number) => ({
      key: String(m),
      startMs: new Date(2026, m - 1, 9).getTime(),
    });
    const months = [at(12), at(6), at(1)];
    expect(nearestMonth(months, null)).toBe(0);
    expect(nearestMonth(months, at(6))).toBe(1);
    expect(nearestMonth(months, at(5))).toBe(1);
    expect(nearestMonth(months, at(2))).toBe(2);
  });

  it("says nothing about a workout with only warm-ups, and leaves an undated one out of the months", () => {
    expect(trained([])[0]?.best).toBeNull();
    const undated = { ...late, startedAt: "someday" };
    expect(byMonth(trainedOf([undated], [], new Map()))).toEqual([]);
  });
});
