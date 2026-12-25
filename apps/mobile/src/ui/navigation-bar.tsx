import { requireOptionalNativeModule } from "expo";
import { useLayoutEffect, useRef } from "react";
import { AppState } from "react-native";
import { inkOn } from "./color-math";

// The local module in modules/navigation-bar. Android only, so elsewhere this does nothing.
const native = requireOptionalNativeModule<{
  paint(color: string, darkButtons: boolean): void;
}>("NavigationBar");

/** The mounted ones, oldest first. The last one counts, as with StatusBar. */
const mounted: { color: string }[] = [];

function paint(): void {
  const color = mounted.at(-1)?.color;
  if (color) native?.paint(color, inkOn(color) === "#000000");
}

// Android makes a new window with the activity, and the user can turn gestures on or off while away.
AppState.addEventListener("change", (s) => {
  if (s === "active") paint();
});

/** Fits Android's navigation bar to `color`, which is what the app draws behind it. */
export function NavigationBar({ color }: { color: string }) {
  const own = useRef({ color }).current;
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
