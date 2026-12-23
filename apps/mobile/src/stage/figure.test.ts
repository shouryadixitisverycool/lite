import { MUSCLES } from "@lite/core";
import { describe, expect, it } from "vitest";
import { FACE, type Figure, VERTEX_COUNT } from "./figure-data";
import { anchorsOf, figureMesh, RIGHT, STRIDE } from "./figure-mesh";
import { HAIR_PARTS } from "./hair-data";
import { HEADS } from "./heads";
import { MINI, MINI_HAIR } from "./mini-paths";
import { MOVES, type MoveName, moveFor } from "./moves";
import { BONES, type Pose, solveRig } from "./skeleton";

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

  it.each(FIGURES)("has hair and a flat drawing for every head: %s", (f) => {
    expect(Object.keys(HAIR_PARTS).sort()).toEqual([...HEADS].sort());
    const { front, back } = MINI[f];
    for (const side of [front, back]) {
      for (const d of [side.body, side.top, side.shorts, side.shoes])
        expect(d).toMatch(/^M.*Z$/);
    }
    for (const side of [MINI_HAIR.front, MINI_HAIR.back]) {
      for (const h of HEADS) expect(side[h].join("")).toMatch(/^M.*Z$/);
    }
    const drawn = { ...front.muscles, ...back.muscles };
    expect(Object.keys(drawn).sort()).toEqual([...MUSCLES].sort());
  });
});

describe("exercise names", () => {
  it.each([
    ["Barbell Deadlift", "deadlift"],
    ["Romanian Deadlift", "hinge"],
    ["Kettlebell Thruster", "squat"],
    ["Barbell Hack Squat", "squat"],
    ["Cable Rear Delt Fly", "raise"],
    ["Dumbbell Flyes", "fly"],
    ["Incline Dumbbell Flyes - With A Twist", "fly"],
    ["Bent Over Barbell Row", "row"],
    ["Narrow Stance Squats", "squat"],
    ["Weighted Pull Ups", "pullup"],
    ["Side To Side Chins", "pullup"],
    ["Mixed Grip Chin", "pullup"],
    ["Barbell Step Ups", "lunge"],
    ["Parallel Bar Dip", "pushup"],
    ["Calf-Machine Shoulder Shrug", "carry"],
    ["Clean Shrug", "carry"],
    ["Close-Grip EZ-Bar Press", "bench"],
    ["JM Press", "bench"],
    ["Dumbbell Raise", "raise"],
    ["Smith Machine Hip Raise", "thrust"],
    ["Lying Close-Grip Barbell Triceps Press To Chin", "extension"],
    ["Hamstring Stretch", "idle"],
    ["Child's Pose", "idle"],
    ["Reverse Machine Flyes", "raise"],
    ["Jerk Dip Squat", "squat"],
  ] as const)("%s", (name, move) => {
    expect(moveFor({ name, primaryMuscles: [], kind: "weightReps" })).toBe(
      move,
    );
  });

  it.each([
    ["Lying Crossover", "abductors", "lunge"],
    ["Cable Crossover", "chest", "fly"],
    ["Heavy Bag Thrust", "chest", "bench"],
    ["Lower Back Curl", "abdominals", "crunch"],
  ] as const)("%s, by its muscle", (name, muscle, move) => {
    expect(
      moveFor({ name, primaryMuscles: [muscle], kind: "weightReps" }),
    ).toBe(move);
  });

  it("tells a leg kickback from an arm kickback", () => {
    const kick = (muscle: string) =>
      moveFor({
        name: "Cable Kickback",
        primaryMuscles: [muscle],
        kind: "weightReps",
      });
    expect(kick("glutes")).toBe("thrust");
    expect(kick("triceps")).toBe("pushdown");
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
      if (prop === "bar" || prop === "benchBar" || prop === "seatBar") {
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
