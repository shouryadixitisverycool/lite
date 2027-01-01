// For render tests: is every colour on screen the current theme's, and does the text read on it?
import { act, screen } from "@testing-library/react-native";
import { processColor, StyleSheet } from "react-native";
import { changeAppearance } from "./appearance";
import { contrast } from "./color-math";
import { ICON_FONT } from "./icon-glyphs";
import {
  DEFAULT_APPEARANCE,
  pillColor,
  systemPalettes,
  themesFor,
} from "./themes";
import { WALLPAPER } from "./wallpaper-colors";

const SYSTEM = systemPalettes(WALLPAPER);

// The bar stays as the test has it.
const { nav: _, ...COLOURS } = DEFAULT_APPEARANCE;

const LOOKS = themesFor(SYSTEM).flatMap(({ id, name, palettes }) =>
  (["light", "dark"] as const).map((mode) => ({
    name: `${name}, ${mode}`,
    mode,
    choice: { ...COLOURS, mode, [mode]: id },
    palette: palettes[mode],
  })),
);

type Node = ReturnType<typeof screen.toJSON> | string;

/** A screen with another one over it. */
const isCovered = (node: Exclude<Node, string | null>) =>
  node.type === "RNSScreen" && node.props["aria-hidden"] === true;

/** Every colour under a node, with the style or prop that has it. */
function colorsUnder(node: Node | Node[], found: Map<string, string>): void {
  if (Array.isArray(node)) {
    for (const child of node) colorsUnder(child, found);
    return;
  }
  if (!node || typeof node === "string" || isCovered(node)) return;
  const props = { ...node.props, ...StyleSheet.flatten(node.props.style) };
  for (const [key, value] of Object.entries(props))
    if (/color$/i.test(key) && typeof value === "string")
      found.set(value, `${node.type} ${key}`);
  colorsUnder((node.children ?? []) as Node[], found);
}

/** Each text with the colour it's in and the solid one behind it. */
interface Written {
  text: string;
  color: string;
  ground: string;
  icon: boolean;
}

function textUnder(
  node: Node | Node[],
  at: Omit<Written, "text">,
  found: Written[],
): void {
  if (Array.isArray(node)) {
    for (const child of node) textUnder(child, at, found);
    return;
  }
  if (node === null) return;
  if (typeof node === "string") {
    if (node.trim()) found.push({ ...at, text: node });
    return;
  }
  if (isCovered(node)) return;
  const style = StyleSheet.flatten(node.props.style) ?? {};
  const own = { ...at };
  if (/^#[0-9a-f]{6}$/i.test(String(style.backgroundColor)))
    own.ground = style.backgroundColor;
  if (typeof style.color === "string") own.color = style.color;
  if (style.fontFamily) own.icon = style.fontFamily === ICON_FONT;
  textUnder((node.children ?? []) as Node[], own, found);
}

/** Black and see-through ones are shadows and scrims, the same in every theme. */
function isShade(color: string): boolean {
  const argb = processColor(color);
  return (
    typeof argb === "number" && (argb & 0xffffff) === 0 && argb >>> 24 < 255
  );
}

/**
 * Switches the open screen through the themes. Names each colour that isn't the
 * theme's, and each text too close to what's behind it. `faint` is quiet on
 * purpose, and `themes.test.ts` has its limits for the grounds it's meant for.
 */
export async function themeFaults(): Promise<string[]> {
  const faults: string[] = [];
  for (const { name, mode, choice, palette } of LOOKS) {
    await act(async () => changeAppearance(choice));
    const quiet = [palette.background, palette.surface, palette.secondary];
    const own = new Set(Object.values(palette));
    own.add(`${palette.text}40`); // Selected text on Android.
    own.add(pillColor(palette, mode === "dark"));
    const found = new Map<string, string>();
    colorsUnder(screen.toJSON() as Node, found);
    // Zen has only `onAccent` when the accent covers the screen.
    if (!found.has(palette.text) && !found.has(palette.onAccent))
      faults.push(`${name}: nothing is drawn in it`);
    for (const [color, where] of found)
      if (!own.has(color) && !isShade(color))
        faults.push(`${name}: ${where} ${color}`);
    const written: Written[] = [];
    textUnder(
      screen.toJSON() as Node,
      { color: palette.text, ground: palette.background, icon: false },
      written,
    );
    for (const { text, color, ground, icon } of written) {
      if (color === palette.faint && quiet.includes(ground)) continue;
      const ratio = contrast(color, ground);
      // Not `<`, which a colour that can't be measured would pass.
      if (!(ratio >= (icon ? 3 : 4.5)))
        faults.push(`${name}: "${text}" is ${ratio.toFixed(1)} on ${ground}`);
    }
  }
  await act(async () => changeAppearance(DEFAULT_APPEARANCE));
  return faults;
}
