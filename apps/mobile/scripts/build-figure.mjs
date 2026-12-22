// Sculpts the crew figure and writes src/stage/figure-data.ts and
// src/stage/mini-paths.ts. Run from apps/mobile: node scripts/build-figure.mjs
//
// The body is a signed distance field: a few smooth base volumes with one pod
// per muscle melted onto them. Surface nets turn it into a mesh, and every
// vertex remembers its bone, its muscle and how far it sits from the muscle's
// peak. Everyone in the app gets this same body, so nothing about anyone's
// size is ever drawn.
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const OUT = join(dirname(fileURLToPath(import.meta.url)), "../src/stage");

// Same order as MUSCLES in @lite/core. 17 is "no muscle" (skin, joints, head).
const M = [
  "abdominals",
  "abductors",
  "adductors",
  "biceps",
  "calves",
  "chest",
  "forearms",
  "glutes",
  "hamstrings",
  "lats",
  "lower_back",
  "middle_back",
  "neck",
  "quadriceps",
  "shoulders",
  "traps",
  "triceps",
];
const mi = (name) => {
  const i = M.indexOf(name);
  if (i < 0) throw new Error(name);
  return i;
};
const NONE = 17;

// Bones, by index: pelvis, spine, chest, head, left upper arm, left forearm,
// right upper arm, right forearm, left thigh, shin, foot, right thigh, shin, foot.
export const JOINTS = {
  pelvis: [0, 0.95, 0],
  spine: [0, 1.05, 0],
  chest: [0, 1.19, 0],
  head: [0, 1.485, 0],
  upperArm: [0.205, 1.41, -0.005],
  forearm: [0.205, 1.125, -0.005],
  thigh: [0.098, 0.915, 0],
  shin: [0.098, 0.49, 0],
  foot: [0.098, 0.085, -0.012],
};

// --- distance helpers -------------------------------------------------------
const len = Math.hypot;
function ellipsoid(p, c, r, rot) {
  let x = p[0] - c[0];
  let y = p[1] - c[1];
  const z = p[2] - c[2];
  if (rot) {
    const s = Math.sin(rot);
    const k = Math.cos(rot);
    [x, y] = [x * k + y * s, -x * s + y * k];
  }
  const k0 = len(x / r[0], y / r[1], z / r[2]);
  const k1 = len(x / (r[0] * r[0]), y / (r[1] * r[1]), z / (r[2] * r[2]));
  return k1 === 0 ? -Math.min(...r) : (k0 * (k0 - 1)) / k1;
}
/** A capsule whose radius goes from ra at a to rb at b. */
function cone(p, a, b, ra, rb) {
  const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const ap = [p[0] - a[0], p[1] - a[1], p[2] - a[2]];
  const t = Math.min(
    1,
    Math.max(
      0,
      (ap[0] * ab[0] + ap[1] * ab[1] + ap[2] * ab[2]) /
        (ab[0] ** 2 + ab[1] ** 2 + ab[2] ** 2),
    ),
  );
  return (
    len(ap[0] - ab[0] * t, ap[1] - ab[1] * t, ap[2] - ab[2] * t) -
    (ra + (rb - ra) * t)
  );
}
function smin(a, b, k) {
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.min(a, b) - (h * h * k) / 4;
}

// --- the body ----------------------------------------------------------------
// A pod: { m: muscle, c: centre, r: radii, rot?: tilt in the x-y plane }.
const both = (pods) =>
  pods.flatMap((p) => [
    p,
    {
      ...p,
      twin: true,
      f: -p.f,
      c: [-p.c[0], p.c[1], p.c[2]],
      rot: p.rot ? -p.rot : undefined,
    },
  ]);

