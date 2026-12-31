import type { ReactNode } from "react";
import { ScrollView, View } from "react-native";
import { ScreenTitle } from "@/ui/screen-title";
import { useTabRoom } from "@/ui/tab-room";
import { Text, themedStyles } from "@/ui/theme";

export function Page({
  title,
  back = false,
  children,
}: {
  title: string;
  /** For a page under Settings. In the app it'd be a route of its own, without the tab bar. */
  back?: boolean;
  children: ReactNode;
}) {
  const styles = useStyles();
  const room = useTabRoom();
  return (
    <ScrollView
      style={styles.flex}
      contentContainerStyle={[
        styles.screen,
        room > 0 && { paddingBottom: room },
      ]}
      keyboardShouldPersistTaps="handled"
    >
      <ScreenTitle title={title} headerBackVisible={back} />
      {children}
    </ScrollView>
  );
}

export function Card({
  children,
  tight = false,
}: {
  children: ReactNode;
  /** For a card that holds only rows. */
  tight?: boolean;
}) {
  const styles = useStyles();
  return <View style={[styles.card, tight && styles.tight]}>{children}</View>;
}

/** The first letter of your name. */
export function Avatar({ name, size }: { name: string; size: number }) {
  const styles = useStyles();
  return (
    <View
      style={[styles.avatar, { width: size, height: size }]}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <Text allowFontScaling={false} style={styles.letter}>
        {[...name.trim()][0]?.toUpperCase() ?? "?"}
      </Text>
    </View>
  );
}

const useStyles = themedStyles((c) => ({
  flex: { flex: 1 },
  screen: { padding: 16, paddingBottom: 48, gap: 12 },
  card: {
    borderRadius: 24,
    padding: 16,
    gap: 16,
    backgroundColor: c.surface,
    overflow: "hidden",
  },
  tight: { paddingHorizontal: 0, paddingVertical: 8, gap: 0 },
  avatar: {
    borderRadius: 100,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: c.accent,
  },
  letter: { fontSize: 22, fontWeight: "700", color: c.onAccent },
}));
