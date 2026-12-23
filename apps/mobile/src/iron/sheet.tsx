import { type ReactNode, useEffect, useRef, useSyncExternalStore } from "react";
import {
  Animated,
  KeyboardAvoidingView,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useReduceMotion } from "@/friends/components";
import { Haptic } from "@/ui/haptic";
import { Text, themedStyles, useColors } from "@/ui/theme";
import { Glyph, type GlyphName } from "./glyph";
import { Pad } from "./kit";
import { usePan } from "./use-pan";

/** A steel drawer from the bottom edge. Push it back down, tap above it, or press back. */
export function Sheet({
  visible,
  onClose,
  title,
  children,
}: {
  visible: boolean;
  onClose: () => void;
  title?: string | undefined;
  children: ReactNode;
}) {
  const styles = useStyles();
  const { bottom } = useSafeAreaInsets();
  const reduce = useReduceMotion() !== false;
  const y = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (visible) y.setValue(0);
  }, [visible, y]);
  const pan = usePan({
    axis: "y",
    onMove: ({ dy }) => y.setValue(Math.max(0, dy)),
    onEnd: ({ dy, vy }, cancelled) => {
      if (!cancelled && (dy > 110 || vy > 0.9)) return onClose();
      if (reduce) return y.setValue(0);
      Animated.spring(y, {
        toValue: 0,
        stiffness: 300,
        damping: 28,
        mass: 1,
        useNativeDriver: true,
      }).start();
    },
  });
  return (
    <Modal
      visible={visible}
      transparent
      animationType={reduce ? "fade" : "slide"}
      onRequestClose={onClose}
      statusBarTranslucent
      navigationBarTranslucent
    >
      <KeyboardAvoidingView style={styles.host} behavior="padding">
        <Pressable
          style={StyleSheet.absoluteFill}
          onPress={onClose}
          accessibilityRole="button"
          accessibilityLabel="Close"
        />
        <Animated.View
          onAccessibilityEscape={onClose}
          style={[
            styles.sheet,
            { paddingBottom: 16 + bottom, transform: [{ translateY: y }] },
          ]}
        >
          <View {...pan} style={styles.handle}>
            <View style={styles.grip} />
            {title !== undefined && (
              <Text
                style={styles.title}
                numberOfLines={2}
                accessibilityRole="header"
              >
                {title}
              </Text>
            )}
          </View>
          <ScrollView
            bounces={false}
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={styles.content}
          >
            {children}
          </ScrollView>
        </Animated.View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

/** One line in a sheet: a shape and a word. */
export function Choice({
  glyph,
  label,
  detail,
  onPress,
  selected,
  danger = false,
  disabled = false,
  accessibilityLabel,
}: {
  glyph?: GlyphName;
  label: string;
  detail?: string | undefined;
  onPress: () => void;
  selected?: boolean;
  danger?: boolean;
  disabled?: boolean;
  accessibilityLabel?: string;
}) {
  const styles = useStyles();
  const c = useColors();
  const ink = danger ? c.error : c.text;
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={
        selected === undefined ? { disabled } : { disabled, selected }
      }
      style={({ pressed }) => [
        styles.choice,
        selected && styles.on,
        disabled && styles.off,
        pressed && styles.sunk,
      ]}
    >
      {glyph && <Glyph name={glyph} size={26} color={ink} />}
      <Text style={[styles.choiceText, { color: ink }]} numberOfLines={1}>
        {label}
      </Text>
      {detail !== undefined && <Text style={styles.detail}>{detail}</Text>}
      {selected && <Glyph name="check" size={24} color={ink} />}
    </Pressable>
  );
}

// One dialog at a time for the whole app, so every question looks and works the same on every platform.

export interface Question {
  title: string;
  /** Only what's needed to avoid a mistake. */
  message?: string | undefined;
  confirm: string;
  /** Can't be undone: the answer has to be held. */
  destructive?: boolean | undefined;
  cancel?: string | undefined;
}

type Shown =
  | { kind: "ask"; question: Question; answer: (yes: boolean) => void }
  | { kind: "tell"; title: string; message: string; good: boolean }
  | null;

let shown: Shown = null;
let hosts = 0;
const listeners = new Set<() => void>();
const show = (next: Shown) => {
  if (shown?.kind === "ask" && next !== null) shown.answer(false);
  shown = next;
  for (const l of listeners) l();
};

/** Whether a DialogHost is mounted. Without one (a unit test), callers use the system alert. */
export const canShowDialogs = () => hosts > 0;

