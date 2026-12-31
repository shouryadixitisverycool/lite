import type { RoutineFolderView, RoutineSummary, Weekday } from "@lite/core";
import { type ComponentProps, useRef, useState } from "react";
import { TextInput, View, type ViewInstance } from "react-native";
import { Button } from "@/ui/button";
import { Icon } from "@/ui/icon";
import { IconButton } from "@/ui/icon-button";
import { useLargeText } from "@/ui/large-text";
import { Pressable } from "@/ui/pressable";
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
  planned,
  preview,
  starting,
  startDisabled = false,
  onOpen,
  onStart,
  onMore,
}: {
  routine: RoutineSummary;
  today: Weekday;
  /** Planned for today, so Start is the accent button. The days above the counts say it in words. */
  planned: boolean;
  /** The exercise names line, like "Bench Press, Squat +2 more". */
  preview: string;
  starting: boolean;
  /** Another write is saving; a tap now would be dropped. */
  startDisabled?: boolean;
  onOpen: () => void;
  onStart: () => void;
  /** Opens its menu beside `button`. */
  onMore: (button: ViewInstance | null) => void;
}) {
  const styles = useStyles();
  const more = useRef<ViewInstance>(null);
  const large = useLargeText();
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
          <Text style={styles.title} numberOfLines={large ? undefined : 2}>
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
      <View style={[styles.cardFoot, large && styles.cardFootLarge]}>
        <View style={large ? styles.footTextLarge : styles.footText}>
          <Days days={routine.weekdays} today={today} />
          <Text style={styles.counts}>{routineCounts(routine)}</Text>
        </View>
        <View style={styles.cardActions}>
          <View ref={more} collapsable={false}>
            <IconButton
              icon="more_horiz"
              label={`More for ${routine.name}`}
              onPress={() => onMore(more.current)}
            />
          </View>
          <Button
            haptic="none"
            label="Start"
            kind={planned ? "primary" : "secondary"}
            tall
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
  /** Opens its menu beside `button`. */
  onMore: (button: ViewInstance | null) => void;
}) {
  const styles = useStyles();
  const more = useRef<ViewInstance>(null);
  const large = useLargeText();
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
        <Text style={styles.folderName} numberOfLines={large ? undefined : 1}>
          {folder.name}
        </Text>
        <View style={styles.countPill}>
          <Text style={styles.countText}>{folder.routineCount}</Text>
        </View>
      </Pressable>
      <View ref={more} collapsable={false}>
        <IconButton
          icon="more_horiz"
          label={`More for ${folder.name} folder`}
          onPress={() => onMore(more.current)}
        />
      </View>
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
  /** Asks for its name beside `button`. */
  onCreateFolder: (button: ViewInstance | null) => void;
}) {
  const styles = useStyles();
  const newFolder = useRef<ViewInstance>(null);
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
        <View ref={newFolder} collapsable={false}>
          <Button
            label="New folder"
            kind="plain"
            onPress={() => onCreateFolder(newFolder.current)}
          />
        </View>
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
  // Large text leaves the counts no room beside Start.
  cardFootLarge: { flexDirection: "column", alignItems: "stretch" },
  footTextLarge: { gap: 4 },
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
  cardActions: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: 4,
  },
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
    minHeight: 22,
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
  emptyTitle: { fontSize: 18, fontWeight: "700" },
  emptyBody: { fontSize: 16, lineHeight: 22, color: c.muted },
  // Large text puts the buttons under each other.
  emptyActions: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 8,
    marginTop: 8,
  },
  notes: {
    minHeight: 72,
    maxHeight: 160,
    borderRadius: 8,
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 12,
    fontFamily: fonts.regular,
    fontSize: 16,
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
