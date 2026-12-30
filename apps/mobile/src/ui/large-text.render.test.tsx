import { afterEach, expect, it, jest } from "@jest/globals";
import { render, renderHook } from "@testing-library/react-native";
import { Stack } from "expo-router";
import { Dimensions } from "react-native";
import { useLargeText, useTextScale } from "./large-text";
import { ScreenTitle } from "./screen-title";

jest.mock("expo-router", () => ({ Stack: { Screen: jest.fn(() => null) } }));
// Android's header title is 20 points. iOS sizes its own.
jest.mock("./header-title", () => ({ headerTitleStyle: { fontSize: 20 } }));

const before = Dimensions.get("window");
const phone = (width: number, fontScale: number) =>
  Dimensions.set({ window: { width, height: 711, scale: 2, fontScale } });
afterEach(() => Dimensions.set({ window: before }));

it.each([
  [0.85, false, 1],
  [1, false, 1],
  [1.15, false, 1.15],
  // What Android reports for 1.3x.
  [1.2999999523162842, true, 1.2999999523162842],
  [2, true, 2],
])("at %sx, says whether text is large", async (fontScale, large, scale) => {
  phone(320, fontScale);
  expect((await renderHook(useLargeText)).result.current).toBe(large);
  expect((await renderHook(useTextScale)).result.current).toBe(scale);
});

/** The title's size on the screen, after the phone scales it. */
const drawn = async (
  title: string,
  width: number,
  fontScale: number,
  beside = 0,
) => {
  phone(width, fontScale);
  await render(<ScreenTitle title={title} beside={beside} />);
  const options = jest.mocked(Stack.Screen).mock.lastCall?.[0].options as {
    headerTitleStyle: { fontSize: number };
  };
  return options.headerTitleStyle.fontSize * fontScale;
};

it("grows a header title as far as it fits on its line, and never below normal", async () => {
  expect(await drawn("Appearance", 411, 1)).toBe(20);
  expect(await drawn("Compare", 411, 2)).toBe(40);
  const tight = await drawn("Appearance", 320, 2);
  expect(tight).toBeGreaterThan(20);
  expect(tight).toBeLessThan(40);
  // It leaves room for the buttons on the right, as on a recap.
  expect(await drawn("December so far", 411, 1.3)).toBe(26);
  expect(await drawn("December so far", 411, 1.3, 84)).toBeLessThan(26);
  expect(await drawn("Zaranthia Montgomery-Winterbourne", 320, 2)).toBe(20);
});
