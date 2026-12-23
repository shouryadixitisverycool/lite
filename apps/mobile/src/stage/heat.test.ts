import { MUSCLES } from "@lite/core";
import { describe, expect, it } from "vitest";
import { bestSide, heatForExercise, yawFor } from "./heat";

const heat = (primary: string[], secondary: string[] = []) =>
  heatForExercise({ primaryMuscles: primary, secondaryMuscles: secondary });
const facesYou = (yaw: number) => Math.cos(yaw) > 0;

describe("the muscles of a lift", () => {
  it("lights the ones it's for more than the ones that help", () => {
    const h = heat(["chest"], ["triceps"]);
    const at = (m: string) => h[(MUSCLES as readonly string[]).indexOf(m)] ?? 0;
    expect(at("chest")).toBeGreaterThan(at("triceps"));
    expect(at("triceps")).toBeGreaterThan(0);
    expect(at("lats")).toBe(0);
  });

  it("aren't outvoted by a crowd that helps", () => {
    expect(bestSide(heat(["chest"], ["triceps", "traps", "lats"]))).toBe(
      "front",
    );
  });

  it("face you, whichever way the move is usually seen", () => {
    expect(facesYou(yawFor("dip", heat(["chest"])))).toBe(true);
    expect(facesYou(yawFor("dip", heat(["triceps"])))).toBe(false);
    expect(facesYou(yawFor("pullup", heat(["lats"])))).toBe(false);
    expect(facesYou(yawFor("pullup", heat(["biceps"])))).toBe(true);
  });

  it("don't turn someone who lies down", () => {
    for (const move of ["pushup", "crunch", "bench", "fly"] as const)
      expect(yawFor(move, heat(["triceps"]))).toBe(
        yawFor(move, heat(["chest"])),
      );
  });
});
