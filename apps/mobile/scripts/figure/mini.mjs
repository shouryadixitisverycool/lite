// Draws the stage's body flat, front and back, and writes it as SVG paths to
// src/stage/mini-paths.ts. Run it after build.py, so both figures always match:
//   node scripts/figure/mini.mjs
import { writeFileSync } from "node:fs";
import { registerHooks } from "node:module";

// The app's own files leave out ".ts" when they import each other.
registerHooks({
  resolve: (name, context, next) =>
    next(/^\.\.?\/[^.]+$/.test(name) ? `${name}.ts` : name, context),
});
const stage = new URL("../../src/stage/", import.meta.url);
const load = (name) => import(new URL(`${name}.ts`, stage));
const { figureMesh, bytes, corners, STRIDE } = await load("figure-mesh");
const { solveRig, pose, BONE } = await load("skeleton");
const { FACE } = await load("figure-data");
const { HAIR_INDICES, HAIR_PARTS, HAIR_VERTICES } = await load("hair-data");

// MUSCLES in @lite/core has the same order.
const MUSCLES =
  "abdominals abductors adductors biceps calves chest forearms glutes hamstrings lats lower_back middle_back neck quadriceps shoulders traps triceps".split(
    " ",
  );
const NONE = MUSCLES.length;
const [SHORTS, TOP, SHOE] = [1, 2, 3];
/** The drawing is 40 by 100. Pixels per unit while working it out. */
const R = 8;
const [W, H] = [48 * R, 100 * R];
/** Units per metre. */
const SCALE = 54;

const move = (m, w, p, out) => {
  for (let r = 0; r < 3; r++)
    out[r] += w * (m[r] * p[0] + m[r + 4] * p[1] + m[r + 8] * p[2] + m[r + 12]);
};
const hairAt = new Int16Array(bytes(HAIR_VERTICES).buffer);
const hairIndex = bytes(HAIR_INDICES);

/** Fills triangles into a depth buffer and remembers what is in front. */
function fill(buffer, points, tris, idOf, turn) {
  const [xs, ys, zs] = [0, 1, 2].map(() => new Float32Array(points.length));
  points.forEach((p, i) => {
    xs[i] = (24 + p[0] * turn * SCALE) * R;
    ys[i] = (99.6 - p[1] * SCALE) * R;
    zs[i] = p[2] * turn;
  });
  for (let t = 0; t < tris.length; t += 3) {
    const [a, b, c] = [tris[t], tris[t + 1], tris[t + 2]];
    const area =
      (xs[b] - xs[a]) * (ys[c] - ys[a]) - (xs[c] - xs[a]) * (ys[b] - ys[a]);
    if (Math.abs(area) < 1e-6) continue;
    const id = idOf(a);
    const range = (v, max) => [
      Math.max(0, Math.floor(Math.min(v[a], v[b], v[c]))),
      Math.min(max - 1, Math.ceil(Math.max(v[a], v[b], v[c]))),
    ];
    const [x0, x1] = range(xs, W);
    const [y0, y1] = range(ys, H);
    for (let y = y0; y <= y1; y++)
      for (let x = x0; x <= x1; x++) {
        const [px, py] = [x + 0.5, y + 0.5];
        const u =
          ((xs[b] - px) * (ys[c] - py) - (xs[c] - px) * (ys[b] - py)) / area;
        const v =
          ((xs[c] - px) * (ys[a] - py) - (xs[a] - px) * (ys[c] - py)) / area;
        if (u < 0 || v < 0 || u + v > 1) continue;
        const z = u * zs[a] + v * zs[b] + (1 - u - v) * zs[c];
        const i = y * W + x;
        if (z > buffer.z[i]) {
          buffer.z[i] = z;
          buffer.id[i] = id;
        }
      }
  }
}

