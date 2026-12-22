import {
  type FontVariant,
  Text as RNText,
  TextInput as RNTextInput,
  StyleSheet,
  type TextStyle,
} from "react-native";
import { useColorScheme } from "./color-scheme";

// Bare steel, rubber and chalk. No accent colour on purpose: the only bright
// things on screen are plates, and there a colour is a weight. Brass is a PR.
const light = {
  /** The room behind everything. The stage paints it, so screens stay see-through. */
  background: "#CDD3D6",
  text: "#14171A",
  muted: "#49525A",
  /** Raised: sheets, tags. */
  surface: "#E1E5E7",
  /** Pressed in: fields, empty slots. */
  well: "#B7BFC4",
  /** Edges between the two. */
  secondary: "#A8B1B7",
  /** The thing to press: black rubber by day, chalk by night. */
  primary: "#1A1D20",
  onPrimary: "#F2F1EC",
  success: "#14171A",
  done: "#14171A",
  warn: "#E3A23B",
  pr: "#D3A243",
  /** Brass as text. */
  brass: "#6F4A05",
  onBrass: "#1C1505",
  error: "#96160F",
};

export type Colors = typeof light;

const dark: Colors = {
  background: "#17191B",
  text: "#ECEBE6",
  muted: "#9DA5AA",
  surface: "#24282B",
  well: "#0D0E10",
  secondary: "#3A4045",
  primary: "#E9E7E0",
  onPrimary: "#15171A",
  success: "#ECEBE6",
  done: "#ECEBE6",
  warn: "#D08A2B",
  pr: "#DDAE4F",
  brass: "#E8BE67",
  onBrass: "#1C1505",
  error: "#FF9180",
};

export const THEMES = { light, dark };

/** The colours for the system's light or dark setting. */
export function useColors(): Colors {
  return useColorScheme() === "dark" ? dark : light;
}

/** Builds a style sheet for each mode once, and returns a hook that picks the current one. */
export function themedStyles<S extends Parameters<typeof StyleSheet.create>[0]>(
  make: (c: Colors) => S & Parameters<typeof StyleSheet.create>[0],
): () => Readonly<S> {
  const sheets = {
    light: StyleSheet.create(make(light)),
    dark: StyleSheet.create(make(dark)),
  };
  return () => (useColorScheme() === "dark" ? sheets.dark : sheets.light);
}

// Tall and narrow, so a three-digit weight can be huge on a phone and still be read from the floor.
const REGULAR = "BarlowCondensed_600SemiBold";
const HEAVY = "BarlowCondensed_800ExtraBold";
const FIGURES: FontVariant[] = ["tabular-nums"];

/** One file per weight: Android fakes a bold if it's asked for one on top of the file. */
function face(style: TextStyle | undefined): TextStyle {
  const w = style?.fontWeight;
  const heavy = w === "bold" || (w !== undefined && Number(w) >= 700);
  return {
    fontFamily: heavy ? HEAVY : REGULAR,
    fontWeight: "normal",
    fontVariant: style?.fontVariant ?? FIGURES,
  };
}

/** React Native's Text in the theme's colour and lettering. */
export function Text(props: React.ComponentProps<typeof RNText>) {
  const c = useColors();
  const style = StyleSheet.flatten(props.style) as TextStyle | undefined;
  return (
    <RNText
      maxFontSizeMultiplier={1.4}
      {...props}
      style={[{ color: c.text, fontSize: 18 }, style, face(style)]}
    />
  );
}

/** React Native's TextInput in the same lettering. */
export function TextInput(props: React.ComponentProps<typeof RNTextInput>) {
  const c = useColors();
  const style = StyleSheet.flatten(props.style) as TextStyle | undefined;
  return (
    <RNTextInput
      maxFontSizeMultiplier={1.4}
      placeholderTextColor={c.muted}
      selectionColor={c.text}
      cursorColor={c.text}
      {...props}
      style={[{ color: c.text, fontSize: 20 }, style, face(style)]}
    />
  );
}
