import { describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import {
  AccessibilityInfo,
  Animated,
  DeviceEventEmitter,
  StyleSheet,
  Text,
} from "react-native";
import { getByGestureTestId } from "react-native-gesture-handler/jest-utils";
import * as SafeArea from "react-native-safe-area-context";
import { BottomSheet, SheetScroll, WindowBottomInset } from "./bottom-sheet";
import { dragSheet, sheetDrags } from "./bottom-sheet.testing";

const paddingBottom = () =>
  StyleSheet.flatten(screen.getByTestId("sheet").props.style).paddingBottom;

it("closes on a tap outside and on back, and not on a tap inside", async () => {
  const onClose = jest.fn();
  await render(
    <BottomSheet testID="sheet" onClose={onClose}>
      <Text>Inside</Text>
    </BottomSheet>,
  );
  await fireEvent.press(screen.getByText("Inside"));
  expect(onClose).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByRole("button", { name: "Close" }));
  expect(onClose).toHaveBeenCalledTimes(1);
  await fireEvent(screen.root as never, "requestClose");
  expect(onClose).toHaveBeenCalledTimes(2);
});

it("still closes on a tap outside when screen readers don't get the dim", async () => {
  const onClose = jest.fn();
  await render(
    <BottomSheet testID="sheet" closeLabel={null} onClose={onClose}>
      <Text>Inside</Text>
    </BottomSheet>,
  );
  expect(screen.queryByRole("button")).toBeNull();
  await fireEvent.press(
    screen.getByTestId("sheet-scrim", { includeHiddenElements: true }),
  );
  expect(onClose).toHaveBeenCalledTimes(1);
});

it("keeps clear of the system bar, also over the in-progress bar", async () => {
  const insets = jest.mocked(SafeArea.useSafeAreaInsets);
  const none = { top: 0, bottom: 0, left: 0, right: 0 };
  const sheet = (
    <BottomSheet testID="sheet" onClose={() => {}}>
      <Text>Inside</Text>
    </BottomSheet>
  );
  try {
    insets.mockReturnValue({ ...none, bottom: 48 });
    const view = await render(sheet);
    expect(paddingBottom()).toBe(16 + 48);
    // The in-progress bar's frame gives screens no inset, and the window's by context.
    insets.mockReturnValue(none);
    await view.rerender(
      <WindowBottomInset.Provider value={24}>
        {sheet}
      </WindowBottomInset.Provider>,
    );
    expect(paddingBottom()).toBe(16 + 24);
  } finally {
    insets.mockReturnValue(none);
  }
});

it("lets a sheet replace the frame's padding, so its own list can pad itself", async () => {
  await render(
    <BottomSheet testID="sheet" style={{ paddingBottom: 0 }} onClose={() => {}}>
      <Text>Inside</Text>
    </BottomSheet>,
  );
  expect(paddingBottom()).toBe(0);
});

it.each([
  [true, 300],
  [false, 0],
])(
  "moves above the keyboard only when asked (%s)",
  async (avoidsKeyboard, room) => {
    await render(
      <BottomSheet
        testID="sheet"
        avoidsKeyboard={avoidsKeyboard}
        onClose={() => {}}
      >
        <Text>Inside</Text>
      </BottomSheet>,
    );
    const frame = () => screen.getByTestId("sheet").parent?.parent; // Past the gesture detector.
    await fireEvent(frame() as never, "layout", {
      persist() {},
      nativeEvent: { layout: { x: 0, y: 0, width: 400, height: 800 } },
    });
    await act(async () => {
      DeviceEventEmitter.emit("keyboardDidShow", {
        endCoordinates: { screenX: 0, screenY: 500, width: 400, height: 300 },
      });
    });
    expect(StyleSheet.flatten(frame()?.props.style).paddingBottom).toBe(room);
  },
);

