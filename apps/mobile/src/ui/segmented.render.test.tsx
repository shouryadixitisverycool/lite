import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { useState } from "react";
import {
  AccessibilityInfo,
  Dimensions,
  ScrollView,
  StyleSheet,
} from "react-native";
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

/** What a phone reports: the track, each segment, and each label in the hidden row that measures them. */
const measure = (name: string, width: number) =>
  fireEvent(
    screen.getByTestId(`width of ${name}`, { includeHiddenElements: true }),
    "layout",
    at(width),
  );

const layOut = async (track: number, labels: number[]) => {
  await fireEvent(screen.getByLabelText("Chart"), "layout", at(track));
  for (const [i, width] of labels.entries()) {
    const name = LABELS[i] as string;
    await fireEvent(tab(name), "layout", at(104, 3 + 104 * i));
    await measure(name, width);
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

it("doesn't share evenly when a label only just needs more than its share", async () => {
  await show();
  const grow = () => StyleSheet.flatten(tab("Weight").props.style).flex;
  // Each share is 94 with 82 for the label, and Android would cut 82.1.
  await layOut(288, [82.1, 48, 53]);
  expect(grow()).toBeUndefined();
  expect(direction()).toBe("row");
  await layOut(288, [80, 48, 53]);
  expect(grow()).toBe(1);
});

it("measures only a label that changed, and keeps the row until then", async () => {
  const row = (label: string) => (
    <Segmented
      label="Chart"
      options={["Estimated max", "Weight", label].map((l, i) => ({
        value: String(i),
        label: l,
      }))}
      value="0"
      onChange={() => {}}
    />
  );
  const { rerender } = await render(row("Volume"));
  await layOut(288, [97, 48, 53]);
  expect(direction()).toBe("row");
  await rerender(row("Volume 11"));
  expect(StyleSheet.flatten(tab("Weight").props.style).flex).toBeUndefined();
  await measure("Volume 11", 140);
  expect(direction()).toBe("column");
});

it("carries on from where the pill is when tapped mid-slide", async () => {
  await show();
  await layOut(380, [97, 48, 53]);
  const start = () => {
    const { left, transform } = StyleSheet.flatten(
      screen.getByTestId("sliding-pill").props.style,
    );
    return left + transform[0].translateX;
  };
  await fireEvent.press(tab("Volume"));
  expect(start()).toBeCloseTo(107);
  jest.setSystemTime(Date.now() + 60); // The test renderer ends animations early.
  await fireEvent.press(tab("Estimated max"));
  expect(start()).toBeGreaterThan(108);
  expect(start()).toBeLessThan(210);
});

it("ends the slide when the row changes under it", async () => {
  await show();
  await layOut(380, [97, 48, 53]);
  await fireEvent.press(tab("Volume"));
  await fireEvent(tab("Volume"), "layout", at(140, 283));
  expect(screen.queryByTestId("sliding-pill")).toBeNull();
});

it("reads in every theme", async () => {
  await show();
  expect(await themeFaults()).toEqual([]);
});

const FOLDERS = ["Push", "A very long folder name", "Travel"];

function Folders({ value }: { value: string }) {
  return (
    <Segmented
      scrolls
      label="Folder"
      options={FOLDERS.map((label) => ({ value: label, label }))}
      value={value}
      onChange={() => {}}
    />
  );
}

it("scrolls names that don't fit, with the choice in sight, instead of stacking them", async () => {
  const scrollTo = jest.spyOn(ScrollView.prototype, "scrollTo" as never);
  const page = await render(<Folders value="Push" />);
  await act(async () => {});
  const row = screen.getByLabelText("Folder");
  const edges = row.parent?.parent;
  if (!edges) throw new Error("no row");
  let box: typeof edges | null = edges;
  while (box && !box.props.onLayout) box = box.parent;
  // 320 wide, less the page's margins.
  await fireEvent(box ?? edges, "layout", at(320));
  for (const [i, width] of [40, 200, 60].entries())
    await measure(FOLDERS[i] as string, width);
  expect(StyleSheet.flatten(row.props.style).flexDirection).toBe("row");
  for (const name of FOLDERS)
    expect(StyleSheet.flatten(tab(name).props.style)).toMatchObject({
      flexShrink: 0,
      minHeight: 48,
    });
  await fireEvent(tab("Travel"), "layout", at(73, 270));
  await page.rerender(<Folders value="Travel" />);
  expect(scrollTo).toHaveBeenLastCalledWith({
    x: 270 + 73 / 2 - 288 / 2,
    animated: true,
  });
});
