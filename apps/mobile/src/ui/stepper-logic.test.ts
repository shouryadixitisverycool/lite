import { unitToGrams } from "@lite/core";
import { describe, expect, it } from "vitest";
import { padPress, repeatDelayMs, stepHaptic } from "./stepper-logic";

describe("repeatDelayMs", () => {
  it("waits 500 ms for the first repeat, then 400", () => {
    expect(repeatDelayMs(0)).toBe(500);
    expect(repeatDelayMs(1)).toBe(400);
  });

  it("never slows down and reaches 100 ms about 2 s into the hold", () => {
    const delays = Array.from({ length: 50 }, (_, i) => repeatDelayMs(i));
    expect(delays).toEqual([...delays].sort((a, b) => b - a));
    const floorAt = delays.indexOf(100);
    const heldMs = delays.slice(0, floorAt).reduce((a, b) => a + b, 0);
    expect(heldMs).toBeGreaterThan(1_800);
    expect(heldMs).toBeLessThan(2_500);
    expect(Math.min(...delays)).toBe(100);
    expect(repeatDelayMs(1_000)).toBe(100);
  });
});

describe("stepHaptic", () => {
  const kg = (n: number) => unitToGrams(n, "kg");
  const lb = (n: number) => unitToGrams(n, "lb");
  const barbell = { barbell: true, lastTimeGrams: null, unit: "kg" } as const;
  const dumbbell = { ...barbell, barbell: false };

  it("ticks on an ordinary step", () => {
    expect(stepHaptic(kg(60), kg(62.5), barbell)).toBe("tick");
    expect(stepHaptic(kg(20), kg(22), dumbbell)).toBe("tick");
  });

  it("clicks when a barbell step adds or removes a pair of 20 kg plates", () => {
    // 57.5 kg is 18.75 / side, 60 kg is 20 / side.
    expect(stepHaptic(kg(57.5), kg(60), barbell)).toBe("click");
    expect(stepHaptic(kg(60), kg(57.5), barbell)).toBe("click");
    expect(stepHaptic(kg(95), kg(100), barbell)).toBe("click");
    expect(stepHaptic(kg(60), kg(62.5), barbell)).toBe("tick");
  });

  it("clicks when the total crosses a pair, not when the rounded side does", () => {
    // 59.999 kg shows 20 / side once rounded, but holds no second plate yet.
    expect(stepHaptic(kg(57.499), kg(59.999), barbell)).toBe("tick");
    expect(stepHaptic(kg(59.999), kg(62.499), barbell)).toBe("click");
  });

  it("ticks onto and off the empty bar", () => {
    expect(stepHaptic(kg(17.5), kg(20), barbell)).toBe("tick");
    expect(stepHaptic(kg(20), kg(17.5), barbell)).toBe("tick");
  });

  it("never clicks for non-barbell equipment", () => {
    expect(stepHaptic(kg(58), kg(60), dumbbell)).toBe("tick");
  });

  it("confirms on reaching last time's weight, over a plate click", () => {
    expect(
      stepHaptic(kg(57.5), kg(60), { ...barbell, lastTimeGrams: kg(60) }),
    ).toBe("confirm");
    expect(
      stepHaptic(kg(40), kg(42), { ...dumbbell, lastTimeGrams: kg(42) }),
    ).toBe("confirm");
  });

  it("clicks on 45 lb plate pairs in pounds", () => {
    const inLb = { ...barbell, unit: "lb" } as const;
    // 130 lb is 42.5 / side, 135 lb is 45 / side.
    expect(stepHaptic(lb(130), lb(135), inLb)).toBe("click");
    expect(stepHaptic(lb(135), lb(140), inLb)).toBe("tick");
    expect(stepHaptic(lb(220), lb(225), inLb)).toBe("click");
  });

  it("confirms a pound weight that shows the same as last time's", () => {
    expect(
      stepHaptic(lb(130), lb(135), {
        ...barbell,
        unit: "lb",
        lastTimeGrams: 61_235,
      }),
    ).toBe("confirm");
  });
});

describe("padPress", () => {
  // Types keys one by one into a pad opened on `initial`.
  const type = (initial: string, keys: string[]) =>
    keys.reduce((pad, key) => padPress(pad, key), {
      draft: initial,
      fresh: true,
    }).draft;

  it("replaces the old value on the first key", () => {
    expect(type("22.5", ["6", "0"])).toBe("60");
    expect(type("22.5", [".", "5"])).toBe(".5");
  });

  it("edits the old value when the first key is delete", () => {
    expect(type("22.5", ["⌫"])).toBe("22.");
    expect(type("22.5", ["⌫", "⌫", "4"])).toBe("224");
  });

  it("takes one decimal point and at most 7 characters", () => {
    expect(type("", ["1", ".", "5", "."])).toBe("1.5");
    expect(type("", ["1", "2", "3", "4", "5", "6", "7", "8"])).toBe("1234567");
  });
});