const torso = {
  bones: [0, 1, 2],
  base: (p) => {
    // A soft column: chest, waist and hips nearly the same width.
    let d = ellipsoid(p, [0, 1.3, -0.004], [0.162, 0.175, 0.112]);
    d = smin(d, ellipsoid(p, [0, 1.12, 0.002], [0.154, 0.19, 0.11]), 0.09);
    d = smin(d, ellipsoid(p, [0, 0.95, -0.002], [0.163, 0.118, 0.112]), 0.08);
    d = smin(
      d,
      cone(p, [-0.15, 1.4, -0.004], [0.15, 1.4, -0.004], 0.062, 0.062),
      0.07,
    );
    return smin(d, cone(p, [0, 1.4, -0.004], [0, 1.5, 0], 0.072, 0.056), 0.06);
  },
  pods: [
    // One oval belly. No six-pack to live up to, and a chest that is a place, not a shape.
    {
      m: "abdominals",
      f: 0,
      c: [0, 1.105, 0.06],
      r: [0.085, 0.132, 0.05],
      p: [0.088, 0.138],
    },
    ...both([
      // Only the volume. What you see is the one band in `petals`.
      {
        m: "chest",
        c: [0.078, 1.332, 0.036],
        r: [0.076, 0.07, 0.058],
        rot: 0.25,
      },
      {
        m: "lats",
        f: 138,
        c: [0.104, 1.215, -0.046],
        r: [0.062, 0.115, 0.058],
        p: [0.062, 0.112],
        rot: -0.12,
      },
      {
        m: "middle_back",
        f: 180,
        c: [0.045, 1.315, -0.066],
        r: [0.046, 0.076, 0.044],
        p: [0.038, 0.07],
        rot: -0.06,
      },
      {
        m: "traps",
        f: 180,
        c: [0.075, 1.428, -0.03],
        r: [0.072, 0.036, 0.05],
        p: [0.066, 0.034],
        rot: -0.22,
      },
      {
        m: "lower_back",
        f: 180,
        c: [0.045, 1.085, -0.06],
        r: [0.042, 0.086, 0.046],
        p: [0.036, 0.078],
      },
      {
        m: "glutes",
        f: 172,
        c: [0.08, 0.93, -0.056],
        r: [0.078, 0.08, 0.058],
        p: [0.068, 0.07],
        rot: 0.1,
      },
      {
        m: "abductors",
        f: 90,
        c: [0.132, 0.965, 0.014],
        r: [0.038, 0.07, 0.06],
        p: [0.05, 0.062],
      },
    ]),
  ],
  // The chest is one band across the body, never two spots.
  petals: [
    {
      m: "chest",
      f: 0,
      c: [0, 1.345, 0.05],
      r: [0.15, 0.05, 0.06],
      p: [0.148, 0.05],
      touch: [-0.075, 0.075],
    },
  ],
  box: [-0.28, 0.76, -0.2, 0.28, 1.58, 0.19],
  weights: (p) => {
    // Pelvis to spine to chest, blended over a hand's width so bends stay soft.
    const w = (y, a, b) => Math.min(1, Math.max(0, (y - a) / (b - a)));
    const s = (t) => t * t * (3 - 2 * t);
    const up = s(w(p[1], 0.98, 1.1));
    const top = s(w(p[1], 1.12, 1.26));
    return top > 0 ? [2, 1, top] : [1, 0, up];
  },
};

const neck = {
  bones: [3],
  base: (p) => cone(p, [0, 1.455, -0.002], [0, 1.58, 0.004], 0.054, 0.052),
  pods: both([
    {
      m: "neck",
      f: 70,
      p: [0.034, 0.036],
      c: [0.03, 1.512, 0.004],
      r: [0.032, 0.04, 0.05],
    },
  ]),
  box: [-0.12, 1.36, -0.12, 0.12, 1.68, 0.12],
};

