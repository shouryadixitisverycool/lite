// The equipment. Every model is built from code at a size where the biggest
// plate has radius 1, and cached by its key.
import {
  faceViewer,
  hex,
  MeshBuilder,
  type MeshData,
  mirrorX,
  moveBy,
  type Surface,
  shade,
  spinX,
  upright,
} from "./geometry";
import { kettleColor, type PlateSpec } from "./load";
import type { V3 } from "./math";

export type Model =
  | { kind: "bar"; ez?: boolean; label?: string }
  | { kind: "plate"; spec: PlateSpec }
  | { kind: "clip" }
  | { kind: "dumbbell"; weight: number; heavy: number }
  | { kind: "kettlebell"; kg: number; label: string }
  | { kind: "ball"; weight: number; heavy: number }
  | { kind: "band"; heavy: number }
  | { kind: "slab"; label: string; on: boolean; dark?: boolean }
  | { kind: "stackHead" }
  | { kind: "rod"; length: number }
  | { kind: "pin" }
  | { kind: "hook" }
  | { kind: "shelf"; length: number; ends: readonly number[] }
  | { kind: "belt" }
  | { kind: "peg"; height: number }
  | { kind: "disc"; r: number; t: number; color: string; brass?: boolean }
  | { kind: "bell" }
  | { kind: "beam" }
  | { kind: "tag" }
  | { kind: "crate" };

const STEEL: Surface = { color: hex("#C4C8CC"), metal: 1, rough: 0.22 };
const WORN: Surface = { color: hex("#9DA2A7"), metal: 1, rough: 0.42 };
const KNURL: Surface = { color: hex("#8B9095"), metal: 1, rough: 0.6 };
const RUBBER: Surface = { color: hex("#26282B"), metal: 0, rough: 0.72 };
/** Sandblasted, so it's bright from any side and words on it stay readable. */
const IRON: Surface = { color: hex("#3B3E42"), metal: 0.35, rough: 0.55 };
/** Numbers you have to read on a dark screen as well. */
const PAINTED: Surface = { color: hex("#D9DBDD"), metal: 0, rough: 0.5 };
/** Bare steel reflects a dark room, so words on it would get lost there. */
const PALE_STEEL: Surface = { color: hex("#A9AEB3"), metal: 0.1, rough: 0.5 };
const BRASS: Surface = { color: hex("#D3A243"), metal: 1, rough: 0.2 };
const paint = (c: string, k = 1): Surface => ({
  color: shade(hex(c), k),
  metal: 0,
  rough: 0.42,
});

export const SHAFT = 5.8;
/** A curl bar is shorter, and all of its bends sit between the sleeves. */
export const EZ_SHAFT = 4.4;
export const SLEEVE = 1.95;
export const SLEEVE_R = 0.115;

