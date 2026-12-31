import { Text as RNText } from "react-native";
import { glyphs, ICON_FONT, type IconName } from "./icon-glyphs";
import { type Colors, useColors } from "./theme";

export type { IconName } from "./icon-glyphs";

/** `small` sits beside text, `medium` is the default, `large` is for the deck's check, `tiny` is for the corner of a set cell, and `caret` says a small control opens a list. */
const sizes = {
  tiny: 12,
  caret: 16,
  small: 20,
  medium: 24,
  large: 32,
} as const;

export type IconSize = keyof typeof sizes;

/**
 * A Material Symbol from the bundled font, in a theme colour. Screen readers
 * skip it, so the control around it needs the label (see `IconButton`). It
 * keeps its size when the system font grows, like the box it sits in. Beside
 * text that grows, `scale` is `useTextScale()`.
 */
export function Icon({
  name,
  size = "medium",
  color = "text",
  scale = 1,
}: {
  name: IconName;
  size?: IconSize;
  color?: keyof Colors;
  scale?: number;
}) {
  const c = useColors();
  const px = Math.round(sizes[size] * scale);
  return (
    <RNText
      accessible={false}
      accessibilityElementsHidden
      aria-hidden
      importantForAccessibility="no-hide-descendants"
      allowFontScaling={false}
      selectable={false}
      style={{
        width: px,
        height: px,
        fontFamily: ICON_FONT,
        fontSize: px,
        lineHeight: px,
        includeFontPadding: false,
        textAlign: "center",
        color: c[color],
      }}
    >
      {String.fromCharCode(glyphs[name])}
    </RNText>
  );
}
