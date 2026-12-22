import { describe, expect, it } from "vitest";
import { PATTERNS, type PatternName } from "./haptic-patterns";

const names = Object.keys(PATTERNS) as PatternName[];
const force = (wave: string) =>
  wave.split(",").reduce((sum, p) => {
    const [ms = 0, a = 0] = p.split(":").map(Number);
    return sum + ms * a;
  }, 0);

describe("haptic patterns", () => {
  it("are well formed at every weight", () => {
    for (const name of names)
      for (const heft of [-1, 0, 0.3, 1, 5]) {
        const { parts, wave } = PATTERNS[name](heft);
        for (const p of parts.split(",")) {
          expect(p).toMatch(
            /^(tick|click|thud|low|rise|fall)@[01]\.\d\d\+\d+$/,
          );
          expect(Number(p.split("@")[1]?.split("+")[0])).toBeLessThanOrEqual(1);
        }
        for (const p of wave.split(",")) {
          expect(p).toMatch(/^\d+:\d+$/);
          const [ms = 0, a = 0] = p.split(":").map(Number);
          expect(ms).toBeGreaterThan(0);
          expect(a).toBeLessThanOrEqual(255);
        }
      }
  });
  it("all feel different", () => {
    const at = names.map((n) => PATTERNS[n](0.5));
    expect(new Set(at.map((p) => p.parts)).size).toBe(names.length);
    expect(new Set(at.map((p) => p.wave)).size).toBe(names.length);
  });
  it("hit harder with more weight", () => {
    for (const name of ["plateOn", "plateOff", "rack", "lift", "drop"] as const)
      expect(force(PATTERNS[name](1).wave)).toBeGreaterThan(
        force(PATTERNS[name](0.1).wave) * 1.2,
      );
  });
});
