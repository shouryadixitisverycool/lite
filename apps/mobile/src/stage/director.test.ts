import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Director, type Gl, type Layer } from "./director";

const calls: string[] = [];
let frames: ((t: number) => void)[] = [];

const layer = (name: string, again: () => boolean): Layer => ({
  request: () => {},
  attach: () => calls.push(`${name} attach`),
  detach: () => calls.push(`${name} detach`),
  resize: () => {},
  step: () => ({ draw: again(), again: again() }),
  paint: () => calls.push(`${name} paint`),
});
const gl = () =>
  ({
    COLOR_BUFFER_BIT: 1,
    DEPTH_BUFFER_BIT: 2,
    viewport: () => {},
    clearColor: () => {},
    depthMask: () => {},
    clear: (bit: number) => calls.push(bit === 1 ? "clear" : "clear depth"),
    endFrameEXP: () => calls.push("end"),
  }) as unknown as Gl;
const fail = (e: unknown) => {
  throw e;
};
const tick = () => {
  const now = frames;
  frames = [];
  for (const f of now) f(16);
};

beforeEach(() => {
  calls.length = 0;
  frames = [];
  vi.stubGlobal("requestAnimationFrame", (f: (t: number) => void) =>
    frames.push(f),
  );
});
afterEach(() => vi.unstubAllGlobals());

describe("Director", () => {
  it("paints the layers in order, each over the last, in one frame", () => {
    const d = new Director(
      [layer("iron", () => false), layer("people", () => false)],
      fail,
    );
    d.attach(gl());
    calls.length = 0;
    tick();
    expect(calls).toEqual([
      "clear",
      "clear depth",
      "iron paint",
      "clear depth",
      "people paint",
      "end",
    ]);
  });

  it("asks for frames only while a layer still moves", () => {
    let moving = true;
    const d = new Director([layer("iron", () => moving)], fail);
    d.attach(gl());
    tick();
    expect(frames).toHaveLength(1);
    moving = false;
    tick();
    expect(frames).toHaveLength(0);
  });

  it("keeps the newer view when an older one goes away late", () => {
    const d = new Director([layer("iron", () => false)], fail);
    const first = d.attach(gl());
    d.attach(gl());
    calls.length = 0;
    first();
    expect(calls).toEqual([]);
  });

  it("stops while paused and draws again after", () => {
    const d = new Director([layer("iron", () => true)], fail);
    d.attach(gl());
    d.pause(true);
    tick();
    expect(frames).toHaveLength(0);
    d.pause(false);
    expect(frames).toHaveLength(1);
  });

  it("tells its layers when it draws again", () => {
    const resume = vi.fn();
    const d = new Director([{ ...layer("people", () => false), resume }], fail);
    d.attach(gl());
    d.pause(true);
    expect(resume).not.toHaveBeenCalled();
    d.pause(false);
    expect(resume).toHaveBeenCalledTimes(1);
  });

  it("reports a GPU that can't draw, once, and stops", () => {
    const errors: unknown[] = [];
    const bad = layer("iron", () => true);
    bad.paint = () => {
      throw new Error("lost");
    };
    const d = new Director([bad], (e) => errors.push(e));
    d.attach(gl());
    tick();
    tick();
    expect(errors).toHaveLength(1);
    expect(frames).toHaveLength(0);

    bad.attach = () => {
      throw new Error("no shader");
    };
    d.attach(gl())();
    expect(errors).toHaveLength(2);
    expect(frames).toHaveLength(0);
  });
});
