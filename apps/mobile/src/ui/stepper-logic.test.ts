import { describe, expect, it } from "vitest";
import { repeatDelayMs, stepHaptic } from "./stepper-logic";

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