const upperArm = {
  bones: [4],
  mirror: 2,
  base: (p) =>
    cone(p, [0.205, 1.41, -0.005], [0.205, 1.125, -0.005], 0.062, 0.048),
  pods: [
    {
      m: "shoulders",
      f: 80,
      p: [0.058, 0.074],
      c: [0.224, 1.396, -0.004],
      r: [0.052, 0.074, 0.066],
    },
    {
      m: "biceps",
      f: 4,
      p: [0.046, 0.082],
      c: [0.205, 1.232, 0.021],
      r: [0.043, 0.078, 0.04],
    },
    {
      m: "triceps",
      f: 176,
      p: [0.047, 0.09],
      c: [0.205, 1.24, -0.031],
      r: [0.044, 0.09, 0.04],
    },
  ],
  box: [0.1, 1.04, -0.12, 0.33, 1.52, 0.12],
};
const forearm = {
  bones: [5],
  mirror: 2,
  base: (p) => {
    const d = cone(
      p,
      [0.205, 1.125, -0.005],
      [0.205, 0.89, 0.002],
      0.0445,
      0.041,
    );
    // A mitten: one round shape and a thumb.
    const hand = ellipsoid(p, [0.205, 0.815, 0.008], [0.043, 0.066, 0.055]);
    return smin(
      smin(d, hand, 0.03),
      cone(p, [0.196, 0.845, 0.046], [0.19, 0.806, 0.066], 0.021, 0.02),
      0.02,
    );
  },
  pods: [
    {
      m: "forearms",
      f: 75,
      p: [0.044, 0.08],
      c: [0.219, 1.02, -0.001],
      r: [0.044, 0.085, 0.05],
    },
  ],
  box: [0.1, 0.7, -0.1, 0.31, 1.21, 0.13],
};
const thigh = {
  bones: [8],
  mirror: 3,
  base: (p) => cone(p, [0.098, 0.915, 0], [0.098, 0.49, 0], 0.092, 0.062),
  pods: [
    {
      m: "quadriceps",
      f: 8,
      p: [0.07, 0.155],
      c: [0.105, 0.705, 0.034],
      r: [0.064, 0.152, 0.056],
    },
    {
      m: "adductors",
      f: -82,
      p: [0.052, 0.098],
      c: [0.05, 0.775, -0.002],
      r: [0.044, 0.1, 0.058],
      rot: -0.08,
    },
    {
      m: "hamstrings",
      f: 178,
      p: [0.068, 0.145],
      c: [0.1, 0.69, -0.034],
      r: [0.062, 0.142, 0.053],
    },
  ],
  box: [-0.04, 0.4, -0.13, 0.23, 1.04, 0.14],
};
const shin = {
  bones: [9],
  mirror: 3,
  base: (p) => cone(p, [0.098, 0.49, 0], [0.098, 0.085, -0.012], 0.0575, 0.047),
  pods: [
    {
      m: "calves",
      f: 178,
      p: [0.058, 0.108],
      c: [0.1, 0.335, -0.028],
      r: [0.058, 0.108, 0.05],
    },
  ],
  box: [0, 0, -0.12, 0.2, 0.6, 0.11],
};
const foot = {
  bones: [10],
  mirror: 3,
  base: (p) => {
    let d = cone(p, [0.098, 0.085, -0.012], [0.1, 0.06, 0.0], 0.044, 0.05);
    d = smin(
      d,
      cone(p, [0.098, 0.044, -0.035], [0.106, 0.04, 0.115], 0.046, 0.052),
      0.03,
    );
    // Flat sole.
    return Math.max(d, 0.003 - p[1]);
  },
  pods: [],
  box: [0.0, -0.02, -0.13, 0.21, 0.17, 0.21],
};

/** What gets lit and touched: every pod with a petal, plus the ones that are only a petal. */
const petalsOf = (part) => [
  ...part.pods.filter((x) => x.p),
  ...(part.petals ?? []),
];

function podDistance(pod, p) {
  return ellipsoid(p, pod.c, pod.r, pod.rot);
}
function field(part, p) {
  let d = Number.POSITIVE_INFINITY;
  for (const pod of part.pods)
    d =
      d === Number.POSITIVE_INFINITY
        ? podDistance(pod, p)
        : smin(d, podDistance(pod, p), 0.02);
  const base = part.base(p);
  return d === Number.POSITIVE_INFINITY ? base : smin(d, base, 0.028);
}

/**
 * The muscle under a surface point, and where on its petal the point sits: two
 * coordinates that reach 1 at the petal's rim. They change evenly across the
 * skin, so the shader can draw a clean ellipse on a coarse mesh.
 */
