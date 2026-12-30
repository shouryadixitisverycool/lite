import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { STRIDE } from "./geometry";
import {
  barTotal,
  loadBar,
  type PickShape,
  type Rig,
  rackSizes,
  rigFor,
  STACK,
} from "./load";
import { compose, toScreen, type V3 } from "./math";
import { buildModel, type Model, modelKey } from "./models";
import { loadIron } from "./pack";
import * as source from "./pack-source";
import { plateSpec } from "./plates";
import type { Renderer } from "./renderer";
import {
  along,
  barNameSpan,
  buildNodes,
  carriedAt,
  farId,
  type Loaded,
  type LoaderBox,
  onPin,
  pinStep,
  place,
  plateUnder,
  shelfNodes,
  slabUnder,
  stackView,
  TRAY,
  trayFit,
} from "./scene";
import { Slider } from "./slider";
import { EYE, type NodeSpec, type Pose, Stage } from "./stage";

// Exercise the shipped vertices, including the corners of the hex heads.
beforeAll(async () => {
  const data = readFileSync(join(__dirname, "../../assets/stage/iron.bin"));
  const uri = vi
    .spyOn(source, "ironUri")
    .mockReturnValue(
      `data:application/octet-stream;base64,${data.toString("base64")}`,
    );
  try {
    await loadIron();
  } finally {
    uri.mockRestore();
  }
});

/** A small phone's box and a tall one's. */
const BOXES: LoaderBox[] = [
  { width: 320, height: 184 },
  { width: 360, height: 210 },
  { width: 412, height: 236 },
];
const box = { width: 360, height: 236 };

const barLoad = (rig: Rig, total: number): Loaded => {
  const load =
    rig.kind === "bar"
      ? loadBar(total, rig)
      : { bar: total, plates: [], odd: 0 };
  return { load, keys: load.plates.map((_, i) => `p${i}`) };
};

const loadedNodes = (
  rig: Rig,
  total: number,
  {
    racked = false,
    at = box,
    unit = "kg",
    tray = new Slider(0),
  }: {
    racked?: boolean;
    at?: LoaderBox;
    unit?: "kg" | "lb";
    tray?: Slider;
  } = {},
) => {
  const loaded = barLoad(rig, total);
  const layout = place(rig, at, loaded, unit, racked);
  const nodes = buildNodes({
    rig,
    box: at,
    loaded,
    unit,
    total: barTotal(loaded.load, rig.kind === "bar" ? 2 : 1),
    flying: null,
    layout,
    racked,
    dark: false,
    tray,
    onSeat: () => {},
  });
  return { nodes, loaded, layout };
};

const shelf = (shape: PickShape, slider: Slider, at: LoaderBox = box) => {
  const rig: Rig = { kind: "pick", shape };
  const sizes = rackSizes(shape, "kg");
  const layout = place(rig, at, barLoad(rig, 0), "kg", false);
  return {
    sizes,
    nodes: shelfNodes({
      shape,
      box: at,
      unit: "kg",
      layout,
      sizes,
      slider,
      dark: false,
    }),
  };
};

const built = new Map<string, Float32Array>();
/** A model's points, built once. */
const pointsOf = (m: Model) => {
  const key = modelKey(m);
  const v = built.get(key) ?? buildModel(m).vertices;
  built.set(key, v);
  return v;
};

type Area = { x0: number; x1: number; y0: number; y1: number };

/** Where a model's points land on screen. */
function area(node: NodeSpec, pose: Pose, at: LoaderBox): Area {
  const m = compose(pose.pos, pose.rot, pose.size);
  const vertices = pointsOf(node.model);
  const out = { x0: 1e9, x1: -1e9, y0: 1e9, y1: -1e9 };
  for (let v = 0; v < vertices.length; v += STRIDE) {
    const world = [0, 1, 2].map((r) =>
      [0, 1, 2].reduce(
        (sum, c) =>
          sum + (m[c * 4 + r] as number) * (vertices[v + c] as number),
        m[12 + r] as number,
      ),
    ) as unknown as V3;
    const { x, y } = toScreen(world, at.width, at.height, EYE);
    out.x0 = Math.min(out.x0, x);
    out.x1 = Math.max(out.x1, x);
    out.y0 = Math.min(out.y0, y);
    out.y1 = Math.max(out.y1, y);
  }
  return out;
}

