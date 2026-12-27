import { afterEach, expect, it, jest } from "@jest/globals";
import { act, render } from "@testing-library/react-native";
import { AppState } from "react-native";
import * as SafeArea from "react-native-safe-area-context";

afterEach(() => {
  jest.restoreAllMocks();
});

const mockPaint = jest.fn();
jest.mock("expo", () => ({
  ...jest.requireActual<typeof import("expo")>("expo"),
  requireOptionalNativeModule: () => ({ paint: mockPaint }),
}));
let mockFocused = true;
jest.mock("expo-router", () => ({ useIsFocused: () => mockFocused }));

it("fits the last one mounted, and paints again when the app comes back", async () => {
  const listen = jest.spyOn(AppState, "addEventListener");
  const { NavigationBar } =
    require("./navigation-bar") as typeof import("./navigation-bar");
  const last = () => mockPaint.mock.calls.at(-1);
  const both = (under: string, over?: string) => (
    <>
      <NavigationBar color={under} />
      {over && <NavigationBar color={over} />}
    </>
  );
  const view = await render(both("#F2F2F2", "#101010"));
  expect(last()).toEqual(["#101010", false]);
  // A change underneath waits its turn.
  await view.rerender(both("#FFFFFF", "#101010"));
  expect(last()).toEqual(["#101010", false]);
  await view.rerender(both("#FFFFFF"));
  expect(last()).toEqual(["#FFFFFF", true]);

  mockPaint.mockClear();
  const onChange = listen.mock.calls.find(([type]) => type === "change")?.[1];
  await act(async () => onChange?.("background"));
  expect(mockPaint).not.toHaveBeenCalled();
  await act(async () => onChange?.("active"));
  expect(last()).toEqual(["#FFFFFF", true]);
});

it("fits the lowest bar on the screen, whichever came first", async () => {
  const { NavigationBar, RootNavigationBar } =
    require("./navigation-bar") as typeof import("./navigation-bar");
  const last = () => mockPaint.mock.calls.at(-1)?.[0];
  const bars = (tabs: boolean, banner: boolean, top?: string) => (
    <>
      <RootNavigationBar color="#000001" />
      {tabs && <NavigationBar color="#000004" layer="tab bar" />}
      {banner && <NavigationBar color="#000003" layer="sync banner" />}
      <NavigationBar color="#000002" layer="workout bar" />
      {top && <NavigationBar color={top} />}
    </>
  );
  const view = await render(bars(true, false));
  expect(last()).toBe("#000004");
  await view.rerender(bars(true, true, "#000005"));
  expect(last()).toBe("#000004");
  await view.rerender(bars(false, true, "#000005"));
  expect(last()).toBe("#000003");
  await view.rerender(bars(false, false, "#000005"));
  expect(last()).toBe("#000002");
});

it("paints again when the bottom inset changes, as it does between buttons and gestures", async () => {
  const { RootNavigationBar } =
    require("./navigation-bar") as typeof import("./navigation-bar");
  const insets = jest.mocked(SafeArea.useSafeAreaInsets);
  const edges = { top: 0, left: 0, right: 0 };
  insets.mockReturnValue({ ...edges, bottom: 0 });
  const view = await render(<RootNavigationBar color="#101010" />);
  mockPaint.mockClear();
  await view.rerender(<RootNavigationBar color="#101010" />);
  expect(mockPaint).not.toHaveBeenCalled();
  insets.mockReturnValue({ ...edges, bottom: 48 });
  await view.rerender(<RootNavigationBar color="#101010" />);
  expect(mockPaint).toHaveBeenLastCalledWith("#101010", false);
  insets.mockReturnValue({ ...edges, bottom: 0 });
});

it("leaves the bar to a screen opened over this one, until you're back", async () => {
  const { RootNavigationBar, ScreenNavigationBar } =
    require("./navigation-bar") as typeof import("./navigation-bar");
  const last = () => mockPaint.mock.calls.at(-1)?.[0];
  const screens = () => (
    <>
      <RootNavigationBar color="#000001" />
      <ScreenNavigationBar color="#000002" />
    </>
  );
  const view = await render(screens());
  expect(last()).toBe("#000002");
  mockFocused = false;
  await view.rerender(screens());
  expect(last()).toBe("#000001");
  mockFocused = true;
  await view.rerender(screens());
  expect(last()).toBe("#000002");
});