describe("dragging it down", () => {
  const offset = () =>
    StyleSheet.flatten(screen.getByTestId("sheet").props.style).transform;
  const open = async (props: { drags?: boolean } = {}) => {
    const onClose = jest.fn();
    await render(
      <BottomSheet testID="sheet" onClose={onClose} {...props}>
        <SheetScroll testID="list">
          <Text>Inside</Text>
        </SheetScroll>
      </BottomSheet>,
    );
    return onClose;
  };

  it.each([
    ["far enough", 120, 0, 1],
    ["with a flick", 20, 900, 1],
    ["not far enough", 40, 100, 0],
    ["far, then flicked back up", 120, -900, 0],
  ])("%s", async (_, dy, velocity, times) => {
    const onClose = await open();
    await dragSheet(dy, { velocity });
    expect(onClose).toHaveBeenCalledTimes(times);
  });

  // `dragSheet` skips these. Android scrolls a list from 8, so the drag has to start before that.
  it("starts before a list would scroll, and leaves up and sideways alone", async () => {
    await open();
    const { config } = getByGestureTestId("sheet-drag") as unknown as {
      config: { activeOffsetYEnd: number };
    };
    expect(config.activeOffsetYEnd).toBeLessThan(8);
    expect(config).toMatchObject({
      maxPointers: 1,
      failOffsetYStart: -7,
      failOffsetXStart: -16,
      failOffsetXEnd: 16,
    });
  });

  it("springs back when a second finger or the system ends it", async () => {
    const spring = jest.spyOn(Animated, "spring");
    try {
      const onClose = await open();
      await dragSheet(200, { velocity: 900, cancel: true });
      expect(onClose).not.toHaveBeenCalled();
      expect(spring).toHaveBeenCalledTimes(1);
    } finally {
      spring.mockRestore();
    }
  });

  it("goes back without a spring when the system asks for less motion", async () => {
    const asked = jest.spyOn(AccessibilityInfo, "isReduceMotionEnabled");
    const spring = jest.spyOn(Animated, "spring");
    try {
      asked.mockResolvedValue(false);
      await open();
      await dragSheet(40);
      expect(spring).toHaveBeenCalledTimes(1);
      await screen.unmount();

      asked.mockResolvedValue(true);
      await open();
      await dragSheet(40);
      expect(spring).toHaveBeenCalledTimes(1);
      expect(offset()).toEqual([{ translateY: 0 }]);
    } finally {
      asked.mockResolvedValue(false);
      spring.mockRestore();
    }
  });

  it("opens in its place again after a drag closed it", async () => {
    const sheet = (visible: boolean) => (
      <BottomSheet testID="sheet" visible={visible} onClose={() => {}}>
        <Text>Inside</Text>
      </BottomSheet>
    );
    const view = await render(sheet(true));
    await dragSheet(120);
    await view.rerender(sheet(false));
    await view.rerender(sheet(true));
    expect(offset()).toEqual([{ translateY: 0 }]);
  });

  it("does nothing, and shows no grabber, on a sheet that keeps still", async () => {
    const onClose = await open({ drags: false });
    expect(sheetDrags()).toBe(false);
    await dragSheet(200, { velocity: 900 });
    expect(onClose).not.toHaveBeenCalled();
  });

  it("hides the grabber from screen readers", async () => {
    await open();
    expect(sheetDrags()).toBe(true);
    expect(screen.queryByTestId("sheet-grabber")).toBeNull();
  });

  it("scrolls a list that isn't at its top, and closes from the top", async () => {
    const onClose = await open();
    const list = () => screen.getByTestId("list");
    const scrollTo = (y: number) =>
      fireEvent(list(), "scroll", {
        nativeEvent: { contentOffset: { x: 0, y } },
      });
    await fireEvent(list(), "layout", {
      nativeEvent: { layout: { x: 0, y: 0, width: 320, height: 300 } },
    });
    await fireEvent(list(), "contentSizeChange", 320, 300);
    expect(list().props.scrollEnabled).toBe(false);
    await fireEvent(list(), "contentSizeChange", 320, 900);
    expect(list().props.scrollEnabled).toBe(true);

    expect(sheetDrags()).toBe(true);
    await scrollTo(50);
    expect(sheetDrags()).toBe(false);
    await dragSheet(200, { velocity: 900 });
    expect(onClose).not.toHaveBeenCalled();
    // What's in it got shorter, so there's nothing left to scroll.
    await fireEvent(list(), "contentSizeChange", 320, 200);
    await dragSheet(200);
    expect(onClose).toHaveBeenCalledTimes(1);

    // It grew again, and starts from its top.
    await fireEvent(list(), "contentSizeChange", 320, 900);
    await dragSheet(200);
    expect(onClose).toHaveBeenCalledTimes(2);
    await scrollTo(50);
    await scrollTo(0);
    await dragSheet(200);
    expect(onClose).toHaveBeenCalledTimes(3);
  });
});
