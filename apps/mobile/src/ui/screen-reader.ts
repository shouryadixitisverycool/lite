import { useEffect, useState } from "react";
import { AccessibilityInfo, Platform } from "react-native";

/** Whether a screen reader is on. A browser can't tell, and react-native-web always says yes, so there it's no. */
export function useScreenReader(): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    if (Platform.OS === "web") return;
    AccessibilityInfo.isScreenReaderEnabled().then(setOn, () => {});
    const sub = AccessibilityInfo.addEventListener(
      "screenReaderChanged",
      setOn,
    );
    return () => sub.remove();
  }, []);
  return on;
}
