import { DarkTheme, DefaultTheme, Stack, ThemeProvider } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { View } from "react-native";
import { AppStoreProvider } from "@/data/app-store";
import { AppTabBar } from "@/ui/app-tab-bar";
import { useColorScheme, useDocumentColorScheme } from "@/ui/color-scheme";
import { useAppFonts } from "@/ui/load-fonts";
import { isTabRoute } from "@/ui/tab-paths";
import { fonts, useColors } from "@/ui/theme";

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
        {/* The tab bar hides during onboarding with the rest, and sits under the sync banner. It hides itself off the four tab paths. */}
        <AppStoreProvider footer={<AppTabBar />}>
          {/* Card by default, so a screen opened over the add-friend modal (a deep link) is a normal screen, not another modal.
              Tab screens fade in and have no back arrow or swipe: the tab bar moves between them, and back goes home. */}
          <Stack
            screenOptions={({ route }) => ({
              presentation: "card",
              ...(isTabRoute(route.name) && {
                animation: "fade",
                headerBackVisible: false,
                gestureEnabled: false,
              }),
            })}
          >
            <Stack.Screen
              name="add-friend"
              options={{ presentation: "modal" }}
            />
            {/* The picker slides up over the workout. Details and the editor push on top of it. */}
            <Stack.Screen
              name="exercises/index"
              options={{ presentation: "modal" }}
            />
          </Stack>
        </AppStoreProvider>
      </View>
    </ThemeProvider>
  );
}
