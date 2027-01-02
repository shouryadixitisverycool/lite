import type { ComponentProps } from "react";
import { useWindowDimensions } from "react-native";
import { Text } from "@/ui/theme";
import { roles } from "@/ui/type";
import { tie } from "./tie";

/** The biggest text already fills a narrow phone, so it grows less than the rest. */
const MAX_SCALE = 1.3;
/** Android cuts off what's outside the line, and a "g" or an "Å" needs this much of it. */
const BIG_LINE = 78 / 64;
/** How wide a letter of the condensed face is, for each point of its size, rounded up. */
const LETTER = 0.52;

/**
 * A page's biggest words. Android stops the letters at `maxFontSizeMultiplier` but lets the line grow, so this scales
 * itself. With `width` it gets as big as its longest word fits.
 */
export function BigText({
  style,
  size = roles.timer.fontSize,
  width,
  children,
  ...props
}: Omit<ComponentProps<typeof Text>, "children"> & {
  children: string;
  size?: number;
  width?: number;
}) {
  const text = tie(children);
  const fontSize = useBigSize(text, size, width);
  return (
    <Text
      role="timer"
      allowFontScaling={false}
      {...props}
      style={[{ fontSize, lineHeight: fontSize * BIG_LINE }, style]}
    >
      {text}
    </Text>
  );
}

/** How many full letters a word is as wide as. */
const lettersIn = (word: string) =>
  [...word].reduce((n, l) => n + (".,:\u00a0".includes(l) ? 0.5 : 1), 0);

function useBigSize(text: string, size: number, width?: number): number {
  const { fontScale } = useWindowDimensions();
  const most = size * Math.min(MAX_SCALE, fontScale);
  if (!width) return most;
  const longest = Math.max(1, ...text.split(/[ \n]+/).map(lettersIn));
  return Math.max(24, Math.min(most, Math.floor(width / (longest * LETTER))));
}
