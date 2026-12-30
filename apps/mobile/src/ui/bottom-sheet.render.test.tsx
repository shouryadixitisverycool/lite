import { expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { DeviceEventEmitter, StyleSheet, Text } from "react-native";
import * as SafeArea from "react-native-safe-area-context";
import { BottomSheet, WindowBottomInset } from "./bottom-sheet";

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
    const frame = () => screen.getByTestId("sheet").parent;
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
