import { expect, it, jest } from "@jest/globals";
import { fireEvent, render, screen } from "@testing-library/react-native";
import { StyleSheet, Text } from "react-native";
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
  await fireEvent(screen.getByTestId("sheet"), "requestClose");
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
