import { MAX_NOTES_LENGTH, MAX_TITLE_LENGTH } from "@lite/core";
import {
  type ComponentRef,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";
import {
  Animated,
  Modal,
  Pressable,
  ScrollView,
  TextInput,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useReduceMotion } from "@/friends/components";
import { workoutClock } from "@/history/logic";
import { Text, themedStyles, useColors } from "@/ui/theme";

export interface SheetAction {
  label: string;
  onPress: () => void;
  /** A second line, like "Counts toward PRs". */
  hint?: string;
  danger?: boolean;
  selected?: boolean;
  disabled?: boolean;
  /** Overrides the spoken label, e.g. to name the exercise. */
  accessibilityLabel?: string;
}

/**
 * A bottom sheet of choices. A plain RN Modal, so it looks the same on
 * Android, iOS and web, where `Alert` has no buttons. Picking an action
 * closes the sheet first, so the action can open an alert or another sheet.
 */
export function ActionSheet({
  visible,
  title,
  subtitle,
  actions,
  onClose,
  children,
}: {
  visible: boolean;
  title: string;
  subtitle?: string | null;
  actions: readonly SheetAction[];
  onClose: () => void;
  /** Extra content above the actions. */
  children?: ReactNode;
}) {
  const styles = useStyles();
  const { bottom } = useSafeAreaInsets();
  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={onClose}
      statusBarTranslucent
    >
      <View style={styles.sheetRoot}>
        <Pressable
          style={styles.backdrop}
          onPress={onClose}
          accessibilityRole="button"
          accessibilityLabel="Close"
        />
        <View style={[styles.sheet, { paddingBottom: 16 + bottom }]}>
          <View style={styles.grabber} />
          <Text style={styles.sheetTitle} accessibilityRole="header">
            {title}
          </Text>
          {subtitle ? (
            <Text style={styles.sheetSubtitle}>{subtitle}</Text>
          ) : null}
          {children}
          <ScrollView
            style={styles.actions}
            bounces={false}
            // Long lists, like the rest picker, scroll instead of running off a small screen.
          >
            {actions.map((a) => (
              <Pressable
                key={a.label}
                disabled={a.disabled}
                onPress={() => {
                  onClose();
                  a.onPress();
                }}
                accessibilityRole="button"
                accessibilityLabel={a.accessibilityLabel ?? a.label}
                accessibilityState={{
                  disabled: a.disabled === true,
                  selected: a.selected === true,
                }}
                style={({ pressed }) => [
                  styles.action,
                  a.selected && styles.actionSelected,
                  a.disabled && styles.disabled,
                  pressed && styles.pressed,
                ]}
              >
                <View style={styles.flex}>
                  <Text
                    style={[
                      styles.actionText,
                      a.danger && styles.danger,
                      a.selected && styles.selectedText,
                    ]}
                  >
                    {a.label}
                  </Text>
                  {a.hint ? (
                    <Text
                      style={[
                        styles.actionHint,
                        a.selected && styles.selectedText,
                      ]}
                    >
                      {a.hint}
                    </Text>
                  ) : null}
                </View>
                {a.selected && <Text style={styles.selectedText}>✓</Text>}
              </Pressable>
            ))}
          </ScrollView>
          <Pressable
            onPress={onClose}
            accessibilityRole="button"
            accessibilityLabel="Cancel"
            style={({ pressed }) => [styles.cancel, pressed && styles.pressed]}
          >
            <Text style={styles.cancelText}>Cancel</Text>
          </Pressable>
        </View>
      </View>
    </Modal>
  );
}

/**
 * The PR moment (docs/UI.md, "The PR moment"): a banner that drops in over
 * the workout. The screen shows it only after a live tap on this device
 * earned a PR, never after a pull or a recompute.
 */
