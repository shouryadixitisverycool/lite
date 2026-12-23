import { describe, expect, it } from "vitest";
import {
  addPlate,
  bare,
  barTotal,
  heft,
  loadBar,
  loadBelt,
  rackSizes,
  removePlate,
  rigFor,
  toGrams,
  usesRack,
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
    // Dips say "other". A bodyweight lift takes a belt, but a machine keeps its stack.
    expect(rigFor("other", "kg", "weightedBodyweight").kind).toBe("belt");
    expect(rigFor("machine", "kg", "assistedBodyweight").kind).toBe("stack");
    expect(rigFor("other", "kg", "weightReps").kind).toBe("bar");
    // Unknown equipment still takes any weight, from nothing up.
    expect(rigFor(null, "kg")).toMatchObject({ kind: "bar" });
    expect(rigFor("something new", "lb")).toMatchObject({
      bars: [45, 35, 15, 0],
    });
  });
  it("has the dumbbells a gym has, and the ones you use", () => {
    const kg = rackSizes("dumbbell", "kg");
    expect(kg.slice(0, 12)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 14]);
    expect(kg.at(-1)).toBe(50);
    expect(rackSizes("dumbbell", "lb").slice(0, 8)).toEqual([
      2.5, 5, 7.5, 10, 12.5, 15, 20, 25,
    ]);
    expect(rackSizes("kettlebell", "kg")).toEqual([
      4, 6, 8, 10, 12, 14, 16, 18, 20, 22, 24, 28, 32, 36, 40, 44, 48,
    ]);
    // Logged or typed, it gets a place, once.
    const own = rackSizes("dumbbell", "kg", [17.5, 12, 55]);
    expect(own.filter((w) => w > 14 && w < 20)).toEqual([16, 17.5, 18]);
    expect(own.at(-1)).toBe(55);
    expect(own).toHaveLength(kg.length + 2);
  });
  it("puts squats and presses back in a rack, and nothing else", () => {
    for (const name of [
      "Barbell Squat",
      "Barbell Bench Press - Medium Grip",
      "Standing Military Press",
    ])
      expect(usesRack(name, "barbell")).toBe(true);
    for (const name of [
      "Barbell Hack Squat",
      "Barbell Deadlift",
      "Floor Press",
      "Bent Over Barbell Row",
    ])
      expect(usesRack(name, "barbell")).toBe(false);
    expect(usesRack("Dumbbell Bench Press", "dumbbell")).toBe(false);
  });
});

describe("mass", () => {
  it("grows with the load and stays in range", () => {
    expect(heft(0)).toBe(0);
    expect(heft(-5000)).toBe(0);
    expect(heft(60_000)).toBeGreaterThan(heft(20_000));
    expect(heft(900_000)).toBe(1);
  });
  it("prints a bare number", () => {
    expect(bare(82_500, "kg")).toBe("82.5");
    expect(bare(toGrams(135, "lb"), "lb")).toBe("135");
  });
});
