import { describe, expect, it } from "vitest";
import { padPress, repeatDelayMs, stepHaptic } from "./stepper-logic";

describe("repeatDelayMs", () => {
  it("starts at 200 ms and speeds up to 100 ms", () => {
    expect(repeatDelayMs(0)).toBe(200);
    expect(repeatDelayMs(1)).toBe(180);
    expect(repeatDelayMs(5)).toBe(100);
    expect(repeatDelayMs(50)).toBe(100);
  });
});

describe("stepHaptic", () => {
  const barbell = { barbell: true, lastTime: null, unit: "kg" } as const;

  it("ticks on an ordinary step", () => {
    expect(stepHaptic(60, 62.5, barbell)).toBe("tick");
    expect(
      stepHaptic(20, 22, { barbell: false, lastTime: null, unit: "kg" }),
    ).toBe("tick");
  });

  it("clicks when a barbell step adds or removes a pair of 20 kg plates", () => {
    // 57.5 kg is 18.75 / side, 60 kg is 20 / side.
    expect(stepHaptic(57.5, 60, barbell)).toBe("click");
    expect(stepHaptic(60, 57.5, barbell)).toBe("click");
    expect(stepHaptic(95, 100, barbell)).toBe("click");
    expect(stepHaptic(60, 62.5, barbell)).toBe("tick");
  });

  it("never clicks for non-barbell equipment", () => {
    expect(
      stepHaptic(58, 60, { barbell: false, lastTime: null, unit: "kg" }),
    ).toBe("tick");
  });

  it("confirms on reaching last time's weight, over a plate click", () => {
    expect(
      stepHaptic(57.5, 60, { barbell: true, lastTime: 60, unit: "kg" }),
    ).toBe("confirm");
    expect(
      stepHaptic(40, 42, { barbell: false, lastTime: 42, unit: "kg" }),
    ).toBe("confirm");
  });

  it("clicks on 45 lb plate pairs in pounds", () => {
    const lb = { barbell: true, lastTime: null, unit: "lb" } as const;
    // 130 lb is 42.5 / side, 135 lb is 45 / side.
    expect(stepHaptic(130, 135, lb)).toBe("click");
    expect(stepHaptic(135, 140, lb)).toBe("tick");
    expect(stepHaptic(220, 225, lb)).toBe("click");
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
