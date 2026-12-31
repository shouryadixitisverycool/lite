import { AccessibilityInfo, Platform } from "react-native";

/** Says what a live region says on Android, which iOS doesn't have. */
export const announce = (text: string) => {
  if (Platform.OS === "ios") AccessibilityInfo.announceForAccessibility(text);
};
