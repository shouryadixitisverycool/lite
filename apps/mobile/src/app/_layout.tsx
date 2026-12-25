import {
  DarkTheme,
  DefaultTheme,
  Stack,
  ThemeProvider,
  usePathname,
} from "expo-router";
import { StatusBar } from "expo-status-bar";
import { useEffect } from "react";
import { View } from "react-native";
import { AppStoreProvider } from "@/data/app-store";
import { AppTabBar } from "@/ui/app-tab-bar";
import { rereadSystemColors, useAppearance } from "@/ui/appearance";
import { backIcon } from "@/ui/back-icon";
import { useColorScheme, useDocumentColorScheme } from "@/ui/color-scheme";
import { useAppFonts } from "@/ui/load-fonts";
import { NavigationBar } from "@/ui/navigation-bar";
import { isTabRoute, tabForPath } from "@/ui/tab-paths";
import { fonts, useColors } from "@/ui/theme";
import { ActiveWorkoutProvider } from "@/workout/active-workout";
import { WorkoutBarFrame } from "@/workout/workout-bar";

// A deep link like lite://invite opens with home underneath, so back works.
export const unstable_settings = { anchor: "index" };

export default function RootLayout() {
  const c = useColors();
  const fontsReady = useAppFonts();
  const scheme = useColorScheme();
  useDocumentColorScheme(scheme, c.background);
  useEffect(rereadSystemColors, []);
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
      <StatusBar style={scheme === "dark" ? "light" : "dark"} />
      <SystemNavigationBar />
      {/* Onboarding renders outside the Stack, so the root view carries the background too. */}
      <View style={{ flex: 1, backgroundColor: c.background }}>
        {/* The tab bar hides during onboarding with the rest, and sits under the sync banner. It hides itself off the four tab paths. */}
        <AppStoreProvider footer={<AppTabBar />}>
          <ActiveWorkoutProvider>
            {/* The in-progress bar sits under the screens, and above the tab bar on a tab screen. */}
            <WorkoutBarFrame>
              {/* Card by default, so a screen opened over the add-friend sheet (a deep link) is a normal screen, not another modal.
                  Tab screens fade in and have no back arrow or swipe: the tab bar moves between them, and back goes home. */}
              <Stack
                screenOptions={({ route }) => ({
                  presentation: "card",
                  headerBackIcon: backIcon[scheme],
                  ...(isTabRoute(route.name) && {
                    animation: "fade",
                    headerBackVisible: false,
                    gestureEnabled: false,
                  }),
                })}
              >
                {/* Both draw their own header. Set here as well as on the screen, or the route name shows while they load. */}
                <Stack.Screen name="index" options={{ headerShown: false }} />
                <Stack.Screen name="workout" options={{ headerShown: false }} />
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

/** The docked tab bar runs on behind Android's own bar. Elsewhere that's the screen. */
function SystemNavigationBar() {
  const c = useColors();
  const { nav } = useAppearance();
  const docked = tabForPath(usePathname()) !== null && nav === "material";
  return <NavigationBar color={docked ? c.surface : c.background} />;
}
