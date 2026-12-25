import { expect, it, jest } from "@jest/globals";
import { act, render } from "@testing-library/react-native";
import { AppState } from "react-native";

const mockPaint = jest.fn();
jest.mock("expo", () => ({
  ...jest.requireActual<typeof import("expo")>("expo"),
  requireOptionalNativeModule: () => ({ paint: mockPaint }),
}));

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
