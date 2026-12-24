import {
  MAX_TITLE_LENGTH,
  type RoutineFolderView,
  type RoutineSummary,
  type Weekday,
} from "@lite/core";
import { type ComponentProps, type ReactNode, useState } from "react";
import {
  KeyboardAvoidingView,
  Modal,
  Pressable as NativePressable,
  ScrollView,
  TextInput,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Button } from "@/ui/button";
import { Icon } from "@/ui/icon";
import { IconButton } from "@/ui/icon-button";
import { Pressable, type PressHaptic } from "@/ui/pressable";
import { TextField } from "@/ui/text-field";
import { fonts, Text, themedStyles, useColors } from "@/ui/theme";
import { notePreview, plural, routineCounts } from "./logic";
import { spokenWeekdays, WEEKDAYS } from "./weekdays";

/**
 * One routine in the list. The body opens the editor, Start starts a workout
 * from it, and the overflow button opens the rest of its actions.
 */
export function RoutineCard({
  routine,
  today,
  preview,
  starting,
  startDisabled = false,
  onOpen,
  onStart,
  onMore,
}: {
  routine: RoutineSummary;
  today: Weekday;
  /** The exercise names line, like "Bench Press, Squat +2 more". */
  preview: string;
  starting: boolean;
  /** Another write is saving; a tap now would be dropped. */
  startDisabled?: boolean;
  onOpen: () => void;
  onStart: () => void;
  onMore: () => void;
}) {
  const styles = useStyles();
  const note = notePreview(routine.notes);
  const label = [
    routine.name,
    spokenWeekdays(routine.weekdays, today),
    routineCounts(routine),
    routine.syncError ? "not synced" : null,
  ]
    .filter((part) => part !== null)
    .join(", ");
  return (
    <View style={styles.card}>
      <Pressable
        onPress={onOpen}
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityHint="Edits the routine"
        style={styles.cardBody}
      >
        <View style={styles.titleRow}>
          <Text style={styles.title} numberOfLines={2}>
            {routine.name}
          </Text>
          {routine.syncError && (
            <Text style={styles.syncError}>Not synced</Text>
          )}
        </View>
        <Text style={styles.preview} numberOfLines={2}>
          {preview}
        </Text>
        {note !== null && (
          <Text style={styles.note} numberOfLines={1}>
            {note}
          </Text>
        )}
      </Pressable>
      <View style={styles.cardFoot}>
        <View style={styles.footText}>
          <Days days={routine.weekdays} today={today} />
          <Text style={styles.counts}>{routineCounts(routine)}</Text>
        </View>
        <View style={styles.cardActions}>
          <IconButton
            icon="more_horiz"
            label={`More for ${routine.name}`}
            onPress={onMore}
          />
          <Button
            haptic="none"
            label="Start"
            kind="primary"
            busy={starting}
            disabled={startDisabled && !starting}
            accessibilityLabel={`Start ${routine.name}`}
            onPress={onStart}
          />
        </View>
      </View>
    </View>
  );
}

/** "Mon Thu", with today's filled in. The card's label says them, so screen readers skip these. */
function Days({ days, today }: { days: readonly Weekday[]; today: Weekday }) {
  const styles = useStyles();
  if (days.length === 0) return null;
  const chips =
    days.length === 7
      ? [{ day: today, short: "Every day" }]
      : WEEKDAYS.filter((d) => days.includes(d.day));
  return (
    <View
      style={styles.days}
      importantForAccessibility="no-hide-descendants"
      accessibilityElementsHidden
    >
      {chips.map(({ day, short }) => (
        <View
          key={day}
          // So a day that becomes today keeps its radius on Android (see AppTabBar).
          collapsable={false}
          style={[styles.dayBox, day === today && styles.today]}
        >
          <Text style={[styles.dayText, day === today && styles.todayText]}>
            {short}
          </Text>
        </View>
      ))}
    </View>
  );
}

/** A folder's header: tap to fold it away, the overflow button to rename or delete. */
export function FolderHeader({
  folder,
  collapsed,
  onToggle,
  onMore,
}: {
  folder: RoutineFolderView;
  collapsed: boolean;
  onToggle: () => void;
  onMore: () => void;
}) {
  const styles = useStyles();
  return (
    <View style={styles.folderRow}>
      <Pressable
        haptic="tap"
        feedback="dim"
        onPress={onToggle}
        accessibilityRole="button"
        accessibilityLabel={`${folder.name} folder, ${plural(folder.routineCount, "routine")}`}
        accessibilityState={{ expanded: !collapsed }}
        accessibilityHint={
          collapsed ? "Shows its routines" : "Hides its routines"
        }
        style={styles.folderMain}
      >
        <Icon
          name={collapsed ? "chevron_right" : "keyboard_arrow_down"}
          size="small"
          color="muted"
        />
        <Text style={styles.folderName} numberOfLines={1}>
          {folder.name}
        </Text>
        <View style={styles.countPill}>
          <Text style={styles.countText}>{folder.routineCount}</Text>
        </View>
      </Pressable>
      <IconButton
        icon="more_horiz"
        label={`More for ${folder.name} folder`}
        onPress={onMore}
      />
    </View>
  );
}

