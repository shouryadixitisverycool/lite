import fs from "node:fs";
import path from "node:path";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { View as mockView, Text } from "react-native";
import { stage as iron, type NodeSpec } from "@/iron/stage";
import { seedBodyBinary } from "./body/body-binary";
import { people, type Scene } from "./engine";
import { forgetGlFailure, useGlWorks } from "./gl-support";
import { castCrew } from "./people";
import { StageBox, warmUp } from "./stage-box";

let mockFocused = true;
jest.mock("expo-router", () => ({ useIsFocused: () => mockFocused }));

let mockCreate: ((gl: unknown) => void) | undefined;
let mockBroken = false;
jest.mock("expo-gl", () => ({
  GLView: (props: { onContextCreate: (gl: unknown) => void }) => {
    if (mockBroken) throw new Error("no GL view");
    mockCreate = props.onContextCreate;
    const View = mockView;
    return <View testID="gl" />;
  },
}));

let mockLand: ((ms: number) => void) | undefined;
jest.mock("expo", () => {
  const actual = jest.requireActual<typeof import("expo")>("expo");
  return {
    ...actual,
    requireOptionalNativeModule: (name: string) =>
      name === "ExpoGL"
        ? {
            whenDrawnAsync: () =>
              new Promise<number>((r) => {
                mockLand = r;
              }),
          }
        : actual.requireOptionalNativeModule(name),
  };
});

/** A context that says yes to everything. */
const anyGl = () =>
  new Proxy(
    {},
    { get: (_, key) => (/^[A-Z_\d]+$/.test(String(key)) ? 1 : () => ({})) },
  );

const NODES = [] as const;
function someone(): Scene {
  const person = castCrew("me", []).get("me");
  if (!person) throw new Error("nobody");
  return {
    figures: [{ id: "me", person, at: [0, 0], yaw: Math.PI }],
    camera: { at: [0, 1, 0], height: 2 },
    room: {
      dark: false,
      wall: "#FFFFFF",
      floor: "#EEEEEE",
      shadow: "#CCCCCC",
      ink: "#111111",
      hot: "#FF6A1A",
      hotter: "#FFB060",
    },
  };
}

function Screen() {
  const works = useGlWorks();
  return (
    <StageBox nodes={NODES} testID="box">
      <Text>{works ? "Weights" : "Flat bar"}</Text>
    </StageBox>
  );
}
/** Jest has no layout, and there's no GL view without a size. */
const show = async (width = 360, height = 300) => {
  const box = screen.getByTestId("box");
  await fireEvent(box, "layout", {
    nativeEvent: { layout: { x: 0, y: 0, width, height } },
  });
};
const gl = () => screen.queryByTestId("gl", { includeHiddenElements: true });

const REAL_BIN = new Uint8Array(
  fs.readFileSync(
    path.join(__dirname, "..", "..", "assets", "stage", "body.bin"),
  ),
);

