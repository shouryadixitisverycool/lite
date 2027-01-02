import type { GroupRecap, Uuid } from "@lite/core";
import { describe, expect, it } from "vitest";
import { frameOf, spotsOf } from "./photo";

const crowd = (n: number) =>
  Array.from({ length: n }, (_, i) => ({
    owner: { userId: `p${i}` },
  })) as unknown as GroupRecap["members"];
const ME = "p1" as Uuid;

describe("the photo", () => {
  it.each([2, 3, 4, 5, 8])(
    "gives %i people a place each, you in front",
    (n) => {
      const spots = spotsOf(crowd(n), ME);
      const all = [...spots.values()];
      expect(new Set(all.map((s) => `${s.x} ${s.lift}`)).size).toBe(n);
      const mine = spots.get(ME);
      expect(mine?.lift).toBe(0);
      const front = all.filter((s) => s.lift === 0);
      expect(Math.abs(mine?.x ?? 9)).toBe(
        Math.min(...front.map((s) => Math.abs(s.x))),
      );
    },
  );

  it("has room for everyone, and for a raised row from five on", () => {
    const four = frameOf(spotsOf(crowd(4), ME));
    const five = frameOf(spotsOf(crowd(5), ME));
    expect(four.width).toBeGreaterThan(four.across * 2 + 1);
    expect(five.height).toBeGreaterThan(four.height);
    expect(five.middle).toBeGreaterThan(four.middle);
  });
});
