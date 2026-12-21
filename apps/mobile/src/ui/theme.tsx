import { Text as RNText, StyleSheet } from "react-native";
import { useColorScheme } from "./color-scheme";

// shortcut: Material 3 baseline colours so text reads in both modes. The redesign (item 12) replaces them.
const light = {
  background: "#FEF7FF",
  text: "#1D1B20",
  muted: "#79747E",
  surface: "#F3EDF7",
  secondary: "#E8DEF8",
  primary: "#6750A4",
  onPrimary: "#FFFFFF",
  success: "#2E7D32",
  done: "#C8E6C9",
  warn: "#FFE0B2",
  pr: "#FFE08A",
  error: "#B3261E",
};

export type Colors = typeof light;

const dark: Colors = {
  background: "#141218",
  text: "#E6E0E9",
  muted: "#938F99",
  surface: "#211F26",
  secondary: "#4A4458",
  primary: "#D0BCFF",
  onPrimary: "#381E72",
  success: "#81C784",
  done: "#1E4620",
  warn: "#5C3D10",
  pr: "#5C4A00",
  error: "#F2B8B5",
};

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

/** React Native's Text in the theme's text colour. */
export function Text(props: React.ComponentProps<typeof RNText>) {
  const c = useColors();
  return <RNText {...props} style={[{ color: c.text }, props.style]} />;
}
