import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { glyphs, ICON_FONT } from "./icon-glyphs";

/** The code points a font draws, from its format 4 `cmap` table. */
function codePoints(font: Buffer): Set<number> {
  const tables = Array.from({ length: font.readUInt16BE(4) }, (_, i) =>
    font.subarray(12 + i * 16, 28 + i * 16),
  );
  const cmap = tables.find((t) => t.toString("latin1", 0, 4) === "cmap");
  if (!cmap) throw new Error("no cmap");
  const start = cmap.readUInt32BE(8);
  const table = start + font.readUInt32BE(start + 8);
  if (font.readUInt16BE(table) !== 4) throw new Error("not format 4");
  const size = font.readUInt16BE(table + 6);
  const found = new Set<number>();
  for (let i = 0; i < size; i += 2) {
    const last = font.readUInt16BE(table + 14 + i);
    const first = font.readUInt16BE(table + 16 + size + i);
    for (let code = first; code <= last && code !== 0xffff; code++)
      found.add(code);
  }
  return found;
}

describe("the icon font", () => {
  it("holds the listed icons and no others", () => {
    const font = readFileSync(
      new URL(`../../assets/fonts/${ICON_FONT}.ttf`, import.meta.url),
    );
    expect(codePoints(font)).toEqual(new Set(Object.values(glyphs)));
  });
});
