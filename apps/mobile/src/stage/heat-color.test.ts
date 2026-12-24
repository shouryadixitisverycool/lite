import { describe, expect, it } from "vitest";
import { apart } from "../ui/color-math";
import { PALETTES } from "../ui/palettes";
import { ENOUGH, heatOn } from "./heat-color";
import { hex, mix } from "./math";
import { castCrew } from "./people";

/** One of every coat. */
const bodies = [
  ...castCrew(
    "a",
    Array.from({ length: 7 }, (_, i) => `b${i}`),
  ).values(),
];

const roomOf = (p: { accent: string; glow: string }) => ({
  hot: hex(p.accent),
  hotter: hex(mix(p.accent, p.glow, 0.45)),
});

describe("the colour of a worked muscle", () => {
  it("shows on every coat, in every theme", () => {
    expect(new Set(bodies.map((b) => b.body)).size).toBe(8);
    const hidden: string[] = [];
    for (const [id, theme] of Object.entries(PALETTES))
      for (const scheme of ["light", "dark"] as const) {
        const { hot, hotter } = roomOf(theme[scheme]);
        for (const b of bodies)
          if (apart(heatOn(hot, hotter, b.rgb), b.rgb) < ENOUGH)
            hidden.push(`${id} ${scheme} on ${b.body}`);
      }
    expect(hidden).toEqual([]);
  });

  it("shows on every coat whatever the wallpaper's accent is", () => {
    const steps = ["00", "40", "80", "BF", "FF"];
    const hidden: string[] = [];
    for (const r of steps)
      for (const g of steps)
        for (const b of steps) {
          const accent = `#${r}${g}${b}`;
          for (const glow of [accent, "#101010", "#FFFFFF"]) {
            const { hot, hotter } = roomOf({ accent, glow });
            for (const body of bodies)
              if (apart(heatOn(hot, hotter, body.rgb), body.rgb) < ENOUGH)
                hidden.push(`${accent} with ${glow} on ${body.body}`);
          }
        }
    expect(hidden).toEqual([]);
  });

  it("stays the plain accent in Lite", () => {
    for (const p of Object.values(PALETTES.lite)) {
      const { hot, hotter } = roomOf(p);
      for (const b of bodies) expect(heatOn(hot, hotter, b.rgb)).toEqual(hot);
    }
  });
});
