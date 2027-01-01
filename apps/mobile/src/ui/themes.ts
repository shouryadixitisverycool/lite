// What the Appearance screen can choose, and which colours a choice means. Pure, so vitest runs it in Node.
import { blend } from "./color-math";
import { type MaterialColors, materialPalette } from "./material-you";
import { PALETTES, type Palette, type Scheme } from "./palettes";

export type ThemeId = keyof typeof PALETTES | "material-you";
export type ThemeMode = "system" | Scheme;
/** `material` is the docked bar with labels, `one-ui` the floating one. */
export type NavStyle = "material" | "one-ui";

export interface AppearanceChoice {
  mode: ThemeMode;
  /** The theme of each mode, chosen apart. */
  light: ThemeId;
  dark: ThemeId;
  nav: NavStyle;
}

export const DEFAULT_APPEARANCE: AppearanceChoice = {
  mode: "system",
  light: "lite",
  dark: "lite",
  nav: "one-ui",
};

/** Every theme by its name, in the order the screen shows them. */
const NAMES: Record<ThemeId, string> = {
  lite: "Lite",
  "material-you": "Material You",
  grove: "Grove",
  ocean: "Ocean",
  ember: "Ember",
  iris: "Iris",
};

export type SystemPalettes = Record<Scheme, Palette>;

export interface Theme {
  id: ThemeId;
  name: string;
  palettes: Record<Scheme, Palette>;
}

/** Material You only where the system has colours for it. */
export const themesFor = (system: SystemPalettes | null): Theme[] =>
  (Object.keys(NAMES) as ThemeId[]).flatMap((id) => {
    const palettes = id === "material-you" ? system : PALETTES[id];
    return palettes ? [{ id, name: NAMES[id], palettes }] : [];
  });

/** The theme on screen for a choice: Lite for a saved Material You where the system has no colours. */
export const shownTheme = (
  id: ThemeId,
  system: SystemPalettes | null,
): ThemeId => (id === "material-you" && !system ? "lite" : id);

/** The colours of one theme and mode. */
export const paletteOf = (
  id: ThemeId,
  scheme: Scheme,
  system: SystemPalettes | null,
): Palette =>
  (id === "material-you" ? (system ?? PALETTES.lite) : PALETTES[id])[scheme];

export const systemPalettes = (
  colors: Record<Scheme, MaterialColors> | null,
): SystemPalettes | null =>
  colors && {
    light: materialPalette(colors.light, "light"),
    dark: materialPalette(colors.dark, "dark"),
  };

/**
 * The pill of a segmented control, on a `secondary` track. Dark mode has no
 * lighter grey that text reads on, so it's a step from the track toward ink.
 */
export const pillColor = (
  c: Pick<Palette, "surface" | "secondary" | "text">,
  dark: boolean,
): string => (dark ? blend(c.secondary, c.text, 0.2) : c.surface);

const oneOf = <T extends string>(
  value: unknown,
  known: readonly T[],
  fallback: T,
): T => (known.includes(value as T) ? (value as T) : fallback);

/** Reads a saved choice. Anything unknown, such as a theme from a newer app, falls back on its own. */
export function parseAppearance(json: string | null): AppearanceChoice {
  let saved: Partial<Record<keyof AppearanceChoice, unknown>> = {};
  try {
    const value: unknown = JSON.parse(json ?? "{}");
    if (typeof value === "object" && value !== null) saved = value;
  } catch {
    // Unreadable: the defaults.
  }
  const ids = Object.keys(NAMES) as ThemeId[];
  return {
    mode: oneOf(saved.mode, ["system", "light", "dark"], "system"),
    light: oneOf(saved.light, ids, "lite"),
    dark: oneOf(saved.dark, ids, "lite"),
    nav: oneOf(saved.nav, ["material", "one-ui"], DEFAULT_APPEARANCE.nav),
  };
}