/** Outlines of a mask, as closed loops of points in drawing units. */
function outlines(mask, soft) {
  let f = Float32Array.from(mask);
  for (let pass = 0; pass < 2; pass++)
    for (const step of [1, W]) {
      const g = new Float32Array(f.length);
      for (let i = soft * W; i < f.length - soft * W; i++) {
        let sum = 0;
        for (let k = -soft; k <= soft; k++) sum += f[i + k * step];
        g[i] = sum / (soft * 2 + 1);
      }
      f = g;
    }
  const next = new Map();
  const cut = (i, j) => {
    const k = (0.5 - f[i]) / (f[j] - f[i]);
    const at = (n) => [n % W, Math.floor(n / W)];
    const [p, q] = [at(i), at(j)];
    return [0, 1].map((d) => p[d] + (q[d] - p[d]) * k);
  };
  for (let y = 0; y < H - 1; y++)
    for (let x = 0; x < W - 1; x++) {
      // Corners clockwise from the top left. Inside stays on the left.
      const c = [
        y * W + x,
        y * W + x + 1,
        (y + 1) * W + x + 1,
        (y + 1) * W + x,
      ];
      const on = c.map((i) => f[i] >= 0.5);
      const ins = [];
      const outs = [];
      for (let k = 0; k < 4; k++) {
        const n = (k + 1) % 4;
        if (on[k] === on[n]) continue;
        const key = c[k] < c[n] ? `${c[k]}-${c[n]}` : `${c[n]}-${c[k]}`;
        (on[k] ? outs : ins).push([key, cut(c[k], c[n])]);
      }
      outs.forEach(([key, p], k) => {
        next.set(key, { p, to: ins[k][0] });
      });
    }
  const loops = [];
  while (next.size) {
    const loop = [];
    let [key] = next.keys();
    while (next.has(key)) {
      const { p, to } = next.get(key);
      next.delete(key);
      loop.push([(p[0] + 0.5) / R - 4, (p[1] + 0.5) / R]);
      key = to;
    }
    loops.push(loop);
  }
  return loops;
}

const areaOf = (loop) =>
  loop.reduce((sum, p, i) => {
    const q = loop[(i + 1) % loop.length];
    return sum + (p[0] * q[1] - q[0] * p[1]) / 2;
  }, 0);

/** Drops points that sit on the line between their neighbours. */
function simplify(points, tolerance) {
  if (points.length < 3) return points;
  const [a, b] = [points[0], points.at(-1)];
  const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
  let far = 0;
  let best = tolerance;
  points.forEach((p, i) => {
    const d =
      Math.abs((b[0] - a[0]) * (a[1] - p[1]) - (a[0] - p[0]) * (b[1] - a[1])) /
      l;
    if (d > best) [best, far] = [d, i];
  });
  if (!far) return [a, b];
  return [
    ...simplify(points.slice(0, far + 1), tolerance).slice(0, -1),
    ...simplify(points.slice(far), tolerance),
  ];
}

const num = (n) => String(Math.round(n * 10) / 10);
/** Smooth curves through the middles of the sides. */
function pathOf(
  mask,
  { soft = 1, tolerance = 0.12, least = 0.8, holes = false } = {},
) {
  const loops = outlines(mask, soft);
  const outer = Math.sign(
    loops.map(areaOf).reduce((a, b) => (Math.abs(b) > Math.abs(a) ? b : a), 0),
  );
  let d = "";
  for (const loop of loops) {
    // A hole runs the other way round, so the fill leaves it open.
    const area = areaOf(loop) * outer;
    if (area < least && !(holes && area < -4)) continue;
    const half = loop.length >> 1;
    const p = [
      ...simplify(loop.slice(0, half + 1), tolerance).slice(0, -1),
      ...simplify([...loop.slice(half), loop[0]], tolerance).slice(0, -1),
    ];
    if (p.length < 3) continue;
    const mid = (i) => {
      const [a, b] = [p[i % p.length], p[(i + 1) % p.length]];
      return `${num((a[0] + b[0]) / 2)} ${num((a[1] + b[1]) / 2)}`;
    };
    d += `M${mid(p.length - 1)}`;
    p.forEach((q, i) => {
      d += `Q${num(q[0])} ${num(q[1])} ${mid(i)}`;
    });
    d += "Z";
  }
  return d;
}

