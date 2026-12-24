import { describe, expect, it } from "vitest";
import { PALETTES } from "../ui/palettes";
import { apart, ENOUGH, heatOn } from "./heat-color";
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

  it("stays the plain accent in Lite", () => {
    for (const p of Object.values(PALETTES.lite)) {
      const { hot, hotter } = roomOf(p);
      for (const b of bodies) expect(heatOn(hot, hotter, b.rgb)).toEqual(hot);
    }
  });
});
