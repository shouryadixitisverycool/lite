import { useEffect } from "react";
import { BackHandler } from "react-native";

/**
 * While `enabled`, the system back button calls `onBack` instead of closing
 * the app when there's nothing to pop. Android only in practice: iOS has no
 * back button, and web has its own file.
 */
export function useBackToHome(enabled: boolean, onBack: () => boolean): void {
  useEffect(() => {
    if (!enabled) return;
    const sub = BackHandler.addEventListener("hardwareBackPress", onBack);
    return () => sub.remove();
  }, [enabled, onBack]);
}
