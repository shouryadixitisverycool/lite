// Builds the stage's meshes in code: turned (lathe) parts, boxes, tubes and
// raised numerals. Everything about a surface lives in its vertices, so a whole
// barbell or plate is one draw call and there are no textures to load.
import type { V3 } from "./math";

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

type Move = (p: V3, isNormal: boolean) => V3;

/** Collects parts into one mesh. `within` moves everything added inside it. */
export class MeshBuilder {
  private v: number[] = [];
  private i: number[] = [];
  private count = 0;
  private moves: Move[] = [];

  within(move: Move, add: () => void): this {
    this.moves.push(move);
    add();
    this.moves.pop();
    return this;
  }

  vertex(p: V3, n: V3, s: Surface): number {
    let pos = p;
    let nor = n;
    for (let k = this.moves.length - 1; k >= 0; k--) {
      const m = this.moves[k] as Move;
      pos = m(pos, false);
      nor = m(nor, true);
    }
    this.v.push(...pos, ...nor, ...s.color, s.metal, s.rough);
    return this.count++;
  }

  tri(a: number, b: number, c: number): void {
    this.i.push(a, b, c);
  }

  /**
   * Turns a profile around the X axis. `profile` runs along x with a radius.
   * Each span is flat shaded along its length, so edges stay crisp, and
   * smooth around.
   */
  lathe(
    profile: readonly (readonly [x: number, r: number])[],
    surface: Surface | ((span: number) => Surface),
    segments = 48,
    /** Blend the shading along the profile too, for balls. */
    smooth = false,
  ): this {
    for (let k = 1; k < profile.length; k++) {
      const [x0, r0] = profile[k - 1] as readonly [number, number];
      const [x1, r1] = profile[k] as readonly [number, number];
      const dx = x1 - x0;
      const dr = r1 - r0;
      const len = Math.hypot(dx, dr) || 1;
      const flat = [-dr / len, dx / len] as const;
      const blend = (i: number) => {
        const [xa, ra] = profile[Math.max(0, i - 1)] as readonly [
          number,
          number,
        ];
        const [xb, rb] = profile[
          Math.min(profile.length - 1, i + 1)
        ] as readonly [number, number];
        const l = Math.hypot(xb - xa, rb - ra) || 1;
        return [-(rb - ra) / l, (xb - xa) / l] as const;
      };
      const [n0x, n0r] = smooth ? blend(k - 1) : flat;
      const [n1x, n1r] = smooth ? blend(k) : flat;
      const s = typeof surface === "function" ? surface(k - 1) : surface;
      let prev = -1;
      for (let j = 0; j <= segments; j++) {
        const a = (j / segments) * Math.PI * 2;
        const c = Math.cos(a);
        const d = Math.sin(a);
        const first = this.vertex(
          [x0, r0 * c, r0 * d],
          [n0x, n0r * c, n0r * d],
          s,
        );
        this.vertex([x1, r1 * c, r1 * d], [n1x, n1r * c, n1r * d], s);
        if (prev >= 0) {
          this.tri(prev, first, prev + 1);
          this.tri(first, first + 1, prev + 1);
        }
        prev = first;
      }
    }
    return this;
  }

  /** A box centred on `c` with its edges cut back by `bevel`. */
  box(c: V3, size: V3, s: Surface, bevel = 0): this {
    const h: V3 = [size[0] / 2, size[1] / 2, size[2] / 2];
    const face = (n: V3, u: V3, v: V3, du: number, dv: number, dn: number) => {
      const p = (a: number, b: number): V3 => [
        c[0] + n[0] * dn + u[0] * du * a + v[0] * dv * b,
        c[1] + n[1] * dn + u[1] * du * a + v[1] * dv * b,
        c[2] + n[2] * dn + u[2] * du * a + v[2] * dv * b,
      ];
      const a = this.vertex(p(-1, -1), n, s);
      this.vertex(p(1, -1), n, s);
      this.vertex(p(1, 1), n, s);
      this.vertex(p(-1, 1), n, s);
      this.tri(a, a + 1, a + 2);
      this.tri(a, a + 2, a + 3);
    };
    const b = bevel;
    const [x, y, z] = h;
    const X: V3 = [1, 0, 0];
    const Y: V3 = [0, 1, 0];
    const Z: V3 = [0, 0, 1];
    for (const d of [-1, 1] as const) {
      face([d, 0, 0], Y, Z, y - b, z - b, x);
      face([0, d, 0], X, Z, x - b, z - b, y);
      face([0, 0, d], X, Y, x - b, y - b, z);
    }
    if (b > 0) {
      const q = Math.SQRT1_2;
      const w = b * q;
      const m = b / 2;
      // Each strip sits at the middle of the edge it cuts.
      const strip = (at: V3, n: V3, along: V3, l: number, across: V3) => {
        const p = (i: number, j: number): V3 => [
          c[0] + at[0] + along[0] * l * i + across[0] * w * j,
          c[1] + at[1] + along[1] * l * i + across[1] * w * j,
          c[2] + at[2] + along[2] * l * i + across[2] * w * j,
        ];
        const a = this.vertex(p(-1, -1), n, s);
        this.vertex(p(1, -1), n, s);
        this.vertex(p(1, 1), n, s);
        this.vertex(p(-1, 1), n, s);
        this.tri(a, a + 1, a + 2);
        this.tri(a, a + 2, a + 3);
      };
      for (const d of [-1, 1])
        for (const e of [-1, 1]) {
          strip([d * (x - m), e * (y - m), 0], [d * q, e * q, 0], Z, z - b, [
            -e * q,
            d * q,
            0,
          ]);
          strip([d * (x - m), 0, e * (z - m)], [d * q, 0, e * q], Y, y - b, [
            -e * q,
            0,
            d * q,
          ]);
          strip([0, d * (y - m), e * (z - m)], [0, d * q, e * q], X, x - b, [
            0,
            -e * q,
            d * q,
          ]);
        }
    }
    return this;
  }

