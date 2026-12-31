import { View } from "react-native";
import { blend } from "./color-math";
import type { Palette, Scheme } from "./palettes";
import { useColors } from "./theme";

/** A theme in one circle: its page colour, lit from one side by the accent and from the other by `glow`. The layout is T3 Code's. */
export function ThemeOrb({
  palette: p,
  scheme,
  size,
}: {
  palette: Palette;
  scheme: Scheme;
  size: number;
}) {
  const { line } = useColors();
  const [accentAt, glowAt] =
    scheme === "light" ? ["72% 22%", "18% 82%"] : ["28% 78%", "82% 18%"];
  // Fades to a clear version of the same colour. Plain `transparent` is black, which would dirty the edge.
  const light = (at: string, color: string, end: number) =>
    // look-ok gradient: a picture of the theme, with all its colours in one circle
    `radial-gradient(circle at ${at}, ${color}FF 0%, ${color}B8 28%, ${color}00 ${end}%)`;
  const glow = blend(p.accent, p.glow, 0.75);
  return (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: size / 2,
        borderWidth: 1,
        borderColor: line,
        overflow: "hidden",
        backgroundColor: p.background,
        backgroundImage: `${light(accentAt, p.accent, 70)}, ${light(glowAt, glow, 60)}`,
      }}
    />
  );
}
