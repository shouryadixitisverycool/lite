import {
  PaintStyle,
  type SkCanvas,
  Skia,
  type SkPaint,
  type SkPathBuilder,
} from "@shopify/react-native-skia";
import { GROUPS, HUES } from "@/space/muscles";
import type { Colors } from "@/ui/theme";

/** Paints for one hue, made once and reused every frame. */
export interface Brush {
  front: SkPaint;
  top: SkPaint;
  side: SkPaint;
  /** Hollow: planned, not done. */
  line: SkPaint;
}

const fill = (color: string) => {
  const p = Skia.Paint();
  p.setColor(Skia.Color(color));
  p.setAntiAlias(true);
  return p;
};
export const stroke = (color: string, width: number) => {
  const p = fill(color);
  p.setStyle(PaintStyle.Stroke);
  p.setStrokeWidth(width);
  return p;
};

/** How many steps there are between a solid block and one lost in the air. */
export const HAZE = 10;

/** `hex` with `t` of the air mixed in. Opaque, so far blocks never show through each other. */
function mix(hex: string, air: string, t: number): string {
  const at = (h: string, i: number) => Number.parseInt(h.slice(i, i + 2), 16);
  return `#${[1, 3, 5]
    .map((i) =>
      Math.round(at(hex, i) * (1 - t) + at(air, i) * t)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
}

export interface Brushes {
  hues: Brush[];
  /** `hazy[h][g]`: hue `g` with `h / HAZE` of the air in front of it. */
  hazy: Pick<Brush, "front" | "top" | "side">[][];
  cap: SkPaint;
  capEdge: SkPaint;
  ink: SkPaint;
  inkLine: SkPaint;
  muted: SkPaint;
  mutedLine: SkPaint;
  floor: SkPaint;
  floorLine: SkPaint;
  air: SkPaint;
}

export function makeBrushes(c: Colors): Brushes {
  return {
    hues: GROUPS.map((g) => ({
      front: fill(HUES[g].front),
      top: fill(HUES[g].top),
      side: fill(HUES[g].side),
      line: stroke(HUES[g].front, 2),
    })),
    hazy: Array.from({ length: HAZE + 1 }, (_, h) =>
      GROUPS.map((g) => ({
        front: fill(mix(HUES[g].front, c.background, h / HAZE)),
        top: fill(mix(HUES[g].top, c.background, h / HAZE)),
        side: fill(mix(HUES[g].side, c.background, h / HAZE)),
      })),
    ),
    cap: fill(c.pr),
    capEdge: fill("#B9C8CE"),
    ink: fill(c.text),
    inkLine: stroke(c.text, 2),
    muted: fill(c.muted),
    mutedLine: stroke(c.muted, 1.5),
    floor: fill(c.floor),
    floorLine: stroke(c.secondary, 1.5),
    air: fill(c.background),
  };
}

export function quad(
  b: SkPathBuilder,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  x3: number,
  y3: number,
  x4: number,
  y4: number,
) {
  "worklet";
  b.moveTo(x1, y1).lineTo(x2, y2).lineTo(x3, y3).lineTo(x4, y4).close();
}

/** Where the eye is, and how deep a block goes (0 flat, 0.1 a tenth of the way to the eye line). */
export interface Eye {
  x: number;
  y: number;
  k: number;
}

/**
 * One block in one-point perspective: the face toward you is a plain
 * rectangle, and whichever of its sides the eye can see runs back toward the
 * vanishing point.
 */
export function drawBox(
  canvas: SkCanvas,
  left: number,
  top: number,
  w: number,
  h: number,
  eye: Eye,
  brush: Pick<Brush, "front" | "top" | "side">,
) {
  "worklet";
  const right = left + w;
  const bottom = top + h;
  const bx = (x: number) => x + (eye.x - x) * eye.k;
  const by = (y: number) => y + (eye.y - y) * eye.k;
  if (eye.k > 0) {
    if (right < eye.x || left > eye.x) {
      const x = right < eye.x ? right : left;
      const side = Skia.PathBuilder.Make();
      quad(side, x, top, bx(x), by(top), bx(x), by(bottom), x, bottom);
      canvas.drawPath(side.build(), brush.side);
    }
    if (top > eye.y) {
      const lid = Skia.PathBuilder.Make();
      quad(lid, left, top, bx(left), by(top), bx(right), by(top), right, top);
      canvas.drawPath(lid.build(), brush.top);
    }
  }
  canvas.drawRect(Skia.XYWHRect(left, top, w, h), brush.front);
}
