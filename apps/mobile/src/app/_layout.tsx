// One weight at a time: the package's main entry would ship all 18.
import { BarlowCondensed_500Medium } from "@expo-google-fonts/barlow-condensed/500Medium";
import { BarlowCondensed_600SemiBold } from "@expo-google-fonts/barlow-condensed/600SemiBold";
import { BarlowCondensed_800ExtraBold } from "@expo-google-fonts/barlow-condensed/800ExtraBold";
import { useFonts } from "expo-font";
import { DarkTheme, DefaultTheme, ThemeProvider } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { View } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { AppStoreProvider } from "@/data/app-store";
import { Satellite } from "@/scene/satellite";
import { AskHost } from "@/space/ask";
import { ZoomStack } from "@/space/zoom-stack";
import { useColorScheme, useDocumentColorScheme } from "@/ui/color-scheme";
import { useColors } from "@/ui/theme";
import { ActiveWorkoutProvider } from "@/workout/session";

// A deep link like lite://invite opens with home underneath, so back works.
export const unstable_settings = { anchor: "index" };

export default function RootLayout() {
  const c = useColors();
  const scheme = useColorScheme() === "dark" ? "dark" : "light";
  useDocumentColorScheme(scheme, c.background);
  // A font that fails to load falls back to the system's. Never a blank app.
  const [loaded, failed] = useFonts({
    BarlowCondensed_500Medium,
    BarlowCondensed_600SemiBold,
    BarlowCondensed_800ExtraBold,
  });
  const base = scheme === "dark" ? DarkTheme : DefaultTheme;
  const theme = {
    ...base,
    colors: {
      ...base.colors,
      primary: c.primary,
      background: c.background,
      card: c.background,
      text: c.text,
    },
  };
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <ThemeProvider value={theme}>
        <StatusBar style="auto" />
        {/* Onboarding renders outside the stack, so the root view carries the air too. */}
        <View style={{ flex: 1, backgroundColor: c.background }}>
          {(loaded || failed) && (
            <AppStoreProvider>
              <ActiveWorkoutProvider>
                <ZoomStack />
                <Satellite />
              </ActiveWorkoutProvider>
            </AppStoreProvider>
          )}
          <AskHost />
        </View>
      </ThemeProvider>
    </GestureHandlerRootView>
  );
}