/** Every object at rest, with its place on screen. */
function areas(nodes: readonly NodeSpec[], at: LoaderBox) {
  const stage = new Stage();
  stage.set(nodes, false);
  return nodes.flatMap((n) => {
    const pose = stage.pose(n.id);
    return pose ? [{ id: n.id, ...area(n, pose, at) }] : [];
  });
}

describe("what fits in the box", () => {
  const bar = rigFor("barbell", "kg");
  const ez = rigFor("ez_bar", "kg");
  for (const at of BOXES)
    describe(`${at.width} by ${at.height}`, () => {
      it.each([
        ["a barbell", bar, false],
        ["a barbell in its rack", bar, true],
        ["a curl bar", ez, false],
      ] as const)("shows all of %s, light and heavy", (_, rig, racked) => {
        for (const total of [0, 20, 60, 142.5, 220, 320]) {
          const { nodes } = loadedNodes(rig, total, { racked, at });
          for (const a of areas(nodes, at)) {
            const tell = `${a.id} at ${total}`;
            expect(a.y0, tell).toBeGreaterThanOrEqual(2);
            expect(a.x0, tell).toBeGreaterThanOrEqual(0);
            expect(a.x1, tell).toBeLessThanOrEqual(at.width);
            if (!a.id.startsWith("tray"))
              expect(a.y1, tell).toBeLessThanOrEqual(at.height - TRAY);
          }
        }
      });

      it("keeps the shelf and the stack below the top", () => {
        for (const shape of [
          "dumbbell",
          "kettlebell",
          "ball",
          "band",
        ] as const) {
          const count = rackSizes(shape, "kg").length;
          for (let i = 0; i < count; i++) {
            // Between two weights as well, where they swap.
            for (const x of [i, Math.min(count - 1, i + 0.5)]) {
              const { nodes } = shelf(shape, new Slider(x), at);
              for (const a of areas(nodes, at))
                expect(a.y0, `${a.id} at ${x}`).toBeGreaterThanOrEqual(2);
            }
          }
        }
        for (const total of [0, 5, 57.5, STACK.kg.max]) {
          const { nodes } = loadedNodes({ kind: "stack" }, total, { at });
          for (const a of areas(nodes, at))
            if (!a.id.startsWith("rod"))
              expect(a.y0, `${a.id} at ${total}`).toBeGreaterThanOrEqual(2);
        }
      });

      it("has room for the bar's name between the plates", () => {
        for (const rig of [bar, ez])
          for (const total of [60, 142.5, 320]) {
            // Only the straight bar goes in a rack.
            const racked = rig === bar && total === 142.5;
            const { nodes, layout } = loadedNodes(rig, total, { at, racked });
            const { left, width } = barNameSpan(rig, layout, at);
            // Its button, which may not cover a plate, and "20 kg bar" in it.
            expect(width).toBeGreaterThan(64);
            for (const a of areas(nodes, at)) {
              if (!/^p\d/.test(a.id)) continue;
              const far = a.id.endsWith("-far");
              if (far) expect(a.x1, a.id).toBeLessThan(left + 1);
              else expect(a.x0, a.id).toBeGreaterThan(left + width - 1);
            }
          }
        // A rack stands above it.
        const { nodes } = loadedNodes(bar, 60, { at, racked: true });
        for (const a of areas(nodes, at))
          if (a.id.startsWith("hook"))
            expect(a.y1).toBeLessThan(at.height - TRAY - 18);
      });
    });
});

