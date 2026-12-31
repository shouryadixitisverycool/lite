import { describe, expect, it } from "vitest";
import { compose, type V3 } from "./math";
import { anglesOf } from "./turntable";

describe("the angles of a turned object", () => {
  it("gives back the same turn, also exactly end on", () => {
    const quarter = Math.PI / 2;
    for (const y of [0, 0.7, quarter, -quarter, quarter - 1e-3, 2.4])
      for (const [x, z] of [
        [0, 0],
        [0.4, 0.9],
        [-1.2, 2.5],
      ] as const) {
        const m = compose([0, 0, 0], [x, y, z], 1.5);
        for (const like of [[0, 0, 0] as V3, [0.3, y, -2] as V3]) {
          const back = compose([0, 0, 0], anglesOf(m, like), 1.5);
          m.forEach((v, i) => {
            expect(back[i]).toBeCloseTo(v, 3);
          });
        }
      }
  });
});
