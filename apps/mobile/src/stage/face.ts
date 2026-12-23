// What a face is made of, and the numbers face-glsl.ts draws it from.
import { FACE, type Figure } from "./figure-data";
import { hex, type Rgb } from "./math";

export type Four = readonly [number, number, number, number];
export type Three = readonly [number, number, number];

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
  /** Middle of the face to a nostril. */
  nostrils?: number;
  /** Hair cut to the skin, 0 to 1. */
  buzz?: number;
  /** Which glasses, 0 for none. */
  glasses?: number;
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
  glasses: number;
}

/** Millimetres round the head from the middle of the face, and up from the eyes. */
const across = Math.atan2(FACE.eye[0], FACE.eye[2] - 0.05) * 95;
const up = (y: number) => (y - FACE.eye[1]) * 1000;
/** Where the shader looks for how far the lids are shut. */
export const BLINK = 19;
const ALMOND: Eye = {
  width: 14.5,
  round: 1.2,
  up: [-1.5, 8, 7.5, 1.5],
  low: [-1.5, -6, -5.5, 1.5],
  line: [0.6, 1.3, 2.6, 0.35],
  iris: 5.8,
};
const SOFT: Mouth = {
  width: 22,
  line: [0, -0.4, -0.6, 2],
  lips: [4, 6, 1.4, 0.55],
};
/** What each body wears until its owner chooses. */
export function plainFace(figure: Figure, hair: string): FaceLook {
  return packFace({
    eye: ALMOND,
    mouth: SOFT,
    iris: "#4A3222",
    hair,
    ...(figure === "male"
      ? {
          brow: {
            width: 16.5,
            curve: [-1, 1.8, 2.6, -1.2],
            thick: [2.5, 2.9, 1.1],
          },
          warp: [0.55, 0.35, 0, 0, 0.1, 0.35, 0.1, 0],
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
  const [apart, raise, size] = f.eyeAt ?? [0, 0, 1];
  const { eye, brow, mouth } = f;
  const s = (c: Four): number[] => c.map((v) => v * size);
  return {
    paint: Float32Array.from([
      ...[across + apart, raise, eye.width * size, eye.round * size],
      ...s(eye.up),
      ...s(eye.low),
      ...eye.line,
      ...[eye.iris * size, 0, 0.8, 0],
      ...[across + 2 + apart, 17 + raise + (f.browUp ?? 0), brow.width, 1],
      ...brow.curve,
      ...brow.thick,
      f.nostrils ?? 7.5,
      ...[
        up(FACE.mouth[1]) + (f.mouthUp ?? 0),
        mouth.width,
        mouth.open ?? 0,
        mouth.teeth ?? 0,
      ],
      ...mouth.line,
      ...mouth.lips,
      ...(f.beard ?? [0, 0, 0, 0]),
      ...[f.freckles ?? 0, f.blush ?? 0, 0.7, f.buzz ?? 0],
    ]),
    warp: Float32Array.from({ length: 8 }, (_, i) => f.warp?.[i] ?? 0),
    iris: hex(f.iris),
    hair: hex(f.hair),
    glasses: f.glasses ?? 0,
  };
}