function muscleAt(part, p, n) {
  let best = NONE;
  let bestD = Number.POSITIVE_INFINITY;
  let uv = [2.5, 0];
  for (const pod of petalsOf(part).flatMap((x) =>
    // A wide one can be touched in more than one place.
    (x.touch ?? [0]).map((dx) => ({ ...x, c: [x.c[0] + dx, x.c[1], x.c[2]] })),
  )) {
    const a = (pod.f * Math.PI) / 180;
    const out = [Math.sin(a), Math.cos(a)];
    if (n[0] * out[0] + n[2] * out[1] < -0.12) continue;
    const s = Math.sin(pod.rot ?? 0);
    const k = Math.cos(pod.rot ?? 0);
    const x = (p[0] - pod.c[0]) * out[1] - (p[2] - pod.c[2]) * out[0];
    const y = p[1] - pod.c[1];
    const tilt = Math.cos(a) < 0 ? -1 : 1;
    const u = (x * k + y * s * tilt) / pod.p[0];
    const v = (-x * s * tilt + y * k) / pod.p[1];
    const d = len(u, v);
    if (d < bestD) {
      bestD = d;
      // 32 marks the other side's twin, so the two never blend into each other.
      best = mi(pod.m) + (pod.twin ? 32 : 0);
      const far = Math.min(1, 2.5 / d);
      uv = [u * far, v * far];
    }
  }
  return [best, ...uv];
}

function gradient(f, p) {
  const e = 0.0012;
  const g = [
    f([p[0] + e, p[1], p[2]]) - f([p[0] - e, p[1], p[2]]),
    f([p[0], p[1] + e, p[2]]) - f([p[0], p[1] - e, p[2]]),
    f([p[0], p[1], p[2] + e]) - f([p[0], p[1], p[2] - e]),
  ];
  const l = len(...g) || 1;
  return [g[0] / l, g[1] / l, g[2] / l];
}

/** Naive surface nets over the part's box, then a pull onto the exact surface. */
function mesh(part, step) {
  const [x0, y0, z0, x1, y1, z1] = part.box;
  const nx = Math.ceil((x1 - x0) / step) + 1;
  const ny = Math.ceil((y1 - y0) / step) + 1;
  const nz = Math.ceil((z1 - z0) / step) + 1;
  const f = (p) => field(part, p);
  const grid = new Float32Array(nx * ny * nz);
  const at = (i, j, k) => i + nx * (j + ny * k);
  for (let k = 0; k < nz; k++)
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++)
        grid[at(i, j, k)] = f([x0 + i * step, y0 + j * step, z0 + k * step]);
  const vertAt = new Int32Array(nx * ny * nz).fill(-1);
  const verts = [];
  for (let k = 0; k < nz - 1; k++)
    for (let j = 0; j < ny - 1; j++)
      for (let i = 0; i < nx - 1; i++) {
        let n = 0;
        const sum = [0, 0, 0];
        for (let a = 0; a < 8; a++) {
          const ai = a & 1;
          const aj = (a >> 1) & 1;
          const ak = (a >> 2) & 1;
          const va = grid[at(i + ai, j + aj, k + ak)];
          for (const axis of [1, 2, 4]) {
            if (a & axis) continue;
            const b = a | axis;
            const vb =
              grid[at(i + (b & 1), j + ((b >> 1) & 1), k + ((b >> 2) & 1))];
            if (va < 0 === vb < 0) continue;
            const t = va / (va - vb);
            sum[0] += ai + (axis === 1 ? t : 0);
            sum[1] += aj + (axis === 2 ? t : 0);
            sum[2] += ak + (axis === 4 ? t : 0);
            n++;
          }
        }
        if (n === 0) continue;
        let p = [
          x0 + (i + sum[0] / n) * step,
          y0 + (j + sum[1] / n) * step,
          z0 + (k + sum[2] / n) * step,
        ];
        for (let s = 0; s < 3; s++) {
          const g = gradient(f, p);
          const d = f(p) * 0.8;
          p = [p[0] - g[0] * d, p[1] - g[1] * d, p[2] - g[2] * d];
        }
        vertAt[at(i, j, k)] = verts.length;
        verts.push(p);
      }
  const tris = [];
  const quad = (a, b, c, d, flip) => {
    if (a < 0 || b < 0 || c < 0 || d < 0) return;
    if (flip) tris.push(a, c, b, b, c, d);
    else tris.push(a, b, c, b, d, c);
  };
  for (let k = 1; k < nz - 1; k++)
    for (let j = 1; j < ny - 1; j++)
      for (let i = 1; i < nx - 1; i++) {
        const v = grid[at(i, j, k)] < 0;
        if (v !== grid[at(i + 1, j, k)] < 0)
          quad(
            vertAt[at(i, j - 1, k - 1)],
            vertAt[at(i, j, k - 1)],
            vertAt[at(i, j - 1, k)],
            vertAt[at(i, j, k)],
            !v,
          );
        if (v !== grid[at(i, j + 1, k)] < 0)
          quad(
            vertAt[at(i - 1, j, k - 1)],
            vertAt[at(i - 1, j, k)],
            vertAt[at(i, j, k - 1)],
            vertAt[at(i, j, k)],
            !v,
          );
        if (v !== grid[at(i, j, k + 1)] < 0)
          quad(
            vertAt[at(i - 1, j - 1, k)],
            vertAt[at(i, j - 1, k)],
            vertAt[at(i - 1, j, k)],
            vertAt[at(i, j, k)],
            !v,
          );
      }
  return { verts, tris, f };
}

