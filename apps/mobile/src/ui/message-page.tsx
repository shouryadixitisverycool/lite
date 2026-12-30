import { type ReactNode, useEffect } from "react";
import { AccessibilityInfo, Platform, View } from "react-native";
import { Button } from "./button";
import { Text, themedStyles } from "./theme";

/**
 * A page with nothing to show, because something is missing or couldn't be
 * read (docs/UI.md, "When something fails"). The title has no full stop.
 */
export function MessagePage({
  title,
  text,
  button,
  onPress,
  haptic = "none",
  failed = false,
  embedded = false,
  children,
}: {
  title: string;
  text?: string;
  button: string;
  onPress: () => void;
  haptic?: "none" | "tap";
  /** Something went wrong, so a screen reader says the title right away. */
  failed?: boolean;
  /** Part of a page that has its own padding. */
  embedded?: boolean;
  /** Goes above the button. */
  children?: ReactNode;
}) {
  const styles = useStyles();
  useEffect(() => {
    if (failed) AccessibilityInfo.announceForAccessibility(title);
  }, [failed, title]);
  return (
    <View
      style={[styles.message, !embedded && styles.page]}
      // The announcement does nothing on web, and both would speak twice on a phone.
      accessibilityRole={failed && Platform.OS === "web" ? "alert" : undefined}
    >
      <Text role="heading" accessibilityRole="header">
        {title}
      </Text>
      {text && <Text role="small">{text}</Text>}
      {children}
      <View style={styles.action}>
        <Button
          haptic={haptic}
          label={button}
          kind="primary"
          onPress={onPress}
        />
      </View>
    </View>
  );
}

/** A failed read that left nothing to show, with another go. */
export function FailedRead({
  title,
  retry,
  embedded = false,
}: {
  title: string;
  retry: () => void;
  embedded?: boolean;
}) {
  return (
    <MessagePage
      failed
      embedded={embedded}
      title={title}
      button="Try again"
      haptic="tap"
      onPress={retry}
    />
  );
}

const useStyles = themedStyles(() => ({
  message: { gap: 6 },
  page: { padding: 16 },
  action: { marginTop: 12, alignItems: "flex-start" },
}));
