import { describe, expect, it, vi } from "vitest";
import { toScreen, transformPoint } from "./math";
import type { Renderer } from "./renderer";
import { EYE, type NodeSpec, Stage } from "./stage";

const fakeRenderer = () =>
  ({ upload: () => ({}), draw: () => {} }) as unknown as Renderer;

/** A stage with a renderer whose clock only the test moves. */
function live() {
  const s = new Stage(() => 0);
  s.attach(fakeRenderer(), () => {});
  return s;
}
const plate = (over: Partial<NodeSpec> = {}): NodeSpec => ({
  id: "p",
  model: { kind: "disc", color: "#ffffff" } as unknown as NodeSpec["model"],
  pos: [100, 200, 0],
  ...over,
});
const run = (s: Stage, seconds: number) => {
  let state = "moving";
  for (let t = 0; t < seconds; t += 1 / 60) state = s.advance(1 / 60);
  return state;
};

describe("stage", () => {
  it("moves an object that keeps its id instead of replacing it", () => {
    const s = live();
    s.set([plate()]);
    s.set([plate({ pos: [300, 200, 0] })]);
    expect(s.pose("p")?.pos[0]).toBe(100);
    run(s, 0.1);
    const mid = s.pose("p")?.pos[0] ?? 0;
    expect(mid).toBeGreaterThan(100);
    expect(run(s, 4)).toBe("still");
    expect(s.pose("p")?.pos).toEqual([300, 200, 0]);
  });

  it("lands once, and again when a carried plate gets its seat", () => {
    const s = live();
    const seat = vi.fn();
    s.set([plate({ from: { pos: [100, 700, 0] } })]);
    s.hold("p", { pos: [200, 300, 0] });
    run(s, 1);
    s.set([plate({ onSeat: seat, from: { pos: [0, 0, 0] } })]);
    expect(seat).not.toHaveBeenCalled();
    s.release("p");
    run(s, 3);
    expect(seat).toHaveBeenCalledTimes(1);
    s.set([plate({ onSeat: seat, pos: [150, 200, 0] })]);
    run(s, 3);
    expect(seat).toHaveBeenCalledTimes(1);
  });

  it("follows a finger and springs back from where it was let go", () => {
    const s = live();
    s.set([plate()]);
    s.hold("p", { pos: [180, 260, 0] });
    run(s, 1);
    expect(s.pose("p")?.pos[0]).toBeCloseTo(180, 0);
    s.release("p");
    s.advance(1 / 60);
    expect(s.pose("p")?.pos[0]).toBeGreaterThan(150);
    run(s, 4);
    expect(s.pose("p")?.pos).toEqual([100, 200, 0]);
  });

  it("drops what a screen stops asking for, and its children", () => {
    const s = live();
    const child = plate({ id: "c", parent: "p", pos: [1, 0, 0] });
    s.set([plate(), child]);
    s.set([]);
    expect(s.has("p")).toBe(false);
    run(s, 3);
    expect(s.pose("p")).toBeNull();
    expect(s.pose("c")).toBeNull();
  });

  it("takes an object back that was already leaving", () => {
    const s = live();
    s.set([plate()]);
    s.set([]);
    run(s, 0.05);
    s.set([plate()]);
    run(s, 4);
    expect(s.pose("p")?.fade).toBe(1);
  });

  it("puts everything in place at once with reduced motion", () => {
    const s = live();
    s.reduced = true;
    const seat = vi.fn();
    s.set([plate({ from: { pos: [0, 0, 0] }, onSeat: seat })]);
    expect(s.pose("p")?.pos).toEqual([100, 200, 0]);
    expect(seat).toHaveBeenCalledTimes(1);
    s.set([]);
    expect(s.pose("p")).toBeNull();
  });

  it("only draws while something moves", () => {
    const queue: ((ms: number) => void)[] = [];
    const s = new Stage((cb) => queue.push(cb));
    s.attach(fakeRenderer(), () => {});
    s.set([plate()]);
    s.set([plate({ pos: [120, 200, 0] })]);
    let ms = 1000;
    const drain = () => {
      let n = 0;
      while (queue.length > 0 && n < 1000) {
        ms += 16;
        queue.shift()?.(ms);
        n++;
      }
      return n;
    };
    expect(drain()).toBeLessThan(200);
    const drawn = s.frames;
    s.set([plate({ pos: [120, 200, 0] })]);
    drain();
    expect(s.frames - drawn).toBeLessThanOrEqual(2);
  });

  it("stops drawing once an object's own motion has run out", () => {
    const s = live();
    const drive = () => ({ roll: 1 });
    s.set([plate({ drive, driveUntil: Date.now() + 60_000 })]);
    expect(run(s, 1)).toBe("loop");
    s.set([plate({ drive, driveUntil: Date.now() - 1 })]);
    expect(run(s, 1)).toBe("still");
  });

  it("clears a part's objects only while they're still the ones on", () => {
    const s = new Stage(() => 0);
    const part = [plate()];
    const next = [plate({ id: "next" })];
    s.set(part);
    s.set(next);
    s.clear(part);
    expect(s.has("next")).toBe(true);
    s.clear(next);
    expect(s.has("next")).toBe(false);
  });

  it("draws a loop at up to 60 frames a second, also on a 120 Hz screen", () => {
    const perSecond = (hz: number) => {
      const queue: ((ms: number) => void)[] = [];
      const s = new Stage((cb) => queue.push(cb));
      s.attach(fakeRenderer(), () => {});
      s.set([plate({ drive: () => ({ roll: 1 }) })]);
      let ms = 1000;
      const run = (n: number) => {
        for (let i = 0; i < n; i++) {
          ms += 1000 / hz;
          queue.shift()?.(ms);
        }
      };
      run(hz);
      const before = s.frames;
      run(hz);
      return s.frames - before;
    };
    expect(perSecond(60)).toBe(60);
    expect(perSecond(120)).toBe(60);
  });

  it("lands heavier things with less bounce", () => {
    const over = (heft: number) => {
      const s = live();
      s.set([plate({ heft })]);
      s.set([plate({ heft, pos: [300, 200, 0] })]);
      let max = 0;
      for (let i = 0; i < 240; i++) {
        s.advance(1 / 60);
        max = Math.max(max, s.pose("p")?.pos[0] ?? 0);
      }
      return max;
    };
    expect(over(1)).toBeLessThan(over(0));
  });

  it("puts a point at z = 0 where the layout says", () => {
    expect(toScreen([40, 90, 0], 390, 844, EYE)).toEqual({ x: 40, y: 90 });
    expect(transformPoint(new Float32Array(16).fill(0), [1, 2, 3])).toEqual([
      0, 0, 0,
    ]);
  });
});
