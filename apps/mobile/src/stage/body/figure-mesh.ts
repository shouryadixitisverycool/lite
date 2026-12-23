import {
  CHANGE,
  type Figure,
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

/** Triangles from `at` on. Each corner is stored as how far it is behind the next new vertex. */
export function corners(data: Uint8Array, at: number, count: number) {
  const out = new Uint16Array(count);
  let next = 0;
  let o = at;
  for (let i = 0; i < count; i++) {
    let code = 0;
    let shift = 0;
    let byte: number;
    do {
      byte = data[o++] as number;
      code |= (byte & 127) << shift;
      shift += 7;
    } while (byte > 127);
    out[i] = next - code;
    if (code === 0) next++;
  }
  return out;
}

/** The same bone on the other side. Middle bones are their own. */
const across = (bone: number) =>
  bone < FIRST_SIDE
    ? bone
    : bone < FIRST_SIDE + SIDE_BONES
      ? bone + SIDE_BONES
      : bone - SIDE_BONES;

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

/** The second body is stored as what it adds to the first, one column after another. */
function change(vertices: Uint8Array) {
  const view = new DataView(vertices.buffer);
  const all = bytes(CHANGE);
  const add = new DataView(all.buffer);
  for (let i = 0; i < VERTEX_COUNT; i++) {
    const o = i * STRIDE;
    for (let k = 0; k < 5; k++)
      view.setInt16(
        o + k * 2,
        view.getInt16(o + k * 2, true) +
          add.getInt16((k * VERTEX_COUNT + i) * 2, true),
        true,
      );
    vertices[o + 22] =
      (vertices[o + 22] as number) + (all[VERTEX_COUNT * 10 + i] as number);
  }
}

const cache = new Map<Figure, FigureMesh>();

/** A whole body. Only the left half is stored; the right one is its mirror. Both bodies share their triangles. */
export function figureMesh(figure: Figure): FigureMesh {
  const done = cache.get(figure);
  if (done) return done;
  const left = bytes(VERTICES);
  if (figure === "female") change(left);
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
  const [other] = cache.values();
  const indices = other?.indices ?? triangles();
  const shadow = other?.shadow ?? coarse(vertices, indices);
  const mesh = { vertices, indices, shadow };
  cache.set(figure, mesh);
  return mesh;
}

function triangles(): Uint16Array {
  const left = corners(bytes(INDICES), 0, INDEX_COUNT);
  const indices = new Uint16Array(INDEX_COUNT * 2);
  indices.set(left);
  // Mirroring turns a triangle around, so two of its corners swap.
  for (let i = 0; i < INDEX_COUNT; i += 3)
    for (const [k, from] of [0, 2, 1].entries())
      indices[INDEX_COUNT + i + k] = (left[i + from] as number) + VERTEX_COUNT;
  return indices;
}

/** A direction from the two numbers it is packed in. */
export function unpack(a: number, b: number): [number, number, number] {
  const x = a / 32767;
  const y = b / 32767;
  const z = 1 - Math.abs(x) - Math.abs(y);
  const fold = Math.max(-z, 0);
  const n = [x - Math.sign(x) * fold, y - Math.sign(y) * fold, z] as const;
  const l = Math.hypot(...n);
  return [n[0] / l, n[1] / l, n[2] / l];
}

/** A middle point of a muscle: muscle, bone, place, way it faces. */
export type Anchor = readonly [
  muscle: number,
  bone: number,
  x: number,
  y: number,
  z: number,
  nx: number,
  ny: number,
  nz: number,
];
const anchors = new Map<Figure, readonly Anchor[]>();

/** Middle points of a body's muscles, on both sides. */
export function anchorsOf(figure: Figure): readonly Anchor[] {
  const done = anchors.get(figure);
  if (done) return done;
  const view = new DataView(figureMesh(figure).vertices.buffer);
  const out = LEFT_ANCHORS.flatMap(([muscle, bone, vertex]): Anchor[] => {
    const at = (k: number) => view.getInt16(vertex * STRIDE + k, true);
    const [x, y, z] = [at(0) / 16000, at(2) / 16000, at(4) / 16000];
    const [nx, ny, nz] = unpack(at(6), at(8));
    const left: Anchor = [muscle, bone, x, y, z, nx, ny, nz];
    return x < 0.01
      ? [left]
      : [left, [muscle, across(bone), -x, y, z, -nx, ny, nz]];
  });
  anchors.set(figure, out);
  return out;
}
