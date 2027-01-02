import type { ReactNode, Ref } from "react";
import { type TextInstance, View } from "react-native";
import { Icon } from "@/ui/icon";
import type { IconName } from "@/ui/icon-glyphs";
import { useTextScale } from "@/ui/large-text";
import { Text, themedStyles } from "@/ui/theme";
import { Words } from "./page";

/** One thing and its plain button, which goes under it when it doesn't fit beside it. */
export function Line({
  title,
  detail,
  detailGone = false,
  wrong = false,
  strong = true,
  live = false,
  icon,
  titleRef,
  children,
}: {
  title: string;
  detail?: string | null;
  /** Keeps the detail's room without showing it. */
  detailGone?: boolean;
  wrong?: boolean;
  strong?: boolean;
  /** A screen reader says the title when it changes. */
  live?: boolean;
  /** Before the title, in its colour. */
  icon?: IconName | null;
  titleRef?: Ref<TextInstance>;
  children?: ReactNode;
}) {
  const styles = useStyles();
  const scale = useTextScale();
  return (
    <View style={styles.line}>
      <Words style={styles.words}>
        <View style={styles.title}>
          {icon && (
            <Icon
              name={icon}
              size="small"
              color={wrong ? "error" : "text"}
              scale={scale}
            />
          )}
          <Text
            ref={titleRef}
            accessibilityLiveRegion={live ? "polite" : "none"}
            style={[
              styles.titleText,
              strong && styles.strong,
              wrong && styles.wrong,
            ]}
          >
            {title}
          </Text>
        </View>
        {detail ? (
          <Text
            role="small"
            style={detailGone && styles.gone}
            aria-hidden={detailGone}
            accessibilityElementsHidden={detailGone}
            importantForAccessibility={
              detailGone ? "no-hide-descendants" : "auto"
            }
          >
            {detail}
          </Text>
        ) : null}
      </Words>
      {children ? <View style={styles.side}>{children}</View> : null}
    </View>
  );
}

const useStyles = themedStyles((c) => ({
  line: {
    minHeight: 56,
    paddingVertical: 4,
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    columnGap: 12,
  },
  words: { gap: 2 },
  title: { flexDirection: "row", alignItems: "center", gap: 6 },
  titleText: { flexShrink: 1 },
  strong: { fontWeight: "600" },
  wrong: { color: c.error },
  gone: { opacity: 0 },
  // A plain button's label lines up with the words around it.
  side: { marginHorizontal: -12 },
}));
