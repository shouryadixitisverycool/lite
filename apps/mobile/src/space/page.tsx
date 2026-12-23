import { type ReactNode, useEffect, useState } from "react";
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Pressable,
  RefreshControl,
  ScrollView,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { ReadFailure } from "@/friends/use-focused-read";
import { useSatelliteRoom } from "@/scene/satellite";
import { Haptic } from "@/ui/haptic";
import { Text, themedStyles, useColors } from "@/ui/theme";
import { Box } from "./box";
import { Glyph, type GlyphName } from "./glyph";
import { Key } from "./key";
import { SHRINK_SPACE } from "./zoom-stack";

/**
 * A place you zoomed into. The big name says where you are; the corner it
 * leaves free at the bottom is the way back out.
 */
export function Page({
  title,
  right,
  refreshing,
  onRefresh,
  footer,
  children,
}: {
  title?: string | undefined;
  right?: ReactNode;
  refreshing?: boolean;
  onRefresh?: () => void;
  /** Stays under the thumb, right of the way out. */
  footer?: ReactNode;
  children?: ReactNode;
}) {
  const styles = useStyles();
  const c = useColors();
  const { top, bottom } = useSafeAreaInsets();
  const room = useSatelliteRoom();
  return (
    <KeyboardAvoidingView style={styles.root} behavior="padding">
      <ScrollView
        contentContainerStyle={[
          styles.body,
          { paddingTop: top + 12, paddingBottom: SHRINK_SPACE + bottom + 24 },
        ]}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        refreshControl={
          onRefresh ? (
            <RefreshControl
              refreshing={refreshing ?? false}
              onRefresh={onRefresh}
              tintColor={c.text}
              colors={[c.text]}
            />
          ) : undefined
        }
      >
        {title !== undefined && (
          <View style={styles.head}>
            <Text style={styles.title} accessibilityRole="header">
              {title}
            </Text>
            {right}
          </View>
        )}
        {children}
      </ScrollView>
      {/* The ground. The way out and the main key stand on it, and the page passes behind. */}
      <View
        style={[styles.ground, { height: SHRINK_SPACE + bottom }]}
        pointerEvents={footer ? "box-none" : "none"}
      >
        {footer ? (
          <View
            style={[styles.footer, { marginRight: 14 + room }]}
            pointerEvents="box-none"
          >
            {footer}
          </View>
        ) : null}
      </View>
    </KeyboardAvoidingView>
  );
}

export function Heading({ text }: { text: string }) {
  const styles = useStyles();
  return (
    <Text style={styles.heading} accessibilityRole="header">
      {text}
    </Text>
  );
}

/** Loading, missing and failed all look the same: one hollow block, one line, one way on. */
export function Blank({
  glyph,
  text,
  busy = false,
  alert = false,
  children,
}: {
  glyph?: GlyphName;
  text?: string;
  busy?: boolean;
  alert?: boolean;
  children?: ReactNode;
}) {
  const styles = useStyles();
  const c = useColors();
  return (
    <View
      style={styles.blank}
      {...(alert && { accessibilityRole: "alert" as const })}
    >
      {busy || glyph ? (
        <Box w={112} h={112} deep={24} hollow={c.muted}>
          {busy ? (
            <ActivityIndicator
              color={c.text}
              size="large"
              accessibilityLabel={text ?? "Loading"}
            />
          ) : glyph ? (
            <Glyph name={glyph} size={48} color={c.muted} />
          ) : null}
        </Box>
      ) : null}
      {text ? <Text style={styles.blankText}>{text}</Text> : null}
      {children}
    </View>
  );
}

/** A read this quick needs no spinner, and one would only flicker. */
const PATIENCE_MS = 250;

/** What a page shows before its first read lands: a hollow block if it's slow, or a way to try again. */
export function Unread({
  failure,
  onRetry,
}: {
  failure: ReadFailure | null;
  onRetry: () => void;
}) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setSlow(true), PATIENCE_MS);
    return () => clearTimeout(t);
  }, []);
  if (!failure) return slow ? <Blank busy /> : null;
  return (
    <Blank glyph="sync" alert text={failure.title}>
      <Fault text={failure.detail} />
      <Key label="Try again" onPress={onRetry} />
    </Blank>
  );
}

