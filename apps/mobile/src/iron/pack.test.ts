import { readFileSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { afterEach, expect, it, vi } from "vitest";
import { type MeshData, STRIDE } from "./geometry";
import { buildModel, type Model } from "./models";
import { ironPack, loadIron, unpackIron } from "./pack";
import { PLATES, plateSpec } from "./plates";
import type { Frame } from "./renderer";
import { Stage } from "./stage";

const bytes = new Uint8Array(
  readFileSync(join(__dirname, "../../assets/stage/iron.bin")),
);

vi.mock("./pack-source", () => ({
  ironUri: () => "file:///android_asset/stage/iron.bin",
}));
const { draw, free } = vi.hoisted(() => ({
  draw: vi.fn<(frame: Frame) => void>(),
  free: vi.fn(),
}));
vi.mock("./renderer", () => ({
  Renderer: class {
    upload(mesh: MeshData) {
      return { count: mesh.indices.length, free };
    }
    draw = draw;
  },
}));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("keeps the compressed mesh budget and rejects incomplete or invalid packs", () => {
  expect(gzipSync(bytes, { level: 9 }).length).toBeLessThan(150_000);
  expect(() => unpackIron(bytes.buffer.slice(0, -1))).toThrow();
  const corrupt = bytes.slice();
  corrupt[0] = 0;
  expect(() => unpackIron(corrupt.buffer)).toThrow("Unknown");
  const index = bytes.slice();
  index.fill(255, -2);
  expect(() => unpackIron(index.buffer)).toThrow("index");
});

function checkModels() {
  const models: Model[] = [
    { kind: "bar", label: "20" },
    { kind: "bar", ez: true, label: "7.5" },
    { kind: "dumbbell", weight: 24, heavy: 0.4 },
    { kind: "kettlebell", kg: 16, label: "35" },
    { kind: "band", heavy: 0.8 },
    { kind: "ball", weight: 12, heavy: 0.2 },
    { kind: "slab", label: "57.5", on: true },
    { kind: "pin" },
    { kind: "rod", length: 1 },
    { kind: "clip" },
    { kind: "hook" },
    { kind: "shelf", length: 7, ends: [-2.55, 2.55] },
  ];
  for (const unit of ["kg", "lb"] as const)
    for (const spec of [
      ...PLATES[unit],
      plateSpec(0.1, unit),
      plateSpec(12.75, unit),
    ]) {
      const plate = { kind: "plate", spec } as const;
      models.push(plate);
      const v = buildModel(plate).vertices;
      let hole = Infinity,
        min = Infinity,
        max = -Infinity;
      for (let i = 0; i < v.length; i += STRIDE) {
        hole = Math.min(
          hole,
          Math.hypot(v[i + 1] as number, v[i + 2] as number),
        );
        min = Math.min(min, v[i] as number);
        max = Math.max(max, v[i] as number);
      }
      expect(hole).toBeCloseTo(0.119, 3);
      expect(min).toBeGreaterThanOrEqual(-0.0001);
      expect(max).toBeLessThanOrEqual(spec.t + 0.0001);
    }
  for (const model of models) {
    const { vertices, indices } = buildModel(model);
    expect(vertices.every(Number.isFinite), model.kind).toBe(true);
    expect(indices.length).toBeGreaterThan(0);
    expect(Math.max(...indices)).toBeLessThan(vertices.length / STRIDE);
    if (model.kind === "rod") {
      for (let i = 0; i < vertices.length; i += STRIDE) {
        expect(Math.abs(vertices[i + 1] as number)).toBeCloseTo(model.length);
        expect(
          Math.hypot(vertices[i] as number, vertices[i + 2] as number),
        ).toBeCloseTo(0.045, 4);
      }
    }
  }
}

it("draws through a failed request, retries on attach and upgrades in place", async () => {
  const read = vi
    .fn()
    .mockRejectedValueOnce(Error("offline"))
    .mockResolvedValueOnce(new Response(bytes));
  vi.stubGlobal("fetch", read);
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const stage = new Stage();
  stage.reduced = true;
  const gl = {} as WebGL2RenderingContext;
  stage.attach(gl);
  stage.set([]);
  expect(read).not.toHaveBeenCalled();
  stage.set([
    {
      id: "bell",
      model: { kind: "kettlebell", kg: 16, label: "16" },
      pos: [30, 45, 0],
    },
  ]);
  await expect(loadIron()).rejects.toThrow("offline");
  expect(warn).toHaveBeenCalled();
  expect(ironPack()).toBeNull();
  checkModels();
  stage.paint();
  const before = draw.mock.lastCall?.[0].items[0]?.mesh.count;
  expect(before).toBeGreaterThan(0);
  stage.detach();
  stage.attach(gl);
  stage.paint();
  const pose = stage.pose("bell");
  const pending = loadIron();
  expect(loadIron()).toBe(pending);
  await pending;
  expect(read).toHaveBeenCalledTimes(2);
  expect(await loadIron()).toBe(ironPack());
  stage.paint();
  expect(free).toHaveBeenCalledTimes(1);
  expect(stage.pose("bell")).toEqual(pose);
  expect(draw.mock.lastCall?.[0].items[0]?.mesh.count).toBeGreaterThan(
    before as number,
  );
  checkModels();
});