export const askQuestion = (question: Question): Promise<boolean> =>
  new Promise((resolve) => {
    Haptic.stop();
    show({ kind: "ask", question, answer: resolve });
  });

/** A note at the top. `good` news doesn't buzz or turn red. */
export const tell = (title: string, message: string, good = false) => {
  if (!good) Haptic.stop();
  show({ kind: "tell", title, message, good });
};

const TELL_MS = 6000;

export function DialogHost() {
  const styles = useStyles();
  const c = useColors();
  const { top } = useSafeAreaInsets();
  const now = useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => shown,
    () => null,
  );
  useEffect(() => {
    hosts++;
    return () => {
      hosts--;
    };
  }, []);
  useEffect(() => {
    if (now?.kind !== "tell") return;
    const t = setTimeout(() => {
      if (shown === now) show(null);
    }, TELL_MS);
    return () => clearTimeout(t);
  }, [now]);
  const last = useRef<Extract<Shown, { kind: "ask" }> | null>(null);
  if (now?.kind === "ask") last.current = now;
  const q = last.current?.question;
  const answer = (yes: boolean) => {
    const a = now?.kind === "ask" ? now.answer : null;
    show(null);
    if (yes && q?.destructive) Haptic.drop(0.6);
    a?.(yes);
  };
  return (
    <>
      <Sheet
        visible={now?.kind === "ask"}
        onClose={() => answer(false)}
        title={q?.title}
      >
        {q?.message ? <Text style={styles.message}>{q.message}</Text> : null}
        <View style={styles.answers}>
          <Pad
            style={styles.flex}
            label={q?.cancel ?? "Keep"}
            onPress={() => answer(false)}
          />
          <Pad
            style={styles.flex}
            kind={q?.destructive ? "danger" : "iron"}
            hold={q?.destructive === true}
            label={q?.confirm ?? ""}
            onPress={() => answer(true)}
          />
        </View>
      </Sheet>
      {now?.kind === "tell" && (
        <Pressable
          style={[styles.tell, now.good && styles.good, { top: top + 8 }]}
          onPress={() => show(null)}
          accessibilityRole="alert"
          accessibilityLiveRegion="assertive"
          accessibilityLabel={`${now.title}. ${now.message}`}
        >
          <Glyph
            name={now.good ? "check" : "alert"}
            size={26}
            color={now.good ? c.text : c.error}
          />
          <View style={styles.flex}>
            <Text style={styles.tellTitle}>{now.title}</Text>
            {now.message ? (
              <Text style={styles.tellText} numberOfLines={4}>
                {now.message}
              </Text>
            ) : null}
          </View>
        </Pressable>
      )}
    </>
  );
}

const useStyles = themedStyles((c) => ({
  flex: { flex: 1 },
  host: {
    flex: 1,
    justifyContent: "flex-end",
    backgroundColor: "rgba(8,9,10,0.5)",
  },
  sheet: {
    maxHeight: "88%",
    borderTopLeftRadius: 16,
    borderTopRightRadius: 16,
    backgroundColor: c.surface,
  },
  handle: { paddingTop: 10, paddingHorizontal: 20, paddingBottom: 8, gap: 12 },
  grip: {
    alignSelf: "center",
    width: 56,
    height: 6,
    borderRadius: 3,
    backgroundColor: c.secondary,
  },
  title: { fontSize: 28, lineHeight: 32, fontWeight: "800" },
  content: { paddingHorizontal: 20, gap: 10 },
  choice: {
    minHeight: 56,
    borderRadius: 10,
    paddingHorizontal: 12,
    marginHorizontal: -12,
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
  },
  choiceText: { flex: 1, fontSize: 22 },
  detail: { fontSize: 20, color: c.muted },
  on: { backgroundColor: c.well },
  off: { opacity: 0.38 },
  sunk: { transform: [{ translateY: 2 }] },
  message: { fontSize: 19, color: c.muted },
  answers: { flexDirection: "row", gap: 10, paddingTop: 8 },
  tell: {
    position: "absolute",
    left: 12,
    right: 12,
    zIndex: 50,
    elevation: 12,
    flexDirection: "row",
    gap: 12,
    padding: 16,
    borderRadius: 10,
    backgroundColor: c.surface,
    borderLeftWidth: 6,
    borderLeftColor: c.error,
  },
  good: { borderLeftColor: c.text },
  tellTitle: { fontSize: 21, fontWeight: "800" },
  tellText: { fontSize: 17, color: c.muted },
}));
