import {
  INDEX_COUNT,
  INDICES,
  PARTS,
  VERTEX_COUNT,
  VERTICES,
} from "./figure-data";

export const STRIDE = 16;

function bytes(base64: string): Uint8Array {
  const raw = atob(base64);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

export interface FigureMesh {
  vertices: Uint8Array;
  indices: Uint16Array;
}

let cache: FigureMesh | null = null;

/** The whole body, with the right arm and leg mirrored from the left. */
export function figureMesh(): FigureMesh {
  if (cache) return cache;
  const src = bytes(VERTICES);
  const srcIndex = new Uint16Array(bytes(INDICES).buffer);
  let extraVertices = 0;
  let extraIndices = 0;
  for (const p of PARTS) {
    if (p.boneShift === 0) continue;
    extraVertices += p.vertex[1];
    extraIndices += p.index[1];
  }
  const vertices = new Uint8Array((VERTEX_COUNT + extraVertices) * STRIDE);
  const indices = new Uint16Array(INDEX_COUNT + extraIndices);
  vertices.set(src);
  indices.set(srcIndex);
  const view = new DataView(vertices.buffer);
  let v = VERTEX_COUNT;
  let n = INDEX_COUNT;
  for (const p of PARTS) {
    if (p.boneShift === 0) continue;
    const [first, count] = p.vertex;
    vertices.set(
      src.subarray(first * STRIDE, (first + count) * STRIDE),
      v * STRIDE,
    );
    for (let i = 0; i < count; i++) {
      const o = (v + i) * STRIDE;
      view.setInt16(o, -view.getInt16(o, true), true);
      view.setInt8(o + 6, -view.getInt8(o + 6));
      // Petal coordinates run the other way round too.
      view.setInt8(o + 14, -view.getInt8(o + 14));
      view.setUint8(o + 10, view.getUint8(o + 10) + p.boneShift);
      view.setUint8(o + 11, view.getUint8(o + 11) + p.boneShift);
    }
    const [firstIndex, indexCount] = p.index;
    // Swap two corners of each triangle, since mirroring turned them around.
    for (let i = 0; i < indexCount; i += 3) {
      const at = (k: number) =>
        (srcIndex[firstIndex + i + k] as number) - first + v;
      indices[n++] = at(0);
      indices[n++] = at(2);
      indices[n++] = at(1);
    }
    v += count;
  }
  cache = { vertices, indices };
  return cache;
}