const STEP = 0.0175;
const parts = [torso, neck, upperArm, forearm, thigh, shin, foot];
const vertexBytes = [];
const indices = [];
const ranges = [];
let vertexCount = 0;
const clamp8 = (v) => Math.max(0, Math.min(255, Math.round(v)));
for (const part of parts) {
  const { verts, tris, f } = mesh(
    part,
    part === foot || part === forearm ? 0.015 : STEP,
  );
  const first = vertexCount;
  const firstIndex = indices.length;
  for (const p of verts) {
    const n = gradient(f, p);
    let occ = 0;
    for (const h of [0.008, 0.018, 0.034]) {
      const d = f([p[0] + n[0] * h, p[1] + n[1] * h, p[2] + n[2] * h]);
      occ += Math.max(0, h - d) / h;
    }
    const ao = Math.max(0, 1 - occ * 0.75);
    const [m, u, v] = muscleAt(part, p, n);
    const [a, b, w] = part.weights
      ? part.weights(p)
      : [part.bones[0], part.bones[0], 1];
    const buf = Buffer.alloc(16);
    buf.writeInt16LE(Math.round(p[0] * 16000), 0);
    buf.writeInt16LE(Math.round(p[1] * 16000), 2);
    buf.writeInt16LE(Math.round(p[2] * 16000), 4);
    buf.writeInt8(Math.round(n[0] * 127), 6);
    buf.writeInt8(Math.round(n[1] * 127), 7);
    buf.writeInt8(Math.round(n[2] * 127), 8);
    buf.writeUInt8(m, 9);
    buf.writeUInt8(a, 10);
    buf.writeUInt8(b, 11);
    buf.writeUInt8(clamp8(w * 255), 12);
    buf.writeUInt8(clamp8(ao * 255), 13);
    buf.writeInt8(Math.round(u * 50), 14);
    buf.writeInt8(Math.round(v * 50), 15);
    vertexBytes.push(buf);
    vertexCount++;
  }
  for (const i of tris) indices.push(first + i);
  ranges.push({
    vertex: [first, verts.length],
    index: [firstIndex, tris.length],
    boneShift: part.mirror ?? 0,
  });
}

// Touch anchors: every pod's peak, pushed out to the skin, with its bone.
const anchors = [];
for (const part of parts) {
  for (const pod of petalsOf(part).flatMap((x) =>
    // A wide one can be touched in more than one place.
    (x.touch ?? [0]).map((dx) => ({ ...x, c: [x.c[0] + dx, x.c[1], x.c[2]] })),
  )) {
    const a = (pod.f * Math.PI) / 180;
    const dir = [Math.sin(a), 0, Math.cos(a)];
    const l = 1;
    const p = [
      pod.c[0] + (dir[0] / l) * pod.r[0] * 0.8,
      pod.c[1],
      pod.c[2] + (dir[2] / l) * pod.r[2] * 0.8,
    ];
    const bone = part.weights
      ? (([a, b, w]) => (w > 0.5 ? a : b))(part.weights(p))
      : part.bones[0];
    const n = [dir[0] / l, 0, dir[2] / l];
    anchors.push([mi(pod.m), bone, ...p, ...n]);
    if (part.mirror)
      anchors.push([
        mi(pod.m),
        bone + part.mirror,
        -p[0],
        p[1],
        p[2],
        -n[0],
        0,
        n[2],
      ]);
  }
}

