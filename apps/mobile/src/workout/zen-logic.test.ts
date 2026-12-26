import { describe, expect, it } from "vitest";
import { USUAL } from "../iron/load";
import {
  canLogInZen,
  holdLevel,
  levelAt,
  loadChange,
  numberSize,
  openFocus,
  restLevel,
  steppedLevelAt,
} from "./zen-logic";

describe("loadChange", () => {
  const grams = (kg: number | null) => (kg === null ? null : kg * 1000);
  const change = (from: number | null, to: number | null) =>
    loadChange(grams(from), grams(to), "kg", USUAL.kg, () => null);

  it("says what goes on or comes off each side", () => {
    expect(change(60, 65)).toBe("Add 2.5 kg each side");
    expect(change(100, 80)).toBe("Take off 10 kg each side");
    expect(change(60, 62.5)).toBe("Add 1.25 kg each side");
  });

  it("counts in pounds", () => {
    const lb = (n: number) => Math.round(n * 453.59237);
    expect(loadChange(lb(135), lb(145), "lb", USUAL.lb, () => null)).toBe(
      "Add 5 lb each side",
    );
  });

  it("says nothing when nothing changes or it can't know", () => {
    expect(change(60, 60)).toBeNull();
    expect(change(null, 60)).toBeNull();
    expect(change(60, null)).toBeNull();
    // No plates make 61, and 15 kg is on another bar.
    expect(change(60, 61)).toBeNull();
    expect(change(15, 60)).toBeNull();
  });
});

it("keeps a pick that's still open, and drops any other", () => {
  const set = (id: string, done: boolean) => ({
    id,
    completedAt: done ? "2026-01-01T00:00:00.000Z" : null,
  });
  const entries = [
    { id: "a", sets: [set("a1", true), set("a2", false)] },
    { id: "b", sets: [] },
  ];
  const open = { entryId: "a", setId: "a2" };
  expect(openFocus(entries, open)).toBe(open);
  expect(openFocus(entries, { entryId: "a", setId: "a1" })).toEqual({
    entryId: "a",
    setId: null,
  });
  expect(openFocus(entries, { entryId: "b", setId: null })).toBeNull();
  expect(openFocus(entries, null)).toBeNull();
});

it("moves off a side that's logged while the other is open", () => {
  const half = {
    id: "a1",
    side: "left" as const,
    completedAt: "2026-01-01T00:00:00.000Z",
    otherWeightG: 20_000,
    otherReps: 8,
    otherCompletedAt: null,
  };
  const entries = [{ id: "a", sets: [half] }];
  const pick = (side: "left" | "right") => ({
    entryId: "a",
    setId: "a1",
    side,
  });
  expect(openFocus(entries, pick("left"))).toEqual({
    entryId: "a",
    setId: "a1",
  });
  expect(openFocus(entries, pick("right"))).toEqual(pick("right"));
});

describe("the level", () => {
  it("rises through a rest, and drops back with +15 s", () => {
    const rest = { startedAt: 0, endsAt: 100_000, readyMs: 100_000 };
    expect(levelAt(restLevel(rest), 25_000)).toBe(0.25);
    expect(levelAt(restLevel(rest), 200_000)).toBe(1);
    expect(levelAt(restLevel({ ...rest, endsAt: 115_000 }), 25_000)).toBe(0.1);
    expect(steppedLevelAt(restLevel(rest), 99_000)).toBe(0.9);
    expect(steppedLevelAt(restLevel(rest), 100_000)).toBe(1);
  });

  it("runs out at a timed set's plan, and stays full without one", () => {
    const run = {
      workoutId: "w",
      setId: "s",
      startedAt: 5_000,
      targetS: 60,
      askAtS: 600,
    };
    const level = holdLevel(run);
    if (!level) throw new Error("no level");
    expect(levelAt(level, 0)).toBe(1);
    expect(levelAt(level, 35_000)).toBe(0.5);
    expect(steppedLevelAt(level, 64_000)).toBe(0.1);
    expect(steppedLevelAt(level, 65_000)).toBe(0);
    expect(holdLevel({ ...run, targetS: null })).toBeNull();
  });
});

it("logs only what it has controls for", () => {
  expect(canLogInZen("weightReps")).toBe(true);
  expect(canLogInZen("duration")).toBe(true);
  expect(canLogInZen("distanceDuration")).toBe(false);
  expect(canLogInZen(undefined)).toBe(false);
});

it("makes a long number smaller", () => {
  expect(numberSize("5")).toBe(70);
  expect(numberSize("102.5", true)).toBeLessThan(numberSize("60", true));
});
