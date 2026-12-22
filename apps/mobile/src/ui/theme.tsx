import { Text as RNText, StyleSheet, type TextStyle } from "react-native";
import { useColorScheme } from "./color-scheme";

// Colour belongs to blocks. Everything else is ink on air, so a hue always
// means a muscle group (space/muscles.ts) and never "this is a button".
// The air is tinted, not white or black: far things fade into it, which is
// how the space shows distance.
const light = {
  /** The air: the screen's background, and what far things fade into. */
  background: "#DCE5E8",
  /** The ground blocks stand on, a step darker than the air. */
  floor: "#C6D3D8",
  text: "#13232C",
  muted: "#4F646F",
  surface: "#CEDADE",
  secondary: "#B9C8CE",
  /** Ink. The one thing to press on a screen is the darkest thing on it. */
  primary: "#13232C",
  onPrimary: "#F2F6F7",
  success: "#1F7A45",
  done: "#A9D3B5",
  warn: "#F2C48B",
  /** A record's cap. White is the brightest thing the space has. */
  pr: "#FFFFFF",
  error: "#A32A1C",
};

export type Colors = typeof light;

const dark: Colors = {
  background: "#1A2E38",
  floor: "#122129",
  text: "#EDF3F2",
  muted: "#9FB3BC",
  surface: "#243B47",
  secondary: "#33505E",
  primary: "#EDF3F2",
  onPrimary: "#13232C",
  success: "#7CCB95",
  done: "#2C5A44",
  warn: "#7A5422",
  pr: "#FFFFFF",
  error: "#FFA394",
};

export const palettes = { light, dark };

export function useIsDark(): boolean {
  return useColorScheme() === "dark";
}

/** The colours for the system's light or dark setting. */
export function useColors(): Colors {
  return useIsDark() ? dark : light;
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

// Barlow Condensed comes from road signs: numbers you read at a glance, from
// a distance, and narrow enough that "102.5" fills a phone's width. Android
// picks a custom font's weight by family name, so the name carries it.
const FAMILY = {
  regular: "BarlowCondensed_500Medium",
  bold: "BarlowCondensed_600SemiBold",
  heavy: "BarlowCondensed_800ExtraBold",
};

export function fontFor(weight: TextStyle["fontWeight"]): string {
  const w =
    weight === "bold" ? 700 : weight === "normal" ? 400 : Number(weight ?? 400);
  if (w >= 750) return FAMILY.heavy;
  if (w >= 550) return FAMILY.bold;
  return FAMILY.regular;
}

/** Style for a TextInput or Animated.Text, which don't go through `Text`. */
export const type = (
  fontSize: number,
  weight: TextStyle["fontWeight"] = "500",
): TextStyle => ({ fontSize, fontFamily: fontFor(weight) });

/** React Native's Text in the app's type and ink. */
export function Text(props: React.ComponentProps<typeof RNText>) {
  const c = useColors();
  const flat = StyleSheet.flatten(props.style) ?? {};
  return (
    <RNText
      maxFontSizeMultiplier={1.4}
      {...props}
      style={[
        { color: c.text, fontSize: 18 },
        props.style,
        { fontFamily: fontFor(flat.fontWeight), fontWeight: undefined },
      ]}
    />
  );
}