/** Big numbers with a word under each. */
export function Facts({
  items,
}: {
  items: readonly {
    label: string;
    value: string | null;
    trend?: -1 | 0 | 1;
  }[];
}) {
  const styles = useStyles();
  const c = useColors();
  return (
    <View style={styles.facts}>
      {items
        .filter((i) => i.value !== null)
        .map((i) => (
          <View
            key={i.label}
            style={styles.fact}
            accessible
            accessibilityLabel={`${i.label}: ${i.value}`}
          >
            <Text
              style={[
                styles.factValue,
                i.trend === 1 && { color: c.success },
                i.trend === -1 && { color: c.error },
              ]}
              numberOfLines={1}
              adjustsFontSizeToFit
            >
              {i.value}
            </Text>
            <Text style={styles.factLabel}>{i.label}</Text>
          </View>
        ))}
    </View>
  );
}

/** A flat row you can go into. */
export function Line({
  glyph,
  title,
  detail,
  onPress,
  right,
  disabled = false,
  a11y,
}: {
  glyph?: GlyphName;
  title: string;
  detail?: string | null;
  onPress?: () => void;
  right?: ReactNode;
  disabled?: boolean;
  a11y?: string;
}) {
  const styles = useStyles();
  const c = useColors();
  const inside = (
    <>
      {glyph ? <Glyph name={glyph} size={24} color={c.muted} /> : null}
      <View style={styles.grow}>
        <Text style={styles.lineTitle} numberOfLines={2}>
          {title}
        </Text>
        {detail ? <Text style={styles.lineDetail}>{detail}</Text> : null}
      </View>
      {right}
    </>
  );
  if (!onPress) return <View style={styles.line}>{inside}</View>;
  return (
    <Pressable
      disabled={disabled}
      onPress={() => {
        Haptic.click();
        onPress();
      }}
      accessibilityRole="button"
      accessibilityLabel={a11y ?? [title, detail].filter(Boolean).join(", ")}
      accessibilityState={{ disabled }}
      style={({ pressed }) => [
        styles.line,
        (pressed || disabled) && { opacity: 0.5 },
      ]}
    >
      {inside}
      <Glyph name="right" size={20} color={c.muted} />
    </Pressable>
  );
}

export function Fault({ text }: { text: string }) {
  const styles = useStyles();
  return (
    <Text style={styles.fault} accessibilityRole="alert">
      {text}
    </Text>
  );
}

const useStyles = themedStyles((c) => ({
  root: { flex: 1 },
  grow: { flex: 1 },
  body: { paddingHorizontal: 20, gap: 16 },
  head: { flexDirection: "row", alignItems: "flex-start", gap: 12 },
  title: { flex: 1, fontSize: 44, lineHeight: 50, fontWeight: "800" },
  heading: { fontSize: 26, fontWeight: "800", marginTop: 12 },
  ground: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: c.floor,
  },
  footer: {
    height: 70,
    marginLeft: 84,
    flexDirection: "row",
    gap: 10,
    alignItems: "flex-end",
    justifyContent: "flex-end",
  },
  blank: { alignItems: "center", gap: 18, paddingVertical: 72 },
  blankText: {
    fontSize: 24,
    lineHeight: 28,
    fontWeight: "600",
    textAlign: "center",
    color: c.muted,
  },
  facts: { flexDirection: "row", gap: 14 },
  // As wide as its number needs, so a long volume takes room from "13".
  fact: { flexGrow: 1, flexShrink: 1 },
  factValue: {
    fontSize: 30,
    lineHeight: 33,
    fontWeight: "800",
    fontVariant: ["tabular-nums"],
  },
  factLabel: { fontSize: 17, color: c.muted, fontWeight: "600" },
  line: {
    minHeight: 60,
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    borderBottomWidth: 2,
    borderBottomColor: c.secondary,
    paddingVertical: 8,
  },
  lineTitle: { fontSize: 22, lineHeight: 25, fontWeight: "600" },
  lineDetail: { fontSize: 17, lineHeight: 20, color: c.muted },
  fault: { fontSize: 19, lineHeight: 23, fontWeight: "600", color: c.error },
}));
