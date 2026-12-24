// Keeps worked muscles visible on every body, whatever the theme's accent is.
// Bodies keep their own colours, so it's the heat that gives way.
import { hex, mix, type Rgb, toHex } from "./math";

/** How far apart two colours look, from 0 to about 1 (OKLab). */
export function apart(a: Rgb, b: Rgb): number {
  const x = lab(a);
  const y = lab(b);
  return Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]);
}

function lab(c: Rgb): Rgb {
  const [r, g, b] = c.map((v) =>
    v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4,
  ) as Rgb;
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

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
  let found = hot;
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
