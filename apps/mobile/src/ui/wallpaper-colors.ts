// For render tests. Apart from `theme-check.ts`, which loads the module this is mocked into.
import type { MaterialColors } from "./material-you";
import type { Scheme } from "./palettes";

/** Material You's colours from a green wallpaper, for a mock of `system-colors`. */
export const WALLPAPER: Record<Scheme, MaterialColors> = {
  light: {
    primary: "#3B6939",
    onPrimary: "#FFFFFF",
    tertiary: "#38656A",
    tertiaryContainer: "#BCEBF0",
    error: "#BA1A1A",
    surface: "#F7FBF1",
    surfaceContainerLowest: "#FFFFFF",
    surfaceContainer: "#ECEFE6",
    surfaceContainerHighest: "#E0E4DB",
    onSurface: "#191D17",
    onSurfaceVariant: "#424940",
    outline: "#72796F",
    outlineVariant: "#C2C9BD",
  },
  dark: {
    primary: "#A1D39A",
    onPrimary: "#0A390F",
    tertiary: "#A0CFD4",
    tertiaryContainer: "#1F4D52",
    error: "#FFB4AB",
    surface: "#10140F",
    surfaceContainerLowest: "#0B0F0A",
    surfaceContainer: "#1D211B",
    surfaceContainerHighest: "#323630",
    onSurface: "#E0E4DB",
    onSurfaceVariant: "#C2C9BD",
    outline: "#8C9388",
    outlineVariant: "#424940",
  },
};
