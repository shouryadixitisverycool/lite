import { type ReactNode, useEffect, useRef, useState } from "react";
import { Animated, Modal, Pressable, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useReduceMotion } from "@/friends/components";
import { fonts, Text, themedStyles, useColors } from "@/ui/theme";
import { PrMark } from "./pr-mark";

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
          <Text
            role="heading"
            style={styles.sheetTitle}
            accessibilityRole="header"
          >
            {title}
          </Text>
          {subtitle ? (
            <Text role="small" style={styles.sheetSubtitle}>
              {subtitle}
            </Text>
          ) : null}
          {children}
          <View style={styles.actions}>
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
          </View>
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
      <PrMark />
      <View style={styles.flex}>
        <Text style={styles.bannerTitle}>{title}</Text>
        <Text role="small" numberOfLines={2}>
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

/** A workout title, edited in place. Blank goes back to the saved title. */
export function TitleInput({
  value,
  onCommit,
}: {
  value: string;
  onCommit: (title: string) => void;
}) {
  const styles = useStyles();
  const c = useColors();
  const [draft, setDraft] = useState(value);
  const focused = useRef(false);
  // Follow the saved title (another device renamed it) unless mid-edit.
  useEffect(() => {
    if (!focused.current) setDraft(value);
  }, [value]);
  const commit = () => {
    focused.current = false;
    const t = draft.trim();
    if (t.length === 0 || t === value) return setDraft(value);
    onCommit(t);
  };
  return (
    <TextInput
      value={draft}
      onChangeText={setDraft}
      onFocus={() => {
        focused.current = true;
      }}
      onBlur={commit}
      onSubmitEditing={commit}
      returnKeyType="done"
      maxLength={120}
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
  autoFocus,
  onCommit,
}: {
  value: string;
  placeholder: string;
  label: string;
  autoFocus?: boolean;
  onCommit: (text: string) => void;
}) {
  const styles = useStyles();
  const c = useColors();
  const [draft, setDraft] = useState(value);
  const focused = useRef(false);
  useEffect(() => {
    if (!focused.current) setDraft(value);
  }, [value]);
  return (
    <TextInput
      value={draft}
      onChangeText={setDraft}
      onFocus={() => {
        focused.current = true;
      }}
      onBlur={() => {
        focused.current = false;
        if (draft.trim() !== value.trim() || draft.trim().length === 0)
          onCommit(draft);
      }}
      autoFocus={autoFocus}
      multiline
      maxLength={2000}
      accessibilityLabel={label}
      placeholder={placeholder}
      placeholderTextColor={c.muted}
      selectionColor={c.primary}
      style={styles.notesInput}
    />
  );
}

const useStyles = themedStyles((c, dark) => ({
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
    borderTopLeftRadius: 16,
    borderTopRightRadius: 16,
    paddingHorizontal: 16,
    paddingTop: 12,
    gap: 4,
    backgroundColor: c.surface,
  },
  grabber: {
    alignSelf: "center",
    width: 36,
    height: 4,
    borderRadius: 2,
    backgroundColor: c.line,
    marginBottom: 8,
  },
  sheetTitle: {},
  sheetSubtitle: {},
  actions: { marginTop: 8 },
  action: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: 52,
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: c.line,
  },
  actionSelected: {},
  actionText: { fontSize: 16, fontWeight: "600" },
  actionHint: { fontSize: 14, color: c.muted, marginTop: 1 },
  selectedText: { color: c.text, fontWeight: "600" },
  danger: { color: c.error },
  cancel: {
    minHeight: 48,
    alignItems: "center",
    justifyContent: "center",
  },
  cancelText: { fontSize: 16, fontWeight: "600" },
  banner: {
    position: "absolute",
    top: 8,
    left: 16,
    right: 16,
    zIndex: 10,
    elevation: 6,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    borderRadius: 8,
    paddingVertical: 12,
    paddingHorizontal: 12,
    backgroundColor: c.surface,
    // Light mode outlines the banner, since its surface is white on a near-white list.
    ...(dark ? {} : { borderWidth: 1, borderColor: c.line }),
  },
  bannerTitle: { fontSize: 16, fontWeight: "600" },
  dismiss: {
    width: 48,
    height: 48,
    alignItems: "center",
    justifyContent: "center",
  },
  dismissText: { fontSize: 16, color: c.muted },
  titleInput: {
    fontFamily: fonts.semiBold,
    fontSize: 24,
    color: c.text,
    paddingVertical: 2,
    paddingHorizontal: 0,
  },
  notesInput: {
    minHeight: 40,
    fontFamily: fonts.regular,
    fontSize: 16,
    color: c.text,
    borderLeftWidth: 2,
    borderLeftColor: c.line,
    paddingLeft: 10,
    paddingVertical: 4,
    textAlignVertical: "top",
  },
}));