  /** A round bar bent along `points`, for handles, hooks and bands. */
  tube(points: readonly V3[], r: number, s: Surface, around = 10): this {
    let prev = -1;
    points.forEach((p, k) => {
      const a = points[Math.max(0, k - 1)] as V3;
      const b = points[Math.min(points.length - 1, k + 1)] as V3;
      const t = unit([b[0] - a[0], b[1] - a[1], b[2] - a[2]]);
      const side = unit(cross(t, Math.abs(t[2]) > 0.9 ? [0, 1, 0] : [0, 0, 1]));
      const up = cross(side, t);
      const start = this.count;
      for (let j = 0; j <= around; j++) {
        const g = (j / around) * Math.PI * 2;
        const n: V3 = [
          side[0] * Math.cos(g) + up[0] * Math.sin(g),
          side[1] * Math.cos(g) + up[1] * Math.sin(g),
          side[2] * Math.cos(g) + up[2] * Math.sin(g),
        ];
        this.vertex([p[0] + n[0] * r, p[1] + n[1] * r, p[2] + n[2] * r], n, s);
        if (prev >= 0 && j > 0) {
          this.tri(prev + j - 1, start + j - 1, prev + j);
          this.tri(start + j - 1, start + j, prev + j);
        }
      }
      prev = start;
    });
    return this;
  }

  /** Cast numerals standing `height` proud of the plane x = `x`, reading from +x. */
  text(
    label: string,
    center: readonly [y: number, z: number],
    size: number,
    x: number,
    height: number,
    s: Surface,
  ): this {
    const adv = 0.78;
    const glyphs = [...label];
    const widths = glyphs.map((g) =>
      g === "." ? 0.34 : g === "1" ? 0.55 : adv,
    );
    const total = widths.reduce((a, b) => a + b, 0);
    let pen = -total / 2;
    glyphs.forEach((g, i) => {
      const w = widths[i] as number;
      for (const line of STROKES[g] ?? [])
        for (let k = 1; k < line.length; k++) {
          const a = line[k - 1] as Pt;
          const b = line[k] as Pt;
          const put = (p: Pt): readonly [number, number] => [
            // y points down, and seen from +x the reading direction is -z.
            center[0] + (p[1] - 0.5) * size,
            center[1] - (pen + w / 2 + (p[0] - 0.5) * 0.56) * size,
          ];
          this.rib(put(a), put(b), size * 0.085, x, height, s);
        }
      pen += w;
    });
    return this;
  }

  /** One raised stroke with round ends, on the plane x = `x`. */
  private rib(
    a: readonly [number, number],
    b: readonly [number, number],
    r: number,
    x: number,
    h: number,
    s: Surface,
  ): void {
    const ang = Math.atan2(b[1] - a[1], b[0] - a[0]);
    const ring: { y: number; z: number; n: V3 }[] = [];
    const CAP = 5;
    for (const [end, from] of [
      [b, ang - Math.PI / 2],
      [a, ang + Math.PI / 2],
    ] as const)
      for (let j = 0; j <= CAP; j++) {
        const g = from + (j / CAP) * Math.PI;
        ring.push({
          y: end[0] + Math.cos(g) * r,
          z: end[1] + Math.sin(g) * r,
          n: [0.5, Math.cos(g) * 0.866, Math.sin(g) * 0.866],
        });
      }
    const top = this.count;
    for (const p of ring) this.vertex([x + h, p.y, p.z], [1, 0, 0], s);
    for (let j = 2; j < ring.length; j++) this.tri(top, top + j - 1, top + j);
    const wall = this.count;
    for (const p of ring) {
      this.vertex([x + h, p.y, p.z], p.n, s);
      this.vertex([x, p.y + p.n[1] * r * 0.4, p.z + p.n[2] * r * 0.4], p.n, s);
    }
    const n = ring.length;
    for (let j = 0; j < n; j++) {
      const p = wall + j * 2;
      const q = wall + ((j + 1) % n) * 2;
      this.tri(p, q, p + 1);
      this.tri(q, q + 1, p + 1);
    }
  }

