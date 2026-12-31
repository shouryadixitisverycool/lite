import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MeshData } from "./geometry";
import { toScreen } from "./math";
import { buildModel } from "./models";
import type { Renderer } from "./renderer";
import { Slider } from "./slider";
import { EYE, KEPT, type NodeSpec, Stage } from "./stage";

const fakeRenderer = () =>
  ({ upload: () => ({}), draw: () => {} }) as unknown as Renderer;

/** A stage with a renderer whose clock only the test moves. */
function live() {
  const s = new Stage();
  s.use(fakeRenderer());
  return s;
}
const plate = (over: Partial<NodeSpec> = {}): NodeSpec => ({
  id: "p",
  model: { kind: "clip" },
  pos: [100, 200, 0],
  ...over,
});
/** `onSeat` runs just after the frame. */
const landed = () => Promise.resolve();
const run = (s: Stage, seconds: number) => {
  let state = "moving";
  for (let t = 0; t < seconds; t += 1 / 60) state = s.advance(1 / 60);
  return state;
};

// How many models fit in a frame goes by the clock, so a busy machine would change the result.
let clockMs = 0;
beforeEach(() => {
  clockMs = 0;
  vi.spyOn(performance, "now").mockImplementation(() => clockMs);
});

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

  it("lands once, and again when a carried plate gets its seat", async () => {
    const s = live();
    const seat = vi.fn();
    s.set([plate({ from: { pos: [100, 700, 0] } })]);
    s.hold("p", { pos: [200, 300, 0] });
    run(s, 1);
    s.set([plate({ onSeat: seat, from: { pos: [0, 0, 0] } })]);
    expect(seat).not.toHaveBeenCalled();
    s.release("p");
    run(s, 3);
    await landed();
    expect(seat).toHaveBeenCalledTimes(1);
    s.set([plate({ onSeat: seat, pos: [150, 200, 0] })]);
    run(s, 3);
    await landed();
    expect(seat).toHaveBeenCalledTimes(1);
  });

  it("puts everything in its place at once when you come back to a screen", async () => {
    const s = live();
    const seat = vi.fn();
    s.set([plate({ from: { pos: [100, 700, 0] }, onSeat: seat })], false);
    expect(s.pose("p")?.pos).toEqual([100, 200, 0]);
    run(s, 1);
    await landed();
    expect(seat).not.toHaveBeenCalled();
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

  it("drops what a screen stops asking for", () => {
    const s = live();
    s.set([plate()]);
    s.set([]);
    expect(s.has("p")).toBe(false);
    run(s, 3);
    expect(s.pose("p")).toBeNull();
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

  it("puts everything in place at once with reduced motion", async () => {
    const s = live();
    s.reduced = true;
    const seat = vi.fn();
    s.set([plate({ from: { pos: [0, 0, 0] }, onSeat: seat })]);
    expect(s.pose("p")?.pos).toEqual([100, 200, 0]);
    await landed();
    expect(seat).toHaveBeenCalledTimes(1);
    s.set([]);
    expect(s.pose("p")).toBeNull();
  });

  it("waits for the GL view before anything enters", async () => {
    const s = new Stage();
    const seat = vi.fn();
    s.set([plate({ from: { pos: [100, 700, 0] }, onSeat: seat })]);
    await landed();
    expect(s.pose("p")?.pos[1]).toBe(700);
    expect(seat).not.toHaveBeenCalled();
    s.use(fakeRenderer());
    run(s, 3);
    await landed();
    expect(seat).toHaveBeenCalledTimes(1);
  });

  it.each([true, false])(
    "doesn't land in your hand (reduced motion %s)",
    async (reduced) => {
      const s = live();
      s.reduced = reduced;
      const seat = vi.fn();
      s.set([plate()]);
      s.hold("p", { pos: [200, 300, 0] });
      s.set([plate({ onSeat: seat })]);
      run(s, 1);
      await landed();
      expect(seat).not.toHaveBeenCalled();
      expect(s.pose("p")?.pos[0]).toBeCloseTo(200, 0);
      s.release("p");
      run(s, 3);
      await landed();
      expect(seat).toHaveBeenCalledTimes(1);
    },
  );

  it("stops what is moving when animations are turned off", () => {
    const s = live();
    s.set([plate({ from: { pos: [100, 700, 0] } })]);
    s.reduced = true;
    expect(s.pose("p")?.pos).toEqual([100, 200, 0]);
  });

  it("asks for frames only while something moves", () => {
    const s = live();
    s.set([plate()]);
    s.set([plate({ pos: [120, 200, 0] })]);
    let ms = 1000;
    const drain = () => {
      let n = 0;
      for (; n < 1000; n++) {
        ms += 16;
        if (!s.step(ms).draw) break;
      }
      return n;
    };
    expect(drain()).toBeLessThan(200);
    s.set([plate({ pos: [120, 200, 0] })]);
    expect(drain()).toBeLessThanOrEqual(2);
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
  });

  it("frees the models used longest ago, never one on stage", () => {
    const s = new Stage();
    let made = 0;
    const freed: number[] = [];
    s.use({
      upload: () => {
        const n = made++;
        return { vao: {}, count: 0, free: () => freed.push(n) };
      },
      draw: () => {},
    });
    const rod = (length: number) =>
      plate({ id: "rod", model: { kind: "rod", length } });
    const stays = plate({ id: "clip" });
    for (let n = 1; n <= KEPT + 2; n++) {
      s.set([stays, rod(n)]);
      s.paint();
    }
    // The clip was made first and is still in use. The rods after it go.
    expect(freed).toEqual([1, 2, 3]);
  });

  it("builds what's out of view while nothing moves, nearest first", () => {
    let built = 0;
    const s = new Stage();
    s.use({
      upload: () => {
        built++;
        return {} as never;
      },
      draw: () => {},
    });
    const slider = new Slider(0);
    s.set(
      [0, 1, 2, 3].map((index) =>
        plate({
          id: `w${index}`,
          model: { kind: "dumbbell", weight: index + 1, heavy: 0 },
          track: {
            slider,
            index,
            at: (d) =>
              Math.abs(d) > 1
                ? null
                : {
                    pos: [d, 0, 0],
                    rot: [0, 0, 0],
                    size: 1,
                    fade: 1,
                    shadow: 0,
                  },
          },
        }),
      ),
      false,
    );
    s.step(0);
    s.paint();
    expect(built).toBe(2);
    // Each idle step builds one and draws nothing.
    expect(s.step(16)).toEqual({ draw: false, again: true });
    expect(built).toBe(3);
    s.step(32);
    expect(s.step(48)).toEqual({ draw: false, again: false });
    expect(built).toBe(4);
  });

  it("builds the weight in front before the rest of the shelf", () => {
    const sizes: number[] = [];
    const s = new Stage();
    s.use({
      upload: (mesh: MeshData) => {
        sizes.push(mesh.vertices.length);
        // A slow phone: one model takes the whole frame.
        clockMs += 10;
        return {} as never;
      },
      draw: () => {},
    } as unknown as Renderer);
    const slider = new Slider(2);
    const at = () => ({
      pos: [0, 0, 0] as [number, number, number],
      rot: [0, 0, 0] as [number, number, number],
      size: 1,
      fade: 1,
      shadow: 0,
    });
    const models: NodeSpec["model"][] = [
      { kind: "clip" },
      { kind: "clip" },
      { kind: "dumbbell", weight: 20, heavy: 0 },
    ];
    s.set(
      models.map((model, index) =>
        plate({ id: `w${index}`, model, track: { slider, index, at } }),
      ),
      false,
    );
    s.paint();
    expect(sizes).toHaveLength(1);
    expect(s.whole()).toBe(false);
    s.paint();
    s.paint();
    expect(s.whole()).toBe(true);
    expect(sizes).toEqual(
      [models[2], models[0]].map(
        (m) => buildModel(m as NodeSpec["model"]).vertices.length,
      ),
    );
  });

  it("lands what rides on a slider at once with motion off, or without a GL view", () => {
    for (const s of [live(), new Stage()]) {
      const slider = new Slider(0);
      s.reduced = true;
      s.set([plate({ track: { slider, index: 0, at: () => null } })]);
      slider.settle(3);
      s.wake();
      s.advance(1 / 60);
      expect(slider.x).toBe(3);
    }
  });

  it("says where a flick ended up", () => {
    const stage = new Stage();
    stage.use({ upload: () => ({}), draw: () => {} } as never);
    let heard = "";
    stage.turning.watch(() => {
      heard = stage.turning.seen();
    });
    stage.turning.by(0.1, 0);
    stage.turning.let(8, 0);
    const first = heard;
    for (let i = 0; i < 120; i++) stage.advance(1 / 60);
    expect(heard).not.toBe(first);
    expect(heard).toBe(stage.turning.seen());
    stage.reset();
    expect(heard).toBe("start angle");
  });
});
