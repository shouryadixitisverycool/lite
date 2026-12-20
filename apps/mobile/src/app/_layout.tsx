import { DarkTheme, DefaultTheme, Stack, ThemeProvider } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { useColorScheme, View } from "react-native";
import { AppStoreProvider } from "@/data/app-store";
import { useColors } from "@/ui/theme";

// A deep link like lite://invite opens with home underneath, so back works.
export const unstable_settings = { anchor: "index" };

export default function RootLayout() {
  const c = useColors();
  const base = useColorScheme() === "dark" ? DarkTheme : DefaultTheme;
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
    <ThemeProvider value={theme}>
      <StatusBar style="auto" />
      {/* Onboarding renders outside the Stack, so the root view carries the background too. */}
      <View style={{ flex: 1, backgroundColor: c.background }}>
        <AppStoreProvider>
          {/* Card by default, so a screen opened over the add-friend modal (a deep link) is a normal screen, not another modal. */}
          <Stack screenOptions={{ presentation: "card" }}>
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
