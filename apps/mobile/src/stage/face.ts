// What a face is made of, and the numbers face-glsl.ts draws it from.
import { FACE } from "./figure-data";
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
