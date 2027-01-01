import { describe, expect, it } from "vitest";
import { apart, blend, channels, contrast } from "./color-math";
import {
  type MaterialColors,
  materialPalette,
  SIDES_APART,
} from "./material-you";
import { PALETTES, type Palette, type Scheme } from "./palettes";
import {
  DEFAULT_APPEARANCE,
  paletteOf,
  parseAppearance,
  pillColor,
  shownTheme,
  systemPalettes,
  themesFor,
} from "./themes";

const SCHEMES: readonly Scheme[] = ["light", "dark"];

/** Every pair the app draws, with the least contrast it needs. */
function pairs(p: Palette): [name: string, ratio: number, least: number][] {
  const grounds = ["background", "surface", "secondary"] as const;
  return [
    ...grounds.flatMap((g): [string, number, number][] => [
      [`text on ${g}`, contrast(p.text, p[g]), 7],
      [`muted on ${g}`, contrast(p.muted, p[g]), 4.5],
      [`error on ${g}`, contrast(p.error, p[g]), 4.5],
      // Cells, bars and buttons, told from what's behind them.
      [`accent on ${g}`, contrast(p.accent, p[g]), 3],
    ]),
    ["onPrimary on primary", contrast(p.onPrimary, p.primary), 7],
    // Labels on buttons and cells, and the achievement plates the other way round.
    ["onAccent on accent", contrast(p.onAccent, p.accent), 4.5],
    // Numbers not logged yet, which the hint says in `muted` too.
    ["faint on surface", contrast(p.faint, p.surface), 2.5],
    ["faint on background", contrast(p.faint, p.background), 2.4],
    // Lite's own is 2.21: a set not logged yet in dark mode, and a button that can't be used.
    ["faint on secondary", contrast(p.faint, p.secondary), 2.15],
    // Android draws selected text on a quarter of ink.
    [
      "selected text",
      contrast(p.text, blend(p.surface, p.text, 0x40 / 0xff)),
      4.5,
    ],
  ];
}

/** The chosen label on its pill, and the pill on its track. */
const pill = (p: Palette, scheme: Scheme) => {
  const color = pillColor(p, scheme === "dark");
  return { text: contrast(p.text, color), track: contrast(color, p.secondary) };
};

const tooLow = (p: Palette) =>
  pairs(p)
    .filter(([, ratio, least]) => ratio < least)
    .map(([name, ratio]) => `${name} ${ratio.toFixed(2)}`);

/** Your bars in Compare and your friend's. */
const sides = (p: Palette) => apart(channels(p.accent), channels(p.muted));

describe("the fixed themes", () => {
  for (const [id, palettes] of Object.entries(PALETTES))
    for (const scheme of SCHEMES)
      it(`${id} ${scheme} reads everywhere the app uses it`, () => {
        // Lite's light orange was always a fill with ink on it, never text (docs/LOOK.md).
        const known =
          id === "lite" && scheme === "light"
            ? [
                "accent on background",
                "accent on surface",
                "accent on secondary",
              ]
            : [];
        const low = tooLow(palettes[scheme]);
        expect(low.map((l) => l.replace(/ [\d.]+$/, ""))).toEqual(known);
      });

  it("shows the pill of a segmented control, with a label that reads", () => {
    for (const theme of Object.values(PALETTES))
      for (const scheme of SCHEMES) {
        const { text, track } = pill(theme[scheme], scheme);
        expect(text).toBeGreaterThanOrEqual(4.5);
        expect(track).toBeGreaterThanOrEqual(1.2);
      }
  });

  it("tells your side from a friend's in Compare", () => {
    for (const theme of Object.values(PALETTES))
      for (const scheme of SCHEMES)
        expect(sides(theme[scheme])).toBeGreaterThanOrEqual(SIDES_APART);
  });

  it("keeps the look lite had before themes", () => {
    expect(PALETTES.lite.light).toMatchObject({
      background: "#F2F2F2",
      surface: "#FFFFFF",
      secondary: "#E4E4E4",
      text: "#111111",
      accent: "#FF6B1A",
      onAccent: "#111111",
    });
    expect(PALETTES.lite.dark).toMatchObject({
      background: "#000000",
      surface: "#141414",
      secondary: "#262626",
      text: "#EFEFEF",
      accent: "#FF7A2E",
      onAccent: "#000000",
    });
  });
});

/** A colour of one Material tone, which is CIELAB lightness, at a hue. Chroma drops until sRGB has it. */
function tone(hue: number, chroma: number, l: number): string {
  const a = Math.cos((hue * Math.PI) / 180);
  const b = Math.sin((hue * Math.PI) / 180);
  const inverse = (t: number) =>
    t > 6 / 29 ? t ** 3 : 3 * (6 / 29) ** 2 * (t - 4 / 29);
  for (let c = chroma; ; c -= 1) {
    const at = Math.max(0, c);
    const y = (l + 16) / 116;
    const X = 0.95047 * inverse(y + (a * at) / 500);
    const Y = inverse(y);
    const Z = 1.08883 * inverse(y - (b * at) / 200);
    const rgb = [
      3.2406 * X - 1.5372 * Y - 0.4986 * Z,
      -0.9689 * X + 1.8758 * Y + 0.0415 * Z,
      0.0557 * X - 0.204 * Y + 1.057 * Z,
    ];
    if (at > 0 && rgb.some((v) => v < -0.001 || v > 1.001)) continue;
    const hex = rgb.map((v) => {
      const x = Math.min(1, Math.max(0, v));
      const s = x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055;
      return Math.round(255 * s)
        .toString(16)
        .padStart(2, "0");
    });
    return `#${hex.join("").toUpperCase()}`;
  }
}

