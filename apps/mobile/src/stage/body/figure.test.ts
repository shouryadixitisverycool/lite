import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { MUSCLES } from "@lite/core";
import { describe, expect, it } from "vitest";
import { bandPath } from "../band";
import { type Vec3, v3 } from "../math";
import { MOVES, type MoveName, moveOf } from "../moves";
import { getBodyBinary, seedBodyBinary, unpackVertices } from "./body-binary";
import { FACE, type Figure, VERTEX_COUNT } from "./figure-data";
import { anchorsOf, figureMesh, RIGHT, STRIDE } from "./figure-mesh";
import { HAIR_PARTS } from "./hair-data";
import { HEADS } from "./heads";
import { BONES, type Pose, solveRig } from "./skeleton";

seedBodyBinary(
  new Uint8Array(
    fs.readFileSync(
      path.join(__dirname, "..", "..", "..", "assets", "stage", "body.bin"),
    ),
  ),
);

const FIGURES: Figure[] = ["male", "female"];
const { vertices, indices, shadow } = figureMesh("male");
const count = vertices.length / STRIDE;
const byte = (i: number, k: number) => vertices[i * STRIDE + k] as number;
const place = (i: number, figure: Figure = "male") => {
  const view = new DataView(figureMesh(figure).vertices.buffer);
  return [0, 2, 4].map((k) => view.getInt16(i * STRIDE + k, true) / 16000) as [
    number,
    number,
    number,
  ];
};
const names = Object.keys(MOVES) as MoveName[];
const TIMES = [0, 0.2, 0.4, 0.6, 0.8, 1];

/** Every vertex where the pose puts it, as x, y, z. */
function posed(pose: Pose, figure: Figure): Float32Array {
  const { skin } = solveRig(pose, figure);
  const out = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    const [x, y, z] = place(i, figure);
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

/**
 * Whether a point is inside the body: lines straight up and straight down both
 * leave an odd number of times. Cloth has open edges, so one line can miss.
 */
function inside(at: Float32Array, x: number, y: number, z: number): boolean {
  let above = 0;
  let below = 0;
  const v = (n: number) => at[n] as number;
  for (let t = 0; t < indices.length; t += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => (indices[t + k] as number) * 3) as [
      number,
      number,
      number,
    ];
    const side = (p: number, q: number) =>
      (v(q) - v(p)) * (z - v(p + 2)) - (v(q + 2) - v(p + 2)) * (x - v(p));
    const [ab, bc, ca] = [side(a, b), side(b, c), side(c, a)];
    if (!((ab > 0 && bc > 0 && ca > 0) || (ab < 0 && bc < 0 && ca < 0)))
      continue;
    const height =
      (v(c + 1) * ab + v(a + 1) * bc + v(b + 1) * ca) / (ab + bc + ca);
    if (height > y) above++;
    else below++;
  }
  return above % 2 === 1 && below % 2 === 1;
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
      for (const f of FIGURES)
        expect(anchorsOf(f).some((a) => a[0] === m)).toBe(true);
    });
  });

  it.each(FIGURES)("never opens down the middle: %s", (figure) => {
    const middle: number[] = [];
    for (let i = 0; i < VERTEX_COUNT; i++)
      if (place(i, figure)[0] === 0) middle.push(i);
    expect(middle.length).toBeGreaterThan(50);
    for (const name of names) {
      const at = posed(MOVES[name].at(1), figure);
      for (const i of middle)
        for (let k = 0; k < 3; k++)
          expect(at[i * 3 + k]).toBeCloseTo(
            at[(i + VERTEX_COUNT) * 3 + k] as number,
            4,
          );
    }
  });

  it("casts its shadow from a lighter copy", () => {
    expect(shadow.length % 3).toBe(0);
    expect(shadow.length).toBeGreaterThan(3000);
    expect(shadow.length).toBeLessThan(indices.length / 2);
    expect(shadow.reduce((a, b) => Math.max(a, b), 0)).toBeLessThan(count);
  });

  it("shares everything but its shape between the two bodies", () => {
    const other = figureMesh("female");
    expect(other.indices).toBe(indices);
    expect(other.vertices).toHaveLength(vertices.length);
    let moved = 0;
    for (let i = 0; i < count; i++) {
      for (let k = 10; k < 22; k++)
        expect(other.vertices[i * STRIDE + k]).toBe(byte(i, k));
      const [a, b] = [place(i), place(i, "female")];
      const far = Math.hypot(...a.map((v, k) => v - (b[k] as number)));
      if (far > 0.005) moved++;
      expect(far).toBeLessThan(0.09);
      // One head, so hair and faces fit both.
      if (a[1] > 1.58) expect(far).toBe(0);
    }
    expect(moved).toBeGreaterThan(count / 4);
  });

  it("says where the parts of the face are", () => {
    const front = Array.from({ length: VERTEX_COUNT }, (_, i) => place(i));
    for (const p of Object.values(FACE)) {
      const near = front.map((q) =>
        Math.hypot(...q.map((v, k) => v - (p[k] as number))),
      );
      expect(Math.min(...near)).toBeLessThan(0.008);
    }
    expect(FACE.noseTip[2]).toBeGreaterThan(FACE.mouth[2]);
    expect(FACE.eye[1]).toBeGreaterThan(FACE.noseTip[1]);
    expect(FACE.mouth[1]).toBeGreaterThan(FACE.chin[1]);
  });

  it("has hair for every head", () => {
    expect(Object.keys(HAIR_PARTS).sort()).toEqual([...HEADS].sort());
  });

  it("unpacks assets/stage/body.bin with valid alignment, lengths, and bit-for-bit identical hashes", () => {
    const sha = (data: Uint8Array) =>
      crypto.createHash("sha256").update(data).digest("hex");
    const bin = getBodyBinary();
    const unpackedBody = unpackVertices(bin.vertices, STRIDE, 5);
    const unpackedHair = unpackVertices(bin.hairVertices, 10, 5);

    expect(unpackedBody.byteLength).toBe(VERTEX_COUNT * STRIDE);
    expect(unpackedBody.byteOffset % 2).toBe(0);
    expect(bin.change.byteLength).toBe(VERTEX_COUNT * 11);
    expect(unpackedHair.byteLength % 10).toBe(0);
    expect(unpackedHair.byteOffset % 2).toBe(0);
    expect(vertices.byteOffset % 2).toBe(0);
    expect(indices.byteOffset % 2).toBe(0);
    expect(shadow.byteOffset % 2).toBe(0);

    expect(sha(unpackedBody)).toBe(
      "53c479ce476cfcc92a14a648df3022f3b7dc937f44cd5b2007c28b0407dff73f",
    );
    expect(sha(bin.change)).toBe(
      "d52c62b3b15e886ba1088eb3568abe8a142e2d555fa0e6ba15606871f517f32a",
    );
    expect(sha(bin.indices)).toBe(
      "d4c74ef740a05c3f3e724fc35dfc3a9a428c14a575d0095eb982921d47a2c373",
    );
    expect(sha(unpackedHair)).toBe(
      "2d01a2b77972f121142d0209d2f99999e67335fe7689c41af60a44f529ed19b3",
    );
    expect(sha(bin.hairIndices)).toBe(
      "ba391a2723e28b234bd361f5dfda4360b08eec268ebbe222337d7f7d55a9a855",
    );
  });
});

