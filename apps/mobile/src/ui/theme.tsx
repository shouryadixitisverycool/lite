import {
  Platform,
  Text as RNText,
  StyleSheet,
  type TextStyle,
} from "react-native";
import { useColorScheme } from "./color-scheme";
import { roles, type TextRole, withFace } from "./type";

export { fonts, type TextRole } from "./type";

/** Behind selected text. Android paints it as is, so solid ink would hide the text. iOS fades it, and uses it for the cursor too. */
const selection = (ink: string) =>
  Platform.OS === "android" ? `${ink}40` : ink;

// UI v1 colours, one job each. `secondary` is the spec's `raised`, `text` and `primary` are `ink`, `background` is `bg`.
const light = {
  background: "#F2F2F2",
  surface: "#FFFFFF",
  secondary: "#E4E4E4",
  text: "#111111",
  primary: "#111111",
  selection: selection("#111111"),
  onPrimary: "#F2F2F2",
  muted: "#5F5F5F",
  faint: "#9A9A9A",
  line: "#D4D4D4",
  // Training: work done, progress, and the button that moves you on (docs/UI.md). A fill, never text: 2.6:1 on `bg`.
  accent: "#FF6B1A",
  onAccent: "#111111",
  // Error text only, never a fill.
  error: "#B42318",
};

export type Colors = typeof light;

const dark: Colors = {
  background: "#000000",
  surface: "#141414",
  secondary: "#262626",
  text: "#EFEFEF",
  primary: "#EFEFEF",
  selection: selection("#EFEFEF"),
  onPrimary: "#000000",
  muted: "#A3A3A3",
  faint: "#626262",
  line: "#2A2A2A",
  accent: "#FF7A2E",
  onAccent: "#000000",
  error: "#FF8A80",
};

/** The colours for the system's light or dark setting. */
export function useColors(): Colors {
  return useColorScheme() === "dark" ? dark : light;
}

/**
 * Builds a style sheet for each mode once, and returns a hook that picks the current one.
 * `dark` is there because dark controls are filled with `secondary` where light ones are outlined.
 */
export function themedStyles<S extends Parameters<typeof StyleSheet.create>[0]>(
  make: (
    c: Colors,
    dark: boolean,
  ) => S & Parameters<typeof StyleSheet.create>[0],
): () => Readonly<S> {
  const sheets = {
    light: StyleSheet.create(make(light, false)),
    dark: StyleSheet.create(make(dark, true)),
  };
  return () => (useColorScheme() === "dark" ? sheets.dark : sheets.light);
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
