import { DarkTheme, DefaultTheme, Stack, ThemeProvider } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { CrewProvider } from "@/crew/crew-store";
import { WorkoutPuck } from "@/crew/puck";
import { WorkoutProvider } from "@/crew/workout-store";
import { AppStoreProvider } from "@/data/app-store";
import { useRoomColors } from "@/stage/people";
import { StageView } from "@/stage/stage";
import { AskHost } from "@/ui/ask";
import { useDocumentColorScheme } from "@/ui/color-scheme";
import { useFontsReady } from "@/ui/fonts";

// A deep link like lite://invite opens with the crew underneath, so back works.
export const unstable_settings = { anchor: "index" };

/**
 * One stage stays put behind everything. Screens are see-through and only say
 * who stands where, so going somewhere is the camera walking there.
 */
export default function RootLayout() {
  const room = useRoomColors(null);
  const fonts = useFontsReady();
  useDocumentColorScheme(room.dark ? "dark" : "light", room.wall);
  const base = room.dark ? DarkTheme : DefaultTheme;
  const theme = {
    ...base,
    colors: {
      ...base.colors,
      primary: room.ink,
      background: "transparent",
      card: "transparent",
      text: room.ink,
    },
  };
  if (!fonts) return null;
  return (
    <ThemeProvider value={theme}>
      <StatusBar style="auto" />
      <GestureHandlerRootView style={{ flex: 1, backgroundColor: room.wall }}>
        <StageView />
        <AppStoreProvider>
          <WorkoutProvider>
            <CrewProvider>
              <Stack
                screenOptions={{
                  headerShown: false,
                  animation: "fade",
                  animationDuration: 220,
                  contentStyle: { backgroundColor: "transparent" },
                }}
              />
              <WorkoutPuck />
            </CrewProvider>
          </WorkoutProvider>
        </AppStoreProvider>
        <AskHost />
      </GestureHandlerRootView>
    </ThemeProvider>
  );
}
