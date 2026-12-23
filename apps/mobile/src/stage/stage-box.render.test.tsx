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
import { people, type Scene } from "./engine";
import { forgetGlFailure, useGlWorks } from "./gl-support";
import { castCrew } from "./people";
import { StageBox } from "./stage-box";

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

describe("StageBox", () => {
  beforeEach(() => {
    mockFocused = true;
    mockBroken = false;
    jest.spyOn(console, "warn").mockImplementation(() => {});
    jest.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(async () => {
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

  it("shows the flat controls when the GL view can't mount", async () => {
    mockBroken = true;
    await render(<Screen />);
    await show();
    expect(screen.getByText("Flat bar")).toBeTruthy();
  });
});