describe("a loaded bar", () => {
  const rig = rigFor("barbell", "kg");

  it("gives a finger the plate it touches, on either end", () => {
    // 25 and 10 on each side.
    const { layout, loaded } = loadedNodes(rig, 90);
    const at = (x: number, y: number) =>
      plateUnder(rig, layout, loaded, "kg", box, x, y);
    const face = (i: number) => {
      const { r, t } = plateSpec(loaded.load.plates[i] ?? 0, "kg");
      const p = along(layout, (layout.seats[i] ?? 0) + t);
      const c = toScreen(p, box.width, box.height, EYE);
      return { ...c, r: (r * layout.size * EYE) / (EYE - p[2]) };
    };
    const [big, small] = [face(0), face(1)];
    expect(at(small.x, small.y)).toMatchObject({ index: 1, far: false });
    expect(at(big.x, big.y + big.r * 0.96)).toMatchObject({ index: 0 });
    // A little beside it still counts.
    expect(at(big.x, big.y - big.r - 8)).toMatchObject({ index: 0 });
    const far = along(layout, -5.8);
    const p = toScreen(far, box.width, box.height, EYE);
    expect(at(p.x, p.y + 20)).toMatchObject({ index: 0, far: true });
    // The middle of the bar isn't a plate.
    const { left, width } = barNameSpan(rig, layout, box);
    expect(at(left + width / 2, box.height - TRAY - 20)).toBeNull();
  });

  it("keeps a plate in your hand in view", () => {
    for (const value of [25, 1.25]) {
      const { layout } = loadedNodes(rig, 60);
      const pos = carriedAt(value, "kg", layout, 180, 10, box);
      const node: NodeSpec = {
        id: "hand",
        model: { kind: "plate", spec: plateSpec(value, "kg") },
        pos,
        rot: layout.rot,
        size: layout.size * 0.8,
      };
      expect(areas([node], box)[0]?.y0).toBeGreaterThan(0);
    }
  });

  it("has every plate on both ends", () => {
    const { nodes, loaded } = loadedNodes(rig, 142.5);
    const ids = nodes.map((n) => n.id);
    for (const key of loaded.keys) {
      expect(ids).toContain(key);
      expect(ids).toContain(farId(key));
    }
  });
});

describe("the tray", () => {
  const nodesFor = (count: number, at: LoaderBox, tray: Slider) => {
    const plates = Array.from({ length: count }, (_, i) => count - i);
    const rig: Rig = { kind: "bar", bars: [20], plates };
    const loaded = barLoad(rig, 20);
    const layout = place(rig, at, loaded, "kg", false);
    const stage = new Stage();
    stage.set(
      buildNodes({
        rig,
        box: at,
        loaded,
        unit: "kg",
        total: 20,
        flying: null,
        layout,
        racked: false,
        dark: false,
        tray,
        onSeat: () => {},
      }),
      false,
    );
    return (size: number) => stage.pose(`tray-${size}`)?.pos[0] ?? null;
  };

  it("holds the usual plates without sliding, on any phone", () => {
    for (const at of [{ width: 280, height: 184 }, ...BOXES])
      expect(trayFit(7, at)).toEqual({
        step: (at.width - 32) / 7,
        slides: false,
      });
  });

  it("draws every plate inside the tray, however few there are", () => {
    for (const at of [...BOXES, { width: 800, height: 236 }])
      for (let count = 1; count <= 7; count++) {
        const rig: Rig = {
          kind: "bar",
          bars: [20],
          plates: [25, 20, 15, 10, 5, 2.5, 1.25].slice(0, count),
        };
        for (const node of loadedNodes(rig, 20, { at }).nodes)
          if (node.id.startsWith("tray-") && node.model.kind === "plate")
            expect(
              2 * node.model.spec.r * (node.size ?? 0),
            ).toBeLessThanOrEqual(TRAY);
      }
  });

  it.each(["kg", "lb"] as const)(
    "keeps the %s tray level and clear of captions as it slides",
    (unit) => {
      const plates = [25, 20, 15, 12.75, 10, 7.5, 5, 2.5, 1.25, 0.5];
      const rig: Rig = { kind: "bar", bars: [20], plates };
      for (const at of [...BOXES, { width: 800, height: 236 }]) {
        const tray = new Slider(0);
        const { nodes } = loadedNodes(rig, 20, { at, unit, tray });
        const stage = new Stage();
        stage.set(nodes, false);
        const y = stage.pose("tray-25")?.pos[1];
        const radii = new Map<number, number>();
        const { slides, step } = trayFit(plates.length, at);
        for (const offset of slides
          ? [0, plates.length - (at.width - 32) / step]
          : [0]) {
          tray.drag(offset, plates.length);
          for (const node of nodes) {
            if (!node.id.startsWith("tray-") || node.model.kind !== "plate")
              continue;
            const pose = stage.pose(node.id);
            if (!pose) continue;
            expect(pose.pos[1]).toBe(y);
            const { value, r } = node.model.spec;
            radii.set(value, r * pose.size);
            const { y0, y1 } = area(node, pose, at);
            expect(y0).toBeGreaterThan(at.height - TRAY);
            if (!Number.isInteger(value))
              expect(y1).toBeLessThan(at.height - 19);
          }
        }
        expect(radii.size).toBe(plates.length);
        expect([...radii.values()]).toEqual(
          [...radii.values()].sort((a, b) => b - a),
        );
      }
    },
  );

  it("slides when there are more than a finger can tell apart", () => {
    for (const at of BOXES) {
      const { step, slides } = trayFit(14, at);
      expect(slides).toBe(true);
      expect(step).toBeGreaterThan(42);
      const tray = new Slider(0);
      const x = nodesFor(14, at, tray);
      expect(x(14)).toBeCloseTo(16 + step * 0.42);
      expect(x(1)).toBeNull();
      // As far as the phone scrolls it, the last plate is in view.
      tray.drag(14 - (at.width - 32) / step, 14);
      expect(x(1)).toBeLessThan(at.width - 16);
      expect(x(14)).toBeNull();
    }
  });
});

