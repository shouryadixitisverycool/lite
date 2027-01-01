import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const readAssetMock = vi.hoisted(() => vi.fn<() => Promise<Uint8Array>>());
vi.mock("./body/body-binary-source", () => ({
  readBodyBinaryAsset: () => readAssetMock(),
}));

import { STRIDE } from "../iron/geometry";
import { buildModel, type Model } from "../iron/models";
import { plateSpec } from "../iron/plates";
import { joints, POSE_KEYS, type Rig } from "./body";
import { seedBodyBinary } from "./body/body-binary";
import {
  type FigureLoad,
  HIGHEST,
  LOWEST,
  type Scene,
  StageEngine,
} from "./engine";
import { type MoveName, moveOf } from "./moves";
import { castCrew, type Room } from "./people";
import { Renderer } from "./renderer";
import { short } from "./turn";

const REAL_BIN = new Uint8Array(
  fs.readFileSync(
    path.join(__dirname, "..", "..", "assets", "stage", "body.bin"),
  ),
);

/** What the last frame drew: its camera, muscles and every bar, plate and bench. */
const drawn = vi.hoisted(() => ({
  vp: new Float32Array(16),
  heat: new Float32Array(0),
  solid: [] as Float32Array[],
  weights: [] as { piece: Model; model: Float32Array }[],
}));
vi.mock("./renderer", () => ({
  Renderer: vi.fn(
    class {
      prepare() {}
      begin({ vp }: { vp: Float32Array }) {
        drawn.vp = vp.slice();
        drawn.heat = new Float32Array(0);
        drawn.solid = [];
        drawn.weights = [];
      }
      drawShape(
        name: string,
        model: Float32Array,
        _: unknown,
        o: { shadowAt?: number | null } = {},
      ) {
        if (name === "cylinder" && typeof o.shadowAt !== "number")
          drawn.solid.push(model.slice());
      }
      drawEquipment(piece: Model, model: Float32Array, shadowAt: unknown) {
        if (shadowAt === null)
          drawn.weights.push({ piece, model: model.slice() });
      }
      drawBody({ heat }: { heat: Float32Array }) {
        drawn.heat = heat.slice();
      }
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
    { yaw: { v: number }; pose: Float32Array; rig: Rig | null }
  >;
};
const inside = (stage: StageEngine) =>
  (stage as unknown as Inside).actors.get("a");
const angle = (stage: StageEngine, id = "a") => stage.angleOf(id) ?? Number.NaN;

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
      stage.hold().by(0.1, 0);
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
    stage.hold().by(0.1, 0);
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
    const best = moveOf("bench").yaw ?? 0;
    expect(best).not.toBe(0);
    const stage = new StageEngine();
    stage.setScene(scene({ move: "bench" }));
    expect(angle(stage)).toBeCloseTo(best);
    const alone = scene({ move: "bench" });
    const empty = { id: "b", person, at: [1, 0] as const, ghost: true };
    stage.setScene({ ...alone, figures: [...alone.figures, empty] });
    expect(angle(stage)).toBeCloseTo(best);
    stage.setScene(scene({ move: "bench", yaw: 0 }));
    expect(angle(stage)).toBeCloseTo(0);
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

  it("starts actors at a repeatable animation phase when seeded", () => {
    const first = new StageEngine();
    first.seed = "launch-take-1";
    first.setScene(scene({ move: "squat", motion: "reps" }));
    frame(first);

    const second = new StageEngine();
    second.seed = "launch-take-1";
    second.setScene(scene({ move: "squat", motion: "reps" }));
    frame(second);

    const third = new StageEngine();
    third.seed = "launch-take-2";
    third.setScene(scene({ move: "squat", motion: "reps" }));
    frame(third);

    expect([...(inside(first)?.pose ?? [])]).toEqual([
      ...(inside(second)?.pose ?? []),
    ]);
    expect([...(inside(first)?.pose ?? [])]).not.toEqual([
      ...(inside(third)?.pose ?? []),
    ]);
  });

  it("handles React Native globals where window exists without window.location", () => {
    const prev = (globalThis as { window?: unknown }).window;
    (globalThis as { window?: unknown }).window = {};
    try {
      const stage = new StageEngine();
      expect(() => stage.setScene(scene({ move: "bench" }))).not.toThrow();
    } finally {
      if (prev === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        (globalThis as { window?: unknown }).window = prev;
      }
    }
  });

  it("switches lit muscles and pump on the very next frame with no leftovers, while turning smoothly", () => {
    const stage = new StageEngine();
    stage.attach({} as WebGL2RenderingContext);
    const legs = Array.from({ length: 18 }, (_, i) =>
      i === 4 || i === 7 || i === 8 ? 0.85 : i === 10 ? 0.2 : 0,
    );
    const shoulders = Array.from({ length: 18 }, (_, i) =>
      i === 14 || i === 15 ? 0.85 : i === 16 ? 0.2 : 0,
    );
    stage.setScene(scene({ heat: legs, yaw: Math.PI - 0.3 }));
    frame(stage);
    stage.paint();
    expect(drawn.heat[4 * 4]).toBeCloseTo(0.85);
    expect(drawn.heat[4 * 4 + 2]).toBeCloseTo(0.85 * 0.4);

    // Switch to another routine: muscles snap immediately, yaw eases smoothly.
    stage.setScene(scene({ heat: shoulders, yaw: -0.2 }));
    expect(frame(stage, 16).draw).toBe(true);
    stage.paint();
    for (let m = 0; m < 18; m++) {
      const want = shoulders[m] ?? 0;
      expect(drawn.heat[m * 4]).toBeCloseTo(want);
      expect(drawn.heat[m * 4 + 1]).toBeCloseTo(want);
      expect(drawn.heat[m * 4 + 2]).toBeCloseTo(want * 0.4);
      expect(drawn.heat[m * 4 + 3]).toBeCloseTo(want * 0.4);
    }
    expect(Math.abs((inside(stage)?.yaw.v ?? 0) - -0.2)).toBeGreaterThan(0.5);
  });

  it("draws immediately on a heat-only change even right after a recent frame", () => {
    const stage = new StageEngine();
    stage.attach({} as WebGL2RenderingContext);
    const chest = Array.from({ length: 18 }, (_, i) => (i === 5 ? 0.85 : 0));
    const abs = Array.from({ length: 18 }, (_, i) => (i === 0 ? 0.85 : 0));
    stage.setScene(scene({ heat: chest, yaw: -0.2 }));
    settle(stage);
    stage.wake();
    expect(frame(stage, 40).draw).toBe(true);
    // Only heat changes, 8 ms later (below the 30 ms idle draw cadence).
    const request = vi.fn();
    stage.request = request;
    stage.setScene(scene({ heat: abs, yaw: -0.2 }));
    expect(request).toHaveBeenCalledWith(true);
    expect(frame(stage, 8).draw).toBe(true);
    stage.paint();
    expect(drawn.heat[5 * 4]).toBe(0);
    expect(drawn.heat[0]).toBeCloseTo(0.85);
  });

  it("previews neighbour muscles right away and restores them on cancel", () => {
    const stage = new StageEngine();
    stage.attach({} as WebGL2RenderingContext);
    const legs = Array.from({ length: 18 }, (_, i) => (i === 8 ? 0.85 : 0));
    const traps = Array.from({ length: 18 }, (_, i) => (i === 15 ? 0.85 : 0));
    stage.setScene(scene({ heat: legs }));
    frame(stage);
    stage.paint();

    const request = vi.fn();
    stage.request = request;
    stage.previewHeat(traps);
    expect(request).toHaveBeenCalledWith(true);
    expect(frame(stage, 8).draw).toBe(true);
    stage.paint();
    expect(drawn.heat[8 * 4]).toBe(0);
    expect(drawn.heat[15 * 4]).toBeCloseTo(0.85);

    // Dragging back cancels the preview and restores the current routine's heat.
    stage.previewHeat(null);
    expect(frame(stage, 8).draw).toBe(true);
    stage.paint();
    expect(drawn.heat[8 * 4]).toBeCloseTo(0.85);
    expect(drawn.heat[15 * 4]).toBe(0);
  });

  it("does not request extra frames when heat matches in float32 or only non-heat props change", () => {
    const stage = new StageEngine();
    stage.attach({} as WebGL2RenderingContext);
    const chest = Array.from({ length: 18 }, (_, i) =>
      i === 5 ? 0.85 : i === 14 ? 0.2 : 0,
    );
    stage.setScene(scene({ heat: chest, yaw: -0.2 }));
    frame(stage);

    const request = vi.fn();
    stage.request = request;
    // Identical fractional heat (0.85 / 0.2) must not trigger any redraw.
    stage.setScene(scene({ heat: [...chest], yaw: -0.2 }));
    stage.previewHeat([...chest]);
    stage.previewHeat([...chest]);
    stage.previewHeat(null);
    expect(request).not.toHaveBeenCalled();

    // Non-heat scene change (e.g. new yaw) wakes normally, not urgently.
    stage.setScene(scene({ heat: [...chest], yaw: 0.4 }));
    expect(request).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith(false);
  });

  it("keeps an active preview across identical scene re-reads and clears heat on leaving actors", () => {
    const stage = new StageEngine();
    stage.attach({} as WebGL2RenderingContext);
    const legs = Array.from({ length: 18 }, (_, i) => (i === 8 ? 0.85 : 0));
    const traps = Array.from({ length: 18 }, (_, i) => (i === 15 ? 0.85 : 0));
    stage.setScene(scene({ heat: legs }));
    frame(stage);
    stage.previewHeat(traps);
    // Equivalent re-read while waiting for the next scene must not wipe the preview.
    stage.setScene(scene({ heat: legs }));
    frame(stage);
    stage.paint();
    expect(drawn.heat[15 * 4]).toBeCloseTo(0.85);
    expect(drawn.heat[8 * 4]).toBe(0);

    // Replacing the actor clears the departing actor's muscles right away.
    const other = { id: "b", person, at: [0, 0] as const, heat: legs };
    stage.setScene({ ...scene({}), figures: [other] });
    const leaving = (
      stage as unknown as { actors: Map<string, { heat: Float32Array }> }
    ).actors.get("a");
    expect(leaving?.heat[15]).toBe(0);
    expect(leaving?.heat[8]).toBe(0);
  });
});

describe("turning the people by hand", () => {
  const LOAD: FigureLoad = {
    plates: [plateSpec(25, "kg"), plateSpec(25, "kg")].map((spec) => ({
      spec,
      t: spec.t,
    })),
    heavy: 0.8,
    color: "#C4453B",
    label: "25",
  };
  const meshes = new Map<string, Float32Array>();
  const meshOf = (m: Model) => {
    const key = JSON.stringify(m);
    const v = meshes.get(key) ?? buildModel(m).vertices;
    meshes.set(key, v);
    return v;
  };
  /** Draws one frame, and how far the outermost point is from the middle, where 1 is the edge. */
  const reaches = (stage: StageEngine) => {
    frame(stage);
    stage.paint();
    let across = 0;
    let down = 0;
    const see = (x: number, y: number, z: number) => {
      const m = drawn.vp;
      const at = (r: number) =>
        (m[r] as number) * x +
        (m[4 + r] as number) * y +
        (m[8 + r] as number) * z +
        (m[12 + r] as number);
      expect(at(3)).toBeGreaterThan(0);
      across = Math.max(across, Math.abs(at(0) / at(3)));
      down = Math.max(down, Math.abs(at(1) / at(3)));
    };
    const { rig } = inside(stage) ?? {};
    if (!rig) throw new Error("no figure");
    const turn = angle(stage);
    const [c, n] = [Math.cos(turn), Math.sin(turn)];
    for (const [x, y, z] of joints(rig, person.figure))
      see(c * x + n * z, y, c * z - n * x);
    const put = (m: Float32Array, p: readonly number[]) => {
      const on = (r: number) =>
        p.reduce((s, v, k) => s + v * (m[k * 4 + r] as number), 0) +
        (m[12 + r] as number);
      see(on(0), on(1), on(2));
    };
    for (const m of drawn.solid)
      for (const y of [0, 1])
        for (let i = 0; i < 8; i++) {
          const a = (i / 4) * Math.PI;
          put(m, [Math.sin(a), y, Math.cos(a)]);
        }
    for (const { piece, model } of drawn.weights) {
      const v = meshOf(piece);
      for (let i = 0; i < v.length; i += STRIDE * 5)
        put(model, [v[i], v[i + 1], v[i + 2]] as number[]);
    }
    return { across, down };
  };
  const ready = (over: object, size: [number, number] = [390, 300]) => {
    const stage = new StageEngine();
    stage.attach({} as WebGL2RenderingContext);
    stage.resize(...size);
    stage.calm = true;
    // As the workout frames it.
    const tall =
      moveOf((over as { move?: MoveName }).move ?? "idle").tall ?? 1.95;
    const camera = {
      at: [0, tall / 2, 0] as [number, number, number],
      height: tall + 0.12,
      width: 1.8,
    };
    stage.setScene({ ...scene(over), camera });
    return stage;
  };

  it("stays at any angle, with no side it goes to on its own", () => {
    const stage = ready({});
    const from = angle(stage);
    for (const yaw of [0.3, 0.9, 1.7]) {
      const before = angle(stage);
      stage.hold().by(yaw, 0.05);
      stage.hold().let(0, 0);
      settle(stage);
      expect(angle(stage) - before).toBeCloseTo(yaw);
    }
    expect(angle(stage) - from).toBeCloseTo(2.9);
  });

  it("keeps your angle through a new weight, a set and a rest, and drops it for another exercise", () => {
    const stage = ready({ move: "squat", motion: "reps", load: LOAD });
    const say = (over: object, subject: string) =>
      stage.setScene({ ...scene(over), subject });
    say({ move: "squat", motion: "reps", load: LOAD }, "squat");
    stage.hold().by(1, 0.3);
    const mine = angle(stage);
    say(
      { move: "squat", motion: "reps", load: { ...LOAD, heavy: 0.4 } },
      "squat",
    );
    say({ move: "squat", motion: "reps", yaw: 2 }, "squat");
    settle(stage);
    expect(angle(stage)).toBeCloseTo(mine);
    say({ move: "bench" }, "bench");
    settle(stage);
    expect(angle(stage)).toBeCloseTo(moveOf("bench").yaw ?? 0);
  });

  it("goes back to the best angle after a double tap, also one that changed meanwhile", () => {
    const stage = ready({ yaw: 0 });
    stage.hold().by(7, 0.4);
    stage.setScene(scene({ yaw: 1 }));
    expect(angle(stage)).toBeCloseTo(7);
    stage.hold().home();
    settle(stage);
    expect(angle(stage)).toBeCloseTo(1);
    // The next automatic turn works again.
    stage.setScene(scene({ yaw: -1 }));
    expect(angle(stage)).toBeCloseTo(-1);
  });

  it("looks down on it and up at it, and never flips over", () => {
    const stage = ready({ move: "squat" });
    const eye = () => {
      frame(stage);
      stage.paint();
      const { eye, cam } = stage as unknown as {
        eye: [number, number, number];
        cam: { y: { v: number } };
      };
      const up = eye[1] - cam.y.v;
      return Math.atan2(up, Math.hypot(eye[0], eye[2]));
    };
    stage.hold().by(0, 50);
    expect(eye()).toBeCloseTo(HIGHEST);
    stage.hold().by(0, -50);
    expect(eye()).toBeCloseTo(LOWEST);
  });

  it("turns one person on a floor of several without the others", () => {
    const stage = ready({});
    const one = scene({});
    const other = { id: "b", person, at: [1, 0] as const };
    stage.setScene({ ...one, figures: [...one.figures, other] });
    stage.hold("b").by(1, 0);
    expect(angle(stage, "a")).toBeCloseTo(0);
    expect(angle(stage, "b")).toBeCloseTo(1);
    stage.hold().by(0.5, 0);
    expect(angle(stage, "a")).toBeCloseTo(0.5);
    expect(angle(stage, "b")).toBeCloseTo(1.5);
  });

  it("doesn't jump when someone with a weight starts turning beside someone already turned", () => {
    const stage = ready({});
    const one = scene({});
    stage.setScene({
      ...one,
      camera: { at: [0.5, 1, 0], height: 1.6 },
      figures: [
        { id: "a", person, at: [0, 0] as const },
        { id: "b", person, at: [1, 0] as const, move: "squat" },
      ],
    });
    settle(stage);
    const far = () =>
      (stage as unknown as { distance(pitch: number): number }).distance(0.1);
    stage.hold("a").by(Math.PI / 2, 0);
    const before = far();
    stage.hold("b").by(0.01, 0);
    expect(Math.abs(far() / before - 1)).toBeLessThan(0.02);
  });

  it("only goes round when one of several turns, and the others still face their next lift", () => {
    const stage = ready({});
    const one = scene({});
    const other = (yaw: number) => ({
      id: "b",
      person,
      at: [1, 0] as const,
      yaw,
    });
    stage.setScene({ ...one, figures: [...one.figures, other(0)] });
    const pitch = stage.hold().seen();
    stage.hold("a").by(1, 0.6);
    stage.hold("a").let(0, 3);
    settle(stage);
    expect(stage.turn.still).toBe(true);
    expect(stage.hold().seen().includes("above")).toBe(pitch.includes("above"));
    stage.setScene({ ...one, figures: [...one.figures, other(1.2)] });
    settle(stage);
    expect(angle(stage, "a")).toBeCloseTo(1);
    expect(angle(stage, "b")).toBeCloseTo(1.2);
  });

  it("keeps one person's angle for another weight, and drops it for another exercise", () => {
    const stage = ready({});
    const one = scene({});
    const say = (over: object) =>
      stage.setScene({
        ...one,
        figures: [
          ...one.figures,
          { id: "b", person, at: [1, 0] as const, yaw: 0, ...over },
        ],
      });
    say({ about: "Pull-up", move: "bandpullup" });
    stage.hold("b").by(1, 0);
    say({ about: "Pull-up", move: "pullup" });
    settle(stage);
    expect(angle(stage, "b")).toBeCloseTo(1);
    say({ about: "Chin-up", move: "pullup" });
    settle(stage);
    expect(angle(stage, "b")).toBeCloseTo(0);
  });

  it("has someone who comes in on a turned stage face the right way", () => {
    const stage = ready({});
    const one = scene({});
    stage.hold().by(0.8, 0);
    const b = { id: "b", person, at: [1, 0] as const, yaw: -0.5 };
    stage.setScene({ ...one, figures: [...one.figures, b] });
    settle(stage);
    expect(angle(stage, "b")).toBeCloseTo(0.3);
  });

  it("tells a screen reader about a drag, another exercise and an empty stage", () => {
    const stage = ready({ yaw: 0 });
    const hold = stage.hold();
    const heard: string[] = [];
    const stop = hold.watch(() => {
      if (heard.at(-1) !== hold.seen()) heard.push(hold.seen());
    });
    hold.by(Math.PI, 0);
    stage.setScene({ ...scene({ yaw: 0 }), subject: "another" });
    expect(heard).toEqual(["back", "front"]);
    stop();
    hold.by(Math.PI, 0);
    expect(heard).toHaveLength(2);
  });

  it("leaves the others where they are when someone who only stands there turns", () => {
    const stage = ready({});
    const one = scene({});
    const other = { id: "b", person, at: [1, 0] as const };
    stage.setScene({ ...one, figures: [...one.figures, other] });
    frame(stage);
    stage.paint();
    const before = [...drawn.vp];
    stage.hold("b").by(1.5, 0);
    settle(stage);
    stage.paint();
    expect([...drawn.vp]).toEqual(before);
  });

  for (const move of ["squat", "bench", "press", "deadlift", "pullup"] as const)
    it(`keeps the whole ${move} in view from every angle`, () => {
      for (const size of [
        [390, 260],
        [390, 600],
      ] as [number, number][]) {
        const stage = ready({ move, motion: "reps", load: LOAD }, size);
        for (let yaw = 0; yaw < 8; yaw++) {
          for (const tilt of [-50, 0.7, 0.7, 50]) {
            stage.hold().by(0, tilt);
            const now = reaches(stage);
            // Beside the start, what the start crops may stay cropped.
            const { turn } = stage;
            if (Math.hypot(short(turn.yaw), turn.tilt) < 0.35) continue;
            expect(now.across).toBeLessThan(1.001);
            expect(now.down).toBeLessThan(1.001);
          }
          stage.hold().by(Math.PI / 4, 0);
        }
      }
    });

  it("doesn't jump at the first touch", () => {
    const stage = ready({ move: "squat", motion: "reps", load: LOAD });
    const before = reaches(stage);
    stage.hold().by(0.01, 0);
    const after = reaches(stage);
    expect(after.across / before.across).toBeCloseTo(1, 1);
    expect(after.down / before.down).toBeCloseTo(1, 1);
  });
});
