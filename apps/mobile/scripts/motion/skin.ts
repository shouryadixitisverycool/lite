// The figure's skin in a pose, to measure what touches what. In metres.
import { readFileSync } from "node:fs";
import { type Pose, type Rig, solveRig } from "../../src/stage/body";
import { seedBodyBinary } from "../../src/stage/body/body-binary";
import { type Figure, JOINTS } from "../../src/stage/body/figure-data";
import { figureMesh, STRIDE } from "../../src/stage/body/figure-mesh";
import { transform, type Vec3 } from "../../src/stage/math";

seedBodyBinary(
  new Uint8Array(
    readFileSync(new URL("../../assets/stage/body.bin", import.meta.url)),
  ),
);

const MIDDLE = 5;
const EACH = 19;
export type Part = "trunk" | "blade" | "arm" | "fore" | "hand" | "leg" | "foot";
/** The part a bone moves, in the order of SIDE in skeleton.ts. */
export function partOf(bone: number): Part {
  if (bone < MIDDLE) return "trunk";
  const b = (bone - MIDDLE) % EACH;
  if (b === 0) return "blade";
  if (b <= 4) return "arm";
  if (b <= 6) return "fore";
  if (b <= 12) return "hand";
  if (b <= 16) return "leg";
  return "foot";
}

export interface Skin {
  count: number;
  at: Float32Array;
  parts: Part[];
  triangles: Uint16Array;
  rig: Rig;
}

const partsOf = new Map<Figure, Part[]>();

export function skinOf(pose: Pose, figure: Figure): Skin {
  const { vertices, indices } = figureMesh(figure);
  const count = vertices.length / STRIDE;
  const view = new DataView(vertices.buffer);
  const byte = (i: number, k: number) => vertices[i * STRIDE + k] as number;
  let parts = partsOf.get(figure);
  if (!parts) {
    parts = Array.from({ length: count }, (_, i) => {
      let best = 0;
      for (let k = 1; k < 4; k++)
        if (byte(i, 14 + k) > byte(i, 14 + best)) best = k;
      return partOf(byte(i, 10 + best));
    });
    partsOf.set(figure, parts);
  }
  const rig = solveRig(pose, figure);
  const at = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    const o = i * STRIDE;
    const x = view.getInt16(o, true) / 16000;
    const y = view.getInt16(o + 2, true) / 16000;
    const z = view.getInt16(o + 4, true) / 16000;
    for (let k = 0; k < 4; k++) {
      const w = byte(i, 14 + k) / 255;
      if (w === 0) continue;
      const m = rig.skin[byte(i, 10 + k)] as Float32Array;
      for (let r = 0; r < 3; r++)
        at[i * 3 + r] =
          (at[i * 3 + r] as number) +
          w *
            ((m[r] as number) * x +
              (m[r + 4] as number) * y +
              (m[r + 8] as number) * z +
              (m[r + 12] as number));
    }
  }
  return { count, at, parts, triangles: indices, rig };
}

/** Whether a point is inside the parts of a body: lines up and down both leave it an odd number of times. */
export function insideOf(skin: Skin, among: ReadonlySet<Part>) {
  const { at, triangles, parts } = skin;
  // Lines run up and down, so a triangle only matters over its own shadow on the floor.
  const CELL = 0.02;
  const cells = new Map<number, number[]>();
  const cell = (x: number, z: number) =>
    (Math.floor(x / CELL) + 500) * 1000 + Math.floor(z / CELL) + 500;
  for (let t = 0; t < triangles.length; t += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => triangles[t + k] as number) as [
      number,
      number,
      number,
    ];
    if (![a, b, c].every((i) => among.has(parts[i] as Part))) continue;
    const span = (k: number) => {
      const all = [a, b, c].map((i) => at[i * 3 + k] as number);
      return [Math.min(...all), Math.max(...all)] as [number, number];
    };
    const [x0, x1] = span(0);
    const [z0, z1] = span(2);
    for (let x = Math.floor(x0 / CELL); x <= Math.floor(x1 / CELL); x++)
      for (let z = Math.floor(z0 / CELL); z <= Math.floor(z1 / CELL); z++) {
        const key = (x + 500) * 1000 + z + 500;
        const list = cells.get(key);
        if (list) list.push(t);
        else cells.set(key, [t]);
      }
  }
  const v = (n: number) => at[n] as number;
  return (x: number, y: number, z: number): boolean => {
    let above = 0;
    let below = 0;
    for (const t of cells.get(cell(x, z)) ?? []) {
      const a = (triangles[t] as number) * 3;
      const b = (triangles[t + 1] as number) * 3;
      const c = (triangles[t + 2] as number) * 3;
      const side = (p: number, q: number) =>
        (v(q) - v(p)) * (z - v(p + 2)) - (v(q + 2) - v(p + 2)) * (x - v(p));
      const ab = side(a, b);
      const bc = side(b, c);
      if (ab > 0 !== bc > 0) continue;
      const ca = side(c, a);
      if (ab > 0 !== ca > 0) continue;
      const h =
        (v(c + 1) * ab + v(a + 1) * bc + v(b + 1) * ca) / (ab + bc + ca);
      if (h > y) above++;
      else below++;
    }
    return above % 2 === 1 && below % 2 === 1;
  };
}

const EVERY = { arm: 3, fore: 5, thigh: 14, shin: 16 } as const;
/** Where one side's joints really end up, the collarbone's lift included. */
export function jointsOf(rig: Rig, figure: Figure, side: 1 | -1) {
  const of = (bone: keyof typeof EVERY, name: string): Vec3 => {
    const r = JOINTS[figure][name] as Vec3;
    return transform(
      rig.skin[MIDDLE + (side === 1 ? 0 : EACH) + EVERY[bone]] as Float32Array,
      [side * r[0], r[1], r[2]],
    );
  };
  return {
    shoulder: of("arm", "shoulder"),
    elbow: of("arm", "elbow"),
    wrist: of("fore", "wrist"),
    hip: of("thigh", "hip"),
    knee: of("thigh", "knee"),
    ankle: of("shin", "ankle"),
  };
}
