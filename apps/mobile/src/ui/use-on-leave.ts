import { useEffect } from "react";
import { AppState } from "react-native";

/**
 * Calls `save` as soon as the app stops being active. Timers stop in the
 * background, and the phone can close the app there, so a change that waits
 * for one is lost. Pass a stable function.
 */
export function useOnLeave(save: () => unknown) {
  useEffect(() => {
    const sub = AppState.addEventListener("change", (s) => {
      if (s !== "active") save();
    });
    return () => sub.remove();
  }, [save]);
}
