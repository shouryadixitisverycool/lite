import { requireOptionalNativeModule } from "expo";
import { useIsFocused } from "expo-router";
import { useLayoutEffect, useRef } from "react";
import { AppState } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { inkOn } from "./color-math";

// The local module in modules/navigation-bar. Android only, so elsewhere this does nothing.
const native = requireOptionalNativeModule<{
  paint(color: string, darkButtons: boolean): void;
}>("NavigationBar");

/** What can be at the bottom of the window, from the highest to the lowest. */
const LAYERS = ["screen", "workout bar", "sync banner", "tab bar"] as const;
type Layer = (typeof LAYERS)[number];

/** The mounted ones, oldest first. */
const mounted: { color: string; layer: Layer }[] = [];

function paint(): void {
  const color = LAYERS.map((layer) =>
    mounted.findLast((m) => m.layer === layer),
  ).findLast((m) => m)?.color;
  if (color) native?.paint(color, inkOn(color) === "#000000");
}

// Android makes a new window with the activity, and the user can turn gestures on or off while away.
AppState.addEventListener("change", (s) => {
  if (s === "active") paint();
});

/**
 * Fits Android's navigation bar to `color`, which is what the app draws behind
 * it. The lowest layer counts, and in one layer the last one mounted.
 */
export function NavigationBar({
  color,
  layer = "screen",
}: {
  color: string;
  layer?: Layer;
}) {
  const own = useRef({ color, layer }).current;
  useLayoutEffect(() => {
    mounted.push(own);
    return () => {
      mounted.splice(mounted.indexOf(own), 1);
      paint();
    };
  }, [own]);
  useLayoutEffect(() => {
    own.color = color;
    paint();
  }, [own, color]);
  return null;
}

/** For a screen with its own colour at the bottom. One opened over it has another. */
export function ScreenNavigationBar({ color }: { color: string }) {
  return useIsFocused() && <NavigationBar color={color} />;
}

/** For the root, under all the others. */
export function RootNavigationBar({ color }: { color: string }) {
  // Changes when the insets first arrive, and between buttons and gestures.
  const { bottom } = useSafeAreaInsets();
  // biome-ignore lint/correctness/useExhaustiveDependencies: the native side reads the inset itself.
  useLayoutEffect(paint, [bottom]);
  return <NavigationBar color={color} />;
}
