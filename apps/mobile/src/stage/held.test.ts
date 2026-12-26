import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, expect, it, vi } from "vitest";
import { STRIDE } from "../iron/geometry";
import { buildModel, type HeldModel } from "../iron/models";
import { loadIron } from "../iron/pack";
import * as source from "../iron/pack-source";
import { solveRig } from "./body";
import { figureLoad, PLATE } from "./figure-load";
import { heldWeights } from "./held";
import { type Mat4, transform, type Vec3, v3 } from "./math";
import { MOVES, swapTool } from "./moves";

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

function points(model: HeldModel) {
  const { vertices } = buildModel(model);
  const out: Vec3[] = [];
  for (let i = 0; i < vertices.length; i += STRIDE)
    out.push([
      vertices[i] as number,
      vertices[i + 1] as number,
      vertices[i + 2] as number,
    ]);
  return out;
}

it("keeps grip radii and clearance between the heads in metres", () => {
  for (const [piece, radius, x] of [
    [{ kind: "shaft", ez: false }, 0.014, 0.37],
    [{ kind: "shaft", ez: true }, 0.015, 0.27],
    [{ kind: "handWeight", heavy: 1, label: "40" }, 0.014, 0],
    [{ kind: "handBell", heavy: 1, label: "40", color: "#C8202B" }, 0.015, 0],
  ] as const) {
    const vertices = points(piece);
    const grip = vertices.filter(
      ([a, y, z]) =>
        Math.abs(a - x) < (x ? 0.015 : 0.001) && Math.hypot(y, z) < 0.04,
    );
    expect(grip.length, piece.kind).toBeGreaterThan(0);
    for (const [, y, z] of grip)
      expect(Math.hypot(y, z), piece.kind).toBeCloseTo(radius, 3);
    if (piece.kind === "shaft") {
      const xs = vertices.map(([a]) => a);
      expect(Math.min(...xs)).toBeCloseTo(-0.6, 3);
      expect(Math.max(...xs)).toBeCloseTo(0.6, 3);
    }
    if (piece.kind === "handWeight") {
      const heads = vertices.filter(([, y, z]) => Math.hypot(y, z) > 0.04);
      expect(Math.min(...heads.map(([a]) => Math.abs(a)))).toBeCloseTo(0.06, 4);
      expect(Math.max(...heads.map(([a]) => Math.abs(a)))).toBeLessThan(0.2);
    }
  }
});

it.each(["male", "female"] as const)(
  "fits the %s grips and seats sleeves outside the hands through every lift",
  (figure) => {
    const load = figureLoad({
      plates: [25, 25, 20, 15, 10, 2.5],
      unit: "kg",
      grams: 215000,
      ez: true,
    });
    const occupied = load.plates.reduce((sum, p) => sum + p.t + 0.003, 0);
    for (const [name, move] of Object.entries(MOVES)) {
      if (
        !move.prop ||
        ![
          "bar",
          "benchBar",
          "dumbbells",
          "benchDumbbells",
          "kettlebell",
        ].includes(move.prop)
      )
        continue;
      for (let step = 0; step <= 10; step++) {
        const rig = solveRig(move.at(step / 10), figure);
        for (const tool of ["bar", "dumbbells", "kettlebells"] as const) {
          const prop = swapTool(move.prop, tool);
          const pieces: { part: HeldModel; at: Mat4 }[] = [];
          heldWeights(prop, rig, load, (part, at) => pieces.push({ part, at }));
          const hands = [rig.handL, rig.handR];
          const center = v3.scale(v3.add(rig.handL, rig.handR), 0.5);
          const span = v3.len(v3.sub(rig.handL, rig.handR)) / 2;
          const from = (m: Mat4) => transform(m, [0, 0, 0]);
          const shaft = pieces.find((p) => p.part.kind === "shaft");
          if (prop === "bar" || prop === "benchBar") {
            if (!shaft) throw Error(name);
            const shoulder = Math.max(0.6, span + 0.1);
            expect(v3.len(v3.sub(from(shaft.at), center)), name).toBeLessThan(
              0.00001,
            );
            const sleeves = pieces.filter((p) => p.part.kind === "sleeve");
            expect(sleeves).toHaveLength(2);
            for (const { at, part } of sleeves) {
              if (part.kind !== "sleeve") throw Error(name);
              const distance = v3.len(v3.sub(from(at), center));
              expect(distance, name).toBeCloseTo(shoulder, 5);
              expect(distance - span, name).toBeGreaterThan(0.09);
              expect(part.length).toBeGreaterThan(occupied + 0.05);
            }
            const plates = pieces.filter((p) => p.part.kind === "plate");
            expect(plates).toHaveLength(load.plates.length * 2);
            for (const { at } of plates) {
              expect(Math.hypot(...at.slice(4, 7))).toBeCloseTo(PLATE);
              expect(v3.len(v3.sub(from(at), center))).toBeLessThan(
                shoulder + occupied,
              );
            }
          } else {
            expect(pieces, name).toHaveLength(prop === "kettlebell" ? 1 : 2);
            pieces.forEach(({ at }, i) => {
              const grip = i ? rig.gripR : rig.gripL;
              expect(
                v3.len(v3.sub(from(at), hands[i] as Vec3)),
                name,
              ).toBeLessThan(0.00001);
              expect(
                Math.abs(
                  v3.dot(v3.sub(transform(at, [1, 0, 0]), from(at)), grip),
                ),
                name,
              ).toBeCloseTo(1, 4);
              expect(
                v3.len(v3.sub(transform(at, [0, 1, 0]), from(at))),
                name,
              ).toBeCloseTo(1, 4);
            });
          }
        }
      }
    }
  },
);