export function SectionLabel({ title }: { title: string }) {
  const styles = useStyles();
  return (
    <Text style={styles.section} accessibilityRole="header">
      {title}
    </Text>
  );
}

export function EmptyRoutines({
  onCreate,
  onCreateFolder,
}: {
  onCreate: () => void;
  onCreateFolder: () => void;
}) {
  const styles = useStyles();
  return (
    <View style={styles.empty}>
      <View
        style={styles.emptyArt}
        importantForAccessibility="no-hide-descendants"
        accessibilityElementsHidden
      >
        {[0.9, 0.65, 0.4].map((w) => (
          <View key={w} style={[styles.emptyLine, { width: `${w * 100}%` }]} />
        ))}
      </View>
      <Text style={styles.emptyTitle}>Plan your first routine</Text>
      <Text style={styles.emptyBody}>
        Save the exercises and sets you do each session, then start a workout
        from it in one tap. Last time's numbers still fill in as you go.
      </Text>
      <View style={styles.emptyActions}>
        <Button
          haptic="none"
          label="New routine"
          kind="primary"
          onPress={onCreate}
        />
        <Button label="New folder" kind="plain" onPress={onCreateFolder} />
      </View>
    </View>
  );
}

export interface SheetAction {
  /** Defaults to the label. Folders can share a name, so they pass their id. */
  key?: string;
  label: string;
  /** A second line. */
  hint?: string;
  /** Before the label, in a column of its own. */
  mark?: ReactNode;
  onPress: () => void;
  destructive?: boolean;
  selected?: boolean;
  /** Defaults to a tick for a choice (`selected` is set) and a tap for the rest. */
  haptic?: PressHaptic;
}

/**
 * A bottom sheet. One host per screen: its content swaps in place (actions,
 * then a name form or a confirm), because opening a second modal or an alert
 * while one is closing is unreliable on iOS. Tapping outside or back closes it.
 */