/** One body from both sides. */
function draw(figure) {
  const { vertices, indices } = figureMesh(figure);
  const view = new DataView(vertices.buffer);
  const { skin } = solveRig(
    pose({ hand: [0.285, 0.84, 0.05], foot: [0.14, 0.09, 0] }),
    figure,
  );
  const body = [];
  for (let o = 0; o < vertices.length; o += STRIDE) {
    const p = [0, 2, 4].map((k) => view.getInt16(o + k, true) / 16000);
    const at = [0, 0, 0];
    for (let k = 0; k < 4; k++)
      move(skin[vertices[o + 10 + k]], vertices[o + 14 + k] / 255, p, at);
    body.push(at);
  }
  const sides = {};
  const hairs = {};
  for (const [side, turn] of [
    ["front", 1],
    ["back", -1],
  ]) {
    const blank = () => ({
      z: new Float32Array(W * H).fill(-9),
      id: new Int16Array(W * H).fill(-1),
    });
    const seen = blank();
    // Zone and muscle in one number.
    fill(
      seen,
      body,
      indices,
      (i) => vertices[i * STRIDE + 19] * 32 + (vertices[i * STRIDE + 18] & 31),
      turn,
    );
    const where = (test) =>
      Uint8Array.from(seen.id, (id) => (test(id) ? 1 : 0));
    const zone = (test) => pathOf(where((id) => id >= 0 && test(id >> 5)));
    const muscles = {};
    for (let m = 0; m < NONE; m++) {
      const d = pathOf(
        where((id) => id >= 0 && (id & 31) === m),
        { soft: 2, least: 1.6 },
      );
      if (d) muscles[MUSCLES[m]] = d;
    }
    const hair = {};
    for (const [name, [first, count, from, n, hat]] of Object.entries(
      HAIR_PARTS,
    )) {
      const points = [];
      for (let i = first; i < first + count; i++) {
        const at = [0, 0, 0];
        const p = [0, 1, 2].map((k) => hairAt[i * 5 + k] / 16000);
        move(skin[BONE.head], 1, p, at);
        points.push(at);
      }
      const both = { z: seen.z.slice(), id: new Int16Array(W * H).fill(-1) };
      const tris = corners(hairIndex, from, n + hat);
      fill(both, points, tris.subarray(0, n), () => 0, turn);
      const rest = tris.subarray(n);
      fill(both, points, rest, () => 1, turn);
      hair[name] = [0, 1].map((k) =>
        both.id.includes(k)
          ? pathOf(
              Uint8Array.from(both.id, (id) => (id === k ? 1 : 0)),
              { holes: true },
            )
          : "",
      );
    }
    hairs[side] = hair;
    // What a headscarf covers below the head.
    const neck = Uint8Array.from(seen.id, (id, i) => {
      const [x, y] = [(i % W) / R - 24, (99.6 - i / W / R) / SCALE];
      return id >= 0 && id >> 5 === 0 && y > 1.36 && y < 1.55 && Math.abs(x) < 8
        ? 1
        : 0;
    });
    sides[side] = {
      body: zone(() => true),
      neck: pathOf(neck),
      top: zone((z) => z === TOP),
      shorts: zone((z) => z === SHORTS),
      shoes: zone((z) => z >= SHOE),
      muscles,
    };
  }
  // Eyes, brows and a mouth, in the middle of a head that never leans here.
  const spot = ([x, y, z]) => {
    const at = [0, 0, 0];
    move(skin[BONE.head], 1, [x, y, z], at);
    return [20 + at[0] * SCALE, 99.6 - at[1] * SCALE];
  };
  const [ex, ey] = spot(FACE.eye);
  const [mx, my] = spot(FACE.mouth);
  const eye = (x) =>
    `M${num(x - 0.6)} ${num(ey)}a0.6 0.75 0 1 0 1.2 0a0.6 0.75 0 1 0 -1.2 0Z`;
  const face = {
    eyes: eye(ex) + eye(40 - ex),
    mouth: `M${num(mx - 1.2)} ${num(my - 0.2)}Q${num(mx)} ${num(my + 0.5)} ${num(mx + 1.2)} ${num(my - 0.2)}`,
  };
  return { sides, hairs, face };
}
const drawn = { male: draw("male"), female: draw("female") };
const figures = { male: drawn.male.sides, female: drawn.female.sides };
// Both bodies have the same head.
const { hairs, face } = drawn.male;

const text = `// Generated by scripts/figure/mini.mjs. Do not edit by hand.
// The figure from the front and the back as SVG paths in a 40 x 100 box.
import type { Figure } from "./figure-data";
import type { HeadShape } from "./heads";

interface Side {
  body: string;
  neck: string;
  top: string;
  shorts: string;
  shoes: string;
  muscles: Record<string, string>;
}
export const MINI: Record<Figure, Record<"front" | "back", Side>> = ${JSON.stringify(figures, null, 2)};
/** Hair, then hat. */
export const MINI_HAIR: Record<"front" | "back", Record<HeadShape, [string, string]>> = ${JSON.stringify(hairs, null, 2)};
export const MINI_FACE = ${JSON.stringify(face, null, 2)};
`;
writeFileSync(new URL("mini-paths.ts", stage), text);
console.log("mini-paths.ts", text.length);
