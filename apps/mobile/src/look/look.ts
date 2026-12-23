// A look: which body and which parts. It saves as a short piece of text.
import { packFace } from "../stage/face";
import type { Figure } from "../stage/figure-data";
import type { HeadShape } from "../stage/heads";
import { hex } from "../stage/math";
import type { Person } from "../stage/people";
import {
  BEARDS,
  BROWS,
  EYE_COLORS,
  EYES,
  GLASSES,
  HAIR_COLORS,
  HAIRS,
  MARKS,
  MOUTHS,
  NOSES,
  SHAPES,
  SKINS,
} from "./parts";

const FIGURES: readonly Figure[] = ["male", "female"];
/** How far a part can be moved or sized, in steps either way. */
export const REACH = 3;
const STEPS = REACH * 2 + 1;

/** One character each, in this order. Only ever add to the end. `mid` is what a missing one means. */
const FIELDS = {
  figure: [FIGURES.length, 0],
  skin: [SKINS.length, 3],
  shape: [SHAPES.length, 0],
  hair: [HAIRS.length, 0],
  hairColor: [HAIR_COLORS.length, 1],
  eyes: [EYES.length, 0],
  eyeColor: [EYE_COLORS.length, 1],
  brows: [BROWS.length, 0],
  nose: [NOSES.length, 0],
  mouth: [MOUTHS.length, 0],
  beard: [BEARDS.length, 0],
  glasses: [GLASSES.length, 0],
  marks: [MARKS.length, 0],
  eyesUp: [STEPS, REACH],
  eyesBig: [STEPS, REACH],
  eyesApart: [STEPS, REACH],
  browsUp: [STEPS, REACH],
  browsBig: [STEPS, REACH],
  noseBig: [STEPS, REACH],
  mouthUp: [STEPS, REACH],
  mouthBig: [STEPS, REACH],
} as const satisfies Record<string, readonly [number, number]>;

export type Field = keyof typeof FIELDS;
export type Look = Record<Field, number>;
const KEYS = Object.keys(FIELDS) as Field[];
const VERSION = "1";

export const countOf = (f: Field): number => FIELDS[f][0];
export const DEFAULT_LOOK = Object.fromEntries(
  KEYS.map((k) => [k, FIELDS[k][1]]),
) as Look;
export const lookWith = (o: Partial<Look>): Look => ({ ...DEFAULT_LOOK, ...o });

export const encodeLook = (l: Look): string =>
  VERSION + KEYS.map((k) => l[k].toString(36)).join("");

/** Null is nobody's look. A part this app doesn't know yet becomes the usual one. */
export function decodeLook(code: string | null | undefined): Look | null {
  if (!code?.startsWith(VERSION)) return null;
  const out = { ...DEFAULT_LOOK };
  KEYS.forEach((k, i) => {
    const n = Number.parseInt(code[i + 1] ?? "", 36);
    if (n >= 0 && n < FIELDS[k][0]) out[k] = n;
  });
  return out;
}

/** Where each body's head starts from, the same as plainFace in stage/face.ts. */
const BASE: Record<Figure, readonly number[]> = {
  male: [0.55, 0.35, 0, 0, 0.1, 0.35, 0.1, 0],
  female: [-0.15, -0.15, 0.1, 0, -0.2, -0.15, -0.2, 0],
};

const at = <T>(list: readonly T[], i: number): T => (list[i] ?? list[0]) as T;
const step = (n: number) => n - REACH;

/** Someone wearing this look, in the clothes and colour they already have. */
export function dress(base: Person, l: Look): Person {
  const figure = at(FIGURES, l.figure);
  const skin = hex(at(SKINS, l.skin));
  const hair = at(HAIR_COLORS, l.hairColor)[1];
  const [, head, buzz] = at(HAIRS, l.hair);
  const zones = Float32Array.from(base.zones);
  zones.set(skin, 0);
  const s = at(SHAPES, l.shape)[1];
  const n = at(NOSES, l.nose)[1];
  const more = [
    s[0],
    s[1],
    s[2],
    s[3],
    n[0],
    n[1] + step(l.noseBig) * 0.25,
    n[2] + step(l.noseBig) * 0.15,
    s[4],
  ];
  const mouth = at(MOUTHS, l.mouth)[1];
  const wide = 1 + step(l.mouthBig) * 0.09;
  const brow = at(BROWS, l.brows)[1];
  const heavy = 1 + step(l.browsBig) * 0.16;
  const [, freckles, blush] = at(MARKS, l.marks);
  return {
    ...base,
    figure,
    zones,
    head: head as HeadShape,
    hair,
    hairRgb: hex(hair),
    face: packFace({
      eye: at(EYES, l.eyes)[1],
      eyeAt: [
        step(l.eyesApart) * 1.4,
        step(l.eyesUp) * 1.8,
        1 + step(l.eyesBig) * 0.07,
      ],
      brow: {
        ...brow,
        thick: [
          brow.thick[0] * heavy,
          brow.thick[1] * heavy,
          brow.thick[2] * heavy,
        ],
      },
      browUp: step(l.browsUp) * 1.8,
      mouth: {
        ...mouth,
        width: mouth.width * wide,
        lips: [
          mouth.lips[0] * wide,
          mouth.lips[1] * wide,
          mouth.lips[2] * wide,
          mouth.lips[3],
        ],
      },
      mouthUp: step(l.mouthUp) * 1.8,
      iris: at(EYE_COLORS, l.eyeColor)[1],
      hair,
      beard: at(BEARDS, l.beard)[1],
      nostrils: n[3],
      freckles,
      blush,
      buzz,
      glasses: l.glasses,
      warp: at([BASE.male, BASE.female], l.figure).map(
        (v, i) => v + (more[i] as number),
      ),
    }),
  };
}

