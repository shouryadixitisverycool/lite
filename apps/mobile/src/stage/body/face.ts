// What a face is made of, and the numbers face-glsl.ts draws it from.

import { hex, type Rgb } from "../math";
import type { Figure } from "./figure-data";

type Four = readonly [number, number, number, number];
type Three = readonly [number, number, number];

/** Millimetres. Curves run from the nose outward, or from the middle of the mouth. */
export interface Eye {
  width: number;
  round: number;
  up: Four;
  low: Four;
  /** Lid line at the nose and at the far end, the fold above, the line below. */
  line: Four;
  iris: number;
}
export interface Brow {
  width: number;
  curve: Four;
  thick: Three;
}
export interface Mouth {
  width: number;
  line: Four;
  /** Upper lip, lower lip, dip in the middle, how red. */
  lips: Four;
  open?: number;
  /** How far down the teeth reach, 0 to 1. */
  teeth?: number;
}

export const EYES = {
  almond: {
    width: 14.5,
    round: 1.2,
    up: [-1.5, 8, 7.5, 1.5],
    low: [-1.5, -6, -5.5, 1.5],
    line: [0.6, 1.3, 2.6, 0.35],
    iris: 5.8,
  },
} satisfies Record<string, Eye>;
export const BROWS = {
  soft: { width: 16, curve: [-1, 2.5, 3.5, -1.5], thick: [1.8, 2.3, 0.7] },
} satisfies Record<string, Brow>;
export const MOUTHS = {
  soft: { width: 22, line: [0, -0.4, -0.6, 2], lips: [4, 6, 1.4, 0.55] },
} satisfies Record<string, Mouth>;

export interface Face {
  eye: Eye;
  brow: Brow;
  mouth: Mouth;
  iris: string;
  hair: string;
  /** Moves from the usual place, millimetres: apart, up, and a size. */
  eyeAt?: Three;
  browUp?: number;
  mouthUp?: number;
  /** Shadow, moustache, chin, cheeks, 0 to 1. */
  beard?: Four;
  freckles?: number;
  blush?: number;
  /** Jaw, chin, cheeks, head length, then nose length, width, height, head width. All -1 to 1. */
  warp?: readonly number[];
}

/** The same face, ready for the shader. */
export interface FaceLook {
  paint: Float32Array;
  warp: Float32Array;
  iris: Rgb;
  hair: Rgb;
}

/** What each body wears until its owner chooses. */
export function plainFace(figure: Figure, hair: string): FaceLook {
  return packFace({
    eye: EYES.almond,
    mouth: MOUTHS.soft,
    iris: "#4A3222",
    hair,
    ...(figure === "male"
      ? {
          brow: {
            width: 16.5,
            curve: [-1, 1.8, 2.6, -1.2],
            thick: [2.5, 2.9, 1.1],
          },
          warp: [0.3, 0.35, 0, 0, 0.1, 0.35, 0.1, 0],
        }
      : {
          brow: {
            width: 15.5,
            curve: [-1, 2.6, 3.8, -1.2],
            thick: [1.5, 1.8, 0.6],
          },
          mouth: {
            width: 20,
            line: [0, -0.4, -0.6, 2],
            lips: [4.6, 6.6, 1.5, 0.75],
          },
          warp: [-0.15, -0.15, 0.1, 0, -0.2, -0.15, -0.2, 0],
        }),
  });
}

export const NO_WARP = new Float32Array(8);

export function packFace(f: Face): FaceLook {
  const [apart, up, size] = f.eyeAt ?? [0, 0, 1];
  const { eye, brow, mouth } = f;
  const s = (c: Four): number[] => c.map((v) => v * size);
  return {
    paint: Float32Array.from([
      ...[31 + apart, up, eye.width * size, eye.round * size],
      ...s(eye.up),
      ...s(eye.low),
      ...eye.line,
      ...[eye.iris * size, 0, 0.4, 0],
      ...[33 + apart, 17 + up + (f.browUp ?? 0), brow.width, 1],
      ...brow.curve,
      ...brow.thick,
      0,
      ...[
        -73 + (f.mouthUp ?? 0),
        mouth.width,
        mouth.open ?? 0,
        mouth.teeth ?? 0,
      ],
      ...mouth.line,
      ...mouth.lips,
      ...(f.beard ?? [0, 0, 0, 0]),
      ...[f.freckles ?? 0, f.blush ?? 0, 0.7, 0],
    ]),
    warp: Float32Array.from({ length: 8 }, (_, i) => f.warp?.[i] ?? 0),
    iris: hex(f.iris),
    hair: hex(f.hair),
  };
}
