import { type RefObject, useEffect } from "react";
import { Keyboard } from "react-native";

/** Leaves a field when its keyboard goes. Android's back only hides the keyboard, and the field would stay focused. */
export function useBlurOnHide(
  field: RefObject<{ blur: () => void } | null>,
  focused: boolean,
) {
  useEffect(() => {
    if (!focused) return;
    const hidden = Keyboard.addListener("keyboardDidHide", () =>
      field.current?.blur(),
    );
    return () => hidden.remove();
  }, [field, focused]);
}