const cases = names.flatMap((n) => FIGURES.map((f) => [n, f] as const));
describe.each(cases)("%s, %s", (name, figure) => {
  const move = MOVES[name];
  it("keeps the bar and the bench out of the body", () => {
    const { prop } = move;
    for (const t of TIMES) {
      const p = move.at(t);
      const at = posed(p, figure);
      if (
        prop === "bar" ||
        prop === "benchBar" ||
        prop === "pulley" ||
        prop === "low"
      ) {
        const [y, z] = [(p.hly + p.hry) / 2, (p.hlz + p.hrz) / 2];
        for (const x of [0.013, 0.05, 0.083, 0.12, 0.155])
          expect(inside(at, x, y, z), `t=${t} x=${x}`).toBe(false);
      }
      if (prop?.startsWith("bench")) {
        // The pad is 0.42 high. Soft tissue may press 2 cm into it.
        let low = 9;
        for (let i = 0; i < at.length; i += 3) {
          const [x, y, z] = [at[i], at[i + 1], at[i + 2]] as [
            number,
            number,
            number,
          ];
          if (Math.abs(x) < 0.14 && z > -0.76 && z < 0.36 && y > 0.2)
            low = Math.min(low, y);
        }
        expect(low, `t=${t}`).toBeGreaterThan(0.4);
      }
    }
  });

  it("keeps its hands where they hold", () => {
    for (const t of TIMES) {
      const p = move.at(t);
      const { handL, handR } = solveRig(p, figure);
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
      const at = posed(move.at(t), figure);
      let low = 9;
      for (let i = 1; i < at.length; i += 3)
        low = Math.min(low, at[i] as number);
      expect(low, `t=${t}`).toBeGreaterThan(-0.02);
    }
  });
});

describe("the band in an assisted pull-up", () => {
  /** How far `p` is from the line between `a` and `b`. */
  const away = (p: Vec3, a: Vec3, b: Vec3) => {
    const way = v3.sub(b, a);
    const t = v3.dot(v3.sub(p, a), way) / v3.dot(way, way);
    const near = v3.add(a, v3.scale(way, Math.min(1, Math.max(0, t))));
    return v3.len(v3.sub(p, near));
  };

  it.each(FIGURES)("stays in front of the %s body all the way up", (figure) => {
    // The feet stand in it. They're the last two bones of each side.
    const inBand = new Set([22, 23, 41, 42]);
    for (const t of TIMES) {
      const pose = moveOf("bandpullup").at(t);
      const at = posed(pose, figure);
      const strands = bandPath(solveRig(pose, figure), figure).slice(0, 2);
      let near = 1;
      for (let i = 0; i < count; i++) {
        if (inBand.has(byte(i, 10))) continue;
        const p: Vec3 = [
          at[i * 3] as number,
          at[i * 3 + 1] as number,
          at[i * 3 + 2] as number,
        ];
        for (const [a, b] of strands) near = Math.min(near, away(p, a, b));
      }
      // The strand itself is 9 mm thick each way.
      expect(near, `at ${t}`).toBeGreaterThan(0.03);
    }
  });
});
