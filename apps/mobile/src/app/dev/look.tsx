import { Stack, useLocalSearchParams } from "expo-router";
import { Gallery } from "@/look/gallery";
import { type Mock, MockFlow } from "@/look/mock-screens";
import type { Tab } from "@/look/picker";
import { TileStudio } from "@/look/tile-studio";

/** Mock only, for the design review. `?screen=body` starts the flow, `tiles` and `gallery` are tools. */
export default function LookDev() {
  const { screen = "body", tab } = useLocalSearchParams<{
    screen?: string;
    tab?: Tab;
  }>();
  return (
    <>
      <Stack.Screen options={{ headerShown: false }} />
      {screen === "gallery" ? (
        <Gallery />
      ) : screen === "tiles" ? (
        <TileStudio />
      ) : (
        <MockFlow first={screen as Mock} tab={tab} />
      )}
    </>
  );
}
