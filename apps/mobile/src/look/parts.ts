// Everything a face can be made of. Add to the end of a list and never reorder
// one, because a saved look is a list of positions in them.
import type { Brow, Eye, Four, Mouth } from "../stage/face";
import type { HeadShape } from "../stage/heads";

export const SKINS = [
  "#F4CDB4",
  "#E9B896",
  "#DBA27B",
  "#C88C61",
  "#AE744A",
  "#925B37",
  "#754529",
  "#5A3320",
  "#432519",
] as const;
export const SKIN_NAMES = [
  "1",
  "2",
  "3",
  "4",
  "5",
  "6",
  "7",
  "8",
  "9",
] as const;

/** No plain orange: that colour means a worked muscle. */
export const HAIR_COLORS = [
  ["Black", "#17130F"],
  ["Dark brown", "#33211A"],
  ["Brown", "#5C3B26"],
  ["Auburn", "#57291C"],
  ["Copper", "#96512F"],
  ["Blond", "#C6A062"],
  ["Grey", "#85837F"],
  ["White", "#DAD6CE"],
  ["Pink", "#C2568C"],
  ["Blue", "#3A5FB4"],
] as const;
export const EYE_COLORS = [
  ["Dark brown", "#3A2317"],
  ["Brown", "#6A4224"],
  ["Hazel", "#8A6B33"],
  ["Green", "#557A48"],
  ["Blue", "#4C7FB0"],
  ["Grey", "#74828C"],
] as const;

/** jaw, chin, cheeks, head length, head width */
export const SHAPES: readonly (readonly [
  string,
  readonly [number, number, number, number, number],
])[] = [
  ["Oval", [0, 0, 0, 0, 0]],
  ["Round", [0.35, -0.6, 0.8, -0.5, 0.45]],
  ["Square", [1, 0.1, 0.1, 0, 0.2]],
  ["Pointed", [-1, 0.5, 0.35, 0, 0]],
  ["Long", [-0.15, 0.9, -0.5, 0.9, -0.5]],
  ["Broad", [0.75, 0.6, 0.6, 0.2, 0.8]],
];

export const HAIRS: readonly (readonly [string, HeadShape | "bare", number])[] =
  [
    ["Crop", "crop", 0],
    ["Curls", "curls", 0],
    ["Bun", "bun", 0],
    ["Ponytail", "tail", 0],
    ["Buzz", "buzz", 0],
    ["Bald", "bare", 0],
    ["Cap", "cap", 0],
    ["Beanie", "beanie", 0],
    ["Side part", "part", 0],
    ["Bob", "bob", 0],
    ["Afro", "afro", 0],
    ["Braids", "braids", 0],
    ["Long", "long", 0],
    ["Headscarf", "scarf", 0],
  ];

export const EYES: readonly (readonly [string, Eye])[] = [
  [
    "Almond",
    {
      width: 14.5,
      round: 1.2,
      up: [-1.5, 8, 7.5, 1.5],
      low: [-1.5, -6, -5.5, 1.5],
      line: [0.6, 1.3, 2.6, 0.35],
      iris: 6.2,
    },
  ],
  [
    "Round",
    {
      width: 12.5,
      round: 2.4,
      up: [0, 9, 8.5, 0],
      low: [0, -7.5, -7, 0],
      line: [0.7, 1.1, 2.4, 0.3],
      iris: 6.2,
    },
  ],
  [
    "Narrow",
    {
      width: 15.5,
      round: 0.8,
      up: [-1, 4.8, 5.2, 1],
      low: [-1, -3.6, -3.4, 1],
      line: [0.8, 1.2, 0, 0.3],
      iris: 5.2,
    },
  ],
  [
    "Upturned",
    {
      width: 15,
      round: 1,
      up: [-3, 6.5, 9.5, 5],
      low: [-3, -6.5, -3, 5],
      line: [0.6, 2.2, 2.4, 0.3],
      iris: 6.2,
    },
  ],
  [
    "Downturned",
    {
      width: 14.5,
      round: 1.3,
      up: [1, 9.5, 6, -3],
      low: [1, -4.5, -7.5, -3],
      line: [0.7, 1.4, 2.6, 0.4],
      iris: 6.2,
    },
  ],
  [
    "Hooded",
    {
      width: 15,
      round: 0.9,
      up: [-1, 4.6, 5, 1],
      low: [-1, -7, -6, 1],
      line: [1.4, 2, 0, 0.5],
      iris: 6.2,
    },
  ],
  [
    "Lashes",
    {
      width: 14.5,
      round: 1.6,
      up: [-2, 9.5, 9.5, 3],
      low: [-2, -7, -6, 3],
      line: [0.8, 3, 2.8, 0],
      iris: 6.4,
    },
  ],
  [
    "Smiling",
    {
      width: 14.5,
      round: 0.7,
      up: [-3, 7, 7, -1.5],
      low: [-3, 0.5, 0.8, -1.5],
      line: [1, 1.5, 0, 0.5],
      iris: 6.2,
    },
  ],
];