const BUILD: {
  [K in Model["kind"]]: (m: Extract<Model, { kind: K }>) => MeshBuilder;
} = {
  /** Its origin is the shoulder of the right sleeve, where the first plate seats. */
  bar: ({ ez, label }) => {
    const b = new MeshBuilder();
    const end = (g: MeshBuilder) =>
      g.lathe(
        [
          [-0.16, 0.075],
          [-0.15, 0.2],
          [-0.02, 0.2],
          [0, 0.18],
          [0, SLEEVE_R],
          [SLEEVE, SLEEVE_R],
          [SLEEVE + 0.03, SLEEVE_R - 0.03],
          [SLEEVE + 0.03, 0],
        ],
        (i) => (i === 4 ? WORN : STEEL),
        28,
      );
    end(b);
    if (label) b.text(label, [0, 0], 0.12, SLEEVE + 0.03, 0.012, RUBBER);
    const s = ez ? EZ_SHAFT : SHAFT;
    b.within(moveBy([-s, 0, 0]), () => b.within(mirrorX, () => end(b)));
    if (ez) {
      const pts: V3[] = [];
      for (let i = 0; i <= 88; i++) {
        const x = -s + (i / 88) * s;
        const mid = Math.abs(x + s / 2) / 1.75;
        // Straight runs with tight corners, so it reads as a zigzag and not a wave.
        const zig = Math.asin(0.94 * Math.cos(mid * Math.PI * 2.5)) / 1.22;
        pts.push([x, mid < 1 ? zig * 0.25 : 0, 0]);
      }
      b.tube(pts, 0.085, STEEL, 14);
      return b;
    }
    // Bare centre, two rings where the hands line up, knurling between.
    b.lathe(
      [
        [-s, 0.075],
        [-s + 0.5, 0.075],
        [-s + 1.0, 0.079],
        [-s + 1.05, 0.079],
        [-s * 0.62, 0.079],
        [-s * 0.38, 0.075],
        [-1.05, 0.079],
        [-1.0, 0.079],
        [-0.5, 0.079],
        [-0.15, 0.075],
      ],
      (i) => (i === 1 || i === 3 || i === 5 || i === 7 ? KNURL : STEEL),
      20,
    );
    return b;
  },

  /** Seats at x = 0 and grows outward. The outer face carries its number twice, like a cast plate. */
  plate: ({ spec: { r, t, color, value } }) => {
    const b = new MeshBuilder();
    const face = paint(color);
    const web = paint(color, 0.72);
    const hole = SLEEVE_R + 0.004;
    const hub = Math.min(0.27, r * 0.46);
    const lip = r * 0.86;
    const inset = t * 0.16;
    b.lathe(
      [
        [t * 0.5, hole],
        [0, hole],
        [0, hub],
        [inset, hub + 0.02],
        [inset, lip],
        [0, lip + 0.02],
        [0, r - 0.05],
        [0.05, r],
        [t - 0.05, r],
        [t, r - 0.05],
        [t, lip + 0.02],
        [t - inset, lip],
        [t - inset, hub + 0.02],
        [t, hub],
        [t, hole],
        [t * 0.5, hole],
      ],
      (i) =>
        i === 3 || i === 11
          ? web
          : i === 1 || i === 13 || i === 0 || i === 14
            ? STEEL
            : face,
      r > 0.7 ? 72 : 48,
    );
    const mid = (hub + lip) / 2 + 0.01;
    const size = Math.min(0.36, (lip - hub) * 0.68);
    const light =
      color === "#E9E7E1" || color === "#EFB010" || color === "#A9AFB5";
    const mark: Surface = light
      ? { color: hex("#1D1F21"), metal: 0, rough: 0.6 }
      : { color: hex("#F1EFEA"), metal: 0, rough: 0.55 };
    for (const a of [0, Math.PI])
      b.within(spinX(a), () =>
        b.text(String(value), [-mid, 0], size, t - inset, inset * 0.9, mark),
      );
    return b;
  },

  clip: () =>
    new MeshBuilder()
      .lathe(
        [
          [0, SLEEVE_R + 0.004],
          [0, 0.19],
          [0.03, 0.21],
          [0.17, 0.21],
          [0.2, 0.19],
          [0.2, SLEEVE_R + 0.004],
        ],
        RUBBER,
        28,
      )
      .box([0.1, -0.26, 0], [0.07, 0.16, 0.12], STEEL, 0.02),

  /** Centred. Heads grow with the weight, so the 40 looks like the 40. */
  dumbbell: ({ weight, heavy }) => {
    const b = new MeshBuilder();
    const r = 0.4 + heavy * 0.62;
    const w = 0.34 + heavy * 0.62;
    const g = 0.46;
    const head = () =>
      b.lathe(
        [
          [g, 0.09],
          [g, r * 0.74],
          [g + w * 0.14, r],
          [g + w * 0.86, r],
          [g + w, r * 0.82],
          [g + w, r * 0.7],
          [g + w - 0.03, r * 0.68],
          [g + w - 0.03, 0],
        ],
        (i) => (i === 4 || i === 5 ? STEEL : i === 6 ? IRON : RUBBER),
        44,
      );
    head();
    b.text(String(weight), [0, 0], r * 0.62, g + w - 0.03, 0.03, PAINTED);
    b.within(mirrorX, head);
    b.lathe(
      [
        [-g, 0.1],
        [-g * 0.8, 0.075],
        [0, 0.092],
        [g * 0.8, 0.075],
        [g, 0.1],
      ],
      KNURL,
      18,
    );
    return b;
  },

  kettlebell: ({ kg, label }) => {
    const b = new MeshBuilder();
    const k = Math.min(1, Math.sqrt(kg / 48));
    const r = 0.5 + k * 0.36;
    const c = paint(kettleColor(kg));
    const ball: [number, number][] = [];
    for (let i = 0; i <= 18; i++) {
      const a = (i / 18) * Math.PI;
      // Flat foot, so it stands.
      ball.push([Math.min(Math.cos(a) * -r, r * 0.9), Math.sin(a) * r]);
    }
    b.within(upright, () => b.lathe(ball, c, 40, true));
    const h = r + 0.44;
    b.tube(
      [
        [-r * 0.62, -r * 0.62, 0],
        [-0.42, -r - 0.05, 0],
        [-0.44, -h + 0.16, 0],
        [-0.3, -h, 0],
        [0, -h - 0.03, 0],
        [0.3, -h, 0],
        [0.44, -h + 0.16, 0],
        [0.42, -r - 0.05, 0],
        [r * 0.62, -r * 0.62, 0],
      ],
      0.1,
      WORN,
      14,
    );
    const mark: Surface = { color: hex("#F1EFEA"), metal: 0, rough: 0.6 };
    b.within(faceViewer, () =>
      b.text(label, [0.02, 0], r * 0.62, r * 0.9, 0.09, mark),
    );
    return b;
  },

  ball: ({ weight, heavy }) => {
    const b = new MeshBuilder();
    const r = 0.62 + heavy * 0.42;
    const ball: [number, number][] = [];
    for (let i = 0; i <= 24; i++) {
      const a = (i / 24) * Math.PI;
      // A seam every sixth of the way round.
      const seam = i % 6 === 3 ? 0.97 : 1;
      ball.push([-Math.cos(a) * r, Math.sin(a) * r * seam]);
    }
    b.within(upright, () => b.lathe(ball, RUBBER, 44, true));
    if (weight > 0)
      b.within(faceViewer, () =>
        b.text(
          String(weight),
          [0, 0],
          r * 0.7,
          r * 0.92,
          0.1,
          paint("#E9E7E1"),
        ),
      );
    return b;
  },

  band: ({ heavy }) => {
    const pts: V3[] = [];
    for (let i = 0; i <= 40; i++) {
      const a = (i / 40) * Math.PI * 2;
      pts.push([
        Math.cos(a) * 0.42,
        Math.sin(a) * 1.05,
        Math.sin(a * 2) * 0.12,
      ]);
    }
    const color =
      heavy > 0.55
        ? "#1D1F21"
        : heavy > 0.4
          ? "#1F8A4C"
          : heavy > 0.25
            ? "#1D58B7"
            : "#C8202B";
    return new MeshBuilder().tube(pts, 0.05 + heavy * 0.13, paint(color), 12);
  },

  /** One plate of a machine stack, its number on the front edge. */
  slab: ({ label, on, dark }) => {
    const b = new MeshBuilder();
    b.box(
      [0, 0, 0],
      [2.5, 0.27, 0.8],
      on ? (dark ? PALE_STEEL : STEEL) : IRON,
      0.035,
    );
    b.lathe(
      [
        [-0.02, 0],
        [0, 0.06],
      ],
      RUBBER,
      12,
    );
    const mark: Surface = on
      ? { color: hex("#1D1F21"), metal: 0, rough: 0.7 }
      : { color: hex("#D9DBDC"), metal: 0, rough: 0.6 };
    b.within(moveBy([-0.86, 0, 0]), () =>
      b.within(faceViewer, () => b.text(label, [0, 0], 0.17, 0.4, 0.012, mark)),
    );
    b.within(moveBy([0, 0, 0.4]), () =>
      b.within(faceViewer, () =>
        b.lathe(
          [
            [0, 0.075],
            [0.004, 0.055],
            [0.004, 0],
          ],
          (i) => (i === 1 ? RUBBER : WORN),
          20,
        ),
      ),
    );
    return b;
  },
  stackHead: () =>
    new MeshBuilder()
      .box([0, 0, 0], [2.5, 0.34, 0.8], STEEL, 0.05)
      .within(upright, () => {})
      .box([0, -0.34, 0], [0.34, 0.36, 0.3], WORN, 0.04),
  rod: ({ length }) => {
    const b = new MeshBuilder();
    return b.within(upright, () =>
      b.lathe(
        [
          [-length, 0.045],
          [length, 0.045],
        ],
        STEEL,
        14,
      ),
    );
  },
  pin: () => {
    const b = new MeshBuilder();
    b.within(faceViewer, () => {
      b.lathe(
        [
          [-0.5, 0],
          [-0.46, 0.05],
          [0.12, 0.05],
        ],
        STEEL,
        16,
      );
      b.lathe(
        [
          [0.12, 0.05],
          [0.12, 0.17],
          [0.2, 0.22],
          [0.42, 0.22],
          [0.5, 0.17],
          [0.5, 0],
        ],
        paint("#EFB010"),
        28,
      );
    });
    return b;
  },

  /** A rack upright with a J hook. The bar rests at the origin. */
  hook: () => {
    const b = new MeshBuilder();
    b.box([0, -0.08, -0.34], [0.34, 2.4, 0.34], IRON, 0.03);
    // Its foot, so it stands on the floor above the plates.
    b.box([0, 1.12, -0.3], [0.5, 0.1, 1.3], IRON, 0.03);
    for (let i = -2; i <= 2; i++)
      b.within(moveBy([0, i * 0.46 - 0.05, -0.17]), () =>
        b.within(faceViewer, () =>
          b.lathe(
            [
              [0.002, 0.075],
              [0.004, 0],
            ],
            RUBBER,
            16,
          ),
        ),
      );
    b.box([0, 0.16, 0.04], [0.3, 0.13, 0.5], RUBBER, 0.03);
    b.box([0, 0.0, 0.25], [0.3, 0.34, 0.1], RUBBER, 0.03);
    return b;
  },

  /** One shelf of a dumbbell rack: two rails across, and an upright at each of `ends`. Sizes sit on the origin. */
  shelf: ({ length, ends }) => {
    const b = new MeshBuilder();
    b.box([0, -0.05, 0.16], [length, 0.1, 0.08], IRON, 0.02);
    b.box([0, 0.02, -0.16], [length, 0.1, 0.08], IRON, 0.02);
    for (const x of ends) {
      b.box([x, -0.32, -0.02], [0.1, 1.5, 0.12], IRON, 0.02);
      b.box([x, -1.05, 0.04], [0.12, 0.08, 0.6], IRON, 0.02);
    }
    return b;
  },

  belt: () => {
    const b = new MeshBuilder();
    const loop: V3[] = [];
    for (let i = 0; i <= 28; i++) {
      const a = (i / 28) * Math.PI * 2;
      loop.push([
        Math.cos(a) * 1.15,
        Math.sin(a) * 0.3 - 1.7,
        Math.sin(a) * 0.55,
      ]);
    }
    b.tube(loop, 0.1, RUBBER, 10);
    for (let i = 0; i < 9; i++) {
      const y = -1.36 + i * 0.17;
      const ring: V3[] = [];
      for (let j = 0; j <= 12; j++) {
        const a = (j / 12) * Math.PI * 2;
        const u = Math.cos(a) * 0.06;
        ring.push([
          i % 2 ? u : 0,
          y + Math.sin(a) * 0.11,
          (i % 2 ? 0 : u) + 0.4 * (1 - i / 9),
        ]);
      }
      b.tube(ring, 0.022, STEEL, 6);
    }
    return b;
  },

  peg: ({ height }) => {
    const b = new MeshBuilder();
    b.within(upright, () => {
      b.lathe(
        [
          [0.14, 0],
          [0.14, 0.95],
          [0.1, 1],
          [0, 1],
          [0, 0.09],
        ],
        IRON,
        56,
      );
      b.lathe(
        [
          [-height, 0],
          [-height, 0.05],
          [-height + 0.04, 0.085],
          [0, 0.085],
        ],
        STEEL,
        18,
      );
    });
    return b;
  },

  /** One set on a peg: radius is the weight, height is the reps, so the metal you see is the volume you moved. */
  disc: ({ r, t, color, brass }) => {
    const b = new MeshBuilder();
    const s = brass ? BRASS : paint(color);
    const e = Math.min(0.025, t * 0.25);
    b.within(upright, () =>
      b.lathe(
        [
          [0, 0.09],
          [0, r - e],
          [-e, r],
          [-t + e, r],
          [-t, r - e],
          [-t, 0.09],
        ],
        s,
        r > 0.5 ? 56 : 40,
      ),
    );
    return b;
  },

  /** The gym's PR bell, hanging from the origin. */
  bell: () => {
    const b = new MeshBuilder();
    b.within(upright, () => {
      b.lathe(
        [
          [0, 0],
          [0, 0.09],
          [0.1, 0.1],
          [0.14, 0.2],
          [0.2, 0.3],
          [0.34, 0.37],
          [0.6, 0.43],
          [0.8, 0.52],
          [0.93, 0.68],
          [0.98, 0.72],
          [1.02, 0.7],
          [1.0, 0.6],
          [0.7, 0.38],
          [0.3, 0.2],
          [0.2, 0],
        ],
        BRASS,
        64,
      );
      b.lathe(
        [
          [0.7, 0.03],
          [1.0, 0.03],
          [1.02, 0.1],
          [1.1, 0.13],
          [1.18, 0.1],
          [1.2, 0],
        ],
        IRON,
        24,
      );
    });
    b.tube(
      [
        [0, 0.02, 0],
        [-0.09, -0.08, 0],
        [0, -0.18, 0],
        [0.09, -0.08, 0],
        [0, 0.02, 0],
      ],
      0.035,
      STEEL,
      8,
    );
    return b;
  },

  /** A balance beam with a pan at each end, for comparing. */
  beam: () => {
    const b = new MeshBuilder();
    b.lathe(
      [
        [-3, 0],
        [-3, 0.07],
        [-0.3, 0.12],
        [0.3, 0.12],
        [3, 0.07],
        [3, 0],
      ],
      STEEL,
      24,
    );
    b.within(faceViewer, () =>
      b.lathe(
        [
          [-0.2, 0],
          [-0.2, 0.22],
          [0.2, 0.22],
          [0.2, 0],
        ],
        BRASS,
        32,
      ),
    );
    return b;
  },

  /** A steel key tag, for invites. */
  tag: () => {
    const b = new MeshBuilder();
    b.box([0, 0, 0], [3.1, 1.7, 0.09], paint("#1D58B7"), 0.04);
    b.within(moveBy([-1.3, -0.6, 0]), () =>
      b.within(faceViewer, () =>
        b.lathe(
          [
            [0.046, 0.12],
            [0.05, 0],
          ],
          RUBBER,
          20,
        ),
      ),
    );
    const ring: V3[] = [];
    for (let i = 0; i <= 24; i++) {
      const a = (i / 24) * Math.PI * 2;
      ring.push([
        -1.3 + Math.cos(a) * 0.34,
        -0.86 + Math.sin(a) * 0.34,
        Math.sin(a) * 0.1,
      ]);
    }
    return b.tube(ring, 0.03, WORN, 8);
  },

  crate: () => {
    const b = new MeshBuilder();
    for (const x of [-1, 1])
      b.box([x * 1.6, 0, 0], [0.12, 1.5, 1.7], IRON, 0.02);
    for (const z of [-1, 1])
      for (const y of [-0.5, 0, 0.5])
        b.box([0, y, z * 0.82], [3.2, 0.3, 0.08], IRON, 0.02);
    b.box([0, 0.72, 0], [3.2, 0.1, 1.7], IRON, 0.02);
    return b;
  },
};

export const modelKey = (m: Model): string => JSON.stringify(m);

export function buildModel(m: Model): MeshData {
  return (BUILD[m.kind] as (m: Model) => MeshBuilder)(m).build();
}
