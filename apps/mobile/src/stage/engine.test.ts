import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => vi.stubGlobal("__DEV__", false));
vi.mock("@/ui/color-scheme", () => ({ useColorScheme: () => "light" }));

import { type Scene, StageEngine } from "./engine";
import { castCrew } from "./people";

const person = castCrew("me", []).get("me");
if (!person) throw new Error("nobody");
const scene = (more: object): Scene => ({
  figures: [{ id: "a", person, at: [0, 0], ...more }],
  camera: { at: [0, 1, 0], height: 2 },
  room: person.light,
});

type Inside = { actors: Map<string, { spin: { to: number } }> };
const turnOf = (stage: StageEngine) =>
  (stage as unknown as Inside).actors.get("a")?.spin.to;

let frames: FrameRequestCallback[] = [];
let now = 1000;
const frame = (ms: number) => {
  now += ms;
  const due = frames;
  frames = [];
  for (const f of due) f(now);
};

beforeEach(() => {
  frames = [];
  vi.stubGlobal("requestAnimationFrame", (f: FrameRequestCallback) =>
    frames.push(f),
  );
  vi.stubGlobal("cancelAnimationFrame", () => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the stage", () => {
  it("draws every change with reduced motion on, however soon", () => {
    const stage = new StageEngine();
    stage.calm = true;
    stage.setScene(scene({}));
    frame(16);
    let drawn = 0;
    stage.onFrame(() => {
      drawn++;
    });
    for (let i = 0; i < 5; i++) {
      stage.spinBy("a", 0.1);
      frame(8);
    }
    expect(drawn).toBe(5);
  });

  it("draws again when reduced motion changes on a quiet stage", () => {
    const stage = new StageEngine();
    stage.setScene(scene({}));
    const quiet = Date.now() + 60_000;
    vi.spyOn(Date, "now").mockReturnValue(quiet);
    for (let i = 0; i < 400 && frames.length > 0; i++) frame(16);
    expect(frames).toHaveLength(0);
    stage.calm = true;
    expect(frames).toHaveLength(1);
    frame(16);
    expect(frames).toHaveLength(0);
    stage.calm = false;
    expect(frames).toHaveLength(1);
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
});
