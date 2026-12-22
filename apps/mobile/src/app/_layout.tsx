import {
  BarlowCondensed_600SemiBold,
  BarlowCondensed_800ExtraBold,
} from "@expo-google-fonts/barlow-condensed";
import { useFonts } from "expo-font";
import { DarkTheme, DefaultTheme, Stack, ThemeProvider } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { useLayoutEffect } from "react";
import { View } from "react-native";
import { AppStoreProvider } from "@/data/app-store";
import { Nav } from "@/iron/nav";
import { DialogHost } from "@/iron/sheet";
import { stage } from "@/iron/stage";
import { StageView } from "@/iron/stage-view";
import { useStageMotion } from "@/iron/use-stage";
import { useColorScheme, useDocumentColorScheme } from "@/ui/color-scheme";
import { useColors } from "@/ui/theme";
import { RestKeeper } from "@/workout/session";

// A deep link like lite://invite opens with home underneath, so back works.
export const unstable_settings = { anchor: "index" };

export default function RootLayout() {
  const c = useColors();
  const scheme = useColorScheme() === "dark" ? "dark" : "light";
  useDocumentColorScheme(scheme, c.background);
  useStageMotion();
  // Built into the app on Android (app.json), so there it's there from the first frame.
  const [fonts, fontError] = useFonts({
    BarlowCondensed_600SemiBold,
    BarlowCondensed_800ExtraBold,
  });
  useLayoutEffect(() => {
    stage.theme(scheme === "dark", c.background);
  }, [scheme, c.background]);
  const base = scheme === "dark" ? DarkTheme : DefaultTheme;
  const theme = {
    ...base,
    // See-through, so the stage under the navigator shows on every screen.
    colors: {
      ...base.colors,
      primary: c.primary,
      background: "transparent",
      card: "transparent",
      text: c.text,
    },
  };
  return (
    <ThemeProvider value={theme}>
      <StatusBar style="auto" />
      <View style={{ flex: 1, backgroundColor: c.background }}>
        <StageView />
        <RestKeeper />
        {(fonts || fontError) && (
          <AppStoreProvider footer={<Nav />}>
            {/* Screens cross-fade while the objects on stage travel between them. */}
            <Stack
              screenOptions={{
                headerShown: false,
                animation: "fade",
                animationDuration: 180,
                contentStyle: { backgroundColor: "transparent" },
              }}
            />
          </AppStoreProvider>
        )}
        <DialogHost />
      </View>
    </ThemeProvider>
  );
}
