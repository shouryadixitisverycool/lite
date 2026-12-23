import { describe, expect, it } from "vitest";
import { Slider } from "./slider";

const run = (s: Slider, seconds = 2) => {
  for (let t = 0; t < seconds; t += 1 / 60) s.step(1 / 60);
};

describe("the shelf's slider", () => {
  it("carries on with a flick and stops at a whole place", () => {
    const s = new Slider(10);
    s.drag(10.4, 30);
    // A nudge comes back, a flick goes on.
    expect(s.glide(0, 30)).toBe(10);
    const to = s.glide(20, 30);
    expect(to).toBe(14);
    s.settle(to, 20);
    run(s);
    expect(s.x).toBe(14);
    expect(s.step(1 / 60)).toBe(false);
  });

  it("stretches a little past the ends and comes back", () => {
    const s = new Slider(0);
    s.drag(-2, 30);
    expect(s.x).toBeGreaterThan(-1);
    expect(s.x).toBeLessThan(0);
    expect(s.glide(-50, 30)).toBe(0);
    s.settle(0);
    run(s);
    expect(s.x).toBe(0);
  });

  it("goes on from where the finger left it, however hard the flick", () => {
    const s = new Slider(10);
    s.drag(10, 30);
    const to = s.glide(60, 30);
    expect(to).toBe(18);
    s.settle(to, 60);
    expect(s.x).toBe(10);
    s.step(1 / 60);
    expect(s.x).toBeLessThan(13);
  });

  it("doesn't shoot past the end on a hard flick", () => {
    const s = new Slider(28);
    s.drag(28, 30);
    s.settle(s.glide(60, 30), 60);
    let most = 0;
    for (let i = 0; i < 120; i++) {
      s.step(1 / 60);
      most = Math.max(most, s.x);
    }
    expect(most).toBeLessThan(29.2);
    expect(s.x).toBe(29);
  });

  it("makes a far jump short", () => {
    const s = new Slider(0);
    s.settle(25);
    expect(s.x).toBe(19);
    run(s);
    expect(s.x).toBe(25);
  });

  it("stays under the finger that holds it", () => {
    const s = new Slider(3);
    s.drag(3.5, 30);
    run(s, 0.5);
    s.land();
    expect(s.x).toBe(3.5);
  });
});
