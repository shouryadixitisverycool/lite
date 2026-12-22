import { useFonts } from "expo-font";
import { ICON_FONT } from "./icon-glyphs";
import { fonts } from "./type";

/** The web preview has no built-in fonts, so it loads Archivo and the icons before the first screen draws. */
export function useAppFonts(): boolean {
  const [loaded, error] = useFonts({
    [fonts.regular]: require("../../assets/fonts/Archivo-Regular.ttf"),
    [fonts.semiBold]: require("../../assets/fonts/Archivo-SemiBold.ttf"),
    [fonts.condensed]: require("../../assets/fonts/ArchivoExtraCondensed-Bold.ttf"),
    [ICON_FONT]: require("../../assets/fonts/LiteSymbols.ttf"),
  });
  // If a font fails to load, the app still opens. Text falls back to the browser's font and icons show as boxes.
  return loaded || error !== null;
}
