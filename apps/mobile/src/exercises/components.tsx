import {
  EQUIPMENT,
  type ExerciseItem,
  equipmentLabel,
  MUSCLES,
  muscleLabel,
} from "@lite/core";
import { memo, useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { EQUIPMENT_GLYPH, equipmentGlyph, Glyph } from "@/iron/glyph";
import { Field, IconButton, Slide } from "@/iron/kit";
import { Sheet } from "@/iron/sheet";
import { Haptic } from "@/ui/haptic";
import { Text, themedStyles, useColors } from "@/ui/theme";
import { exerciseA11yLabel, type PickerFilter } from "./logic";

/**
 * One exercise on the shelf. Tapping picks it. While adding to a workout,
 * pulling it right or tapping the chart opens its details instead, so
 * checking form never adds anything by accident.
 */
export const ExerciseRow = memo(function ExerciseRow({
  item,
  onPress,
  onInfo,
  pickHint,
  order = -1,
}: {
  item: ExerciseItem;
  onPress: (item: ExerciseItem) => void;
  onInfo?: ((item: ExerciseItem) => void) | undefined;
  /** Read out after the name, like "Adds to the workout". */
  pickHint?: string;
  /** Its place in a selection, from 0. */
  order?: number;
}) {
  const styles = useStyles();
  const c = useColors();
  const on = order >= 0;
  const row = (
    <View style={[styles.row, on && styles.rowOn]}>
      <Pressable
        style={({ pressed }) => [styles.main, pressed && styles.sunk]}
        onPress={() => onPress(item)}
        accessibilityRole="button"
        accessibilityLabel={exerciseA11yLabel(item)}
        accessibilityHint={pickHint}
        accessibilityState={{ selected: on }}
      >
        <View style={styles.glyph}>
          {on ? (
            <Text style={styles.order}>{order + 1}</Text>
          ) : (
            <Glyph
              name={equipmentGlyph(item.equipment)}
              size={30}
              color={c.text}
            />
          )}
        </View>
        <View style={styles.flex}>
          <Text style={[styles.name, on && styles.inkOn]} numberOfLines={2}>
            {item.name}
          </Text>
          <Text style={[styles.meta, on && styles.inkOn]} numberOfLines={1}>
            {[
              item.primaryMuscles.map(muscleLabel).join(" "),
              item.source === "custom" ? "Custom" : null,
            ]
              .filter(Boolean)
              .join("\u2003")}
          </Text>
        </View>
      </Pressable>
      {onInfo && !on && (
        <IconButton
          glyph="info"
          size={22}
          tone="muted"
          label={`Details for ${item.name}`}
          onPress={() => onInfo(item)}
        />
      )}
    </View>
  );
  if (!onInfo) return row;
  return (
    <Slide
      right={{
        glyph: "info",
        label: `Details for ${item.name}`,
        onGo: () => onInfo(item),
      }}
    >
      {row}
    </Slide>
  );
});

export function ListHeader({ title }: { title: string }) {
  const styles = useStyles();
  return (
    <Text style={styles.header} accessibilityRole="header">
      {title}
    </Text>
  );
}

/** Search, then the equipment as shapes on a shelf, then a muscle. */
export function ExerciseFilters({
  filter,
  count,
  onChange,
  onClear,
}: {
  filter: PickerFilter;
  count: number;
  onChange: (patch: Partial<PickerFilter>) => void;
  onClear: () => void;
}) {
  const styles = useStyles();
  const [muscles, setMuscles] = useState(false);
  const any =
    filter.muscle !== null || filter.equipment !== null || filter.mine;
  return (
    <View style={styles.filters}>
      <View style={styles.search}>
        <Field
          label={`Search ${count}`}
          accessibilityLabel="Search exercises"
          value={filter.query}
          onChangeText={(query) => onChange({ query })}
          onClear={() => onChange({ query: "" })}
          autoCorrect={false}
          autoCapitalize="none"
          returnKeyType="search"
        />
      </View>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.shelf}
        keyboardShouldPersistTaps="handled"
      >
        {any && (
          <IconButton
            glyph="close"
            label="Clear filters"
            tone="muted"
            onPress={onClear}
          />
        )}
        <Pressable
          onPress={() => setMuscles(true)}
          accessibilityRole="button"
          accessibilityLabel={`Muscle: ${filter.muscle ? muscleLabel(filter.muscle) : "Any"}`}
          accessibilityState={{ selected: filter.muscle !== null }}
          style={[styles.word, filter.muscle !== null && styles.wordOn]}
        >
          <Text
            style={[styles.wordText, filter.muscle !== null && styles.inkOn]}
          >
            {filter.muscle ? muscleLabel(filter.muscle) : "Muscle"}
          </Text>
        </Pressable>
        <Pressable
          onPress={() => {
            Haptic.click();
            onChange({ mine: !filter.mine });
          }}
          accessibilityRole="button"
          accessibilityLabel="Only my custom exercises"
          accessibilityState={{ selected: filter.mine }}
          style={[styles.word, filter.mine && styles.wordOn]}
        >
          <Text style={[styles.wordText, filter.mine && styles.inkOn]}>
            Mine
          </Text>
        </Pressable>
        <EquipmentKeys
          value={filter.equipment}
          onChange={(equipment) => onChange({ equipment })}
        />
      </ScrollView>
      <Sheet visible={muscles} onClose={() => setMuscles(false)}>
        <View style={styles.wrap}>
          {MUSCLES.map((m) => {
            const on = filter.muscle === m;
            return (
              <Pressable
                key={m}
                onPress={() => {
                  Haptic.click();
                  setMuscles(false);
                  onChange({ muscle: on ? null : m });
                }}
                accessibilityRole="button"
                accessibilityLabel={muscleLabel(m)}
                accessibilityState={{ selected: on }}
                style={[styles.word, on && styles.wordOn]}
              >
                <Text style={[styles.wordText, on && styles.inkOn]}>
                  {muscleLabel(m)}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </Sheet>
    </View>
  );
}

/** Each kind of equipment as its shape. */
export function EquipmentKeys({
  value,
  onChange,
}: {
  value: string | null;
  onChange: (equipment: string | null) => void;
}) {
  const styles = useStyles();
  const c = useColors();
  return EQUIPMENT.map((e) => {
    const on = value === e;
    return (
      <Pressable
        key={e}
        onPress={() => {
          Haptic.click();
          onChange(on ? null : e);
        }}
        accessibilityRole="button"
        accessibilityLabel={equipmentLabel(e)}
        accessibilityState={{ selected: on }}
        style={[styles.key, on && styles.wordOn]}
      >
        <Glyph
          name={EQUIPMENT_GLYPH[e] ?? "other"}
          size={28}
          color={on ? c.onPrimary : c.text}
        />
      </Pressable>
    );
  });
}

const useStyles = themedStyles((c) => ({
  flex: { flex: 1 },
  row: {
    minHeight: 64,
    flexDirection: "row",
    alignItems: "center",
    borderRadius: 10,
    backgroundColor: c.background,
  },
  rowOn: { backgroundColor: c.primary, marginBottom: 4 },
  main: { flex: 1, flexDirection: "row", alignItems: "center", gap: 14 },
  sunk: { opacity: 0.6 },
  glyph: { width: 42, alignItems: "center" },
  order: { fontSize: 28, fontWeight: "800", color: c.onPrimary },
  name: { fontSize: 22, lineHeight: 24 },
  meta: { fontSize: 17, color: c.muted },
  inkOn: { color: c.onPrimary },
  header: { fontSize: 26, fontWeight: "800", paddingTop: 16, paddingBottom: 4 },
  filters: { gap: 6, paddingBottom: 4 },
  search: { paddingHorizontal: 20 },
  shelf: { paddingHorizontal: 20, gap: 6, alignItems: "center" },
  word: {
    minHeight: 48,
    borderRadius: 8,
    paddingHorizontal: 14,
    justifyContent: "center",
    backgroundColor: c.well,
  },
  wordOn: { backgroundColor: c.primary },
  wordText: { fontSize: 20 },
  key: {
    width: 52,
    height: 48,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
  },
  wrap: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
}));
