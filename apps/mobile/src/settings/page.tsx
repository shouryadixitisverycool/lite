import { useHeaderHeight } from "expo-router/react-navigation";
import type { ReactNode } from "react";
import { KeyboardAvoidingView, ScrollView, View } from "react-native";
import { Button } from "@/ui/button";
import { ScreenTitle } from "@/ui/screen-title";
import { useListEnd, useTabRoom } from "@/ui/tab-room";
import { Text, themedStyles } from "@/ui/theme";

/** Settings, or a page under it: cards that scroll. */
export function Page({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  const styles = useStyles();
  const room = useTabRoom();
  const end = useListEnd(48);
  // KeyboardAvoidingView only knows its place under the header, so it would come up short by that much.
  const headerHeight = useHeaderHeight();
  return (
    <KeyboardAvoidingView
      style={styles.flex}
      behavior="padding"
      keyboardVerticalOffset={headerHeight}
    >
      <ScrollView
        style={styles.flex}
        contentContainerStyle={[
          styles.screen,
          room > 0 ? { paddingBottom: room } : end,
        ]}
        keyboardShouldPersistTaps="handled"
      >
        <ScreenTitle title={title} />
        {children}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

export function Card({
  tight = false,
  children,
}: {
  /** For a card that holds only rows, which bring their own padding. */
  tight?: boolean;
  children: ReactNode;
}) {
  const styles = useStyles();
  return <View style={[styles.card, tight && styles.tight]}>{children}</View>;
}

/** Rows in a card with other things, out to its sides. */
export function Rows({ children }: { children: ReactNode }) {
  const styles = useStyles();
  return <View style={styles.rows}>{children}</View>;
}

/** A name over one control, with an optional hint under it and what went wrong. */
export function Field({
  name,
  hint,
  error,
  children,
}: {
  name: string;
  hint?: string;
  error?: string | null;
  children: ReactNode;
}) {
  const styles = useStyles();
  return (
    <View style={styles.field}>
      <Text style={styles.name}>{name}</Text>
      {children}
      {hint && <Text role="small">{hint}</Text>}
      {error ? (
        <Text role="small" style={styles.error} accessibilityRole="alert">
          {error}
        </Text>
      ) : null}
    </View>
  );
}

/** Something that keeps a setting from working, and the button that fixes it. */
export function Problem(props: {
  text: string;
  action: string;
  /** The button's name for screen readers, which says what it's for. */
  spoken?: string;
  disabled?: boolean;
  onPress: () => void;
}) {
  const styles = useStyles();
  return (
    <View style={styles.problem}>
      <Text style={styles.problemText}>{props.text}</Text>
      <Button
        label={props.action}
        kind="primary"
        disabled={props.disabled ?? false}
        accessibilityLabel={props.spoken ?? props.action}
        onPress={props.onPress}
      />
    </View>
  );
}

const useStyles = themedStyles((c) => ({
  flex: { flex: 1, backgroundColor: c.background },
  screen: { padding: 16, gap: 12 },
  card: {
    borderRadius: 24,
    padding: 16,
    gap: 16,
    backgroundColor: c.surface,
    overflow: "hidden",
  },
  tight: { paddingHorizontal: 0, paddingVertical: 8, gap: 0 },
  rows: { marginHorizontal: -16 },
  field: { gap: 10 },
  name: { fontWeight: "600" },
  error: { color: c.error },
  problem: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 12,
    borderRadius: 16,
    padding: 12,
    backgroundColor: c.secondary,
  },
  // Large text puts the button under the words.
  problemText: { flexGrow: 1, flexShrink: 1, flexBasis: 140 },
}));
