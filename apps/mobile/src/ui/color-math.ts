// Colour sums for the themes, on #RRGGBB strings. Pure, so vitest runs it in Node.

const channels = (hex: string) =>
  [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16) / 255) as [
    number,
    number,
    number,
  ];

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
