import { useHeaderHeight } from "expo-router/react-navigation";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useRef,
} from "react";
import {
  KeyboardAvoidingView,
  type LayoutRectangle,
  ScrollView,
  type ScrollViewInstance,
  View,
  type ViewProps,
} from "react-native";
import { Button } from "@/ui/button";
import { useTextScale } from "@/ui/large-text";
import { ScreenTitle } from "@/ui/screen-title";
import { useListEnd, useTabRoom } from "@/ui/tab-room";
import { Text, themedStyles } from "@/ui/theme";

type Keep = (card: LayoutRectangle | null) => void;
const KeepContext = createContext<Keep>(() => {});

/**
 * Keeps a whole card in view over the keyboard, where Android only does the field. Takes
 * where the card is on the page, or null to stop.
 */
export const useKeepInView = (): Keep => useContext(KeepContext);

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
  const list = useRef<ScrollViewInstance>(null);
  const top = useRef(0);
  const height = useRef(0);
  const kept = useRef<LayoutRectangle | null>(null);
  const show = useCallback(() => {
    const card = kept.current;
    if (!card || height.current === 0) return;
    const y = card.y + card.height + 12 - height.current;
    // A card taller than the room shows from its top.
    if (y > top.current) list.current?.scrollTo({ y: Math.min(y, card.y) });
  }, []);
  const keep = useCallback<Keep>(
    (card) => {
      kept.current = card;
      show();
    },
    [show],
  );
  return (
    <KeyboardAvoidingView
      style={styles.flex}
      behavior="padding"
      keyboardVerticalOffset={headerHeight}
    >
      <ScrollView
        ref={list}
        testID="settings-page"
        style={styles.flex}
        onScroll={(e) => {
          top.current = e.nativeEvent.contentOffset.y;
        }}
        scrollEventThrottle={16}
        // The keyboard changes the height.
        onLayout={(e) => {
          height.current = e.nativeEvent.layout.height;
          show();
        }}
        contentContainerStyle={[
          styles.screen,
          room > 0 ? { paddingBottom: room } : end,
        ]}
        keyboardShouldPersistTaps="handled"
      >
        <ScreenTitle title={title} />
        <KeepContext.Provider value={keep}>{children}</KeepContext.Provider>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

export function Card({
  tight = false,
  onLayout,
  testID,
  children,
}: {
  /** For a card that holds only rows, which bring their own padding. */
  tight?: boolean;
  onLayout?: ViewProps["onLayout"];
  testID?: string;
  children: ReactNode;
}) {
  const styles = useStyles();
  return (
    <View
      style={[styles.card, tight && styles.tight]}
      onLayout={onLayout}
      testID={testID}
    >
      {children}
    </View>
  );
}

/** Words with a button beside them, in a row that wraps. The button goes under them when a long word wouldn't fit. */
export function Words({ style, ...props }: ViewProps) {
  const styles = useStyles();
  // On a phone `flexBasis` alone squeezed the words and split them, instead of wrapping.
  const least = 110 * useTextScale();
  return (
    <View
      {...props}
      style={[styles.words, { flexBasis: least, minWidth: least }, style]}
    />
  );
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
      <Words>
        <Text>{props.text}</Text>
      </Words>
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
  words: { flexGrow: 1, flexShrink: 1, maxWidth: "100%" },
}));