export function PrBanner({
  title,
  subtitle,
  onDismiss,
}: {
  title: string;
  subtitle: string;
  onDismiss: () => void;
}) {
  const styles = useStyles();
  const reduce = useReduceMotion() !== false;
  const enter = useRef(new Animated.Value(reduce ? 1 : 0)).current;
  useEffect(() => {
    if (reduce) {
      enter.setValue(1);
      return;
    }
    const anim = Animated.spring(enter, {
      toValue: 1,
      stiffness: 220,
      damping: 16,
      mass: 1,
      useNativeDriver: true,
    });
    anim.start();
    return () => anim.stop();
  }, [reduce, enter]);
  return (
    <Animated.View
      style={[
        styles.banner,
        {
          opacity: enter,
          transform: [
            {
              translateY: enter.interpolate({
                inputRange: [0, 1],
                outputRange: [-24, 0],
              }),
            },
            {
              scale: enter.interpolate({
                inputRange: [0, 1],
                outputRange: [0.96, 1],
              }),
            },
          ],
        },
      ]}
      accessibilityRole="alert"
      accessibilityLiveRegion="assertive"
    >
      <View style={styles.trophy}>
        <Text style={styles.trophyText}>PR</Text>
      </View>
      <View style={styles.flex}>
        <Text style={styles.bannerTitle}>{title}</Text>
        <Text style={styles.bannerSubtitle} numberOfLines={2}>
          {subtitle}
        </Text>
      </View>
      <Pressable
        onPress={onDismiss}
        hitSlop={10}
        accessibilityRole="button"
        accessibilityLabel="Dismiss PR"
        style={({ pressed }) => [styles.dismiss, pressed && styles.pressed]}
      >
        <Text style={styles.dismissText}>✕</Text>
      </Pressable>
    </Animated.View>
  );
}

/** Elapsed time since the workout started, ticking each second. Its own component, so only it re-renders. */
export function WorkoutClock({ startedAt }: { startedAt: string }) {
  const styles = useStyles();
  const [, tick] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    const t = setInterval(tick, 1000);
    return () => clearInterval(t);
  }, []);
  const label = workoutClock(Date.parse(startedAt), Date.now());
  return (
    <Text
      style={styles.clock}
      accessibilityLabel={`Elapsed ${label}`}
      // The clock changes every second; reading it out each time would drown the screen reader.
      accessibilityLiveRegion="none"
    >
      {label}
    </Text>
  );
}

/** What a field's save resolves to. False means the write failed and the field goes back to the saved text. */
export type CommitResult = boolean | undefined;

/**
 * Unsaved title and note edits on one screen. Text fields save on blur, but
 * tapping Finish or Back with the keyboard up doesn't always blur first, so
 * the screen flushes them before writes that end the edit, and each field
 * also saves when it unmounts unless the edits were dropped.
 */
export interface Drafts {
  /** Saves every field with unsaved edits, now. */
  flush(): void;
  /** The edits no longer matter (the workout is being deleted): skip saving on unmount. */
  drop(): void;
  /** Undoes `drop()`, e.g. when the delete failed and the screen stays. */
  keep(): void;
  readonly dropped: boolean;
  register(save: () => void): () => void;
}

export function useDrafts(): Drafts {
  const saves = useRef(new Set<() => void>());
  const dropped = useRef(false);
  return useMemo(
    () => ({
      flush() {
        for (const save of [...saves.current]) save();
      },
      drop() {
        dropped.current = true;
      },
      keep() {
        dropped.current = false;
      },
      get dropped() {
        return dropped.current;
      },
      register(save) {
        saves.current.add(save);
        return () => {
          saves.current.delete(save);
        };
      },
    }),
    [],
  );
}

/**
 * A text field's draft against its saved value. `pending` turns the draft
 * into the text to save, or null when there's nothing to save.
 */
