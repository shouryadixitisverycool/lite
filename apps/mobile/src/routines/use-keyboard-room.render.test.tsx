import { afterEach, expect, it, jest } from "@jest/globals";
import { renderHook } from "expo-router/testing-library";
import {
  type HostInstance,
  type ScrollViewInstance,
  TextInput,
} from "react-native";
import { useKeyboardRoom } from "./use-keyboard-room";

/** Something on screen from `top`, `height` tall. */
const box = (top: number, height: number) =>
  ({
    measureInWindow: (
      done: (x: number, y: number, w: number, h: number) => void,
    ) => done(0, top, 300, height),
  }) as unknown as HostInstance;

afterEach(() => {
  jest.restoreAllMocks();
});

const setup = async (field: HostInstance | null) => {
  jest
    .spyOn(TextInput.State, "currentlyFocusedInput")
    .mockReturnValue(field as never);
  const scrollTo = jest.fn();
  const scroll = { current: { scrollTo } as unknown as ScrollViewInstance };
  const { result } = await renderHook(() => useKeyboardRoom(scroll));
  // The list shows y 80 to 380 once the keyboard is up, scrolled to 500.
  result.current.frame.current = box(80, 300);
  result.current.onScroll({
    nativeEvent: { contentOffset: { x: 0, y: 500 } },
  } as never);
  result.current.onLayout();
  return scrollTo;
};

it("scrolls a field the keyboard covers to just above it", async () => {
  // The field ends at 448, which is 68 under the edge. 16 more is the margin.
  expect(await setup(box(400, 48))).toHaveBeenCalledWith({ y: 584 });
});

it("leaves the list alone when the field shows, or when none has focus", async () => {
  expect(await setup(box(200, 48))).not.toHaveBeenCalled();
  expect(await setup(null)).not.toHaveBeenCalled();
});
