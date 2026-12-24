// The themes' colours (docs/UI.md, "Accent and ink"). Pure, so vitest runs it in Node.
//
// Grove, Ocean, Ember and Iris start from T3 Code's palettes of the same names
// (packages/shared/src/themePalettes.ts), converted from OKLCH to sRGB. Their
// accents are T3 Code's own. The greys are rebuilt around each accent's hue to
// fit lite's flat cards, and `glow` is a lighter tint of the second accent.
//
// MIT License
//
// Copyright (c) 2026 T3 Tools Inc.
//
// Permission is hereby granted, free of charge, to any person obtaining a copy
// of this software and associated documentation files (the "Software"), to deal
// in the Software without restriction, including without limitation the rights
// to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
// copies of the Software, and to permit persons to whom the Software is
// furnished to do so, subject to the following conditions:
//
// The above copyright notice and this permission notice shall be included in all
// copies or substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
// IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
// FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
// AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
// LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
// OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
// SOFTWARE.

/** One job each. `secondary` is the spec's `raised`, `text` and `primary` are `ink`, `background` is `bg`. */
export interface Palette {
  background: string;
  surface: string;
  secondary: string;
  text: string;
  primary: string;
  onPrimary: string;
  muted: string;
  faint: string;
  line: string;
  /** Training: work done, progress, and the button that moves you on. A fill, never text. */
  accent: string;
  onAccent: string;
  /** The hottest part of a worked muscle in 3D, and the second colour of the theme's swatch. */
  glow: string;
  /** Error text only, never a fill. */
  error: string;
}

export type Scheme = "light" | "dark";

/** The look lite has always had, and the default. */
const liteLight: Palette = {
  background: "#F2F2F2",
  surface: "#FFFFFF",
  secondary: "#E4E4E4",
  text: "#111111",
  primary: "#111111",
  onPrimary: "#F2F2F2",
  muted: "#5F5F5F",
  faint: "#9A9A9A",
  line: "#D4D4D4",
  accent: "#FF6B1A",
  onAccent: "#111111",
  glow: "#FFE08A",
  error: "#B42318",
};

const liteDark: Palette = {
  background: "#000000",
  surface: "#141414",
  secondary: "#262626",
  text: "#EFEFEF",
  primary: "#EFEFEF",
  onPrimary: "#000000",
  muted: "#A3A3A3",
  faint: "#626262",
  line: "#2A2A2A",
  accent: "#FF7A2E",
  onAccent: "#000000",
  glow: "#FFE08A",
  error: "#FF8A80",
};

const groveLight: Palette = {
  background: "#ECF5EF",
  surface: "#FAFDFB",
  secondary: "#D9E8DE",
  text: "#0B2015",
  primary: "#0B2015",
  onPrimary: "#F2F7F4",
  muted: "#526058",
  faint: "#91A096",
  line: "#C8D7CE",
  accent: "#1B7D50",
  onAccent: "#F8FDFA",
  glow: "#FFD79B",
  error: "#B42318",
};

const groveDark: Palette = {
  background: "#111D16",
  surface: "#1F2E25",
  secondary: "#2F4136",
  text: "#EEF6F1",
  primary: "#EEF6F1",
  onPrimary: "#0C1912",
  muted: "#AAB8AF",
  faint: "#69796F",
  line: "#34483C",
  accent: "#69D69A",
  onAccent: "#071B10",
  glow: "#FFD88E",
  error: "#FFA198",
};

const oceanLight: Palette = {
  background: "#ECF3FA",
  surface: "#FAFDFF",
  secondary: "#D9E5F0",
  text: "#0D1C2A",
  primary: "#0D1C2A",
  onPrimary: "#F2F6FB",
  muted: "#535E68",
  faint: "#919DA9",
  line: "#C9D4DF",
  accent: "#2672AF",
  onAccent: "#FAFCFE",
  glow: "#7AF4FD",
  error: "#B42318",
};

const oceanDark: Palette = {
  background: "#0B171F",
  surface: "#1F2C36",
  secondary: "#2E3E4A",
  text: "#EEF4FA",
  primary: "#EEF4FA",
  onPrimary: "#0B1720",
  muted: "#AAB6C0",
  faint: "#687782",
  line: "#334552",
  accent: "#70B9EE",
  onAccent: "#061824",
  glow: "#7AF4FB",
  error: "#FFA198",
};

const emberLight: Palette = {
  background: "#FAF0EC",
  surface: "#FFFCFA",
  secondary: "#F0DFD9",
  text: "#29160D",
  primary: "#29160D",
  onPrimary: "#FBF4F1",
  muted: "#675952",
  faint: "#A89790",
  line: "#DFCFC8",
  accent: "#AE552A",
  onAccent: "#FEFBFA",
  glow: "#FFD1CD",
  error: "#B42318",
};

const emberDark: Palette = {
  background: "#1D140E",
  surface: "#35271E",
  secondary: "#49382D",
  text: "#F9F2ED",
  primary: "#F9F2ED",
  onPrimary: "#1F130B",
  muted: "#BFB1A9",
  faint: "#817167",
  line: "#503E33",
  accent: "#F09A64",
  onAccent: "#221107",
  glow: "#FFD2CA",
  error: "#FFA198",
};

const irisLight: Palette = {
  background: "#F3F1FA",
  surface: "#FCFCFF",
  secondary: "#E4E1F0",
  text: "#1C182A",
  primary: "#1C182A",
  onPrimary: "#F6F5FB",
  muted: "#5D5A68",
  faint: "#9C99A8",
  line: "#D3D0DF",
  accent: "#7253B9",
  onAccent: "#FCFBFE",
  glow: "#FECDEC",
  error: "#B42318",
};

const irisDark: Palette = {
  background: "#130F1E",
  surface: "#2B2836",
  secondary: "#3C394A",
  text: "#F4F2FA",
  primary: "#F4F2FA",
  onPrimary: "#171420",
  muted: "#B4B2C0",
  faint: "#757282",
  line: "#433F52",
  accent: "#9D7DF2",
  onAccent: "#171324",
  glow: "#FFCCEF",
  error: "#FFA198",
};

/** The themes with fixed colours, in the order Settings shows them. */
export const PALETTES = {
  lite: { light: liteLight, dark: liteDark },
  grove: { light: groveLight, dark: groveDark },
  ocean: { light: oceanLight, dark: oceanDark },
  ember: { light: emberLight, dark: emberDark },
  iris: { light: irisLight, dark: irisDark },
} as const satisfies Record<string, Record<Scheme, Palette>>;
