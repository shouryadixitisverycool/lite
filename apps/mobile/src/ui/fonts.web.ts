import { useFonts } from "expo-font";

export function useFontsReady(): boolean {
  const [ready, error] = useFonts({
    AnybodyText: require("../../assets/fonts/AnybodyText.ttf"),
    AnybodyBold: require("../../assets/fonts/AnybodyBold.ttf"),
    AnybodyWide: require("../../assets/fonts/AnybodyWide.ttf"),
    AnybodyNarrow: require("../../assets/fonts/AnybodyNarrow.ttf"),
  });
  return ready || error !== null;
}
