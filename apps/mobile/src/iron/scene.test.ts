import { describe, expect, it } from "vitest";
import { barTotal, rackSizes, rigFor } from "./load";
import { buildNodes, type Loaded, place } from "./scene";
import { Stage } from "./stage";

const box = { width: 360, height: 236 };
const sizes = rackSizes("dumbbell", "kg");
const rig = rigFor("dumbbell", "kg");

const pick = (weight: number, key: string, slot: number) => {
  const loaded: Loaded = {
    load: { bar: weight, plates: [], odd: 0 },
    keys: [key],
    slot,
  };
  return buildNodes({
    rig,
    box,
    loaded,
    unit: "kg",
    total: barTotal(loaded.load, 1),
    reps: 8,
    flying: null,
    layout: place(rig, box, loaded, "kg", false),
    racked: false,
    dark: false,
    sizes,
    onSeat: () => {},
  });
};

describe("the dumbbell shelf", () => {
  it("leaves a gap where the one in front came from", () => {
    const ids = pick(20, "front", 0).map((n) => n.id);
    expect(ids).toContain("front");
    expect(ids).toContain("pick-18");
    expect(ids).toContain("pick-22");
    expect(ids).not.toContain("pick-20");
  });

  it("never passes one dumbbell through the next, also when you swipe back", () => {
    const stage = new Stage();
    stage.use({
      upload: () => ({ vao: {}, count: 0, free: () => {} }),
      draw: () => {},
    });
    stage.set(pick(20, "a", 0));
    for (let t = 0; t < 2; t += 1 / 60) stage.advance(1 / 60);
    const apart = (above: string, below: string) => {
      for (let i = 0; i < 12; i++) {
        stage.advance(1 / 60);
        const top = stage.pose(above);
        const old = stage.pose(below);
        if (!top || !old || old.fade < 0.15) continue;
        // Half of each, from the middle: a dumbbell's heads are about 0.63 of its size.
        const need = (top.size + old.size) * 0.63 * 0.75;
        expect(old.pos[1] - top.pos[1]).toBeGreaterThan(need);
      }
    };
    stage.set(pick(22, "b", 1));
    apart("b", "a");
    stage.set(pick(20, "c", -1));
    apart("c", "b");
  });
});
