import type { ReactNode } from "react";
import { View } from "react-native";
import { Text, themedStyles } from "@/ui/theme";
import { Words } from "./page";

/** One thing and its plain button, which goes under it when it doesn't fit beside it. */
export function Line({
  title,
  detail,
  wrong = false,
  strong = true,
  children,
}: {
  title: string;
  detail?: string | null;
  wrong?: boolean;
  strong?: boolean;
  children?: ReactNode;
}) {
  const styles = useStyles();
  return (
    <View style={styles.line}>
      <Words style={styles.words} accessibilityLiveRegion="polite">
        <Text style={[strong && styles.strong, wrong && styles.wrong]}>
          {title}
        </Text>
        {detail ? <Text role="small">{detail}</Text> : null}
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
  // A plain button's label lines up with the words around it.
  side: { marginHorizontal: -12 },
}));
