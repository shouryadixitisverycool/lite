// The frames the versions share: a sheet that floats with One UI and docks with Material, and a small menu beside its button.
import { type ReactNode, useEffect, useRef, useState } from "react";
import {
  Animated,
  Modal,
  Pressable as NativePressable,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
  type ViewInstance,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAppearance } from "@/ui/appearance";
import { BottomSheet, SheetScroll } from "@/ui/bottom-sheet";
import { floatingCard } from "@/ui/floating-card";
import { Icon } from "@/ui/icon";
import { Pressable } from "@/ui/pressable";
import { useReduceMotion } from "@/ui/reduce-motion";
import { Text, themedStyles } from "@/ui/theme";

/** No Cancel: a drag, a tap outside and back close it, and a screen reader finds "Close" on the dim. */
export function MenuSheet({
  visible,
  onClose,
  children,
  footer,
}: {
  visible: boolean;
  onClose: () => void;
  children: ReactNode;
  /** Stays under what scrolls. */
  footer?: ReactNode;
}) {
  const styles = useStyles();
  const { bottom } = useSafeAreaInsets();
  const floats = useAppearance().nav === "one-ui";
  return (
    <BottomSheet
      visible={visible}
      avoidsKeyboard
      onClose={onClose}
      style={{
        ...styles.sheet,
        ...(floats && { ...styles.floating, marginBottom: 8 + bottom }),
      }}
    >
      <SheetScroll
        style={styles.scroll}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.content}
      >
        {children}
      </SheetScroll>
      {footer}
    </BottomSheet>
  );
}

export interface Spot {
  top: number;
  right: number;
}

/** Where a menu goes for the button it belongs to. */
export function useSpot() {
  const button = useRef<ViewInstance>(null);
  const { width } = useWindowDimensions();
  const [spot, setSpot] = useState<Spot | null>(null);
  const open = () =>
    button.current?.measureInWindow((x, y, w, h) =>
      setSpot({ top: y + h - 4, right: Math.max(8, width - x - w) }),
    );
  return { button, spot, open, close: () => setSpot(null) };
}

/** A small card that grows out of its button. */
export function Popover({
  spot,
  onClose,
  children,
}: {
  spot: Spot | null;
  onClose: () => void;
  children: ReactNode;
}) {
  const styles = useStyles();
  const { height, width } = useWindowDimensions();
  const { bottom, top } = useSafeAreaInsets();
  const [tall, setTall] = useState(0);
  const still = useReduceMotion() !== false;
  const [grow] = useState(() => new Animated.Value(0));
  const open = spot !== null;
  useEffect(() => {
    if (!open) return grow.setValue(0);
    if (still) return grow.setValue(1);
    Animated.spring(grow, {
      toValue: 1,
      stiffness: 420,
      damping: 30,
      mass: 1,
      useNativeDriver: true,
    }).start();
  }, [open, still, grow]);
  if (!spot) return null;
  const lowest = height - bottom - 16 - tall;
  return (
    <Modal transparent animationType="fade" onRequestClose={onClose}>
      <NativePressable
        style={styles.scrim}
        onPress={onClose}
        accessibilityRole="button"
        accessibilityLabel="Close"
      />
      <Animated.View
        onLayout={(e) => setTall(e.nativeEvent.layout.height)}
        style={[
          styles.popover,
          {
            top: Math.max(top + 8, Math.min(spot.top, lowest)),
            right: spot.right,
            maxHeight: height - top - bottom - 24,
            maxWidth: width - spot.right - 8,
            opacity: grow,
            transformOrigin: "top right",
            transform: [
              {
                scale: grow.interpolate({
                  inputRange: [0, 1],
                  outputRange: [0.85, 1],
                }),
              },
            ],
          },
        ]}
      >
        <ScrollView bounces={false} contentContainerStyle={styles.lines}>
          {children}
        </ScrollView>
      </Animated.View>
    </Modal>
  );
}

/** One line of a popover. */
export function PopoverLine({
  label,
  value,
  quiet = false,
  onPress,
}: {
  label: string;
  value?: string;
  quiet?: boolean;
  onPress: () => void;
}) {
  const styles = useStyles();
  return (
    <Pressable
      haptic="tap"
      feedback="dim"
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={value ? `${label}, ${value}` : label}
      style={styles.line}
    >
      <Text style={[styles.lineText, quiet && styles.quiet]}>{label}</Text>
      {value !== undefined && <Text role="small">{value}</Text>}
    </Pressable>
  );
}

/** The exercise's name, which opens its page. */
export function TitleLink({
  title,
  about,
  hint,
  onPress,
}: {
  title: string;
  about: string;
  hint: string;
  onPress: () => void;
}) {
  const styles = useStyles();
  return (
    <Pressable
      feedback="dim"
      onPress={onPress}
      accessibilityRole="link"
      accessibilityLabel={title}
      accessibilityHint={hint}
      style={styles.titleLink}
    >
      <View style={styles.titleText}>
        <Text role="title">{title}</Text>
        <Text role="small">{about}</Text>
      </View>
      <Icon name="chevron_right" color="muted" />
    </Pressable>
  );
}

/** Red only once it asks. Until then it's the quietest thing here. */
export function QuietButton({
  label,
  spoken = label,
  onPress,
}: {
  label: string;
  spoken?: string;
  onPress: () => void;
}) {
  const styles = useStyles();
  return (
    <Pressable
      haptic="tap"
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={spoken}
      style={styles.quietButton}
    >
      <Text style={styles.quiet}>{label}</Text>
    </Pressable>
  );
}

const useStyles = themedStyles((c, dark) => ({
  sheet: {
    maxHeight: "88%",
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
    paddingTop: 20,
  },
  floating: {
    marginHorizontal: 8,
    borderRadius: 28,
    paddingBottom: 16,
  },
  scroll: { flexGrow: 0, flexShrink: 1 },
  content: { gap: 16 },
  scrim: { ...StyleSheet.absoluteFill, backgroundColor: "rgba(0,0,0,0.25)" },
  popover: {
    position: "absolute",
    ...floatingCard(c, dark),
    borderRadius: 24,
    minWidth: 232,
    overflow: "hidden",
  },
  lines: { paddingVertical: 8 },
  line: {
    minHeight: 52,
    paddingHorizontal: 20,
    paddingVertical: 10,
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    columnGap: 16,
  },
  lineText: { fontWeight: "600" },
  quiet: { fontSize: 14, fontWeight: "400", color: c.muted },
  titleLink: {
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  titleText: { flex: 1, gap: 2 },
  quietButton: {
    minHeight: 48,
    minWidth: 48,
    paddingHorizontal: 12,
    alignItems: "center",
    justifyContent: "center",
  },
}));