describe("StageBox", () => {
  beforeEach(() => {
    mockFocused = true;
    mockBroken = false;
    jest.spyOn(console, "warn").mockImplementation(() => {});
    jest.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(async () => {
    mockBroken = false;
    await act(async () => forgetGlFailure());
    jest.restoreAllMocks();
  });

  it("has a GL view only on the screen in front", async () => {
    await render(<Screen />);
    await show();
    expect(gl()).not.toBeNull();
    mockFocused = false;
    await screen.rerender(<Screen />);
    expect(gl()).toBeNull();
    expect(screen.getByText("Weights")).toBeTruthy();
  });

  it("shows the flat controls when the shaders don't compile", async () => {
    await render(<Screen />);
    await show();
    // A context without a single GL function.
    await act(async () => mockCreate?.({}));
    expect(screen.getByText("Flat bar")).toBeTruthy();
    expect(gl()).toBeNull();
  });

  it("ignores a GL view that is ready only after its screen has gone", async () => {
    await render(<Screen />);
    await show();
    mockFocused = false;
    await screen.rerender(<Screen />);
    // Using it would fail, and turn 3D off for the whole app.
    await act(async () => mockCreate?.({}));
    expect(screen.getByText("Weights")).toBeTruthy();
  });

  it("empties the floor when its person or its screen goes", async () => {
    const scene = someone();
    // Only someone who is there can have their back to you.
    const there = () => people.sideOf("me") === "back";
    await render(<StageBox nodes={NODES} scene={scene} />);
    expect(there()).toBe(true);
    await screen.rerender(<StageBox nodes={NODES} scene={null} />);
    expect(there()).toBe(false);
    await screen.rerender(<StageBox nodes={NODES} scene={scene} />);
    expect(there()).toBe(true);
    mockFocused = false;
    await screen.rerender(<StageBox nodes={NODES} scene={scene} />);
    expect(there()).toBe(false);
  });

  it("clears the equipment at once when a person takes its place", async () => {
    const hook: NodeSpec = {
      id: "hook",
      model: { kind: "hook" },
      pos: [100, 100, 0],
      size: 80,
    };
    const inside = iron as unknown as {
      renderer: object | null;
      nodes: Map<string, unknown>;
    };
    const equipment = [hook];
    await render(<StageBox nodes={equipment} />);
    // Things only fly off while there's something to draw them with.
    inside.renderer = {};
    expect(inside.nodes.size).toBe(1);
    await screen.rerender(<StageBox nodes={NODES} scene={someone()} />);
    inside.renderer = null;
    expect(inside.nodes.size).toBe(0);
  });

  it("covers the weight until the person who replaces it is on the screen", async () => {
    const cover = () =>
      screen.queryByTestId("stage-cover", { includeHiddenElements: true });
    const frame = () =>
      act(async () => {
        await new Promise((r) => setTimeout(r, 50));
      });
    const land = () => act(async () => mockLand?.(5));
    const scene = someone();
    await render(<StageBox nodes={NODES} testID="box" />);
    await show();
    await act(async () => mockCreate?.(anyGl()));
    await frame();
    await land();
    expect(cover()).toBeNull();
    await screen.rerender(
      <StageBox nodes={NODES} scene={scene} testID="box" />,
    );
    expect(cover()).not.toBeNull();
    await frame();
    // Sent, but the phone hasn't drawn it.
    expect(cover()).not.toBeNull();
    await land();
    expect(cover()).toBeNull();
  });

  it("gets someone ready after the weight is on the screen, however late the GL view comes", async () => {
    const warm = jest.spyOn(people, "warm");
    const rehearse = jest.spyOn(people, "rehearse");
    const frame = () =>
      act(async () => {
        await new Promise((r) => setTimeout(r, 50));
      });
    const me = someone().figures[0]?.person;
    if (!me) throw new Error("nobody");
    await render(<StageBox nodes={NODES} testID="box" />);
    await show();
    const stop = warmUp(me);
    await frame();
    expect(warm).not.toHaveBeenCalled();
    await act(async () => mockCreate?.(anyGl()));
    await frame();
    expect(warm).not.toHaveBeenCalled();
    await act(async () => mockLand?.(5));
    expect(warm).toHaveBeenCalledTimes(1);
    expect(rehearse).not.toHaveBeenCalled();
    await frame();
    await act(async () => mockLand?.(5));
    expect(rehearse).toHaveBeenCalledTimes(1);
    // Nothing to stop any more.
    stop();
    warm.mockRestore();
    rehearse.mockRestore();
  });

  it("doesn't get anyone ready while a finger is down", async () => {
    const warm = jest.spyOn(people, "warm");
    const pause = (ms: number) =>
      act(async () => {
        await new Promise((r) => setTimeout(r, ms));
      });
    const me = someone().figures[0]?.person;
    if (!me) throw new Error("nobody");
    let wait = 0;
    await render(<StageBox nodes={NODES} testID="box" />);
    await show();
    const stop = warmUp(me, () => wait);
    await act(async () => mockCreate?.(anyGl()));
    await pause(50);
    // It came down while the picture was on its way.
    wait = 20;
    await act(async () => mockLand?.(5));
    expect(warm).not.toHaveBeenCalled();
    wait = 0;
    await pause(80);
    await act(async () => mockLand?.(5));
    expect(warm).toHaveBeenCalledTimes(1);
    stop();
    warm.mockRestore();
  });

  it("shows the flat controls when the GL view can't mount", async () => {
    mockBroken = true;
    await render(<Screen />);
    await show();
    expect(screen.getByText("Flat bar")).toBeTruthy();
  });

  it("keeps the stage covered on first mount of a person screen until body.bin loads", async () => {
    const cover = () =>
      screen.queryByTestId("stage-cover", { includeHiddenElements: true });
    const frame = () =>
      act(async () => {
        await new Promise((r) => setTimeout(r, 50));
      });
    const land = () => act(async () => mockLand?.(5));
    const originalFetch = globalThis.fetch;
    let resolveFetch!: (res: {
      ok: boolean;
      arrayBuffer: () => Promise<ArrayBuffer>;
    }) => void;
    globalThis.fetch = jest.fn(
      () =>
        new Promise((r) => {
          resolveFetch = r;
        }),
    ) as unknown as typeof globalThis.fetch;

    try {
      seedBodyBinary(null);
      await render(<StageBox nodes={NODES} scene={someone()} testID="box" />);
      await show();
      expect(cover()).not.toBeNull();
      await act(async () => mockCreate?.(anyGl()));
      await frame();
      await land();
      // body.bin has not resolved yet, so the cover stays up.
      expect(cover()).not.toBeNull();

      await act(async () => {
        resolveFetch({
          ok: true,
          arrayBuffer: async () => REAL_BIN.slice().buffer,
        });
        await new Promise((r) => setTimeout(r, 50));
      });
      await land();
      expect(cover()).toBeNull();
    } finally {
      globalThis.fetch = originalFetch;
      seedBodyBinary(REAL_BIN);
    }
  });
});
