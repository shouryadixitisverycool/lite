import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const readAssetMock = vi.hoisted(() => vi.fn<() => Promise<Uint8Array>>());
vi.mock("./body/body-binary-source", () => ({
  readBodyBinaryAsset: () => readAssetMock(),
}));

import { POSE_KEYS } from "./body";
import { seedBodyBinary } from "./body/body-binary";
import { type Scene, StageEngine } from "./engine";
import { formOf, motionOf, poseAt, tellingMoment } from "./motion";
import { moveOf } from "./moves";
import { castCrew, type Room } from "./people";
import { Renderer } from "./renderer";

const REAL_BIN = new Uint8Array(
  fs.readFileSync(
    path.join(__dirname, "..", "..", "assets", "stage", "body.bin"),
  ),
);

vi.mock("./renderer", () => ({
  Renderer: vi.fn(
    class {
      prepare() {}
      begin() {}
      drawShape() {}
      drawBody() {}
      drawHead() {}
    },
  ),
}));

const person = castCrew("me", []).get("me");
if (!person) throw new Error("nobody");
const room: Room = {
  dark: false,
  wall: "#FFFFFF",
  floor: "#EEEEEE",
  shadow: "#CCCCCC",
  ink: "#111111",
  hot: "#FF6A1A",
  hotter: "#FFB060",
};
const scene = (more: object): Scene => ({
  figures: [{ id: "a", person, at: [0, 0], ...more }],
  camera: { at: [0, 1, 0], height: 2 },
  room,
});

type Inside = {
  actors: Map<
    string,
    { spin: { to: number }; yaw: { v: number }; pose: Float32Array }
  >;
};
const inside = (stage: StageEngine) =>
  (stage as unknown as Inside).actors.get("a");
const turnOf = (stage: StageEngine) => inside(stage)?.spin.to;

let now = 0;
/** One frame. */
const frame = (stage: StageEngine, ms = 16) => {
  now += ms;
  return stage.step(now);
};
/** Runs until nothing moves any more. The milliseconds it took. */
const settle = (stage: StageEngine) => {
  const from = now;
  while (frame(stage).again)
    if (now - from > 10 * 60_000) throw new Error("it never stops");
  return now - from;
};

