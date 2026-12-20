import type { ExerciseItem } from "@lite/core";
import { memo, type ReactNode } from "react";
import { Pressable, View } from "react-native";
import { Chip } from "@/ui/chip";
import { Text, themedStyles } from "@/ui/theme";
import { exerciseA11yLabel, exerciseSubtitle } from "./logic";

/**
 * One exercise in the picker. Tapping the row picks it; the ⓘ button opens its
 * details, so checking form never adds anything by accident.
 */
export const ExerciseRow = memo(function ExerciseRow({
  item,
  onPress,
  onInfo,
  pickHint,
}: {
  item: ExerciseItem;
  onPress: (item: ExerciseItem) => void;
  onInfo: (item: ExerciseItem) => void;
  /** Read out after the name, like "Adds to the workout". */
  pickHint?: string;
}) {
  const styles = useStyles();
  const subtitle = exerciseSubtitle(item);
  return (
    <View style={styles.row}>
      <Pressable
        style={({ pressed }) => [styles.main, pressed && styles.pressed]}
        onPress={() => onPress(item)}
        accessibilityRole="button"
        accessibilityLabel={exerciseA11yLabel(item)}
        accessibilityHint={pickHint}
      >
        <Text style={styles.name} numberOfLines={2}>
          {item.name}
        </Text>
        <View style={styles.metaLine}>
          {/* Archived ones only list under their own "Archived" header. */}
          {item.source === "custom" && <Tag label="Custom" />}
          {subtitle.length > 0 && (
            <Text style={styles.meta} numberOfLines={1}>
              {subtitle}
            </Text>
          )}
        </View>
      </Pressable>
      <Pressable
        style={({ pressed }) => [styles.info, pressed && styles.pressed]}
        onPress={() => onInfo(item)}
        hitSlop={4}
        accessibilityRole="button"
        accessibilityLabel={`Details for ${item.name}`}
      >
        <Text style={styles.infoText}>ⓘ</Text>
      </Pressable>
    </View>
  );
});

/** A small tonal label, like "Custom" or "Barbell". */
export function Tag({
  label,
  tone = "plain",
}: {
  label: string;
  tone?: "plain" | "accent";
}) {
  const styles = useStyles();
  return (
    <View style={[styles.tag, tone === "accent" && styles.tagAccent]}>
      <Text style={[styles.tagText, tone === "accent" && styles.tagAccentText]}>
        {label}
      </Text>
    </View>
  );
}

export function ListHeader({ title }: { title: string }) {
  const styles = useStyles();
  return (
    <Text style={styles.header} accessibilityRole="header">
      {title}
    </Text>
  );
}

/** A labelled group of chips that wrap onto as many lines as they need. */
export function ChipGroup({
  label,
  note,
  children,
}: {
  label?: string;
  note?: string;
  children: ReactNode;
}) {
  const styles = useStyles();
  return (
    <View style={styles.group}>
      {label !== undefined && (
        <Text style={styles.groupLabel} accessibilityRole="header">
          {label}
        </Text>
      )}
      {note !== undefined && <Text style={styles.groupNote}>{note}</Text>}
      <View style={styles.chips}>{children}</View>
    </View>
  );
}

/** Pick one option or "Any". Used for the picker's muscle and equipment filters. */
export function OptionChips<T extends string>({
  options,
  value,
  label,
  anyLabel,
  onChange,
}: {
  options: readonly T[];
  value: T | null;
  label: (option: T) => string;
  anyLabel: string;
  onChange: (value: T | null) => void;
}) {
  return (
    <>
      <Chip
        label={anyLabel}
        selected={value === null}
        onPress={() => onChange(null)}
      />
      {options.map((o) => (
        <Chip
          key={o}
          label={label(o)}
          selected={value === o}
          onPress={() => onChange(value === o ? null : o)}
        />
      ))}
    </>
  );
}

const useStyles = themedStyles((c) => ({
  row: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: 64,
    borderRadius: 16,
    backgroundColor: c.surface,
    marginBottom: 6,
  },
  main: { flex: 1, paddingVertical: 10, paddingLeft: 16, gap: 4 },
  pressed: { opacity: 0.6 },
  name: { fontSize: 16, fontWeight: "600" },
  metaLine: { flexDirection: "row", alignItems: "center", gap: 6 },
  meta: { flexShrink: 1, fontSize: 13, color: c.muted },
  info: {
    width: 52,
    alignSelf: "stretch",
    alignItems: "center",
    justifyContent: "center",
  },
  infoText: { fontSize: 22, color: c.primary },
  tag: {
    borderRadius: 6,
    paddingHorizontal: 6,
    paddingVertical: 1,
    backgroundColor: c.secondary,
  },
  tagAccent: { backgroundColor: c.primary },
  tagText: { fontSize: 12, fontWeight: "600" },
  tagAccentText: { color: c.onPrimary },
  header: {
    fontSize: 13,
    fontWeight: "600",
    letterSpacing: 0.6,
    textTransform: "uppercase",
    color: c.muted,
    paddingTop: 14,
    paddingBottom: 8,
    paddingHorizontal: 4,
    backgroundColor: c.background,
  },
  group: { gap: 8 },
  groupLabel: { fontSize: 15, fontWeight: "600" },
  groupNote: { fontSize: 13, color: c.muted },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
}));
