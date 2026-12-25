// Keeps worked muscles visible on every body, whatever the theme's accent is.
// Bodies keep their own colours, so it's the heat that gives way.
import { apart } from "../ui/color-math";
import { hex, mix, type Rgb, toHex } from "./math";

/** Orange on the sand coat, the closest pair the default theme has, is 0.13. */
export const ENOUGH = 0.125;

const cache = new Map<string, Rgb>();

/**
 * The accent for heat on `body`: as it is when it stands out, or as little
 * lighter as it takes, through the theme's `hotter` and on to white.
 */
export function heatOn(hot: Rgb, hotter: Rgb, body: Rgb): Rgb {
  const key = `${toHex(hot)}${toHex(hotter)}${toHex(body)}`;
  const known = cache.get(key);
  if (known) return known;
  // A copy, since the engine changes its own colours in place.
  let found: Rgb = [...hot];
  for (let t = 0; apart(found, body) < ENOUGH && t < 2; ) {
    t += 0.1;
    found = hex(
      t <= 1
        ? mix(toHex(hot), toHex(hotter), t)
        : mix(toHex(hotter), "#FFFFFF", Math.min(1, t - 1)),
    );
  }
  // Colours move for a moment when the theme changes, and each step is a new key.
  if (cache.size > 200) cache.clear();
  cache.set(key, found);
  return found;
}
