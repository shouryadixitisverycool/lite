import { useEffect } from "react";
import { useColorScheme as useRNColorScheme } from "react-native";

// Read once on initial load so client-side route changes keep a ?theme=dark|light preview override.
let initialThemeOverride: "light" | "dark" | null | undefined;

function getThemeOverride(): "light" | "dark" | null {
  if (!__DEV__) return null;
  if (initialThemeOverride !== undefined) return initialThemeOverride;
  if (typeof window === "undefined") {
    initialThemeOverride = null;
    return null;
  }
  const param = new URLSearchParams(window.location.search)
    .get("theme")
    ?.trim()
    .toLowerCase();
  initialThemeOverride = param === "dark" || param === "light" ? param : null;
  return initialThemeOverride;
}

export function useColorScheme() {
  const system = useRNColorScheme();
  const override = getThemeOverride();
  return override ?? system;
}

/** Keeps the browser root background and scrollbars aligned with light/dark mode. */
export function useDocumentColorScheme(
  scheme: "light" | "dark",
  background: string,
): void {
  useEffect(() => {
    if (typeof document === "undefined") return;
    document.documentElement.style.colorScheme = scheme;
    document.documentElement.style.backgroundColor = background;
    document.body.style.backgroundColor = background;
  }, [scheme, background]);
}