export function Sheet({
  visible,
  scrolls = true,
  onClose,
  children,
}: {
  visible: boolean;
  /** False for content that has its own list and shrinks it to fit, so the buttons under the list stay put. */
  scrolls?: boolean;
  onClose: () => void;
  children: ReactNode;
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
      navigationBarTranslucent
    >
      {/* A modal doesn't resize for the keyboard, so the name form would sit under it. */}
      <KeyboardAvoidingView style={styles.dim} behavior="padding">
        {/* Screen readers close the sheet with Cancel or back, so the backdrop stays out of their way. */}
        <NativePressable
          style={styles.backdrop}
          onPress={onClose}
          accessible={false}
          importantForAccessibility="no"
        />
        <View
          style={[styles.sheet, { paddingBottom: 16 + bottom }]}
          accessibilityViewIsModal
        >
          <View style={styles.grabber} />
          {scrolls ? (
            <ScrollView
              bounces={false}
              keyboardShouldPersistTaps="handled"
              contentContainerStyle={styles.sheetContent}
            >
              {children}
            </ScrollView>
          ) : (
            <View style={styles.sheetFixed}>{children}</View>
          )}
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

/** A list of actions in a sheet, with Cancel at the end. Android's alert keeps only three buttons. */
export function SheetActions({
  title,
  subtitle,
  actions,
  disabled = false,
  onClose,
}: {
  title?: string;
  subtitle?: string;
  actions: readonly SheetAction[];
  /** While another write is saving, so a tap isn't silently dropped. */
  disabled?: boolean;
  onClose: () => void;
}) {
  const styles = useStyles();
  return (
    <>
      {title !== undefined && (
        <Text
          style={styles.sheetTitle}
          numberOfLines={2}
          accessibilityRole="header"
        >
          {title}
        </Text>
      )}
      {subtitle !== undefined && (
        <Text style={styles.sheetSubtitle}>{subtitle}</Text>
      )}
      {actions.map((a) => (
        <Pressable
          haptic={a.haptic ?? (a.selected === undefined ? "tap" : "tick")}
          feedback="dim"
          key={a.key ?? a.label}
          onPress={a.onPress}
          disabled={disabled}
          accessibilityRole="button"
          accessibilityLabel={a.label}
          accessibilityHint={a.hint}
          accessibilityState={
            a.selected === undefined
              ? { disabled }
              : { disabled, selected: a.selected }
          }
          style={[styles.sheetRow, disabled && styles.disabled]}
        >
          {a.mark && <View style={styles.sheetMark}>{a.mark}</View>}
          <View style={styles.sheetLabel}>
            <Text style={[styles.sheetText, a.destructive && styles.danger]}>
              {a.label}
            </Text>
            {a.hint !== undefined && <Text role="small">{a.hint}</Text>}
          </View>
          {a.selected && <Icon name="check" />}
        </Pressable>
      ))}
      <Pressable
        haptic="tap"
        feedback="dim"
        onPress={onClose}
        accessibilityRole="button"
        accessibilityLabel="Cancel"
        style={[styles.sheetRow, styles.cancelRow]}
      >
        <Text style={styles.cancelText}>Cancel</Text>
      </Pressable>
    </>
  );
}

/** Asks for one name, for a new or renamed folder. Alert.prompt is iOS-only. */
export function NameForm({
  title,
  initial,
  confirmLabel,
  busy,
  error,
  onSubmit,
  onClose,
}: {
  title: string;
  initial: string;
  confirmLabel: string;
  busy: boolean;
  error: string | null;
  onSubmit: (name: string) => void;
  onClose: () => void;
}) {
  const styles = useStyles();
  const [name, setName] = useState(initial);
  // The error is about the name that was sent; editing it clears the message.
  const [sent, setSent] = useState<string | null>(null);
  const ready = name.trim().length > 0 && !busy;
  const submit = () => {
    if (!ready) return;
    setSent(name);
    onSubmit(name);
  };
  return (
    <View style={styles.form}>
      <Text style={styles.sheetTitle} accessibilityRole="header">
        {title}
      </Text>
      <TextField
        value={name}
        onChangeText={setName}
        onClear={() => setName("")}
        placeholder="Folder name"
        accessibilityLabel="Folder name"
        autoFocus
        maxLength={MAX_TITLE_LENGTH}
        returnKeyType="done"
        onSubmitEditing={submit}
      />
      {error !== null && sent === name && <FieldError message={error} />}
      <View style={styles.sheetButtons}>
        <Button label="Cancel" kind="plain" onPress={onClose} />
        <Button
          label={confirmLabel}
          kind="primary"
          busy={busy}
          disabled={!ready}
          onPress={submit}
        />
      </View>
    </View>
  );
}

/** A destructive confirm inside the sheet, in place of an alert. */
export function ConfirmForm({
  title,
  message,
  confirmLabel,
  busy,
  onConfirm,
  onClose,
}: {
  title: string;
  message: string;
  confirmLabel: string;
  busy: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const styles = useStyles();
  return (
    <View style={styles.form}>
      <Text style={styles.sheetTitle} accessibilityRole="header">
        {title}
      </Text>
      <Text style={styles.sheetSubtitle}>{message}</Text>
      <View style={styles.sheetButtons}>
        <Button label="Cancel" kind="plain" onPress={onClose} />
        <Button
          label={confirmLabel}
          kind="danger"
          busy={busy}
          onPress={onConfirm}
        />
      </View>
    </View>
  );
}

/** A filled multi-line input for notes. */
export function NotesField({
  invalid = false,
  compact = false,
  ...props
}: Omit<ComponentProps<typeof TextInput>, "style" | "placeholderTextColor"> & {
  invalid?: boolean;
  /** One line tall until it has more, for an exercise's notes inside its card. */
  compact?: boolean;
}) {
  const styles = useStyles();
  const c = useColors();
  return (
    // It scrolls inside past its maxHeight, so the line in use stays above the keyboard.
    <TextInput
      multiline
      textAlignVertical="top"
      {...props}
      style={[
        styles.notes,
        compact && styles.notesCompact,
        invalid && styles.invalid,
      ]}
      placeholderTextColor={c.muted}
      selectionColor={c.selection}
      cursorColor={c.primary}
    />
  );
}

/** A red line under a field. Screen readers hear it when it appears. */
export function FieldError({ message }: { message: string }) {
  const styles = useStyles();
  return (
    <Text style={styles.errorText} accessibilityRole="alert">
      {message}
    </Text>
  );
}

const useStyles = themedStyles((c) => ({
  card: {
    borderRadius: 8,
    backgroundColor: c.surface,
    overflow: "hidden",
  },
  cardBody: { paddingHorizontal: 16, paddingTop: 14, paddingBottom: 6, gap: 4 },
  titleRow: { flexDirection: "row", alignItems: "baseline", gap: 8 },
  title: { flex: 1, fontSize: 18, fontWeight: "700" },
  syncError: { fontSize: 13, fontWeight: "600", color: c.error },
  preview: { fontSize: 14, color: c.muted, lineHeight: 20 },
  note: { fontSize: 13, color: c.muted },
  cardFoot: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingLeft: 16,
    paddingRight: 10,
    paddingBottom: 10,
    paddingTop: 4,
    gap: 8,
  },
  footText: { flex: 1, gap: 4 },
  // Pulled left by a day's padding, so its text lines up with the counts.
  days: { flexDirection: "row", flexWrap: "wrap", marginLeft: -5 },
  dayBox: { paddingHorizontal: 5, borderRadius: 4 },
  today: { backgroundColor: c.accent },
  dayText: { fontSize: 13, fontWeight: "600", color: c.muted },
  todayText: { color: c.onAccent },
  counts: {
    fontSize: 13,
    fontWeight: "600",
    color: c.muted,
    fontVariant: ["tabular-nums"],
  },
  cardActions: { flexDirection: "row", alignItems: "center", gap: 4 },
  disabled: { opacity: 0.35 },
  folderRow: {
    flexDirection: "row",
    alignItems: "center",
    marginTop: 12,
  },
  folderMain: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    minHeight: 44,
    paddingHorizontal: 4,
  },
  folderName: { flexShrink: 1, fontSize: 16, fontWeight: "700" },
  countPill: {
    minWidth: 24,
    height: 22,
    borderRadius: 8,
    paddingHorizontal: 7,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: c.secondary,
  },
  countText: { fontSize: 13, fontWeight: "700", fontVariant: ["tabular-nums"] },
  section: {
    fontSize: 18,
    fontWeight: "600",
    marginTop: 16,
    marginHorizontal: 4,
  },
  danger: { color: c.error },
  empty: {
    marginTop: 24,
    padding: 24,
    borderRadius: 8,
    backgroundColor: c.surface,
    gap: 10,
  },
  emptyArt: {
    alignSelf: "flex-start",
    width: 120,
    padding: 14,
    borderRadius: 8,
    gap: 8,
    backgroundColor: c.background,
    marginBottom: 6,
  },
  emptyLine: { height: 8, borderRadius: 4, backgroundColor: c.secondary },
  emptyTitle: { fontSize: 22, fontWeight: "700" },
  emptyBody: { fontSize: 15, lineHeight: 22, color: c.muted },
  emptyActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginTop: 8,
  },
  // On the container, so the corners outside the sheet's rounding are dimmed too.
  dim: { flex: 1, backgroundColor: "rgba(0,0,0,0.55)" },
  backdrop: { flex: 1 },
  sheet: {
    maxHeight: "85%",
    backgroundColor: c.surface,
    // The edge separates the sheet from a dimmed screen of the same colour in dark mode.
    borderTopWidth: 1,
    borderLeftWidth: 1,
    borderRightWidth: 1,
    borderColor: c.secondary,
    borderTopLeftRadius: 16,
    borderTopRightRadius: 16,
    paddingHorizontal: 12,
    paddingTop: 10,
  },
  form: { paddingHorizontal: 8, gap: 12 },
  grabber: {
    alignSelf: "center",
    width: 36,
    height: 4,
    borderRadius: 2,
    backgroundColor: c.secondary,
    marginBottom: 8,
  },
  sheetTitle: {
    fontSize: 17,
    fontWeight: "700",
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  sheetSubtitle: {
    fontSize: 15,
    lineHeight: 21,
    color: c.muted,
    paddingHorizontal: 12,
    paddingBottom: 8,
  },
  sheetRow: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: 52,
    paddingHorizontal: 12,
    borderRadius: 8,
  },
  sheetContent: { flexGrow: 0 },
  sheetFixed: { flexShrink: 1 },
  sheetMark: { minWidth: 28, marginRight: 12, alignItems: "center" },
  sheetLabel: { flex: 1, paddingVertical: 6 },
  sheetText: { fontSize: 16, fontWeight: "500" },
  cancelRow: { justifyContent: "center", marginTop: 4 },
  cancelText: { fontSize: 16, fontWeight: "600", color: c.muted },
  sheetButtons: {
    flexDirection: "row",
    justifyContent: "flex-end",
    gap: 8,
  },
  notes: {
    minHeight: 72,
    maxHeight: 160,
    borderRadius: 8,
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 12,
    fontFamily: fonts.regular,
    fontSize: 15,
    color: c.text,
    backgroundColor: c.surface,
  },
  notesCompact: {
    minHeight: 48,
    backgroundColor: c.background,
  },
  invalid: { borderWidth: 1.5, borderColor: c.error },
  errorText: { fontSize: 13, fontWeight: "600", color: c.error },
}));
