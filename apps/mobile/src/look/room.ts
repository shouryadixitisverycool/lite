import { useMemo } from "react";
import { mix } from "@/stage/math";
import type { Room } from "@/stage/people";
import { useColorScheme } from "@/ui/color-scheme";
import { useColors } from "@/ui/theme";

/** The app's own page colours, the way the Friends stage in #124 uses them. */
export function usePageRoom(ground?: string): Room {
  const c = useColors();
  const dark = useColorScheme() === "dark";
  const wall = ground ?? c.background;
  return useMemo(
    () => ({
      dark,
      wall,
      floor: mix(wall, c.primary, dark ? 0.11 : 0.06),
      shadow: mix(wall, dark ? "#000000" : c.primary, dark ? 0.7 : 0.2),
      ink: c.primary,
      soft: c.muted,
      pad: c.surface,
      padDown: c.secondary,
      solid: c.primary,
      onSolid: c.onPrimary,
      heatInk: c.accent,
    }),
    [c, dark, wall],
  );
}
