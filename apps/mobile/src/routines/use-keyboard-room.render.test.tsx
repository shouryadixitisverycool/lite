import { afterEach, expect, it, jest } from "@jest/globals";
import { act, renderHook } from "expo-router/testing-library";
import {
  type HostInstance,
  Keyboard,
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

const setup = async (field: HostInstance | null, paused = false) => {
  jest
    .spyOn(TextInput.State, "currentlyFocusedInput")
    .mockReturnValue(field as never);
  const scrollTo = jest.fn();
  const scroll = { current: { scrollTo } as unknown as ScrollViewInstance };
  const { result } = await renderHook(() => useKeyboardRoom(scroll, paused));
  // The list shows y 80 to 380 once the keyboard is up, scrolled to 500.
  result.current.frame.current = box(80, 300);
  result.current.onScroll({
    nativeEvent: { contentOffset: { x: 0, y: 500 } },
  } as never);
  return { room: result.current, scrollTo };
};

it("scrolls a field the keyboard covers to just above it", async () => {
  const { room, scrollTo } = await setup(box(400, 48));
  room.reveal();
  // The field ends at 448, which is 68 under the edge. 16 more is the margin.
  expect(scrollTo).toHaveBeenCalledWith({ y: 584 });
});

it("scrolls back up to a field above the list's top edge", async () => {
  const { room, scrollTo } = await setup(box(60, 48));
  room.reveal();
  expect(scrollTo).toHaveBeenCalledWith({ y: 464 });
});

it("forgets the old position when the list mounts again", async () => {
  const { room, scrollTo } = await setup(box(400, 48));
  room.reset();
  room.reveal();
  expect(scrollTo).toHaveBeenCalledWith({ y: 84 });
});

it("follows a field that grows, but not a change elsewhere in the list", async () => {
  let height = 48;
  const field = {
    measureInWindow: (
      done: (x: number, y: number, w: number, h: number) => void,
    ) => done(0, 316, 300, height),
  } as unknown as HostInstance;
  const { room, scrollTo } = await setup(field);
  room.reveal();
  expect(scrollTo).not.toHaveBeenCalled();
  height = 68;
  room.onContentSizeChange();
  expect(scrollTo).toHaveBeenCalledWith({ y: 520 });
  room.onContentSizeChange();
  expect(scrollTo).toHaveBeenCalledTimes(1);
});

it("scrolls when the keyboard opens", async () => {
  const add = jest.spyOn(Keyboard, "addListener");
  const { scrollTo } = await setup(box(400, 48));
  const shown = add.mock.calls.find(([event]) => event === "keyboardDidShow");
  await act(async () => shown?.[1]({} as never));
  expect(scrollTo).toHaveBeenCalledWith({ y: 584 });
});

it("leaves the list alone for a field in a sheet over it", async () => {
  const { room, scrollTo } = await setup(box(400, 48), true);
  room.reveal();
  expect(scrollTo).not.toHaveBeenCalled();
});

it("leaves the list alone when the field shows, or when none has focus", async () => {
  for (const field of [box(200, 48), null]) {
    const { room, scrollTo } = await setup(field);
    room.reveal();
    expect(scrollTo).not.toHaveBeenCalled();
  }
});
