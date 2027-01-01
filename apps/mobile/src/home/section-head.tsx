import { View } from "react-native";
import { Icon } from "@/ui/icon";
import { useLargeText } from "@/ui/large-text";
import { Pressable } from "@/ui/pressable";
import { Text, themedStyles } from "@/ui/theme";

/** A heading, with one thing to open on its right. */
export function Head({
  title,
  action,
  onAction,
  hint,
}: {
  title?: string | undefined;
  /** Leave it out when there's nothing to open yet. */
  action?: string | undefined;
  onAction: () => void;
  hint?: string;
}) {
  const styles = useStyles();
  const large = useLargeText();
  return (
    <View style={[styles.head, large && styles.headLarge]}>
      {title ? (
        <Text role="heading" style={styles.title} accessibilityRole="header">
          {title}
        </Text>
      ) : (
        <View style={styles.title} />
      )}
      {action && <More label={action} onPress={onAction} hint={hint} />}
    </View>
  );
}

/** Quiet words with an arrow, for the way to a whole page. */
export function More({
  label,
  onPress,
  hint,
}: {
  label: string;
  onPress: () => void;
  hint?: string | undefined;
}) {
  const styles = useStyles();
  return (
    <Pressable
      feedback="dim"
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={hint}
      style={styles.more}
    >
      <Text style={styles.moreText}>{label}</Text>
      <Icon name="chevron_right" size="small" color="muted" />
    </Pressable>
  );
}

const useStyles = themedStyles((c) => ({
  head: {
    flexGrow: 1,
    flexShrink: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    minHeight: 48,
  },
  headLarge: { flexWrap: "wrap" },
  title: { flexGrow: 1, flexShrink: 1 },
  more: {
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
    minHeight: 48,
    marginRight: -4,
    flexShrink: 1,
  },
  moreText: { color: c.muted, flexShrink: 1 },
}));