export const BROWS: readonly (readonly [string, Brow])[] = [
  ["Soft", { width: 16, curve: [-1, 2.5, 3.5, -1.5], thick: [1.8, 2.3, 0.7] }],
  ["Straight", { width: 16, curve: [0, 0.6, 1, 0], thick: [2.2, 2.4, 1.4] }],
  ["Arched", { width: 16.5, curve: [-1, 4, 8, -2.5], thick: [1.6, 1.9, 0.5] }],
  ["Thick", { width: 17.5, curve: [-1, 2, 3.5, -1], thick: [3.4, 3.8, 1.8] }],
  ["Thin", { width: 15.5, curve: [-1.5, 3, 5, -1], thick: [0.9, 1, 0.4] }],
  ["Angled", { width: 16.5, curve: [-3, 0.5, 5, 2], thick: [2.6, 2.8, 0.9] }],
  ["Worried", { width: 15.5, curve: [4, 3.5, 1, -3], thick: [2, 2.1, 0.9] }],
];

/** length, width, height, how far apart the nostrils sit */
export const NOSES: readonly (readonly [string, Four])[] = [
  ["Even", [0, 0, -0.35, 7.5]],
  ["Small", [-0.8, -0.5, -1, 5.5]],
  ["Wide", [0.1, 1.1, -0.45, 10.5]],
  ["Long", [1, -0.1, 0.05, 6.5]],
  ["Button", [-1, 0.5, -0.3, 7]],
  ["Strong", [0.6, 0.75, 0.25, 9]],
];

export const MOUTHS: readonly (readonly [string, Mouth])[] = [
  ["Soft", { width: 22, line: [0, -0.4, -0.6, 2], lips: [4, 6, 1.4, 0.55] }],
  ["Smile", { width: 26, line: [-3, -3, -0.5, 5], lips: [3, 5, 1, 0.5] }],
  [
    "Grin",
    {
      width: 27,
      line: [-1, -1, 0.5, 5],
      lips: [3, 4, 1, 0.5],
      open: 9,
      teeth: 1,
    },
  ],
  ["Flat", { width: 21, line: [0, 0, 0, 0], lips: [2.4, 3.6, 0.8, 0.4] }],
  ["Full", { width: 21.5, line: [0, -0.8, 0, 1], lips: [6.5, 9, 2.4, 0.85] }],
  ["Small", { width: 14.5, line: [0, -0.4, 0, 1.4], lips: [4, 5.5, 1.6, 0.7] }],
  [
    "Serious",
    { width: 23, line: [1.4, 1.2, 0, -3], lips: [2.4, 4, 0.8, 0.35] },
  ],
  [
    "Laugh",
    {
      width: 25,
      line: [1, 1, 2, 5],
      lips: [3, 4, 1, 0.55],
      open: 16,
      teeth: 0.42,
    },
  ],
];

/** shadow, moustache, chin, cheeks */
export const BEARDS: readonly (readonly [string, Four])[] = [
  ["None", [0, 0, 0, 0]],
  ["Stubble", [1, 0, 0, 0]],
  ["Moustache", [0, 1, 0, 0]],
  ["Goatee", [0, 1, 1, 0]],
  ["Full", [0, 1, 1, 1]],
  ["Chin strap", [0, 0, 1, 1]],
  ["Moustache and stubble", [1, 1, 0, 0]],
];

export const GLASSES = ["None", "Round", "Square", "Bold", "Shades"] as const;
export const MARKS: readonly (readonly [string, number, number])[] = [
  ["None", 0, 0],
  ["Freckles", 1, 0.35],
  ["Rosy", 0, 1],
];
