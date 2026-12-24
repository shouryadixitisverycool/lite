import { useEffect } from "react";
import { AppState, useColorScheme as useSystemScheme } from "react-native";
import { useAppearance } from "./appearance";
import { applyBackground } from "./appearance-device";
import type { Scheme } from "./palettes";

/** Light or dark, from the Appearance screen or, by default, the system. */
export function useColorScheme(): Scheme {
  const system = useSystemScheme() === "dark" ? "dark" : "light";
  const { mode } = useAppearance();
  return mode === "system" ? system : mode;
}

/** Puts the theme behind the app: on the window here, on the document root on web. */
export function useDocumentColorScheme(
  _scheme: Scheme,
  background: string,
): void {
  useEffect(() => {
    applyBackground(background);
    // Android makes a new window with the activity, and that one starts without it.
    const sub = AppState.addEventListener("change", (s) => {
      if (s === "active") applyBackground(background);
    });
    return () => sub.remove();
  }, [background]);
}