  build(): MeshData {
    if (this.count > 65_535) throw new Error("mesh too big for 16-bit indices");
    return {
      vertices: new Float32Array(this.v),
      indices: new Uint16Array(this.i),
    };
  }
}

/** The same line with every corner bent round, starting `r` before it. */
export function rounded(points: readonly V3[], r: number): V3[] {
  const out: V3[] = [];
  for (const [i, p] of points.entries()) {
    const a = points[i - 1];
    const b = points[i + 1];
    if (!a || !b) {
      out.push(p);
      continue;
    }
    const toward = (q: V3): V3 => {
      const d: V3 = [q[0] - p[0], q[1] - p[1], q[2] - p[2]];
      const k = Math.min(0.5, r / (Math.hypot(...d) || 1));
      return [p[0] + d[0] * k, p[1] + d[1] * k, p[2] + d[2] * k];
    };
    const [s, e] = [toward(a), toward(b)];
    for (let j = 0; j <= 6; j++) {
      const t = j / 6;
      const mix = (n: 0 | 1 | 2) =>
        (1 - t) ** 2 * s[n] + 2 * t * (1 - t) * p[n] + t ** 2 * e[n];
      out.push([mix(0), mix(1), mix(2)]);
    }
  }
  return out;
}

const cross = (a: V3, b: V3): V3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const unit = (a: V3): V3 => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};

export const moveBy =
  (d: V3): Move =>
  (p, isNormal) =>
    isNormal ? p : [p[0] + d[0], p[1] + d[1], p[2] + d[2]];

/** Mirrors across x = 0, for the other end of a bar. The shader lights both faces, so winding doesn't matter. */
export const mirrorX: Move = (p) => [-p[0], p[1], p[2]];

/** Turns the X axis to point along Y, for upright posts. */
export const upright: Move = (p) => [-p[1], p[0], p[2]];

/** Turns something built facing +x (like cast numerals) to face the viewer, +z. */
export const faceViewer: Move = (p) => [-p[2], p[1], p[0]];

export const spinX =
  (a: number): Move =>
  (p) => [
    p[0],
    p[1] * Math.cos(a) - p[2] * Math.sin(a),
    p[1] * Math.sin(a) + p[2] * Math.cos(a),
  ];

type Pt = readonly [number, number];

const arc = (
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  from: number,
  to: number,
  n = 8,
): Pt[] =>
  Array.from({ length: n + 1 }, (_, i) => {
    const a = ((from + ((to - from) * i) / n) * Math.PI) / 180;
    return [cx + Math.cos(a) * rx, cy + Math.sin(a) * ry] as const;
  });

/** Stroke numerals in a 1 x 1 box, y down, drawn for casting: open and thick. */
const STROKES: Record<string, readonly (readonly Pt[])[]> = {
  "0": [
    [
      ...arc(0.5, 0.32, 0.36, 0.32, 180, 360),
      ...arc(0.5, 0.68, 0.36, 0.32, 0, 180),
      [0.14, 0.32],
    ],
  ],
  "1": [
    [
      [0.25, 0.2],
      [0.55, 0],
      [0.55, 1],
    ],
  ],
  "2": [[...arc(0.5, 0.3, 0.36, 0.3, 180, 380), [0.14, 1], [0.88, 1]]],
  "3": [
    [
      ...arc(0.48, 0.26, 0.34, 0.26, 190, 450),
      ...arc(0.48, 0.74, 0.38, 0.26, 270, 530),
    ],
  ],
  "4": [
    [
      [0.7, 1],
      [0.7, 0],
      [0.1, 0.7],
      [0.92, 0.7],
    ],
  ],
  "5": [
    [
      [0.82, 0],
      [0.22, 0],
      [0.18, 0.44],
      ...arc(0.48, 0.68, 0.36, 0.32, 230, 510, 10),
    ],
  ],
  "6": [[[0.72, 0], [0.24, 0.5], ...arc(0.5, 0.7, 0.36, 0.3, 200, 560, 14)]],
  "7": [
    [
      [0.12, 0],
      [0.88, 0],
      [0.4, 1],
    ],
  ],
  "8": [
    arc(0.5, 0.25, 0.31, 0.25, 0, 360, 14),
    arc(0.5, 0.74, 0.37, 0.26, 0, 360, 14),
  ],
  "9": [[...arc(0.5, 0.3, 0.36, 0.3, 380, 20, 14), [0.76, 0.5], [0.28, 1]]],
  ".": [
    [
      [0.49, 0.98],
      [0.51, 0.98],
    ],
  ],
};
