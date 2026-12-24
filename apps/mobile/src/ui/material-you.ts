// Turns Android's wallpaper colours into one of lite's palettes. Pure, so vitest runs it in Node.
import { apart, blend, channels, contrast, readable } from "./color-math";
import type { Palette, Scheme } from "./palettes";

/** The Material 3 colours it needs, by the names expo-router's native module takes. */
export const MATERIAL_ROLES = [
  "primary",
  "onPrimary",
  "tertiary",
  "tertiaryContainer",
  "error",
  "surface",
  "surfaceContainerLowest",
  "surfaceContainer",
  "surfaceContainerHighest",
  "onSurface",
  "onSurfaceVariant",
  "outline",
  "outlineVariant",
] as const;

export type MaterialColors = Record<(typeof MATERIAL_ROLES)[number], string>;

/** How far apart the accent and `muted` have to look: Compare draws your bars in one and your friend's in the other. */
export const SIDES_APART = 0.1;

/** `accent`, moved toward the ground until it stands apart from `muted`. A grey wallpaper makes both the same grey. */
function besideMuted(
  accent: string,
  muted: string,
  grounds: readonly string[],
): string {
  let found = accent;
  for (let t = 0.05; t < 1; t += 0.05) {
    if (apart(channels(found), channels(muted)) >= SIDES_APART) break;
    const next = blend(accent, grounds[0] as string, t);
    if (grounds.some((g) => contrast(next, g) < 3)) break;
    found = next;
  }
  return found;
}

/**
 * Material's own pairs read well, but lite puts them on other grounds, and
 * phone makers change the tones. So each colour moves toward black or white
 * until it reads on everything lite draws it on.
 */
export function materialPalette(m: MaterialColors, scheme: Scheme): Palette {
  const dark = scheme === "dark";
  const background = dark ? m.surface : m.surfaceContainer;
  const surface = dark ? m.surfaceContainer : m.surfaceContainerLowest;
  const secondary = m.surfaceContainerHighest;
  const grounds = [background, surface, secondary];
  const text = readable(m.onSurface, grounds, 7);
  const muted = readable(m.onSurfaceVariant, grounds, 4.5);
  const accent = besideMuted(readable(m.primary, grounds, 3), muted, grounds);
  return {
    background,
    surface,
    secondary,
    text,
    primary: text,
    onPrimary: readable(background, [text], 7),
    muted,
    // Lite's own levels: numbers not logged yet, and less on a disabled button.
    faint: readable(
      readable(m.outline, [background, surface], 2.5),
      [secondary],
      2.15,
    ),
    line: m.outlineVariant,
    accent,
    onAccent: readable(m.onPrimary, [accent], 4.5),
    glow: dark ? m.tertiary : m.tertiaryContainer,
    error: readable(m.error, grounds, 4.5),
  };
}
