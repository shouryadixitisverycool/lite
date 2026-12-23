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
import { forgetGlFailure, useGlWorks } from "./gl-support";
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

  it("shows the flat controls when the GL view can't mount", async () => {
    mockBroken = true;
    await render(<Screen />);
    await show();
    expect(screen.getByText("Flat bar")).toBeTruthy();
  });
});
