// For render tests: is every colour on screen the current theme's?
import { act, screen } from "@testing-library/react-native";
import { processColor, StyleSheet } from "react-native";
import { changeAppearance } from "./appearance";
import {
  type AppearanceChoice,
  DEFAULT_APPEARANCE,
  paletteOf,
  systemPalettes,
} from "./themes";
import { WALLPAPER } from "./wallpaper-colors";

const LOOKS: [name: string, choice: AppearanceChoice][] = [
  ["Lite, light", { ...DEFAULT_APPEARANCE, mode: "light" }],
  ["Lite, dark", { ...DEFAULT_APPEARANCE, mode: "dark" }],
  ["Ocean, light", { ...DEFAULT_APPEARANCE, mode: "light", light: "ocean" }],
  ["Ocean, dark", { ...DEFAULT_APPEARANCE, mode: "dark", dark: "ocean" }],
  [
    "Material You, light",
    { ...DEFAULT_APPEARANCE, mode: "light", light: "material-you" },
  ],
  [
    "Material You, dark",
    { ...DEFAULT_APPEARANCE, mode: "dark", dark: "material-you" },
  ],
];

type Node = ReturnType<typeof screen.toJSON> | string;

/** Every colour under a node, with the style or prop that has it. */
function colorsUnder(node: Node | Node[], found: Map<string, string>): void {
  if (Array.isArray(node)) {
    for (const child of node) colorsUnder(child, found);
    return;
  }
  if (!node || typeof node === "string") return;
  const props = { ...node.props, ...StyleSheet.flatten(node.props.style) };
  for (const [key, value] of Object.entries(props))
    if (/color$/i.test(key) && typeof value === "string")
      found.set(value, `${node.type} ${key}`);
  colorsUnder((node.children ?? []) as Node[], found);
}

/** Black and see-through ones are shadows and scrims, the same in every theme. */
function isShade(color: string): boolean {
  const argb = processColor(color);
  return (
    typeof argb === "number" && (argb & 0xffffff) === 0 && argb >>> 24 < 255
  );
}

/** Switches the open screen through the themes, and names each colour that isn't the theme's. */
export async function strayColors(): Promise<string[]> {
  const stray: string[] = [];
  for (const [name, choice] of LOOKS) {
    await act(async () => changeAppearance(choice));
    const scheme = choice.mode === "dark" ? "dark" : "light";
    const palette = paletteOf(
      choice[scheme],
      scheme,
      systemPalettes(WALLPAPER),
    );
    const own = new Set(Object.values(palette));
    own.add(`${palette.text}40`); // Selected text on Android.
    const found = new Map<string, string>();
    colorsUnder(screen.toJSON() as Node, found);
    if (!found.has(palette.text)) stray.push(`${name}: nothing is drawn in it`);
    for (const [color, where] of found)
      if (!own.has(color) && !isShade(color))
        stray.push(`${name}: ${where} ${color}`);
  }
  await act(async () => changeAppearance(DEFAULT_APPEARANCE));
  return stray;
}
