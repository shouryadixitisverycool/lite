import type { ViewStyle } from "react-native";
import type { Colors } from "./theme";

/** The corners of a card that floats over a list. */
export const CARD_RADIUS = 18;

/** A card that floats over a list, like the in-progress bar and the closed deck. */
export const floatingCard = (c: Colors, dark: boolean): ViewStyle => ({
  borderRadius: CARD_RADIUS,
  borderWidth: 1,
  borderColor: c.line,
  backgroundColor: c.surface,
  boxShadow: `0 4px 16px rgba(0,0,0,${dark ? 0.5 : 0.16})`,
});