describe("the shelf", () => {
  const run = (stage: Stage, seconds: number) => {
    for (let t = 0; t < seconds; t += 1 / 60) {
      stage.advance(1 / 60);
    }
  };
  const live = () => {
    const stage = new Stage();
    stage.use({
      upload: () => ({ vao: {}, count: 0, free: () => {} }) as never,
      draw: () => {},
    });
    return stage;
  };

  it("follows the finger between two weights, then settles on one", () => {
    const slider = new Slider(10);
    const { nodes, sizes } = shelf("dumbbell", slider);
    const stage = live();
    stage.set(nodes, false);
    const x = () => stage.pose("pick-dumbbell-20")?.pos[0] ?? 0;
    const start = x();
    slider.drag(10.1, sizes.length);
    const a = x();
    slider.drag(10.2, sizes.length);
    expect(a).toBeLessThan(start);
    expect(x()).toBeLessThan(a);
    slider.settle(slider.glide(0, sizes.length));
    run(stage, 1.5);
    expect(slider.x).toBe(10);
    expect(x()).toBe(start);
  });

  it("never passes one weight through another", () => {
    for (const shape of ["dumbbell", "kettlebell", "ball"] as const) {
      const slider = new Slider(0);
      const { nodes, sizes } = shelf(shape, slider);
      const stage = live();
      stage.set(nodes, false);
      // Half of each, at the size they're drawn, along the shelf.
      const half = (n: NodeSpec, p: Pose) => {
        const vertices = pointsOf(n.model);
        const m = compose([0, 0, 0], p.rot, p.size);
        let most = 0;
        for (let v = 0; v < vertices.length; v += STRIDE)
          most = Math.max(
            most,
            (m[0] as number) * (vertices[v] as number) +
              (m[4] as number) * (vertices[v + 1] as number) +
              (m[8] as number) * (vertices[v + 2] as number),
          );
        return most;
      };
      const weights = nodes.filter((n) => n.track);
      for (const i of [3, Math.floor(sizes.length / 2), sizes.length - 2])
        for (let x = i; x < i + 1; x += 0.1) {
          slider.drag(x, sizes.length);
          const [a, b] = [weights[i], weights[i + 1]] as [NodeSpec, NodeSpec];
          const [p, q] = [stage.pose(a.id), stage.pose(b.id)] as [Pose, Pose];
          const apart = Math.abs(p.pos[0] - q.pos[0]);
          // Clear along the shelf, or one is well in front of or below the other.
          const clear =
            apart > (half(a, p) + half(b, q)) * 0.85 ||
            Math.hypot(p.pos[1] - q.pos[1], p.pos[2] - q.pos[2]) >
              (p.size + q.size) * 0.63;
          expect(clear, `${a.id} and ${b.id} at ${x.toFixed(1)}`).toBe(true);
        }
    }
  });
});

