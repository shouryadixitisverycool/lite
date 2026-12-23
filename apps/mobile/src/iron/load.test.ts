import { describe, expect, it } from "vitest";
import {
  addPlate,
  bare,
  barTotal,
  heft,
  loadBar,
  loadBelt,
  loadColor,
  PLATES,
  rackSizes,
  removePlate,
  rigFor,
  toGrams,
} from "./load";

const KG = [20, 15, 10] as const;

describe("loading a bar", () => {
  it("uses the fewest plates on the heaviest bar that fits", () => {
    expect(loadBar(100, KG, "kg")).toEqual({
      bar: 20,
      plates: [25, 15],
      odd: 0,
    });
    expect(loadBar(17.5, KG, "kg")).toEqual({
      bar: 15,
      plates: [1.25],
      odd: 0,
    });
  });
  it("never changes a weight by showing it", () => {
    for (const unit of ["kg", "lb"] as const) {
      const rig = rigFor("barbell", unit);
      if (rig.kind !== "bar") throw new Error("a barbell is a bar");
      for (let w = 0; w <= 400; w += 0.25)
        expect(barTotal(loadBar(w, rig.bars, unit), 2)).toBe(w);
      for (let w = 0; w <= 100; w += 0.25)
        expect(barTotal(loadBelt(w, unit), 1)).toBe(w);
    }
  });
  it("counts the bar once there's a plate on it", () => {
    const empty = loadBar(0, KG, "kg");
    expect(empty.bar).toBe(20);
    expect(barTotal(empty, 2)).toBe(0);
    expect(barTotal(addPlate(empty, 20), 2)).toBe(60);
    // Under the lightest bar: 5 kg stored, then 10 a side on the 10 kg bar.
    expect(barTotal(addPlate(loadBar(5, KG, "kg"), 10), 2)).toBe(30);
  });
  it("keeps the biggest plates inside, and takes off the one you pulled", () => {
    const load = addPlate(loadBar(70, KG, "kg"), 10);
    expect(load.plates).toEqual([25, 10]);
    expect(addPlate(load, 15).plates).toEqual([25, 15, 10]);
    expect(barTotal(removePlate(load, 0), 2)).toBe(40);
  });
});

describe("rigs", () => {
  it("matches the control to the equipment", () => {
    expect(rigFor("cable", "kg")).toEqual({ kind: "stack" });
    expect(rigFor("bodyweight", "kg")).toEqual({ kind: "belt" });
    expect(rigFor("dumbbell", "kg")).toMatchObject({ shape: "dumbbell" });
    // Unknown equipment still takes any weight, from nothing up.
    expect(rigFor(null, "kg")).toMatchObject({ kind: "bar" });
    expect(rigFor("something new", "lb")).toMatchObject({
      bars: [45, 35, 15, 0],
    });
  });
  it("sorts every rack from light to heavy", () => {
    for (const shape of ["dumbbell", "kettlebell", "ball", "band"] as const)
      for (const unit of ["kg", "lb"] as const) {
        const sizes = rackSizes(shape, unit);
        expect(sizes).toEqual([...new Set(sizes)].sort((a, b) => a - b));
      }
  });
});

describe("mass", () => {
  it("grows with the load and stays in range", () => {
    expect(heft(0)).toBe(0);
    expect(heft(-5000)).toBe(0);
    expect(heft(60_000)).toBeGreaterThan(heft(20_000));
    expect(heft(900_000)).toBe(1);
  });
  it("colours a load by its heaviest plate", () => {
    expect(loadColor(100_000, "kg")).toBe(PLATES.kg[0]?.color);
    expect(loadColor(60_000, "kg")).toBe(PLATES.kg[1]?.color);
    expect(loadColor(toGrams(135, "lb"), "lb")).toBe(PLATES.lb[0]?.color);
    expect(loadColor(0, "kg")).toBe(PLATES.kg.at(-1)?.color);
  });
  it("prints a bare number", () => {
    expect(bare(82_500, "kg")).toBe("82.5");
    expect(bare(toGrams(135, "lb"), "lb")).toBe("135");
  });
});