/** The tones Material 3 gives each role. */
function material(hue: number, chroma: number, scheme: Scheme): MaterialColors {
  const main = (l: number) => tone(hue, chroma, l);
  const third = (l: number) => tone(hue + 60, chroma / 2, l);
  const grey = (l: number) => tone(hue, Math.min(chroma, 6), l);
  const error = (l: number) => tone(40, 80, l);
  return scheme === "light"
    ? {
        primary: main(40),
        onPrimary: main(100),
        tertiary: third(40),
        tertiaryContainer: third(90),
        error: error(40),
        surface: grey(98),
        surfaceContainerLowest: grey(100),
        surfaceContainer: grey(94),
        surfaceContainerHighest: grey(90),
        onSurface: grey(10),
        onSurfaceVariant: grey(30),
        outline: grey(50),
        outlineVariant: grey(80),
      }
    : {
        primary: main(80),
        onPrimary: main(20),
        tertiary: third(80),
        tertiaryContainer: third(30),
        error: error(80),
        surface: grey(6),
        surfaceContainerLowest: grey(4),
        surfaceContainer: grey(12),
        surfaceContainerHighest: grey(22),
        onSurface: grey(90),
        onSurfaceVariant: grey(80),
        outline: grey(60),
        outlineVariant: grey(30),
      };
}

describe("Material You", () => {
  const seeds = {
    red: [30, 60],
    orange: [65, 60],
    yellow: [100, 60],
    green: [145, 50],
    teal: [200, 40],
    blue: [280, 60],
    purple: [315, 60],
    grey: [0, 0],
  } as const;
  for (const [name, [hue, chroma]] of Object.entries(seeds))
    for (const scheme of SCHEMES)
      it(`reads with a ${name} wallpaper, ${scheme}`, () => {
        const p = materialPalette(material(hue, chroma, scheme), scheme);
        expect(tooLow(p)).toEqual([]);
        expect(sides(p)).toBeGreaterThanOrEqual(SIDES_APART);
        expect(pill(p, scheme).text).toBeGreaterThanOrEqual(4.5);
      });

  it("mends colours a phone maker washed out", () => {
    for (const scheme of SCHEMES) {
      const m = material(280, 60, scheme);
      const middle = tone(280, 30, 60);
      const washed = {
        ...m,
        primary: middle,
        onPrimary: middle,
        onSurface: middle,
        onSurfaceVariant: middle,
        outline: m.surface,
        error: middle,
      };
      expect(tooLow(materialPalette(washed, scheme))).toEqual([]);
    }
  });

  it("is offered only where the system has colours, and is Lite elsewhere", () => {
    expect(themesFor(null).map((t) => t.id)).toEqual([
      "lite",
      "grove",
      "ocean",
      "ember",
      "iris",
    ]);
    expect(paletteOf("material-you", "dark", null)).toBe(PALETTES.lite.dark);
    // So the screen still marks a chosen theme.
    expect(shownTheme("material-you", null)).toBe("lite");
    const system = systemPalettes({
      light: material(280, 60, "light"),
      dark: material(280, 60, "dark"),
    });
    expect(themesFor(system).map((t) => t.id)).toContain("material-you");
    expect(paletteOf("material-you", "dark", system)).toBe(system?.dark);
  });
});

describe("a saved choice", () => {
  it.each(["material", "one-ui"] as const)(
    "comes back as it was, with the %s bar",
    (nav) => {
      const choice = {
        mode: "dark",
        light: "grove",
        dark: "material-you",
        nav,
      } as const;
      expect(parseAppearance(JSON.stringify(choice))).toEqual(choice);
    },
  );

  it("has the One UI bar when none was chosen", () => {
    expect(DEFAULT_APPEARANCE.nav).toBe("one-ui");
    expect(parseAppearance(null).nav).toBe("one-ui");
    expect(parseAppearance('{"dark":"iris"}').nav).toBe("one-ui");
    expect(parseAppearance('{"nav":"from a newer app"}').nav).toBe("one-ui");
  });

  it("falls back to the default, each part on its own", () => {
    for (const bad of [null, "", "{", "null", "[]", '"dark"', "7"])
      expect(parseAppearance(bad)).toEqual(DEFAULT_APPEARANCE);
    expect(
      parseAppearance(
        '{"mode":"dim","light":"toString","dark":"iris","nav":3}',
      ),
    ).toEqual({ ...DEFAULT_APPEARANCE, dark: "iris" });
  });
});