describe("equipment turned by hand", () => {
  const bar = rigFor("barbell", "kg");
  const ANGLES = [-3, -2.2, -1.5, -0.7, 0, 0.6, 1.2, 2, 2.8].flatMap((yaw) =>
    [-9, -0.3, 0, 0.5, 9].map((tilt) => [yaw, tilt] as const),
  );
  /** A stage with these on it, turned, that says where it drew them. */
  const turned = (nodes: readonly NodeSpec[], yaw: number, tilt: number) => {
    const drawn: Float32Array[] = [];
    const stage = new Stage();
    stage.width = box.width;
    stage.height = box.height;
    stage.use({
      upload: (mesh: unknown) => ({ mesh, free: () => {} }),
      draw: ({ items }: { items: { model: Float32Array }[] }) => {
        drawn.splice(0, drawn.length, ...items.map((i) => i.model));
      },
    } as unknown as Renderer);
    stage.set(nodes, false);
    stage.reduced = true;
    if (yaw !== 0 || tilt !== 0) stage.turning.by(yaw, tilt);
    return { stage, drawn };
  };
  /** A slow machine builds the meshes over a few frames. */
  const paintAll = (stage: Stage) => {
    do stage.paint();
    while ((stage as unknown as { late: boolean }).late);
  };
  /** Where a place on a node shows on a turned stage. */
  const shows = (stage: Stage, p: V3) =>
    toScreen(stage.view().turned(p), box.width, box.height, EYE);

  /** The nodes in front, not the rest of the shelf. */
  const heaviest = (shape: PickShape) => () => {
    const slider = new Slider(0);
    const { sizes, nodes } = shelf(shape, slider);
    slider.settle(sizes.length - 1, 0);
    slider.land();
    const id = `pick-${shape}-${sizes.at(-1)}`;
    return { nodes, front: [nodes.findIndex((n) => n.id === id)] };
  };
  const all = ({ nodes }: { nodes: NodeSpec[] }) => ({
    nodes,
    front: nodes.flatMap((n, i) => (n.turntable ? [i] : [])),
  });
  const cable = rigFor("cable", "kg");

  it.each([
    ["a barbell", () => all(loadedNodes(bar, 90))],
    [
      "a barbell in its rack",
      () => all(loadedNodes(bar, 182.5, { racked: true })),
    ],
    ["a stack", () => all(loadedNodes(cable, 40))],
    ["the heaviest dumbbell", heaviest("dumbbell")],
    ["the heaviest kettlebell", heaviest("kettlebell")],
    ["the heaviest ball", heaviest("ball")],
  ] as const)("keeps %s in view from every angle", (_, get) => {
    const { nodes, front } = get();
    const shapes = front.map((index) => ({
      index,
      v: pointsOf((nodes[index] as NodeSpec).model),
    }));
    for (const [yaw, tilt] of ANGLES) {
      if (Math.hypot(yaw, tilt) < 0.4) continue;
      const { stage, drawn } = turned(nodes, yaw, tilt);
      paintAll(stage);
      // Weights far along the shelf aren't drawn, and those come before the last one.
      const left = nodes.length - drawn.length;
      let [x0, x1, y0, y1] = [1e9, -1e9, 1e9, -1e9];
      for (const { index, v } of shapes) {
        const m = drawn[index - left] as Float32Array;
        const row = (r: number, i: number) =>
          (m[r] as number) * (v[i] as number) +
          (m[4 + r] as number) * (v[i + 1] as number) +
          (m[8 + r] as number) * (v[i + 2] as number) +
          (m[12 + r] as number);
        for (let i = 0; i < v.length; i += STRIDE * 7) {
          const p: V3 = [row(0, i), row(1, i), row(2, i)];
          const at = toScreen(p, box.width, box.height, EYE);
          x0 = Math.min(x0, at.x);
          x1 = Math.max(x1, at.x);
          y0 = Math.min(y0, at.y);
          y1 = Math.max(y1, at.y);
        }
      }
      // Once an angle: a check for every point takes a slow machine too long.
      expect(x0).toBeGreaterThan(-1);
      expect(x1).toBeLessThan(box.width + 1);
      expect(y0).toBeGreaterThan(-1);
      // The tray under it stays free.
      expect(y1).toBeLessThan(box.height - TRAY + 8);
    }
  });

  it("picks the plate you see under your finger at every angle", () => {
    const { nodes, layout, loaded } = loadedNodes(bar, 90);
    let picked = 0;
    for (const [yaw, tilt] of ANGLES) {
      const { stage } = turned(nodes, yaw, tilt);
      const view = stage.view();
      const eye: V3 = [box.width / 2, box.height / 2, EYE];
      const far = (p: V3) =>
        Math.hypot(...view.turned(p).map((v, i) => v - (eye[i] as number)));
      // The middle of the outside face of each end's outermost plate.
      const last = loaded.load.plates.length - 1;
      const { r, t } = plateSpec(loaded.load.plates[last] ?? 0, "kg");
      const seat = layout.seats[last] as number;
      const near = along(layout, seat + t);
      const other = along(layout, seat - 1);
      // Only the end whose outside looks at you.
      const looks = far(near) < far(other);
      if (!looks) continue;
      const rim = compose(near, layout.rot, layout.size * r * 0.6);
      const p: V3 = [
        near[0] + (rim[4] as number),
        near[1] + (rim[5] as number),
        near[2] + (rim[6] as number),
      ];
      const at = shows(stage, p);
      expect(
        plateUnder(bar, layout, loaded, "kg", box, at.x, at.y, view),
      ).toMatchObject({ index: last, far: false, hit: true });
      picked++;
    }
    expect(picked).toBeGreaterThan(12);
  });

  /** The middle of a slab's front, or of its back. */
  const faceOf = (
    nodes: readonly NodeSpec[],
    at: V3,
    s: number,
    side: 1 | -1,
  ): V3 => {
    const rot = nodes.find((n) => n.model.kind === "slab")?.rot;
    if (!rot) throw new Error("no slab");
    const m = compose(at, rot, 1);
    return [0, 1, 2].map(
      (i) => (at[i] as number) + side * 0.41 * s * (m[8 + i] as number),
    ) as unknown as V3;
  };

  it("finds the pin and the slabs where you see them", () => {
    const rig = rigFor("cable", "kg");
    expect(rig.kind).toBe("stack");
    const { nodes, layout } = loadedNodes(rig, 0);
    const v = stackView(layout, "kg", 40);
    for (const yaw of [-1, -0.4, 0, 0.4, 1])
      for (const tilt of [-0.4, 0, 0.5]) {
        const { stage } = turned(nodes, yaw, tilt);
        const view = stage.view();
        for (let n = v.first; n < v.first + v.rows; n++) {
          const at = shows(stage, faceOf(nodes, v.at(n), v.s, 1));
          expect(slabUnder(layout, "kg", 40, box, at.x, at.y, view)).toBe(n);
        }
        const [x, y, z] = v.at(v.count);
        const pin = shows(stage, [x - v.s * 0.17, y, z + v.s * 0.42]);
        const on = (dx: number) =>
          onPin(layout, "kg", 40, box, pin.x + dx, pin.y, view);
        expect(on(0)).toBe(true);
        expect(on(70)).toBe(false);
        expect(pinStep(layout, box, view)).toBeGreaterThan(8);
      }
  });

  it("doesn't take the pin through the back of the stack, and finds the slabs there", () => {
    const { nodes, layout } = loadedNodes(rigFor("cable", "kg"), 0);
    const v = stackView(layout, "kg", 40);
    const { stage } = turned(nodes, Math.PI, 0);
    const view = stage.view();
    const [x, y, z] = v.at(v.count);
    const pin = shows(stage, [x - v.s * 0.17, y, z + v.s * 0.42]);
    expect(onPin(layout, "kg", 40, box, pin.x, pin.y, view)).toBe(false);
    for (let n = v.first; n < v.first + v.rows; n++) {
      const at = shows(stage, faceOf(nodes, v.at(n), v.s, -1));
      expect(slabUnder(layout, "kg", 40, box, at.x, at.y, view)).toBe(n);
    }
  });

  it("keeps the angle for a new weight, and drops it for another exercise", () => {
    const { stage } = turned(loadedNodes(bar, 60).nodes, 1, 0.4);
    stage.set(loadedNodes(bar, 100).nodes);
    expect(stage.turn.yaw).toBe(1);
    const another = loadedNodes(bar, 100).nodes.map((n) =>
      n.turntable
        ? { ...n, turntable: { ...n.turntable, subject: "another" } }
        : n,
    );
    stage.set(another);
    stage.advance(0.016);
    expect(stage.turn.still).toBe(true);
  });

  it("lands a new load's size at once when animations are turned off halfway", () => {
    const { stage } = turned(loadedNodes(bar, 20).nodes, 1, 0.4);
    const heavy = loadedNodes(bar, 180).nodes;
    stage.reduced = false;
    stage.set(heavy);
    const landed = [...turned(heavy, 1, 0.4).stage.view().matrix];
    expect([...stage.view().matrix]).not.toEqual(landed);
    stage.reduced = true;
    expect([...stage.view().matrix]).toEqual(landed);
  });

  it("takes things off the way they're turned", () => {
    const heavy = loadedNodes(bar, 60).nodes;
    const { stage } = turned(heavy, Math.PI, 0.3);
    stage.reduced = false;
    const far = heavy.find((n) => n.id.endsWith("-far")) as NodeSpec;
    const near = heavy.find((n) => `${n.id}-far` === far.id) as NodeSpec;
    stage.set(heavy.filter((n) => n !== far && n !== near && n.id !== "clip"));
    for (let i = 0; i < 6; i++) {
      stage.advance(1 / 60);
      // Its own angle on the turntable stays the same.
      expect(stage.pose(far.id)?.rot).toEqual(far.rot);
      expect(stage.pose("clip")?.rot ?? far.rot).toEqual(far.rot);
    }
    // The near one flies to its place in the tray, which doesn't turn.
    const exit = near.exit?.pos as V3;
    const off = () => {
      const p = stage.pose(near.id)?.pos ?? exit;
      return Math.hypot(p[0] - exit[0], p[1] - exit[1]);
    };
    const before = off();
    for (let i = 0; i < 12; i++) stage.advance(1 / 60);
    expect(off()).toBeLessThan(before / 2);
  });

  it("puts a plate you carried to a turned bar straight on its seat", () => {
    const { nodes, loaded } = loadedNodes(bar, 60);
    const key = loaded.keys[0] as string;
    const seat = nodes.find((n) => n.id === key) as NodeSpec;
    const { from: _, turntable: __, ...hand } = seat;
    const rest = nodes.filter((n) => n !== seat);
    const { stage } = turned([...rest, hand], 1, 0.3);
    stage.hold(key, { pos: [40, 60, 160] });
    stage.set(nodes);
    // Before the finger's own release comes through.
    expect(stage.pose(key)?.pos).toEqual(seat.pos);
  });

  it("leaves the tray and the shelf where they are", () => {
    const { nodes } = loadedNodes(bar, 60);
    const plain = turned(nodes, 0, 0);
    const round = turned(nodes, 1.3, 0.5);
    paintAll(plain.stage);
    paintAll(round.stage);
    const still = nodes.flatMap((n, i) => (n.turntable ? [] : [i]));
    expect(still.length).toBeGreaterThan(4);
    for (const i of still) {
      const p = nodes[i];
      if (p) expect(round.stage.pose(p.id)).toEqual(plain.stage.pose(p.id));
    }
    const same = round.drawn.filter((m) =>
      plain.drawn.some((o) =>
        o.every((v, i) => Math.abs(v - (m[i] ?? 0)) < 0.01),
      ),
    );
    expect(same).toHaveLength(still.length);
  });
});
