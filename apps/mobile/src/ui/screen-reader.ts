import { useEffect, useState } from "react";
import {
  AccessibilityInfo,
  Platform,
  type TextInstance,
  type ViewInstance,
} from "react-native";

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

/** Moves a screen reader to this text or button. In a browser it takes the keyboard's focus, which is what one follows there. */
export function focusScreenReader(text: TextInstance | ViewInstance | null) {
  if (!text) return;
  if (Platform.OS !== "web")
    return AccessibilityInfo.sendAccessibilityEvent(text, "focus");
  const element = text as unknown as HTMLElement;
  // A button has its place in the tab order already.
  if (element.tabIndex < 0) element.tabIndex = -1;
  element.focus();
}
