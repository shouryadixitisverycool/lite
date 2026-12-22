import { afterEach, expect, it, jest } from "@jest/globals";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react-native";
import { AccessibilityInfo, Animated, StyleSheet, Text } from "react-native";
import { Haptic } from "./haptic";
import { Pop, Pressable } from "./pressable";

const { timing, spring } = Animated;

afterEach(async () => {
  await cleanup();
  jest.restoreAllMocks();
  jest.useRealTimers();
});

/** Renders with the system's reduced motion setting on or off. */
async function show(
  element: Parameters<typeof render>[0],
  reduceMotion = false,
) {
  jest.useFakeTimers();
  // Jest has no native driver, so the values run in JS here.
  jest
    .spyOn(Animated, "timing")
    .mockImplementation((value, config) =>
      timing(value, { ...config, useNativeDriver: false }),
    );
  jest
    .spyOn(Animated, "spring")
    .mockImplementation((value, config) =>
      spring(value, { ...config, useNativeDriver: false }),
    );
  jest
    .spyOn(AccessibilityInfo, "isReduceMotionEnabled")
    .mockResolvedValue(reduceMotion);
  const view = await render(element);
  await act(async () => {});
  return view;
}
const settle = () => act(() => jest.advanceTimersByTimeAsync(200));
const look = (id = "it") => {
  const { opacity, transform } = StyleSheet.flatten(
    screen.getByTestId(id).props.style,
  );
  return { opacity, scale: transform?.[0]?.scale ?? 1 };
};

it("dims and shrinks as the finger lands, before the tap", async () => {
  const onPress = jest.fn();
  await show(
    <Pressable testID="it" onPress={onPress}>
      <Text>Go</Text>
    </Pressable>,
  );
  expect(look()).toEqual({ opacity: 1, scale: 1 });
  await fireEvent(screen.getByTestId("it"), "pressIn");
  await settle();
  expect(look()).toEqual({ opacity: 0.7, scale: 0.97 });
  expect(onPress).not.toHaveBeenCalled();
});

it("only dims a row, and only dims anything with reduced motion on", async () => {
  await show(
    <Pressable testID="it" feedback="dim" onPress={() => {}}>
      <Text>Row</Text>
    </Pressable>,
  );
  await fireEvent(screen.getByTestId("it"), "pressIn");
  await settle();
  expect(look()).toEqual({ opacity: 0.7, scale: 1 });
  await cleanup();

  await show(
    <Pressable testID="it" onPress={() => {}}>
      <Text>Go</Text>
    </Pressable>,
    true,
  );
  await fireEvent(screen.getByTestId("it"), "pressIn");
  await settle();
  expect(look()).toEqual({ opacity: 0.7, scale: 1 });
});

it("keeps a disabled look's own opacity", async () => {
  await show(
    <Pressable testID="it" style={{ opacity: 0.4 }} onPress={() => {}}>
      <Text>Off</Text>
    </Pressable>,
  );
  expect(look().opacity).toBe(0.4);
});

it("plays its haptic on the tap, not on press-in, and nothing by default", async () => {
  const tap = jest.spyOn(Haptic, "tap");
  await show(
    <>
      <Pressable testID="button" haptic="tap" onPress={() => {}}>
        <Text>Go</Text>
      </Pressable>
      <Pressable testID="link" onPress={() => {}}>
        <Text>Open</Text>
      </Pressable>
    </>,
  );
  await fireEvent(screen.getByTestId("button"), "pressIn");
  expect(tap).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByTestId("button"));
  expect(tap).toHaveBeenCalledTimes(1);
  await fireEvent.press(screen.getByTestId("link"));
  expect(tap).toHaveBeenCalledTimes(1);
});

const popScale = () =>
  StyleSheet.flatten(screen.getByTestId("child").parent?.props.style)
    .transform[0].scale;
const pop = (when: boolean) => (
  <Pop when={when}>
    <Text testID="child">✓</Text>
  </Pop>
);

it("pops when it turns true, and stays still on mount or with reduced motion", async () => {
  const view = await show(pop(true));
  await act(() => jest.advanceTimersByTimeAsync(60));
  expect(popScale()).toBe(1);
  await view.rerender(pop(false));
  await view.rerender(pop(true));
  await act(() => jest.advanceTimersByTimeAsync(60));
  expect(popScale()).toBeGreaterThan(1);
  await cleanup();

  const still = await show(pop(false), true);
  await still.rerender(pop(true));
  await act(() => jest.advanceTimersByTimeAsync(60));
  expect(popScale()).toBe(1);
});
