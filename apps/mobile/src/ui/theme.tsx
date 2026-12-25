import {
  Platform,
  Text as RNText,
  StyleSheet,
  type TextStyle,
} from "react-native";
import { useAppearance } from "./appearance";
import { useColorScheme } from "./color-scheme";
import type { Palette } from "./palettes";
import { paletteOf } from "./themes";
import { roles, type TextRole, withFace } from "./type";

export { fonts, type TextRole } from "./type";

/** Behind selected text. Android paints it as is, so solid ink would hide the text. iOS fades it, and uses it for the cursor too. */
const selection = (ink: string) =>
  Platform.OS === "android" ? `${ink}40` : ink;

export type Colors = Palette & { selection: string };

/** One object per theme and mode, so a style sheet can be kept for each. */
const colorsOf = new WeakMap<Palette, Colors>();

function toColors(palette: Palette): Colors {
  const known = colorsOf.get(palette);
  if (known) return known;
  const colors = { ...palette, selection: selection(palette.text) };
  colorsOf.set(palette, colors);
  return colors;
}

/** The chosen theme's colours for the current mode. */
export function useColors(): Colors {
  const scheme = useColorScheme();
  const appearance = useAppearance();
  return toColors(paletteOf(appearance[scheme], scheme, appearance.system));
}

/**
 * Returns a hook that gives the style sheet for the current theme and mode.
 * It builds each sheet the first time something shows in it, and keeps it.
 * `dark` is there because dark controls are filled with `secondary` where light ones are outlined.
 */
export function themedStyles<S extends Parameters<typeof StyleSheet.create>[0]>(
  make: (
    c: Colors,
    dark: boolean,
  ) => S & Parameters<typeof StyleSheet.create>[0],
): () => Readonly<S> {
  // Light and dark never share a Colors, so it stands for the mode too.
  const sheets = new WeakMap<Colors, Readonly<S>>();
  return () => {
    const dark = useColorScheme() === "dark";
    const c = useColors();
    const known = sheets.get(c);
    if (known) return known;
    const sheet = StyleSheet.create(make(c, dark));
    sheets.set(c, sheet);
    return sheet;
  };
}

/**
 * React Native's Text in Archivo and the theme's text colour. `role` sets the
 * face and size from the spec, and `style` still wins. Digits are always tabular.
 * It replaces React Native's ARIA `role` prop, so use `accessibilityRole` for that.
 */
export function Text({
  role = "body",
  style,
  ...props
}: Omit<React.ComponentProps<typeof RNText>, "role"> & { role?: TextRole }) {
  const c = useColors();
  const quiet = role === "small" || role === "minimum";
  const flat = StyleSheet.flatten([
    roles[role],
    { color: quiet ? c.muted : c.text, fontVariant: ["tabular-nums"] },
    style,
  ]) as TextStyle;
  return (
    <RNText
      // Readouts and the timer cap system font scaling so the deck stays on screen.
      maxFontSizeMultiplier={
        role === "readout" || role === "timer" ? 1.2 : undefined
      }
      {...props}
      style={withFace(flat)}
    />
  );
}
