import { useMemo } from "react";
import { useColorScheme } from "@/ui/color-scheme";
import { useColors } from "@/ui/theme";
import { mix } from "./math";
import type { Room } from "./people";

/** The theme's colours for a stage on `ground`, the page unless something else is behind it. */
export function useRoom(ground?: string): Room {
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
      hot: c.accent,
      hotter: mix(c.accent, "#FFE08A", 0.45),
    }),
    [c, dark, wall],
  );
}
