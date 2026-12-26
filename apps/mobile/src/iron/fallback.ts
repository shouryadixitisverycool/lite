// The same sockets and label planes as the pack, with simple shapes while it
// loads or if it can't be read. The rod is this cylinder even in the full set.

import type { V3 } from "./math";
import type { Pack, Part } from "./pack";

type Profile = readonly (readonly [x: number, r: number])[];
function turn(
  points: Profile,
  slot: number,
  front: boolean | "up" = false,
  n = 14,
): Part {
  const data: number[] = [],
    indices: number[] = [];
  for (let k = 1; k < points.length; k++) {
    const [x, r] = points[k - 1] as [number, number];
    const [end, outer] = points[k] as [number, number];
    const len = Math.hypot(end - x, r - outer);
    const a = (r - outer) / len,
      b = (end - x) / len;
    const start = data.length / 7;
    for (let j = 0; j < n; j++) {
      const c = Math.cos((j * 2 * Math.PI) / n),
        s = Math.sin((j * 2 * Math.PI) / n);
      for (const [p, q] of [
        [x, r],
        [end, outer],
      ] as const)
        if (front === "up") data.push(-q * c, p, q * s, -b * c, a, b * s, slot);
        else if (front) data.push(-q * s, q * c, p, -b * s, b * c, a, slot);
        else data.push(p, q * c, q * s, a, b * c, b * s, slot);
      const i = start + 2 * j,
        next = start + 2 * ((j + 1) % n);
      indices.push(i, next, i + 1, i + 1, next, next + 1);
    }
  }
  return { data: new Float32Array(data), indices: new Uint16Array(indices) };
}

export const rod = turn(
  [
    [-1, 0.045],
    [1, 0.045],
  ],
  0,
  "up",
);

function boxes(...parts: [V3, V3, number][]): Part {
  const data: number[] = [],
    indices: number[] = [];
  for (const [at, size, slot] of parts)
    for (const axis of [0, 1, 2])
      for (const d of [-1, 1]) {
        const i = data.length / 7;
        for (const a of [-1, 1])
          for (const b of [-1, 1]) {
            const point = [d, a, b];
            data.push(
              ...at.map(
                (v, j) =>
                  v +
                  ((size[j] as number) *
                    (point[(j + 3 - axis) % 3] as number)) /
                    2,
              ),
              axis === 0 ? d : 0,
              axis === 1 ? d : 0,
              axis === 2 ? d : 0,
              slot,
            );
          }
        indices.push(i, i + 1, i + 2, i + 1, i + 2, i + 3);
      }
  return { data: new Float32Array(data), indices: new Uint16Array(indices) };
}

// Seven segments, including the decimal point for custom sizes.
function digit(segments: string): Part {
  const pieces: [V3, V3, number][] = [];
  for (const c of segments) {
    const i = Number(c);
    if (i < 3) pieces.push([[0, (i - 1) * 0.42, 0], [0.002, 0.16, 0.56], 10]);
    else if (i === 7) pieces.push([[0, 0.42, 0], [0.002, 0.16, 0.16], 10]);
    else
      pieces.push([
        [0, i < 5 ? -0.21 : 0.21, i % 2 ? 0.21 : -0.21],
        [0.002, 0.44, 0.14],
        10,
      ]);
  }
  return boxes(...pieces);
}

let simple: Pack | undefined;
export function fallback(): Pack {
  if (simple) return simple;
  const ring = turn(
    [
      [-0.04, 0.37],
      [-0.04, 0.44],
      [-0.04, 0.47],
      [0.04, 0.47],
      [0.04, 0.44],
      [0.04, 0.37],
      [-0.04, 0.37],
    ],
    7,
    true,
    28,
  );
  for (let i = 0; i < ring.data.length; i += 7) {
    const y = ring.data[i + 1] as number;
    if (Math.hypot(ring.data[i] as number, y) > 0.46) ring.data[i + 6] = 8;
    ring.data[i + 1] = y * 2.25;
  }
  simple = {
    straight: turn(
      [
        [-2.9, 0.079],
        [0, 0.079],
      ],
      1,
    ),
    curl: turn(
      [
        [0, 0.085],
        [2.2, 0.085],
      ],
      1,
    ),
    curlGrip: turn(
      [
        [0, 0.015],
        [0.58, 0.015],
      ],
      1,
    ),
    sleeve: turn(
      [
        [-0.16, 0.075],
        [-0.16, 0.18],
        [0, 0.18],
        [0, 0.115],
        [1.95, 0.115],
        [1.95, 0],
      ],
      0,
    ),
    clip: turn(
      [
        [0, 0.119],
        [0, 0.195],
        [0.19, 0.195],
        [0.19, 0.119],
      ],
      4,
    ),
    rim: turn(
      [
        [0, 1],
        [0.12, 1],
        [0.12, 0.86],
        [0.09, 0.85],
        [0.09, 0.28],
      ],
      7,
      false,
      28,
    ),
    hub: turn(
      [
        [0, 0.119],
        [0.105, 0.119],
        [0.105, 0.28],
        [0.09, 0.28],
      ],
      1,
    ),
    bushing: turn(
      [
        [0, 0.119],
        [0.105, 0.119],
        [0.105, 0.171],
        [0.09, 0.171],
      ],
      1,
    ),
    handle: turn(
      [
        [0, 0.092],
        [0.46, 0.092],
      ],
      1,
    ),
    head: turn(
      [
        [0, 0],
        [0, 1],
        [0.96, 1],
        [0.96, 0],
      ],
      4,
    ),
    arch: boxes(
      [[0.22, 0, 0], [0.44, 0.2, 0.2], 1],
      [[0.4, 0.36, 0], [0.19, 0.72, 0.2], 1],
    ),
    bell: turn(
      [
        [-0.9, 0],
        [-0.6, 0.75],
        [0, 0.93],
        [0.7, 0.66],
        [0.7, 0],
      ],
      7,
      true,
    ),
    ball: turn(
      [
        [-1, 0],
        [-0.65, 0.76],
        [0, 1],
        [0.7, 0.7],
        [0.7, 0],
      ],
      4,
      true,
    ),
    band: ring,
    wide: ring,
    hook: boxes(
      [[0, -0.1, -0.34], [0.34, 2, 0.34], 3],
      [[0, 0.16, 0.04], [0.3, 0.13, 0.5], 4],
      [[0, 0.88, -0.3], [0.5, 0.1, 1.3], 3],
    ),
    leg: boxes([[0, -0.08, 0], [0.11, 1, 0.12], 3]),
    rail: boxes([[0, 0, 0], [1, 0.1, 0.32], 3]),
    slab: boxes(
      [[0, 0, 0], [2.5, 0.27, 0.8], 9],
      [[-0.84, 0, 0.4], [0.64, 0.22, 0.01], 4],
    ),
    pin: turn(
      [
        [-0.5, 0.05],
        [0.12, 0.05],
        [0.12, 0.2],
        [0.48, 0.2],
        [0.48, 0],
      ],
      6,
      true,
    ),
    digit0: digit("023456"),
    digit1: digit("46"),
    digit2: digit("01245"),
    digit3: digit("01246"),
    digit4: digit("1346"),
    digit5: digit("01236"),
    digit6: digit("012356"),
    digit7: digit("046"),
    digit8: digit("0123456"),
    digit9: digit("012346"),
    "digit.": digit("7"),
  };
  return simple;
}