function useDraft({
  value,
  pending,
  onCommit,
  drafts,
}: {
  value: string;
  pending: (draft: string, value: string) => string | null;
  onCommit: (text: string) => Promise<CommitResult> | CommitResult;
  drafts?: Drafts | undefined;
}) {
  const [draft, setDraft] = useState(value);
  const focused = useRef(false);
  const mounted = useRef(true);
  const latest = useRef({ draft, value, pending, onCommit });
  latest.current = { draft, value, pending, onCommit };
  // The text last sent to `onCommit`. Until `value` catches up, a second save
  // of the same text (flush then unmount, Done then blur) is skipped.
  const committed = useRef<string | null>(null);
  // Follow the saved text (another device changed it) unless mid-edit.
  useEffect(() => {
    committed.current = null;
    if (!focused.current) setDraft(value);
  }, [value]);
  const save = useCallback(() => {
    // Dropped edits stay unsaved on every path: blur, Done, flush and unmount.
    if (drafts?.dropped) return;
    const { draft, value, pending, onCommit } = latest.current;
    // Compare with a save still in flight, not only the last read: saving B
    // and then typing back to A must save A again.
    const text = pending(draft, committed.current ?? value);
    if (text === null) {
      // A blank title goes back to the saved one.
      if (mounted.current && draft !== value && draft.trim() === "")
        setDraft(value);
      return;
    }
    if (text === committed.current) return;
    committed.current = text;
    void Promise.resolve(onCommit(text)).then((ok) => {
      if (ok !== false) return;
      committed.current = null;
      // Back to the saved text, unless the user is already typing again.
      if (mounted.current && !focused.current) setDraft(latest.current.value);
    });
  }, [drafts]);
  useEffect(() => {
    mounted.current = true;
    const unregister = drafts?.register(save);
    return () => {
      mounted.current = false;
      unregister?.();
      save();
    };
  }, [drafts, save]);
  return {
    draft,
    setDraft: (t: string) => {
      setDraft(t);
      latest.current.draft = t;
    },
    onFocus: () => {
      focused.current = true;
    },
    onBlur: () => {
      focused.current = false;
      save();
    },
  };
}

const titlePending = (draft: string, value: string) => {
  const t = draft.trim();
  return t.length === 0 || t === value ? null : t;
};

const notesPending = (draft: string, value: string) =>
  draft.trim() === value.trim() ? null : draft;

/** A workout title, edited in place. Blank goes back to the saved title. */
export function TitleInput({
  value,
  onCommit,
  onDraftChange,
  drafts,
}: {
  value: string;
  onCommit: (title: string) => Promise<CommitResult> | CommitResult;
  /** Every keystroke, for a screen that needs the unsaved title. */
  onDraftChange?: (title: string) => void;
  drafts?: Drafts;
}) {
  const styles = useStyles();
  const c = useColors();
  const field = useDraft({ value, pending: titlePending, onCommit, drafts });
  // Every change, including a reset after a failed save or a rename from
  // another device, so the screen never holds a stale title.
  const report = useRef(onDraftChange);
  report.current = onDraftChange;
  useEffect(() => {
    report.current?.(field.draft);
  }, [field.draft]);
  return (
    <TextInput
      value={field.draft}
      onChangeText={field.setDraft}
      onFocus={field.onFocus}
      onBlur={field.onBlur}
      onSubmitEditing={field.onBlur}
      returnKeyType="done"
      maxLength={MAX_TITLE_LENGTH}
      accessibilityLabel="Workout title"
      placeholder="Workout"
      placeholderTextColor={c.muted}
      selectionColor={c.primary}
      style={styles.titleInput}
    />
  );
}

