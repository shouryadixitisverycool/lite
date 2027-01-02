import { type RefObject, useEffect } from "react";
import { Keyboard } from "react-native";

/** Longer than the keyboard takes to come back when focus moves to another field. */
const BACK_WITHIN_MS = 300;

/** Leaves a field when its keyboard goes. Android's back only hides the keyboard, and the field would stay focused. */
export function useBlurOnHide(
  field: RefObject<{ blur: () => void } | null>,
  focused: boolean,
) {
  useEffect(() => {
    if (!focused) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const hidden = Keyboard.addListener("keyboardDidHide", () => {
      clearTimeout(timer);
      // A field that takes another's place hears that one's keyboard go, just before its own comes up.
      timer = setTimeout(() => field.current?.blur(), BACK_WITHIN_MS);
    });
    const shown = Keyboard.addListener("keyboardDidShow", () =>
      clearTimeout(timer),
    );
    return () => {
      clearTimeout(timer);
      hidden.remove();
      shown.remove();
    };
  }, [field, focused]);
}
