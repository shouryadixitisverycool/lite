import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { fireEvent, render, screen } from "@testing-library/react-native";
import { StyleSheet, TextInput } from "react-native";
import { TitleInput } from "./components";

jest.mock("expo-sqlite/kv-store", () => ({
  __esModule: true,
  default: { getItemSync: () => null, setItemSync: () => {} },
}));
jest.mock("@/ui/system-colors", () => ({
  readSystemColors: () => require("@/ui/wallpaper-colors").WALLPAPER,
}));

const LONG = "Made-up session with a long name";
const OTHER = "Another made-up session, also long";

// Jest has no Android text field, so nothing here shows the scrolling itself.
// These check when the title asks for its start, and that it never does while
// someone is typing.
const { setSelection, isFocused } = (
  TextInput as unknown as {
    prototype: {
      setSelection: jest.Mock<(start: number, end: number) => void>;
      isFocused: jest.Mock<() => boolean>;
    };
  }
).prototype;
const title = () => screen.getByLabelText("Workout title");
const sizeChanged = () =>
  fireEvent(title(), "contentSizeChange", {
    nativeEvent: { contentSize: { width: 900, height: 40 } },
  });
const onCommit = jest.fn<(title: string) => Promise<boolean>>(async () => true);
const show = (value = LONG) => <TitleInput value={value} onCommit={onCommit} />;

describe("TitleInput", () => {
  beforeEach(() => {
    setSelection.mockClear();
    onCommit.mockClear();
    isFocused.mockReset();
  });

  it("goes to its start once Android has laid out the text", async () => {
    await render(show());
    setSelection.mockClear();
    await sizeChanged();
    expect(setSelection.mock.calls).toEqual([[0, 0]]);
  });

  it("leaves the cursor alone from a tap to the blur, also on a second tap", async () => {
    await render(show());
    for (const text of [`${LONG} A`, `${LONG} AB`]) {
      setSelection.mockClear();
      await fireEvent(title(), "focus");
      await fireEvent.changeText(title(), text);
      await sizeChanged();
      expect(title().props.value).toBe(text);
      expect(setSelection).not.toHaveBeenCalled();
      // The prop would move a tapped cursor back to the start.
      expect(title().props.selection).toBeUndefined();

      await fireEvent(title(), "blur");
      expect(onCommit).toHaveBeenLastCalledWith(text);
      expect(setSelection).toHaveBeenLastCalledWith(0, 0);
      await screen.rerender(show(text));
    }
  });

  it("leaves a tapped cursor alone before the focus has rendered", async () => {
    await render(show());
    setSelection.mockClear();
    isFocused.mockReturnValueOnce(true);
    await sizeChanged();
    expect(setSelection).not.toHaveBeenCalled();
  });

  it("ends a long title in an ellipsis until you tap it", async () => {
    await render(show());
    const cover = () =>
      screen.queryByText(LONG, { includeHiddenElements: true });
    const field = () => StyleSheet.flatten(title().props.style);
    expect(cover()?.props.numberOfLines).toBe(1);
    // Android draws a transparent colour as black, and at 0 the field takes no taps on iOS.
    expect(field().color).not.toBe("transparent");
    expect(field().opacity).toBeGreaterThan(0.01);
    expect(field().opacity).toBeLessThan(0.02);
    // A screen reader has only the field.
    expect(screen.queryByText(LONG)).toBeNull();
    await fireEvent(title(), "focus");
    expect(cover()).toBeNull();
    expect(field().opacity).toBeUndefined();
    await fireEvent(title(), "blur");
    expect(cover()).toBeTruthy();
  });

  it("keeps Android's spelling popup away", async () => {
    await render(show("LegsQ"));
    expect(title().props.autoCorrect).toBe(false);
  });

  it("shows the start of a rename from another device", async () => {
    await render(show());
    setSelection.mockClear();
    await screen.rerender(show(OTHER));
    expect(title().props.value).toBe(OTHER);
    expect(setSelection).toHaveBeenLastCalledWith(0, 0);
  });

  it("keeps the cursor when a rename arrives during typing", async () => {
    await render(show());
    await fireEvent(title(), "focus");
    await fireEvent.changeText(title(), "Typing");
    setSelection.mockClear();
    await screen.rerender(show(OTHER));
    expect(title().props.value).toBe("Typing");
    expect(setSelection).not.toHaveBeenCalled();
  });

  it("shows the start of the saved title after a blank one", async () => {
    await render(show());
    await fireEvent(title(), "focus");
    await fireEvent.changeText(title(), " ");
    setSelection.mockClear();
    await fireEvent(title(), "blur");
    expect(title().props.value).toBe(LONG);
    expect(onCommit).not.toHaveBeenCalled();
    expect(setSelection).toHaveBeenLastCalledWith(0, 0);
  });
});
