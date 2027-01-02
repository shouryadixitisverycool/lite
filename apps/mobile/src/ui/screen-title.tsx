import { Stack } from "expo-router";
import type { ComponentProps } from "react";
import { useWindowDimensions } from "react-native";
import { headerTitleStyle } from "./header-title";

type Options = Extract<
  ComponentProps<typeof Stack.Screen>["options"],
  { title?: string }
>;

/** What the back button and the space around the title take. */
const AROUND = 104;
/** A letter's width for each point of type, a little over the average. */
const LETTER = 0.58;

/** How wide the title can be, with `beside` on its right. */
export const titleRoom = (width: number, beside: number) =>
  width - AROUND - beside;
/** About how wide `text` is at `size`. */
export const titleWidth = (text: string, size: number) =>
  text.length * LETTER * size;

/**
 * A screen's native header title. It grows with the phone's text size as far as
 * it fits on its one line, which can't wrap, and never gets smaller than normal.
 */
export function ScreenTitle({
  title,
  beside = 0,
  ...options
}: Options & {
  title: string;
  /** The width of what's on the right in the header. */
  beside?: number;
}) {
  const { width, fontScale } = useWindowDimensions();
  const size = headerTitleStyle.fontSize;
  const fits =
    size && fontScale > 1
      ? titleRoom(width, beside) / titleWidth(title, size)
      : fontScale;
  return (
    <Stack.Screen
      options={{
        ...options,
        title,
        headerTitleStyle: size
          ? { fontSize: size * Math.min(1, Math.max(1, fits) / fontScale) }
          : headerTitleStyle,
      }}
    />
  );
}
