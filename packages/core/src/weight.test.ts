import { describe, expect, it } from "vitest";
import {
  formatWeight,
  gramsToUnit,
  kgToGrams,
  platesPerSide,
  stepSizes,
  unitToGrams,
} from "./index.ts";

describe("kgToGrams", () => {
  it("rounds to whole grams", () => {
    expect(kgToGrams(37.5)).toBe(37500);
    expect(kgToGrams(0.1 + 0.2)).toBe(300);
    expect(kgToGrams(102.4999)).toBe(102500);
  });
});

describe("gramsToUnit and unitToGrams", () => {
  it("keeps kilograms exact to the gram", () => {
    expect(gramsToUnit(62_500, "kg")).toBe(62.5);
    expect(unitToGrams(62.5, "kg")).toBe(62_500);
  });

  it("round-trips pounds through whole grams", () => {
    // sync-protocol.md: 225 lb is stored as 102058 g and shows as 225 lb again.
    expect(unitToGrams(225, "lb")).toBe(102_058);
    expect(gramsToUnit(102_058, "lb")).toBe(225);
    for (const lb of [2.5, 45, 135, 137.5, 315, 2204.62]) {
      expect(gramsToUnit(unitToGrams(lb, "lb"), "lb")).toBe(lb);
    }
  });

  it("shows a kg weight in pounds to 0.01 lb", () => {
    expect(gramsToUnit(60_000, "lb")).toBe(132.28);
  });
});

describe("formatWeight", () => {
  it("adds the unit", () => {
    expect(formatWeight(62_500, "kg")).toBe("62.5 kg");
    expect(formatWeight(61_235, "lb")).toBe("135 lb");
  });
});

describe("stepSizes", () => {
  it("uses the equipment's small step and doubles it for the big step", () => {
    expect(stepSizes("barbell")).toEqual({ small: 2.5, big: 5 });
    expect(stepSizes("dumbbell")).toEqual({ small: 2, big: 4 });
    expect(stepSizes("machine")).toEqual({ small: 5, big: 10 });
  });

  it("falls back to the barbell step for other or missing equipment", () => {
    expect(stepSizes("cable")).toEqual({ small: 2.5, big: 5 });
    expect(stepSizes(null)).toEqual({ small: 2.5, big: 5 });
    expect(stepSizes(null, "lb")).toEqual({ small: 5, big: 10 });
  });

  it("steps in pounds for a pound user", () => {
    expect(stepSizes("barbell", "lb")).toEqual({ small: 5, big: 10 });
    expect(stepSizes("machine", "lb")).toEqual({ small: 10, big: 20 });
  });
});

describe("platesPerSide", () => {
  it("splits what's on top of a 20 kg bar between the two sides", () => {
    expect(platesPerSide(95)).toBe(37.5);
    expect(platesPerSide(60, "kg")).toBe(20);
  });

  it("uses a 45 lb bar in pounds", () => {
    expect(platesPerSide(135, "lb")).toBe(45);
    expect(platesPerSide(225, "lb")).toBe(90);
  });

  it("is 0 for the empty bar or less", () => {
    expect(platesPerSide(20)).toBe(0);
    expect(platesPerSide(10)).toBe(0);
    expect(platesPerSide(45, "lb")).toBe(0);
  });

  it("prints whole grams, never float noise, for a weight off the plate grid", () => {
    expect(platesPerSide(22.56)).toBe(1.28);
    expect(platesPerSide(100.01)).toBe(40.005);
  });
});
