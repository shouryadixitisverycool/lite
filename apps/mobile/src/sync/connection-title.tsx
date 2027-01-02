import { type ReactNode, useCallback } from "react";
import { useWindowDimensions, View } from "react-native";
import { ScreenTitle, titleRoom, titleWidth } from "@/ui/screen-title";
import { themedStyles } from "@/ui/theme";
import { type Safe, useConnectionStatus } from "./connection-sheet";
import { ConnectionStatus } from "./connection-status";
import type { Shows } from "./use-connection";

/** The title's size in the header. */
const SIZE = 20;
/** The icon and the space before the next button. */
const ICON = 28;

/**
 * A screen's title, with the connection in it. The words take the title's place for a few
 * seconds, and as long as it lasts when it needs someone. Otherwise an icon stays on the right.
 */
export function ConnectionTitle({
  title,
  beside = 0,
  headerRight,
  safe,
  shows = "all",
}: {
  title: string;
  beside?: number;
  headerRight?: () => ReactNode;
  /** What's kept on the phone, for the sheet. */
  safe: Safe;
  shows?: Shows;
}) {
  const styles = useStyles();
  const { width, fontScale } = useWindowDimensions();
  const { said, open, sheet } = useConnectionStatus(safe, shows);
  // A page about someone gets their name back, whatever it is.
  const inTitle =
    said !== null && (shows === "asked" ? said.fresh : said.words);
  const text = said?.text;
  const words = text?.short ?? "";
  const size = Math.min(
    SIZE * fontScale,
    // The icon and its gap are as wide as 1.3 times the text is tall.
    titleRoom(width, beside) / (titleWidth(words, 1) + 1.3),
  );
  const renderTitle = useCallback(
    () =>
      text && (
        <ConnectionStatus
          text={text}
          words={words}
          role="value"
          size={size}
          onPress={open}
        />
      ),
    [text, words, size, open],
  );
  const icon = text && !inTitle;
  const renderRight = useCallback(
    () => (
      <View style={styles.right}>
        {icon && (
          <ConnectionStatus
            text={text}
            words={null}
            role="value"
            onPress={open}
          />
        )}
        {headerRight?.()}
      </View>
    ),
    [styles, icon, text, open, headerRight],
  );
  // Undefined takes the last one away, though the option's type has no place for it.
  const right = (
    icon || headerRight ? renderRight : undefined
  ) as typeof renderRight;
  return (
    <>
      <ScreenTitle
        title={title}
        beside={beside + (icon ? ICON * Math.max(1, fontScale) : 0)}
        headerTitle={inTitle ? renderTitle : title}
        headerRight={right}
      />
      {sheet}
    </>
  );
}

const useStyles = themedStyles(() => ({
  right: { flexDirection: "row", alignItems: "center", gap: 8 },
}));