/** Whole faces to start from, picked to be far apart. Each works on either body. */
export const STARTERS: readonly Look[] = [
  {
    skin: 2,
    shape: 0,
    hair: 8,
    hairColor: 1,
    eyes: 0,
    eyeColor: 1,
    brows: 0,
    nose: 0,
    mouth: 1,
  },
  {
    skin: 7,
    shape: 5,
    hair: 4,
    hairColor: 0,
    eyes: 1,
    eyeColor: 0,
    brows: 3,
    nose: 2,
    mouth: 4,
    beard: 4,
  },
  {
    skin: 1,
    shape: 3,
    hair: 2,
    hairColor: 3,
    eyes: 3,
    eyeColor: 3,
    brows: 2,
    nose: 1,
    mouth: 0,
    marks: 1,
  },
  {
    skin: 4,
    shape: 1,
    hair: 1,
    hairColor: 0,
    eyes: 6,
    eyeColor: 1,
    brows: 0,
    nose: 4,
    mouth: 2,
    glasses: 1,
  },
  {
    skin: 0,
    shape: 4,
    hair: 5,
    hairColor: 6,
    eyes: 2,
    eyeColor: 4,
    brows: 1,
    nose: 3,
    mouth: 3,
    beard: 1,
    glasses: 2,
  },
  {
    skin: 3,
    shape: 2,
    hair: 9,
    hairColor: 0,
    eyes: 2,
    eyeColor: 0,
    brows: 1,
    nose: 1,
    mouth: 1,
  },
  {
    skin: 6,
    shape: 3,
    hair: 11,
    hairColor: 1,
    eyes: 3,
    eyeColor: 1,
    brows: 2,
    nose: 2,
    mouth: 4,
    marks: 2,
  },
  {
    skin: 1,
    shape: 2,
    hair: 0,
    hairColor: 5,
    eyes: 4,
    eyeColor: 4,
    brows: 3,
    nose: 5,
    mouth: 6,
    beard: 6,
  },
].map(lookWith);

/** A new face that is never close to the last one. The body stays. */
export function surprise(now: Look, random: () => number = Math.random): Look {
  const roll = (n: number) => Math.min(n - 1, Math.floor(random() * n));
  const other = (n: number, not: number) => (not + 1 + roll(n - 1)) % n;
  const near = () => REACH - 1 + roll(3);
  return {
    figure: now.figure,
    skin: other(SKINS.length, now.skin),
    shape: other(SHAPES.length, now.shape),
    hair: other(HAIRS.length, now.hair),
    // The usual colours most of the time.
    hairColor: roll(random() < 0.9 ? 8 : HAIR_COLORS.length),
    eyes: other(EYES.length, now.eyes),
    eyeColor: roll(EYE_COLORS.length),
    brows: other(BROWS.length, now.brows),
    nose: other(NOSES.length, now.nose),
    mouth: other(MOUTHS.length, now.mouth),
    // A beard can be chosen on either body, but a dice roll only gives one to the first.
    beard: now.figure === 0 && random() < 0.5 ? roll(BEARDS.length) : 0,
    glasses: random() < 0.25 ? 1 + roll(GLASSES.length - 1) : 0,
    marks: random() < 0.3 ? 1 + roll(MARKS.length - 1) : 0,
    eyesUp: near(),
    eyesBig: near(),
    eyesApart: near(),
    browsUp: near(),
    browsBig: near(),
    noseBig: near(),
    mouthUp: near(),
    mouthBig: near(),
  };
}
