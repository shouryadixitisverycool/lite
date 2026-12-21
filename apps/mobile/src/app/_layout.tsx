import { DarkTheme, DefaultTheme, Stack, ThemeProvider } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { View } from "react-native";
import { AppStoreProvider } from "@/data/app-store";
import { useColorScheme, useDocumentColorScheme } from "@/ui/color-scheme";
import { useAppFonts } from "@/ui/load-fonts";
import { fonts, useColors } from "@/ui/theme";
import { ActiveWorkoutProvider } from "@/workout/active-workout";
import { WorkoutBarFrame } from "@/workout/workout-bar";

// A deep link like lite://invite opens with home underneath, so back works.
export const unstable_settings = { anchor: "index" };

export default function RootLayout() {
  const c = useColors();
  const fontsReady = useAppFonts();
  const scheme = useColorScheme() === "dark" ? "dark" : "light";
  useDocumentColorScheme(scheme, c.background);
  const base = scheme === "dark" ? DarkTheme : DefaultTheme;
  const theme = {
    ...base,
    colors: {
      ...base.colors,
      primary: c.primary,
      background: c.background,
      card: c.background,
      text: c.text,
      border: c.line,
    },
    // Stack headers in Archivo. Only two faces exist, so medium and up use SemiBold.
    fonts: {
      regular: { fontFamily: fonts.regular, fontWeight: "400" as const },
      medium: { fontFamily: fonts.semiBold, fontWeight: "400" as const },
      bold: { fontFamily: fonts.semiBold, fontWeight: "400" as const },
      heavy: { fontFamily: fonts.semiBold, fontWeight: "400" as const },
    },
  };
  if (!fontsReady) return null;
  return (
    <ThemeProvider value={theme}>
      <StatusBar style="auto" />
      {/* Onboarding renders outside the Stack, so the root view carries the background too. */}
      <View style={{ flex: 1, backgroundColor: c.background }}>
        <AppStoreProvider>
          <ActiveWorkoutProvider>
            <WorkoutBarFrame>
              {/* Card by default, so a screen opened over the add-friend sheet (a deep link) is a normal screen, not another modal. */}
              <Stack screenOptions={{ presentation: "card" }}>
                {/* The sheet draws its own scrim and slide, so the route itself shows the screen underneath and doesn't animate. */}
                <Stack.Screen
                  name="add-friend"
                  options={{
                    presentation: "transparentModal",
                    animation: "none",
                    headerShown: false,
                  }}
                />
                {/* The picker slides up over the workout. Details and the editor push on top of it. */}
                <Stack.Screen
                  name="exercises/index"
                  options={{ presentation: "modal" }}
                />
              </Stack>
            </WorkoutBarFrame>
          </ActiveWorkoutProvider>
        </AppStoreProvider>
      </View>
    </ThemeProvider>
  );
}
