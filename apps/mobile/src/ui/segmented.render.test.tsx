import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { useState } from "react";
import { AccessibilityInfo, Dimensions, StyleSheet } from "react-native";
import { Haptic } from "./haptic";
import { Segmented } from "./segmented";
import { themeFaults } from "./theme-check";

jest.mock("expo-sqlite/kv-store", () => ({
  __esModule: true,
  default: { getItemSync: () => null, setItemSync: () => {} },
}));
jest.mock("./system-colors", () => ({
  readSystemColors: () => require("./wallpaper-colors").WALLPAPER,
}));

const before = Dimensions.get("window");
const textSize = (fontScale: number) =>
  Dimensions.set({ window: { width: 320, height: 711, scale: 2, fontScale } });

let still = false;
beforeEach(() => {
  still = false;
  jest
    .spyOn(AccessibilityInfo, "isReduceMotionEnabled")
    .mockImplementation(async () => still);
  jest.useFakeTimers();
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
  Dimensions.set({ window: before });
});

const LABELS = ["Estimated max", "Weight", "Volume"];

function Picker() {
  const [value, setValue] = useState("Weight");
  return (
    <Segmented
      label="Chart"
      options={LABELS.map((label) => ({ value: label, label }))}
      value={value}
      onChange={setValue}
    />
  );
}

const tab = (name: string) => screen.getByRole("tab", { name });

const show = async () => {
  await render(<Picker />);
  await act(async () => {}); // The answer about reduced motion.
};

const at = (width: number, x = 0) => ({
  nativeEvent: { layout: { x, y: 0, width, height: 48 } },
});

/** What a phone reports once it has laid the row out: the track, then each label at its own width. */
const layOut = async (track: number, labels: number[]) => {
  await fireEvent(screen.getByLabelText("Chart"), "layout", at(track));
  for (const [i, width] of labels.entries()) {
    const name = LABELS[i] as string;
    await fireEvent(tab(name), "layout", at(104, 3 + 104 * i));
    await fireEvent(screen.getByText(name), "layout", at(width));
  }
};

const direction = () =>
  StyleSheet.flatten(screen.getByLabelText("Chart").props.style).flexDirection;

it("slides the pill to the choice, ticks, and marks it selected", async () => {
  const tick = jest.spyOn(Haptic, "tick");
  await show();
  await layOut(320, [95, 48, 54]);
  expect(tab("Weight")).toBeSelected();
  expect(screen.queryByTestId("sliding-pill")).toBeNull();

  await fireEvent.press(tab("Volume"));
  expect(tick).toHaveBeenCalledTimes(1);
  expect(tab("Volume")).toBeSelected();
  expect(tab("Weight")).not.toBeSelected();
  expect(screen.getByTestId("sliding-pill")).toBeTruthy();
  await act(async () => jest.advanceTimersByTime(400));
  expect(screen.queryByTestId("sliding-pill")).toBeNull();
});

it("moves the pill at once with animations off", async () => {
  still = true;
  await show();
  await layOut(320, [95, 48, 54]);
  await fireEvent.press(tab("Volume"));
  expect(tab("Volume")).toBeSelected();
  expect(screen.queryByTestId("sliding-pill")).toBeNull();
});

it("gives every choice 48 to tap", async () => {
  await show();
  for (const name of LABELS)
    expect(StyleSheet.flatten(tab(name).props.style).minHeight).toBe(48);
});

it("stacks labels that don't fit in a row, and goes back when they do", async () => {
  textSize(2);
  await show();
  await layOut(288, [190, 96, 108]);
  expect(direction()).toBe("column");
  // Wrapped in the stack, a label is narrower than in a row.
  await fireEvent(screen.getByText("Estimated max"), "layout", at(120));
  expect(direction()).toBe("column");
  // Turned on its side.
  await fireEvent(screen.getByLabelText("Chart"), "layout", at(480));
  expect(direction()).toBe("row");
});

it("shares the width evenly, until a label needs more than its share", async () => {
  await show();
  const grow = () => StyleSheet.flatten(tab("Weight").props.style).flex;
  await layOut(380, [97, 48, 53]);
  expect(grow()).toBe(1);
  await layOut(288, [97, 48, 53]);
  expect(grow()).toBeUndefined();
  expect(direction()).toBe("row");
});

it("reads in every theme", async () => {
  await show();
  expect(await themeFaults()).toEqual([]);
});
