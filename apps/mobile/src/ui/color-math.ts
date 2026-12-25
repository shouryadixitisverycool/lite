// Colour sums for the themes, on #RRGGBB strings. Pure, so vitest runs it in Node.

/** Red, green and blue, from 0 to 1. */
type Channels = [number, number, number];

export const channels = (hex: string) =>
  [1, 3, 5].map(
    (i) => Number.parseInt(hex.slice(i, i + 2), 16) / 255,
  ) as Channels;

/** `t` of the way from one colour to another. */
export function blend(from: string, to: string, t: number): string {
  const b = channels(to);
  const mixed = channels(from).map((a, i) =>
    Math.round(255 * (a + ((b[i] as number) - a) * t))
      .toString(16)
      .padStart(2, "0"),
  );
  return `#${mixed.join("").toUpperCase()}`;
}

function luminance(hex: string): number {
  const [r, g, b] = channels(hex).map((v) =>
    v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4,
  ) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast, from 1 to 21. */
export function contrast(a: string, b: string): number {
  const x = luminance(a);
  const y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

/** How far apart two colours look, from 0 to about 1 (OKLab). */
export function apart(a: Channels, b: Channels): number {
  const x = lab(a);
  const y = lab(b);
  return Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]);
}

function lab(c: Channels): Channels {
  const [r, g, b] = c.map((v) =>
    v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4,
  ) as Channels;
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

/** Black or white, whichever reads better on `fill`. */
export const inkOn = (fill: string): "#000000" | "#FFFFFF" =>
  contrast("#000000", fill) >= contrast("#FFFFFF", fill)
    ? "#000000"
    : "#FFFFFF";

/**
 * `color`, moved toward black or white by as little as it takes to reach
 * `ratio` on every one of `grounds`. Unchanged when it already does.
 */
export function readable(
  color: string,
  grounds: readonly string[],
  ratio: number,
): string {
  const worst = (c: string) => Math.min(...grounds.map((g) => contrast(c, g)));
  if (worst(color) >= ratio) return color;
  const end = worst("#000000") >= worst("#FFFFFF") ? "#000000" : "#FFFFFF";
  for (let t = 0.05; t < 1; t += 0.05) {
    const moved = blend(color, end, t);
    if (worst(moved) >= ratio) return moved;
  }
  return end;
}
