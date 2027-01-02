import type { ReactNode, Ref } from "react";
import { type TextInstance, View } from "react-native";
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
  titleRef?: Ref<TextInstance>;
  children?: ReactNode;
}) {
  const styles = useStyles();
  return (
    <View style={styles.line}>
      <Words style={styles.words}>
        <Text
          ref={titleRef}
          accessibilityLiveRegion={live ? "polite" : "none"}
          style={[strong && styles.strong, wrong && styles.wrong]}
        >
          {title}
        </Text>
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
  strong: { fontWeight: "600" },
  wrong: { color: c.error },
  gone: { opacity: 0 },
  // A plain button's label lines up with the words around it.
  side: { marginHorizontal: -12 },
}));
