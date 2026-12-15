import { describe, expect, it } from "vitest";
import { epley1RM } from "./index.ts";

describe("epley1RM", () => {
  it("returns the weight for a single rep", () => {
    expect(epley1RM(100, 1)).toBe(100);
  });

  it("applies the Epley formula for multiple reps", () => {
    expect(epley1RM(100, 5)).toBeCloseTo(116.667, 3);
  });

  it("returns 0 for an empty set", () => {
    expect(epley1RM(0, 5)).toBe(0);
    expect(epley1RM(100, 0)).toBe(0);
  });
});
