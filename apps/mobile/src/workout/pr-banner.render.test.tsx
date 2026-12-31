import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { AccessibilityInfo, StyleSheet } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import {
  createGestureController,
  getByGestureTestId,
} from "react-native-gesture-handler/jest-utils";
import { PrBanner } from "./pr-banner";

jest.mock("expo-sqlite/kv-store", () => ({
  __esModule: true,
  default: { getItemSync: () => null, setItemSync: () => {} },
}));
jest.mock("@/ui/system-colors", () => ({
  readSystemColors: () => require("@/ui/wallpaper-colors").WALLPAPER,
}));

const onHold = jest.fn();
const onDismiss = jest.fn();
const banner = () => screen.getByTestId("pr-banner");
const show = async (reduce: boolean) => {
  jest
    .spyOn(AccessibilityInfo, "isReduceMotionEnabled")
    .mockResolvedValue(reduce);
  await render(
    <GestureHandlerRootView>
      <PrBanner
        title="New volume PR"
        name="Concentration Curls"
        detail="Right, 7.5 kg × 6"
        onHold={onHold}
        onDismiss={onDismiss}
      />
    </GestureHandlerRootView>,
  );
  await act(() => jest.advanceTimersByTimeAsync(1500));
  await fireEvent(banner(), "layout", {
    nativeEvent: { layout: { x: 16, y: 8, width: 300, height: 80 } },
  });
};
const place = () => {
  const { transform } = StyleSheet.flatten(banner().props.style) as {
    transform: { translateX?: number; translateY?: number }[];
  };
  return [transform[0]?.translateX, transform[1]?.translateY];
};
/** Drags by `x` and `y`, and lets go at that speed unless `lift` is false. */
const drag = (
  [x, y]: [number, number],
  [velocityX, velocityY]: [number, number] = [0, 0],
  lift: "end" | "cancel" | "hold" = "end",
) =>
  act(async () => {
    const finger = createGestureController("pr-drag");
    const last = {
      absoluteX: 200 + x,
      absoluteY: 100 + y,
      translationX: x,
      translationY: y,
      velocityX,
      velocityY,
    };
    finger.begin({ absoluteX: 200, absoluteY: 100 });
    // As on a phone, where the translation starts over when the drag begins.
    finger.activate({
      absoluteX: 200 + x / 5,
      absoluteY: 100 + y / 5,
      translationX: 0,
      translationY: 0,
    });
    finger.update(last);
    if (lift !== "hold") finger[lift](last);
  });

beforeEach(() => {
  jest.useFakeTimers();
  onHold.mockClear();
  onDismiss.mockClear();
});
afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
});

it.each<[string, [number, number], [number, number], number]>([
  ["far to the left", [-150, 0], [0, 0], 1],
  ["far to the right", [150, 0], [0, 0], 1],
  ["far up", [0, -50], [0, 0], 1],
  ["a flick left", [-20, 0], [-900, 0], 1],
  ["a flick right", [20, 0], [900, 0], 1],
  ["a flick up", [0, -12], [0, -900], 1],
  ["not far enough sideways", [60, 0], [100, 0], 0],
  ["not far enough up", [0, -20], [0, -100], 0],
  ["far, then flicked back", [150, 0], [-900, 0], 0],
  ["down", [0, 90], [0, 900], 0],
])("a swipe: %s", async (_, by, speed, times) => {
  for (const reduce of [false, true]) {
    onDismiss.mockClear();
    await show(reduce);
    await drag(by, speed);
    // Without motion there's no slide out to wait for.
    if (reduce) expect(onDismiss).toHaveBeenCalledTimes(times);
    await act(() => jest.advanceTimersByTimeAsync(2000));
    expect(onDismiss).toHaveBeenCalledTimes(times);
    if (!times) expect(place()).toEqual([0, 0]);
    await screen.unmount();
  }
});

it("counts a flick that's over before the drag has moved it", async () => {
  await show(true);
  await act(async () => {
    const finger = createGestureController("pr-drag");
    const last = {
      absoluteX: 140,
      absoluteY: 100,
      translationX: 0,
      translationY: 0,
      velocityX: -900,
      velocityY: 0,
    };
    finger.begin({ absoluteX: 200, absoluteY: 100 });
    finger.activate(last);
    finger.end(last);
  });
  expect(onDismiss).toHaveBeenCalledTimes(1);
});

it("follows the finger, only along the way it began", async () => {
  await show(true);
  await drag([-60, -20], [0, 0], "hold");
  expect(place()).toEqual([-60, 0]);
});

it("comes back when the system takes the touch", async () => {
  await show(true);
  await drag([200, 0], [900, 0], "cancel");
  await act(() => jest.advanceTimersByTimeAsync(2000));
  expect(onDismiss).not.toHaveBeenCalled();
  expect(place()).toEqual([0, 0]);
});

it("says while a finger is on it, also without a drag", async () => {
  await show(false);
  const finger = createGestureController("pr-drag");
  await act(async () => finger.begin({}));
  expect(onHold.mock.calls).toEqual([[true]]);
  await act(async () => finger.fail({}));
  expect(onHold.mock.calls).toEqual([[true], [false]]);
});

it("needs a drag before it moves, and no drag down starts one", async () => {
  await show(false);
  const { config } = getByGestureTestId("pr-drag") as unknown as {
    config: Record<string, number>;
  };
  expect(config).toMatchObject({
    maxPointers: 1,
    activeOffsetXStart: -7,
    activeOffsetXEnd: 7,
    activeOffsetYStart: -7,
  });
  expect(config.activeOffsetYEnd).toBeUndefined();
});

it("lets a screen reader read it as one and dismiss it with a double tap", async () => {
  await show(false);
  expect(banner().props).toMatchObject({
    accessible: true,
    accessibilityLabel: "New volume PR, Concentration Curls, Right, 7.5 kg × 6",
    accessibilityActions: [{ name: "activate", label: "Dismiss" }],
  });
  await fireEvent(banner(), "accessibilityAction", {
    nativeEvent: { actionName: "activate" },
  });
  expect(onDismiss).toHaveBeenCalledTimes(1);
  await fireEvent(banner(), "accessibilityEscape");
  expect(onDismiss).toHaveBeenCalledTimes(2);
});