beforeEach(() => {
  now = 1_000_000;
  vi.spyOn(Date, "now").mockImplementation(() => now);
  seedBodyBinary(REAL_BIN);
  readAssetMock.mockReset();
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("the people on stage", () => {
  it("draws every change with reduced motion on, however soon", () => {
    const stage = new StageEngine();
    stage.calm = true;
    stage.setScene(scene({}));
    frame(stage);
    let drawn = 0;
    for (let i = 0; i < 5; i++) {
      stage.spinBy("a", 0.1);
      if (frame(stage, 8).draw) drawn++;
    }
    expect(drawn).toBe(5);
  });

  it("holds one pose with reduced motion on, and then asks for no more frames", () => {
    const stage = new StageEngine();
    stage.calm = true;
    stage.setScene(scene({ move: "pushup", motion: "reps" }));
    expect(frame(stage)).toEqual({ draw: true, again: false });
    const held = [...(inside(stage)?.pose ?? [])];
    stage.wake();
    expect(frame(stage, 900).draw).toBe(true);
    expect([...(inside(stage)?.pose ?? [])]).toEqual(held);
  });

  it("draws again when reduced motion changes on a quiet stage", () => {
    const stage = new StageEngine();
    stage.setScene(scene({}));
    settle(stage);
    const request = vi.fn();
    stage.request = request;
    stage.calm = true;
    expect(request).toHaveBeenCalledTimes(1);
    expect(frame(stage)).toEqual({ draw: true, again: false });
    stage.calm = false;
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("draws reps 60 times a second, also on a faster screen", () => {
    const drawn = (hz: number) => {
      const stage = new StageEngine();
      stage.setScene(scene({ move: "pullup", motion: "reps" }));
      // Past the first moments, when it moves into place.
      for (let i = 0; i < hz * 3; i++) frame(stage, 1000 / hz);
      let n = 0;
      for (let i = 0; i < hz * 2; i++) if (frame(stage, 1000 / hz).draw) n++;
      return n / 2;
    };
    expect(drawn(60)).toBeCloseTo(60, -1);
    expect(drawn(120)).toBeCloseTo(60, -1);
  });

  it("gets ready for the first person ahead of time, once", () => {
    const stage = new StageEngine();
    const calls: string[] = [];
    const gl = {
      enable: () => calls.push("one pixel"),
      scissor: () => {},
      disable: () => calls.push("everything"),
    } as unknown as WebGL2RenderingContext;
    expect(stage.warm(person)).toBe(false);
    expect(Renderer).not.toHaveBeenCalled();
    stage.attach(gl);
    expect(frame(stage).draw).toBe(false);
    expect(stage.warm(person)).toBe(true);
    expect(Renderer).toHaveBeenCalledTimes(1);
    // A frame takes the work to the GPU's thread, also with nobody there.
    expect(frame(stage).draw).toBe(true);
    stage.paint();
    expect(frame(stage).draw).toBe(false);
    expect(calls).toEqual([]);
    // The first drawing is out of sight, and the next frame wipes it.
    stage.rehearse(person);
    expect(frame(stage).draw).toBe(true);
    stage.paint();
    expect(calls).toEqual(["one pixel", "everything"]);
    expect(frame(stage).draw).toBe(true);
    stage.paint();
    expect(frame(stage).draw).toBe(false);
    expect(stage.warm(person)).toBe(false);
    expect(calls).toHaveLength(2);
    expect(Renderer).toHaveBeenCalledTimes(1);
  });

  it("stops doing reps when nobody has touched it for a while", () => {
    const stage = new StageEngine();
    stage.setScene(scene({ move: "pullup", motion: "reps" }));
    const took = settle(stage);
    expect(took).toBeGreaterThan(110_000);
    expect(took).toBeLessThan(130_000);
    stage.spinBy("a", 0.1);
    expect(frame(stage).again).toBe(true);
    settle(stage);
    // Back from a locked phone.
    stage.resume();
    expect(frame(stage).again).toBe(true);
  });

  it("gets where it's going in the same time on a slow phone", () => {
    const turned = (ms: number) => {
      const stage = new StageEngine();
      stage.setScene(scene({ yaw: 0 }));
      frame(stage, ms);
      stage.setScene(scene({ yaw: 1 }));
      for (let i = 0; i < 400 / ms; i++) frame(stage, ms);
      return inside(stage)?.yaw.v ?? 0;
    };
    expect(turned(200)).toBeCloseTo(turned(16), 0);
    expect(turned(200)).toBeGreaterThan(0.6);
  });

  it("asks for nothing with nobody there", () => {
    const stage = new StageEngine();
    stage.setScene(scene({ move: "pullup", motion: "reps" }));
    frame(stage);
    stage.reset();
    expect(frame(stage)).toEqual({ draw: false, again: false });
  });

  it("turns someone alone to the best side of their lift", () => {
    const stage = new StageEngine();
    stage.setScene(scene({ move: "bench" }));
    expect(stage.sideOf("a")).toBe("back");
    const alone = scene({ move: "bench" });
    const empty = { id: "b", person, at: [1, 0] as const, ghost: true };
    stage.setScene({ ...alone, figures: [...alone.figures, empty] });
    expect(stage.sideOf("a")).toBe("back");
    stage.setScene(scene({ move: "bench", yaw: 0 }));
    expect(stage.sideOf("a")).toBe("front");
  });

  it("comes back to the best angle after a whole turn", () => {
    const stage = new StageEngine();
    stage.setScene(scene({ move: "bench" }));
    stage.spinBy("a", 2 * Math.PI + 0.1);
    stage.release("a", 0);
    expect(turnOf(stage)).toBeCloseTo(2 * Math.PI);
  });

  it("says which side it comes to rest on after a small turn", () => {
    const stage = new StageEngine();
    stage.setScene(scene({ move: "legcurl", yaw: -1.2 }));
    stage.spinBy("a", -0.5);
    expect(stage.release("a", 0)).toBe("front");
    expect(stage.sideOf("a")).toBe("front");
  });

  it("plays a high five once and keeps the hands together", () => {
    const stage = new StageEngine();
    const reach = () => inside(stage)?.pose[POSE_KEYS.indexOf("hrz")] ?? 0;
    const { hrz } = moveOf("five").at(1);
    stage.setScene(scene({ move: "offer" }));
    settle(stage);
    stage.setScene(scene({ move: "five" }));
    frame(stage);
    expect(reach()).toBeLessThan(hrz - 0.1);
    for (let ms = 0; ms < 900; ms += 16) frame(stage);
    expect(reach()).toBeCloseTo(hrz, 2);
    for (let ms = 0; ms < 700; ms += 16) frame(stage);
    expect(reach()).toBeCloseTo(hrz, 2);
  });

  it("has the hands together right away without motion", () => {
    const stage = new StageEngine();
    stage.calm = true;
    stage.setScene(scene({ move: "offer" }));
    frame(stage);
    stage.setScene(scene({ move: "five" }));
    frame(stage);
    const { hrz } = moveOf("five").at(1);
    expect(inside(stage)?.pose[POSE_KEYS.indexOf("hrz")]).toBeCloseTo(hrz);
  });

  it("freezes springs and skips empty frames until body.bin finishes loading, then wakes", async () => {
    seedBodyBinary(null);
    let resolve!: (bytes: Uint8Array) => void;
    readAssetMock.mockImplementationOnce(
      () =>
        new Promise<Uint8Array>((r) => {
          resolve = r;
        }),
    );
    const stage = new StageEngine();
    const request = vi.fn();
    stage.request = request;
    const gl = {} as WebGL2RenderingContext;
    stage.attach(gl);
    stage.calm = true;
    stage.setScene(scene({ move: "offer" }));
    expect(stage.whole()).toBe(false);
    expect(readAssetMock).toHaveBeenCalledTimes(1);
    const rendererCallsBefore = vi.mocked(Renderer).mock.calls.length;
    expect(frame(stage)).toEqual({ draw: false, again: false });
    stage.paint();
    expect(vi.mocked(Renderer).mock.calls.length).toBe(rendererCallsBefore);

    const requestsBefore = request.mock.calls.length;
    resolve(REAL_BIN);
    await new Promise((r) => setTimeout(r, 0));
    expect(stage.whole()).toBe(true);
    expect(request.mock.calls.length).toBeGreaterThan(requestsBefore);
    expect(frame(stage).draw).toBe(true);
    stage.paint();
    expect(vi.mocked(Renderer).mock.calls.length).toBe(rendererCallsBefore + 1);
  });

  it("defers warm() until body.bin loads, then allows rehearse()", async () => {
    seedBodyBinary(null);
    let resolve!: (bytes: Uint8Array) => void;
    readAssetMock.mockImplementationOnce(
      () =>
        new Promise<Uint8Array>((r) => {
          resolve = r;
        }),
    );
    const stage = new StageEngine();
    const calls: string[] = [];
    const gl = {
      enable: () => calls.push("one pixel"),
      scissor: () => {},
      disable: () => calls.push("everything"),
    } as unknown as WebGL2RenderingContext;
    stage.attach(gl);
    const rendererCallsBefore = vi.mocked(Renderer).mock.calls.length;
    expect(stage.warm(person)).toBe(true);
    expect(stage.whole()).toBe(false);
    expect(vi.mocked(Renderer).mock.calls.length).toBe(rendererCallsBefore);

    resolve(REAL_BIN);
    await new Promise((r) => setTimeout(r, 0));
    expect(stage.whole()).toBe(true);
    expect(frame(stage).draw).toBe(true);
    stage.paint();
    expect(vi.mocked(Renderer).mock.calls.length).toBe(rendererCallsBefore + 1);

    stage.rehearse(person);
    expect(frame(stage).draw).toBe(true);
    stage.paint();
    expect(calls).toEqual(["one pixel", "everything"]);
  });

  it("warns and stays safe when body.bin fails to load, then retries on the next scene", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    seedBodyBinary(null);
    readAssetMock
      .mockRejectedValueOnce(new Error("transient read error"))
      .mockResolvedValueOnce(REAL_BIN);
    const stage = new StageEngine();
    const gl = {} as WebGL2RenderingContext;
    stage.attach(gl);
    stage.setScene(scene({}));
    await new Promise((r) => setTimeout(r, 0));
    // Fails softly without throwing or leaving stage-cover stuck.
    expect(warn).toHaveBeenCalledTimes(1);
    expect(stage.whole()).toBe(true);
    const rendererCallsBefore = vi.mocked(Renderer).mock.calls.length;
    expect(() => stage.paint()).not.toThrow();
    expect(vi.mocked(Renderer).mock.calls.length).toBe(rendererCallsBefore);

    // Next scene retries cleanly without needing an app restart.
    stage.setScene(scene({ move: "bench" }));
    await new Promise((r) => setTimeout(r, 0));
    expect(readAssetMock).toHaveBeenCalledTimes(2);
    expect(frame(stage).draw).toBe(true);
    stage.paint();
    expect(vi.mocked(Renderer).mock.calls.length).toBe(rendererCallsBefore + 1);
    stage.detach();
  });
});

describe("a recorded movement", () => {
  const recorded = { name: "squat", form: "good" } as const;
  const moving = { move: "squat", motion: "reps", recorded };
  const poseOf = (stage: StageEngine) => Array.from(inside(stage)?.pose ?? []);
  const run = (stage: StageEngine, from: number, frames: number) => {
    for (let i = 0; i < frames; i++) stage.step(from + i * 16);
  };

  it("holds one pose with reduced motion", async () => {
    seedBodyBinary(REAL_BIN);
    const stage = new StageEngine();
    stage.calm = true;
    stage.setScene(scene(moving));
    run(stage, 1000, 2);
    const held = poseOf(stage);
    run(stage, 2000, 60);
    expect(poseOf(stage)).toEqual(held);
    const deep = poseAt(
      motionOf("squat"),
      formOf(motionOf("squat"), "good"),
      person.figure,
      0.5,
    );
    POSE_KEYS.forEach((k, i) => {
      expect(held[i]).toBeCloseTo(deep[k], 4);
    });
  });

  it.each(["back", "squat", "over"])(
    "shows the deadlift mistake %s with reduced motion",
    (form) => {
      seedBodyBinary(REAL_BIN);
      const [good, wrong] = ["good", form].map((id) => {
        const stage = new StageEngine();
        stage.calm = true;
        stage.setScene(
          scene({
            move: "deadlift",
            motion: "reps",
            recorded: { name: "deadlift", form: id },
          }),
        );
        run(stage, 1000, 2);
        return poseOf(stage);
      }) as [number[], number[]];
      const turned = (key: "pitch" | "bend") => {
        const i = POSE_KEYS.indexOf(key);
        const motion = motionOf("deadlift");
        const u = tellingMoment(motion, formOf(motion, form));
        const same = poseAt(motion, formOf(motion, "good"), person.figure, u);
        return Math.abs((wrong[i] as number) - same[key]);
      };
      expect(wrong).not.toEqual(good);
      expect(turned("pitch") + turned("bend")).toBeGreaterThan(0.05);
    },
  );

  it("changes form without a jump", () => {
    seedBodyBinary(REAL_BIN);
    const stage = new StageEngine();
    stage.setScene(scene(moving));
    run(stage, 1000, 60);
    const before = poseOf(stage);
    stage.setScene(
      scene({ ...moving, recorded: { name: "squat", form: "lean" } }),
    );
    stage.step(1000 + 60 * 16);
    const after = poseOf(stage);
    const most = Math.max(
      ...after.map((v, i) => Math.abs(v - (before[i] as number))),
    );
    expect(most).toBeLessThan(0.08);
  });
});
