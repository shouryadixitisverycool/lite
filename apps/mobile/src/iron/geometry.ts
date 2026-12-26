import type { V3 } from "./math";
import type { Part } from "./pack";

/** Floats per vertex: position 3, normal 3, colour 3, metalness 1, roughness 1. */
export const STRIDE = 11;

export interface Surface {
  color: V3;
  /** 0 paint or rubber, 1 bare metal. */
  metal: number;
  /** 0 mirror, 1 chalk. */
  rough: number;
}

export interface MeshData {
  vertices: Float32Array;
  indices: Uint16Array;
}

export const hex = (h: string): V3 => {
  const n = Number.parseInt(h.slice(1), 16);
  // To linear light, which is what the shader works in.
  const c = (v: number) => (v / 255) ** 2.2;
  return [c((n >> 16) & 255), c((n >> 8) & 255), c(n & 255)];
};

export const shade = (c: V3, k: number): V3 => [c[0] * k, c[1] * k, c[2] * k];

interface Instance {
  part: Part;
  at: V3;
  scale: V3;
  front: boolean;
  bore: number;
  morph?: { wide: Part; weight: number } | undefined;
}

/** Join the parts directly into one upload. No intermediate arrays per vertex. */
export function join(
  parts: readonly Instance[],
  materials: readonly Surface[],
): MeshData {
  let count = 0,
    corners = 0;
  for (const { part } of parts) {
    count += part.data.length / 7;
    corners += part.indices.length;
  }
  if (count > 65535) throw Error("Equipment exceeds 16-bit indices");
  const vertices = new Float32Array(count * STRIDE);
  const indices = new Uint16Array(corners);
  let v = 0,
    t = 0;
  for (const { part, at, scale, front, bore, morph } of parts) {
    const base = v / STRIDE;
    const [sx, sy, sz] = scale;
    const a = part.data;
    for (let i = 0; i < a.length; i += 7) {
      let x = a[i] as number,
        y = a[i + 1] as number,
        z = a[i + 2] as number;
      if (morph) {
        const w = morph.wide.data;
        x += ((w[i] as number) - x) * morph.weight;
        y += ((w[i + 1] as number) - y) * morph.weight;
        z += ((w[i + 2] as number) - z) * morph.weight;
      }
      if (bore) {
        // The steel hub stays the same size. Stretch the plate's web only.
        const r = Math.hypot(y, z);
        const f = Math.max(0, (0.855 - r) / (0.855 - 0.28));
        const k = 1 + ((bore / sy - 0.28) * f) / r;
        y *= k;
        z *= k;
      }
      const nx = (a[i + 3] as number) / sx,
        ny = (a[i + 4] as number) / sy,
        nz = (a[i + 5] as number) / sz;
      const len = Math.sqrt(nx * nx + ny * ny + nz * nz);
      const s = materials[a[i + 6] as number] as Surface;
      vertices[v++] = at[0] + (front ? -z * sz : x * sx);
      vertices[v++] = at[1] + y * sy;
      vertices[v++] = at[2] + (front ? x * sx : z * sz);
      vertices[v++] = (front ? -nz : nx) / len;
      vertices[v++] = ny / len;
      vertices[v++] = (front ? nx : nz) / len;
      vertices[v++] = s.color[0];
      vertices[v++] = s.color[1];
      vertices[v++] = s.color[2];
      vertices[v++] = s.metal;
      vertices[v++] = s.rough;
    }
    for (let j = 0; j < part.indices.length; j++)
      indices[t++] = base + (part.indices[j] as number);
  }
  return { vertices, indices };
}

export type { Instance };
