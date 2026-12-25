import type { MaterialColors } from "./material-you";
import type { Scheme } from "./palettes";

/** The colours the system makes from the wallpaper, or null where it makes none. */
export function readSystemColors(): Record<Scheme, MaterialColors> | null;