const round = (v) => Math.round(v * 1000) / 1000;
const vb = Buffer.concat(vertexBytes).toString("base64");
const ib = Buffer.from(Uint16Array.from(indices).buffer).toString("base64");
writeFileSync(
  join(OUT, "figure-data.ts"),
  `// Generated by scripts/build-figure.mjs. Don't edit by hand.
// 16 bytes a vertex: position int16 x3 (1/16000 m), normal int8 x3, muscle (+32 on the right),
// bone A, bone B, weight of A, cavity shade, place on the petal int8 x2 (1/50).
export const VERTEX_COUNT = ${vertexCount};
export const INDEX_COUNT = ${indices.length};
/** Limb parts are stored once, for the left side. boneShift is how far the right side's bone is. */
export const PARTS: readonly {
  vertex: readonly [number, number];
  index: readonly [number, number];
  boneShift: number;
}[] = ${JSON.stringify(ranges)};
/** [muscle, bone, x, y, z, nx, ny, nz] for each pod, both sides, in the rest pose. */
export const ANCHORS: readonly (readonly number[])[] = ${JSON.stringify(anchors.map((a) => a.map(round)))};
export const VERTICES =
  "${vb}";
export const INDICES =
  "${ib}";
`,
);

// --- flat outlines for lists -------------------------------------------------
// Front and back silhouettes of the same field, one path per muscle, so a tiny
// body in a list is the 3D one seen from far away.
const ARM = 0.0; // Arms hang straight; the drawing keeps them clear of the hips.
function flat(view) {
  const S = 0.004;
  const X0 = -0.34;
  const Y0 = 0;
  const W = Math.round(0.68 / S);
  const H = Math.round(1.86 / S);
  const id = new Int16Array(W * H).fill(-1);
  const depth = new Float32Array(W * H).fill(-1e9);
  const draw = (part, mirror) => {
    const [bx0, by0, , bx1, by1] = part.box;
    for (let j = 0; j < H; j++) {
      const y = Y0 + (j + 0.5) * S;
      if (y < by0 || y > by1) continue;
      for (let i = 0; i < W; i++) {
        const sx = X0 + (i + 0.5) * S;
        // A little daylight between the arms and the body.
        const isArm = part === upperArm || part === forearm;
        const splay = isArm ? 0.035 + ARM + Math.max(0, 1.41 - y) * 0.13 : 0;
        const legGap =
          part === thigh || part === shin || part === foot ? 0.012 : 0;
        const x = mirror ? -sx - splay - legGap : sx - splay - legGap;
        if (x < bx0 || x > bx1) continue;
        // March toward the body from the viewer's side.
        const dir = view === "front" ? -1 : 1;
        let z = view === "front" ? 0.2 : -0.2;
        let hit = false;
        for (let s = 0; s < 40; s++) {
          const d = field(part, [x, y, z]);
          if (d < 0.0008) {
            hit = true;
            break;
          }
          z += dir * Math.max(d, 0.001);
          if (Math.abs(z) > 0.24) break;
        }
        if (!hit) continue;
        const near = view === "front" ? z : -z;
        const at = i + W * j;
        if (near <= depth[at]) continue;
        depth[at] = near;
        const hitP = [x, y, z];
        const [m, u, v] = muscleAt(
          part,
          hitP,
          gradient((q) => field(part, q), hitP),
        );
        id[at] = len(u, v) <= 1 ? m & 31 : NONE;
      }
    }
  };
  for (const part of parts) {
    draw(part, false);
    if (part.mirror) draw(part, true);
  }
  // The head: the plain round one. Each person's own shape goes on top in the app.
  return { id, W, H, S, X0 };
}

