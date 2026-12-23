import {
  INDEX_COUNT,
  INDICES,
  LEFT_ANCHORS,
  VERTEX_COUNT,
  VERTICES,
} from "./figure-data";
import { BONES, SIDE_BONES } from "./skeleton";

export const STRIDE = 24;
/** Added to a muscle's number on the right side, so a lift done with one arm can show it. */
export const RIGHT = 32;
const FIRST_SIDE = BONES - SIDE_BONES * 2;

export function bytes(base64: string): Uint8Array {
  const raw = atob(base64);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

/** The same bone on the other side. Middle bones are their own. */
const across = (bone: number) =>
  bone < FIRST_SIDE
    ? bone
    : bone < FIRST_SIDE + SIDE_BONES
      ? bone + SIDE_BONES
      : bone - SIDE_BONES;

/** Middle points of the muscles on both sides: muscle, bone, place, way it faces. */
export const ANCHORS: readonly (readonly number[])[] = LEFT_ANCHORS.flatMap(
  (a) => {
    const [m, b, x, y, z, nx, ny, nz] = a as [
      number,
      number,
      number,
      number,
      number,
      number,
      number,
      number,
    ];
    return x < 0.01 ? [a] : [a, [m, across(b), -x, y, z, -nx, ny, nz]];
  },
);

export interface FigureMesh {
  vertices: Uint8Array;
  indices: Uint16Array;
  /** Far fewer triangles over the same vertices, for the flat shadow. */
  shadow: Uint16Array;
}

/** Corners that share a small cube and a bone become one. Triangles that lose their area go. */
function coarse(vertices: Uint8Array, indices: Uint16Array): Uint16Array {
  const view = new DataView(vertices.buffer);
  const first = new Map<number, number>();
  const to = new Uint16Array(vertices.length / STRIDE);
  for (let i = 0; i < to.length; i++) {
    const o = i * STRIDE;
    let key = vertices[o + 10] as number;
    for (let k = 0; k < 6; k += 2)
      key = key * 256 + Math.round(view.getInt16(o + k, true) / 400) + 100;
    const at = first.get(key) ?? i;
    first.set(key, at);
    to[i] = at;
  }
  const out: number[] = [];
  const seen = new Set<number>();
  for (let i = 0; i < indices.length; i += 3) {
    const a = to[indices[i] as number] as number;
    const b = to[indices[i + 1] as number] as number;
    const c = to[indices[i + 2] as number] as number;
    if (a === b || b === c || a === c) continue;
    // A shadow is one flat colour, so a triangle that is there twice adds nothing.
    const low = Math.min(a, b, c);
    const high = Math.max(a, b, c);
    const id = (low * 65536 + (a + b + c - low - high)) * 65536 + high;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(a, b, c);
  }
  return new Uint16Array(out);
}

let cache: FigureMesh | null = null;

/** The whole body. Only the left half is stored; the right one is its mirror. */
export function figureMesh(): FigureMesh {
  if (cache) return cache;
  const left = bytes(VERTICES);
  const leftIndex = new Uint16Array(bytes(INDICES).buffer);
  const vertices = new Uint8Array(left.length * 2);
  vertices.set(left);
  vertices.set(left, left.length);
  const view = new DataView(vertices.buffer);
  for (let i = VERTEX_COUNT; i < VERTEX_COUNT * 2; i++) {
    const o = i * STRIDE;
    view.setInt16(o, -view.getInt16(o, true), true);
    // The first half of a packed normal is its x.
    view.setInt16(o + 6, -view.getInt16(o + 6, true), true);
    for (let k = 10; k < 14; k++)
      vertices[o + k] = across(vertices[o + k] as number);
    vertices[o + 18] = (vertices[o + 18] as number) + RIGHT;
  }
  const indices = new Uint16Array(INDEX_COUNT * 2);
  indices.set(leftIndex);
  // Mirroring turns a triangle around, so two of its corners swap.
  for (let i = 0; i < INDEX_COUNT; i += 3)
    for (const [k, from] of [0, 2, 1].entries())
      indices[INDEX_COUNT + i + k] =
        (leftIndex[i + from] as number) + VERTEX_COUNT;
  cache = { vertices, indices, shadow: coarse(vertices, indices) };
  return cache;
}
