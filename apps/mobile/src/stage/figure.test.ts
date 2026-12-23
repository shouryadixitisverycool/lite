import { MUSCLES } from "@lite/core";
import { describe, expect, it } from "vitest";
import { HAIR_PARTS, VERTEX_COUNT } from "./figure-data";
import { ANCHORS, figureMesh, RIGHT, STRIDE } from "./figure-mesh";
import { MINI } from "./mini-paths";
import { MOVES, type MoveName } from "./moves";
import { BONES, type Pose, solveRig } from "./skeleton";

const { vertices, indices } = figureMesh();
const view = new DataView(vertices.buffer);
const count = vertices.length / STRIDE;
const byte = (i: number, k: number) => vertices[i * STRIDE + k] as number;
const place = (i: number) =>
  [0, 2, 4].map((k) => view.getInt16(i * STRIDE + k, true) / 16000) as [
    number,
    number,
    number,
  ];
const names = Object.keys(MOVES) as MoveName[];
const TIMES = [0, 0.2, 0.4, 0.6, 0.8, 1];

/** Every vertex where the pose puts it, as x, y, z. */
function posed(pose: Pose): Float32Array {
  const { skin } = solveRig(pose);
  const out = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    const [x, y, z] = place(i);
    for (let k = 0; k < 4; k++) {
      const w = byte(i, 14 + k) / 255;
      if (w === 0) continue;
      const m = skin[byte(i, 10 + k)] as Float32Array;
      const at = (n: number) => m[n] as number;
      for (let r = 0; r < 3; r++)
        out[i * 3 + r] =
          (out[i * 3 + r] as number) +
          w * (at(r) * x + at(r + 4) * y + at(r + 8) * z + at(r + 12));
    }
  }
  return out;
}

describe("the body", () => {
  it("is well formed", () => {
    expect(count).toBe(VERTEX_COUNT * 2);
    expect(count).toBeLessThan(65536);
    expect(indices.reduce((a, b) => Math.max(a, b), 0)).toBeLessThan(count);
    for (let i = 0; i < count; i++) {
      const bones = [10, 11, 12, 13].map((k) => byte(i, k));
      const weights = [14, 15, 16, 17].map((k) => byte(i, k));
      expect(Math.max(...bones)).toBeLessThan(BONES);
      expect(weights.reduce((a, b) => a + b)).toBe(255);
    }
  });

  it("has every muscle on both sides, and somewhere to touch it", () => {
    const seen = new Set<number>();
    for (let i = 0; i < count; i++) seen.add(byte(i, 18));
    MUSCLES.forEach((_, m) => {
      expect(seen).toContain(m);
      expect(seen).toContain(m + RIGHT);
      expect(ANCHORS.some((a) => a[0] === m)).toBe(true);
    });
  });

  it("never opens down the middle", () => {
    const middle: number[] = [];
    for (let i = 0; i < VERTEX_COUNT; i++)
      if (place(i)[0] === 0) middle.push(i);
    expect(middle.length).toBeGreaterThan(50);
    for (const name of names) {
      const at = posed(MOVES[name].at(1));
      for (const i of middle)
        for (let k = 0; k < 3; k++)
          expect(at[i * 3 + k]).toBeCloseTo(
            at[(i + VERTEX_COUNT) * 3 + k] as number,
            4,
          );
    }
  });

  it("has hair and a flat drawing for every head", () => {
    const heads = Object.keys(HAIR_PARTS) as (keyof typeof MINI.front.hair)[];
    expect(heads).toHaveLength(6);
    for (const side of [MINI.front, MINI.back]) {
      for (const d of [side.body, side.top, side.shorts, side.shoes])
        expect(d).toMatch(/^M.*Z$/);
      for (const h of heads) expect(side.hair[h]).toMatch(/^M.*Z$/);
    }
    const drawn = { ...MINI.front.muscles, ...MINI.back.muscles };
    expect(Object.keys(drawn).sort()).toEqual([...MUSCLES].sort());
  });
});

describe.each(names)("%s", (name) => {
  const move = MOVES[name];
  it("keeps its hands where they hold", () => {
    for (const t of TIMES) {
      const p = move.at(t);
      const { handL, handR } = solveRig(p);
      for (const [hand, want] of [
        [handL, [p.hlx, p.hly, p.hlz]],
        [handR, [p.hrx, p.hry, p.hrz]],
      ] as const)
        expect(
          Math.hypot(...hand.map((v, k) => v - (want[k] as number))),
          `t=${t}`,
        ).toBeLessThan(0.012);
    }
  });

  it("stays above the floor", () => {
    for (const t of TIMES) {
      const at = posed(move.at(t));
      let low = 9;
      for (let i = 1; i < at.length; i += 3)
        low = Math.min(low, at[i] as number);
      expect(low, `t=${t}`).toBeGreaterThan(-0.02);
    }
  });
});