/** Outlines the cells where `inside` is true as closed, simplified loops. */
function trace(inside, W, H) {
  const next = new Map();
  const key = (x, y) => x + (W + 1) * y;
  const add = (a, b) => {
    const list = next.get(a) ?? [];
    list.push(b);
    next.set(a, list);
  };
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      if (!inside(x, y)) continue;
      if (!inside(x, y - 1)) add(key(x, y), key(x + 1, y));
      if (!inside(x + 1, y)) add(key(x + 1, y), key(x + 1, y + 1));
      if (!inside(x, y + 1)) add(key(x + 1, y + 1), key(x, y + 1));
      if (!inside(x - 1, y)) add(key(x, y + 1), key(x, y));
    }
  const loops = [];
  while (next.size > 0) {
    const [start] = next.keys();
    const loop = [];
    let cur = start;
    do {
      loop.push([cur % (W + 1), Math.floor(cur / (W + 1))]);
      const list = next.get(cur);
      const to = list.pop();
      if (list.length === 0) next.delete(cur);
      cur = to;
    } while (cur !== start && next.has(cur));
    loops.push(loop);
  }
  return loops;
}
function simplify(points, eps) {
  if (points.length < 3) return points;
  const [a, b] = [points[0], points[points.length - 1]];
  let far = 0;
  let index = 0;
  const l = len(b[0] - a[0], b[1] - a[1]) || 1;
  for (let i = 1; i < points.length - 1; i++) {
    const p = points[i];
    const d =
      a[0] === b[0] && a[1] === b[1]
        ? len(p[0] - a[0], p[1] - a[1])
        : Math.abs(
            (b[0] - a[0]) * (a[1] - p[1]) - (a[0] - p[0]) * (b[1] - a[1]),
          ) / l;
    if (d > far) {
      far = d;
      index = i;
    }
  }
  if (far <= eps) return [a, b];
  return [
    ...simplify(points.slice(0, index + 1), eps).slice(0, -1),
    ...simplify(points.slice(index), eps),
  ];
}
function path(loops, W, H, minArea) {
  // 100 units is the figure's 1.86 m, so a height of 100 fits a viewBox.
  const u = 100 / H;
  let out = "";
  for (const loop of loops) {
    let area = 0;
    for (let i = 0; i < loop.length; i++) {
      const [x1, y1] = loop[i];
      const [x2, y2] = loop[(i + 1) % loop.length];
      area += x1 * y2 - x2 * y1;
    }
    if (Math.abs(area) / 2 < minArea) continue;
    const pts = simplify([...loop, loop[0]], 1.1).slice(0, -1);
    if (pts.length < 3) continue;
    // Quadratic curves through the midpoints, so the outline is round.
    const q = (v) => Math.round(v * 10) / 10;
    const sx = (x) => q((x - W / 2) * u + 20);
    const sy = (y) => q(100 - y * u);
    const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    const m0 = mid(pts[pts.length - 1], pts[0]);
    out += `M${sx(m0[0])} ${sy(m0[1])}`;
    for (let i = 0; i < pts.length; i++) {
      const m = mid(pts[i], pts[(i + 1) % pts.length]);
      out += `Q${sx(pts[i][0])} ${sy(pts[i][1])} ${sx(m[0])} ${sy(m[1])}`;
    }
    out += "Z";
  }
  return out;
}
const minis = {};
for (const view of ["front", "back"]) {
  const { id, W, H } = flat(view);
  const at = (x, y) =>
    x < 0 || y < 0 || x >= W || y >= H ? -1 : id[x + W * y];
  const muscles = {};
  M.forEach((name, i) => {
    const d = path(
      trace((x, y) => at(x, y) === i, W, H),
      W,
      H,
      40,
    );
    if (d) muscles[name] = d;
  });
  minis[view] = {
    body: path(
      trace((x, y) => at(x, y) >= 0, W, H),
      W,
      H,
      60,
    ),
    muscles,
  };
}
writeFileSync(
  join(OUT, "mini-paths.ts"),
  `// Generated by scripts/build-figure.mjs. Don't edit by hand.
// The figure from the front and the back as SVG paths in a 40 x 100 box.
export const MINI: Record<
  "front" | "back",
  { body: string; muscles: Record<string, string> }
> = ${JSON.stringify(minis)};
`,
);
console.log(
  `${vertexCount} vertices, ${indices.length / 3} triangles, ${Math.round((vb.length + ib.length) / 1024)} KB, minis ${Math.round(JSON.stringify(minis).length / 1024)} KB`,
);