/** A multi-line note that saves when the field loses focus. */
export function NotesInput({
  value,
  placeholder,
  label,
  focusRequest = 0,
  onCommit,
  onBlur,
  drafts,
}: {
  value: string;
  placeholder: string;
  label: string;
  /** Bump it to put the cursor in the field, e.g. from an "Edit notes" menu item. */
  focusRequest?: number;
  onCommit: (text: string) => Promise<CommitResult> | CommitResult;
  /** After the field saved (or had nothing to save) on losing focus, with the text it holds. */
  onBlur?: (draft: string) => void;
  drafts?: Drafts;
}) {
  const styles = useStyles();
  const c = useColors();
  const ref = useRef<ComponentRef<typeof TextInput>>(null);
  const field = useDraft({ value, pending: notesPending, onCommit, drafts });
  useEffect(() => {
    if (focusRequest === 0) return;
    // After the sheet that asked has finished closing, or focus goes nowhere.
    const t = setTimeout(() => ref.current?.focus(), 350);
    return () => clearTimeout(t);
  }, [focusRequest]);
  return (
    <TextInput
      ref={ref}
      value={field.draft}
      onChangeText={field.setDraft}
      onFocus={field.onFocus}
      onBlur={() => {
        field.onBlur();
        onBlur?.(field.draft);
      }}
      multiline
      maxLength={MAX_NOTES_LENGTH}
      accessibilityLabel={label}
      placeholder={placeholder}
      placeholderTextColor={c.muted}
      selectionColor={c.primary}
      style={styles.notesInput}
    />
  );
}

const useStyles = themedStyles((c) => ({
  flex: { flex: 1 },
  pressed: { opacity: 0.7 },
  disabled: { opacity: 0.4 },
  sheetRoot: { flex: 1, justifyContent: "flex-end" },
  backdrop: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: "rgba(0,0,0,0.45)",
  },
  sheet: {
    maxHeight: "88%",
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
    paddingHorizontal: 16,
    paddingTop: 10,
    gap: 8,
    backgroundColor: c.background,
  },
  grabber: {
    alignSelf: "center",
    width: 36,
    height: 4,
    borderRadius: 2,
    backgroundColor: c.secondary,
    marginBottom: 6,
  },
  sheetTitle: { fontSize: 18, fontWeight: "700", paddingHorizontal: 4 },
  sheetSubtitle: { fontSize: 14, color: c.muted, paddingHorizontal: 4 },
  actions: {
    flexGrow: 0,
    flexShrink: 1,
    borderRadius: 20,
    overflow: "hidden",
    backgroundColor: c.surface,
    marginTop: 4,
  },
  action: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: 52,
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: c.background,
  },
  actionSelected: { backgroundColor: c.secondary },
  actionText: { fontSize: 16, fontWeight: "600" },
  actionHint: { fontSize: 13, color: c.muted, marginTop: 1 },
  selectedText: { color: c.text, fontWeight: "700" },
  danger: { color: c.error },
  cancel: {
    minHeight: 48,
    borderRadius: 24,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: c.surface,
  },
  cancelText: { fontSize: 16, fontWeight: "600", color: c.primary },
  banner: {
    position: "absolute",
    top: 8,
    left: 12,
    right: 12,
    zIndex: 10,
    elevation: 6,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    borderRadius: 20,
    paddingVertical: 12,
    paddingHorizontal: 14,
    backgroundColor: c.pr,
    shadowColor: "#000",
    shadowOpacity: 0.18,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 4 },
  },
  trophy: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: c.text,
  },
  trophyText: { fontSize: 14, fontWeight: "900", color: c.pr },
  bannerTitle: { fontSize: 16, fontWeight: "800" },
  bannerSubtitle: { fontSize: 14, marginTop: 1 },
  dismiss: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: "center",
    justifyContent: "center",
  },
  dismissText: { fontSize: 16, fontWeight: "700" },
  titleInput: {
    fontSize: 24,
    fontWeight: "800",
    color: c.text,
    paddingVertical: 2,
    paddingHorizontal: 0,
  },
  notesInput: {
    minHeight: 40,
    fontSize: 15,
    color: c.text,
    borderLeftWidth: 3,
    borderLeftColor: c.secondary,
    paddingLeft: 10,
    paddingVertical: 4,
    textAlignVertical: "top",
  },
  clock: { fontSize: 15, fontWeight: "700", fontVariant: ["tabular-nums"] },
}));
