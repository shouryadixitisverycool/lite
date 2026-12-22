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
  // A font that fails to load falls back to the browser's, which still reads.
  return loaded || error !== null;
}
