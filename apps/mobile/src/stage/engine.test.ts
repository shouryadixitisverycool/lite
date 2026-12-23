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
afterEach(() => vi.unstubAllGlobals());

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

  it("says which side it comes to rest on after a small turn", () => {
    const stage = new StageEngine();
    stage.setScene(scene({ move: "legcurl", yaw: -1.2 }));
    stage.spinBy("a", -0.5);
    expect(stage.release("a", 0)).toBe("front");
    expect(stage.sideOf("a")).toBe("front");
  });
});
