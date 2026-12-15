import { describe, expect, it } from "vitest";
import { kgToGrams, platesPerSideKg, stepSizesKg } from "./index.ts";

describe("kgToGrams", () => {
  it("rounds to whole grams", () => {
    expect(kgToGrams(37.5)).toBe(37500);
    expect(kgToGrams(0.1 + 0.2)).toBe(300);
    expect(kgToGrams(102.4999)).toBe(102500);
  });
});

describe("stepSizesKg", () => {
  it("uses the equipment's small step and doubles it for the big step", () => {
    expect(stepSizesKg("barbell")).toEqual({ small: 2.5, big: 5 });
    expect(stepSizesKg("dumbbell")).toEqual({ small: 2, big: 4 });
    expect(stepSizesKg("machine")).toEqual({ small: 5, big: 10 });
  });

  it("falls back to the barbell step for other or missing equipment", () => {
    expect(stepSizesKg("cable")).toEqual({ small: 2.5, big: 5 });
    expect(stepSizesKg(null)).toEqual({ small: 2.5, big: 5 });
  });
});

describe("platesPerSideKg", () => {
  it("splits what's on top of a 20 kg bar between the two sides", () => {
    expect(platesPerSideKg(95)).toBe(37.5);
    expect(platesPerSideKg(60)).toBe(20);
  });

  it("is 0 for the empty bar or less", () => {
    expect(platesPerSideKg(20)).toBe(0);
    expect(platesPerSideKg(10)).toBe(0);
  });
});
