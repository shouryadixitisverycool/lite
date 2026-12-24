// Renders the app icon, splash, favicon and README icon PNGs from the SVG marks in assets/icon,
// and the header's back arrow from the icon font.
// Run from apps/mobile: pnpm icons
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Resvg } from "@resvg/resvg-js";
import { glyphs } from "../src/ui/icon-glyphs.ts";

// The chosen direction (SPEC call 98). The others are "barbell" and "cell".
const MARK = "wordmark";
const DIRECTIONS = ["barbell", "cell", "wordmark"];
const BG = "#F2F2F2";
const INK = "#111111";
const INK_DARK = "#EFEFEF";

const assets = new URL("../assets/", import.meta.url);
const font = {
  fontFiles: [
    fileURLToPath(new URL("fonts/ArchivoExtraCondensed-Bold.ttf", assets)),
    fileURLToPath(new URL("fonts/LiteSymbols.ttf", assets)),
  ],
  loadSystemFonts: false,
};

// Each mark is drawn on Android's 108 x 108 adaptive grid; 18 to 90 is the part a launcher shows.
const FULL = "0 0 108 108";
const VISIBLE = "18 18 72 72";

const body = (name) =>
  readFileSync(new URL(`icon/${name}.svg`, assets), "utf8").match(
    /<svg[^>]*>([\s\S]*)<\/svg>/,
  )[1];

const svg = (inner, viewBox, bg) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}">${
    bg ? `<rect width="108" height="108" fill="${bg}"/>` : ""
  }${inner}</svg>`;

const render = (svgText, size) =>
  new Resvg(svgText, { fitTo: { mode: "width", value: size }, font })
    .render()
    .asPng();

const write = (path, svgText, size) =>
  writeFileSync(new URL(path, assets), render(svgText, size));

const mark = body(MARK);
write("images/icon.png", svg(mark, VISIBLE, BG), 1024);
write("images/android-icon-foreground.png", svg(mark, FULL), 1024);
// Android tints this by its alpha and ignores colour. That works while the mark's colours don't overlap; the cell's check would need a cut-out.
write("images/android-icon-monochrome.png", svg(mark, FULL), 1024);
write("images/splash-icon.png", svg(mark, VISIBLE), 512);
write(
  "images/splash-icon-dark.png",
  svg(mark.replaceAll(INK, INK_DARK), VISIBLE),
  512,
);
write("images/favicon.png", svg(mark, VISIBLE, BG), 48);
// The README's icon, with the corners rounded because GitHub shows it as is.
write(
  "../../../assets/icon.png",
  svg(
    `<clipPath id="r"><rect x="18" y="18" width="72" height="72" rx="16"/></clipPath><g clip-path="url(#r)"><rect width="108" height="108" fill="${BG}"/>${mark}</g>`,
    VISIBLE,
  ),
  512,
);

// Native headers take an image, not a component. Android doesn't tint it on the first draw, so dark mode has its own.
const back = (ink) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><text y="24" font-family="LiteSymbols" font-size="24" fill="${ink}">&#${glyphs.arrow_back};</text></svg>`;
for (const scale of [1, 2, 3, 4]) {
  const suffix = scale === 1 ? "" : `@${scale}x`;
  write(`images/back${suffix}.png`, back(INK), 24 * scale);
  write(`images/back-dark${suffix}.png`, back(INK_DARK), 24 * scale);
}
write("images/back-web.png", back(INK), 96);

// All directions side by side as round launcher icons, for the PR and SPEC.
const tiles = DIRECTIONS.map(
  (name, i) =>
    `<g transform="translate(${i * 88} 0)"><clipPath id="c${i}"><circle cx="40" cy="40" r="36"/></clipPath><g clip-path="url(#c${i})"><rect width="80" height="80" fill="${BG}"/><svg x="4" y="4" width="72" height="72" viewBox="${VISIBLE}">${body(name)}</svg></g></g>`,
);
writeFileSync(
  new URL("icon/directions.png", assets),
  render(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 80">${tiles.join("")}</svg>`,
    768,
  ),
);
