import type { ExerciseItem } from "@lite/core";
import { memo, type ReactNode } from "react";
import { ScrollView, View } from "react-native";
import { Chip } from "@/ui/chip";
import { Icon } from "@/ui/icon";
import { useLargeText } from "@/ui/large-text";
import { Pressable } from "@/ui/pressable";
import { Text, themedStyles } from "@/ui/theme";
import { exerciseA11yLabel, exerciseSubtitle } from "./logic";

/**
 * One exercise in the picker. Tapping the row picks it; the info button opens its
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
  const large = useLargeText();
  const subtitle = [
    item.source === "custom" ? "Custom" : "",
    exerciseSubtitle(item),
  ]
    .filter(Boolean)
    .join(", ");
  return (
    <View style={styles.row}>
      <Pressable
        feedback="dim"
        style={styles.main}
        onPress={() => onPress(item)}
        accessibilityRole="button"
        accessibilityLabel={exerciseA11yLabel(item)}
        accessibilityHint={pickHint}
      >
        <Text style={styles.name} numberOfLines={large ? undefined : 2}>
          {item.name}
        </Text>
        {subtitle.length > 0 && (
          <Text role="small" numberOfLines={large ? undefined : 1}>
            {subtitle}
          </Text>
        )}
      </Pressable>
      <Pressable
        style={styles.info}
        onPress={() => onInfo(item)}
        accessibilityRole="button"
        accessibilityLabel={`Details for ${item.name}`}
      >
        <Icon name="info" color="muted" />
      </Pressable>
    </View>
  );
});

/** The 1 px divider between picker rows. */
export function Divider() {
  const styles = useStyles();
  return <View style={styles.divider} />;
}

export function ListHeader({ title }: { title: string }) {
  const styles = useStyles();
  return (
    <Text role="heading" style={styles.header} accessibilityRole="header">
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
        <Text role="small" accessibilityRole="header">
          {label}
        </Text>
      )}
      {note !== undefined && <Text role="minimum">{note}</Text>}
      <View style={styles.chips}>{children}</View>
    </View>
  );
}

/** One horizontally scrolling row of chips, for the picker's filter options. */
export function ChipRow({ children }: { children: ReactNode }) {
  const styles = useStyles();
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      keyboardShouldPersistTaps="handled"
      // Bleeds into the side gutter so chips scroll to the screen edge.
      style={styles.bleed}
      contentContainerStyle={styles.chipRow}
    >
      {children}
    </ScrollView>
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
  row: { flexDirection: "row", alignItems: "center", minHeight: 56 },
  main: { flex: 1, paddingVertical: 8, gap: 2 },
  name: { fontWeight: "600" },
  info: {
    width: 48,
    alignSelf: "stretch",
    alignItems: "flex-end",
    justifyContent: "center",
  },
  divider: { height: 1, backgroundColor: c.line },
  header: {
    paddingTop: 20,
    paddingBottom: 8,
    backgroundColor: c.background,
  },
  group: { gap: 8 },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  bleed: { marginHorizontal: -16, flexGrow: 0 },
  chipRow: { paddingHorizontal: 16, gap: 8, alignItems: "center" },
}));
