import { MAX_ROUTINE_SETS_PER_EXERCISE, type WeightUnit } from "@lite/core";
import { memo } from "react";
import { Pressable, ScrollView, TextInput, View } from "react-native";
import { clockLabel } from "@/friends/logic";
import { Chip } from "@/ui/chip";
import { fonts, Text, themedStyles, useColors } from "@/ui/theme";
import { setLabels } from "@/workout/logic";
import { FieldError, IconButton, NotesField } from "./components";
import {
  type DraftExercise,
  type DraftSet,
  newSet,
  restLabel,
  restOptions,
  type SetColumn,
  setFields,
  setTypeName,
} from "./logic";

const NONE: ReadonlySet<SetColumn> = new Set();

/**
 * One exercise in the routine editor: its name with move and remove buttons,
 * notes, rest, and the planned sets. Weight is typed in the user's unit.
 */
export const ExerciseBlock = memo(function ExerciseBlock({
  exercise,
  name,
  subtitle,
  kind,
  index,
  count,
  unit,
  messages,
  badSets,
  badNotes,
  badRest,
  onChange,
  onMove,
  onRemove,
  onSetType,
}: {
  exercise: DraftExercise;
  name: string;
  subtitle: string;
  kind: string;
  index: number;
  count: number;
  unit: WeightUnit;
  /** Problems the last save attempt found in this exercise. */
  messages: readonly string[];
  /** The inputs to mark, by set key. */
  badSets: ReadonlyMap<string, ReadonlySet<SetColumn>>;
  /** The exercise's notes are what's wrong. */
  badNotes: boolean;
  /** Its rest is out of range (only a pulled routine can do that). */
  badRest: boolean;
  onChange: (next: DraftExercise) => void;
  onMove: (key: string, by: -1 | 1) => void;
  onRemove: (key: string) => void;
  onSetType: (exerciseKey: string, setKey: string) => void;
}) {
  const styles = useStyles();
  const fields = setFields(kind);
  const labels = setLabels(exercise.sets.map((s) => s.type));
  const patchSet = (key: string, patch: Partial<DraftSet>) =>
    onChange({
      ...exercise,
      sets: exercise.sets.map((s) => (s.key === key ? { ...s, ...patch } : s)),
    });
  const removeSet = (key: string) =>
    onChange({ ...exercise, sets: exercise.sets.filter((s) => s.key !== key) });
  const addSet = () =>
    onChange({
      ...exercise,
      sets: [...exercise.sets, newSet(exercise.sets.at(-1))],
    });
  const full = exercise.sets.length >= MAX_ROUTINE_SETS_PER_EXERCISE;

  return (
    <View style={styles.block}>
      <View style={styles.head}>
        <View style={styles.order}>
          <Text style={styles.orderText}>{index + 1}</Text>
        </View>
        <View style={styles.headText}>
          <Text style={styles.name} numberOfLines={2}>
            {name}
          </Text>
          {subtitle.length > 0 && (
            <Text style={styles.subtitle} numberOfLines={1}>
              {subtitle}
            </Text>
          )}
        </View>
        <IconButton
          glyph="↑"
          small
          label={`Move ${name} up`}
          disabled={index === 0}
          onPress={() => onMove(exercise.key, -1)}
        />
        <IconButton
          glyph="↓"
          small
          label={`Move ${name} down`}
          disabled={index === count - 1}
          onPress={() => onMove(exercise.key, 1)}
        />
        <IconButton
          glyph="✕"
          small
          tone="danger"
          label={`Remove ${name}`}
          onPress={() => onRemove(exercise.key)}
        />
      </View>

      <NotesField
        compact
        value={exercise.notes}
        onChangeText={(notes) => onChange({ ...exercise, notes })}
        placeholder="Notes, like seat height or grip"
        accessibilityLabel={`Notes for ${name}`}
        invalid={badNotes}
      />

      <View style={styles.restRow}>
        <Text style={[styles.restLabel, badRest && styles.restLabelBad]}>
          Rest
        </Text>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.restChips}
          keyboardShouldPersistTaps="handled"
        >
          {restOptions(exercise.restSeconds).map((r) => (
            <Chip
              key={r ?? "default"}
              label={restLabel(r)}
              accessibilityLabel={
                r === null ? "Default rest" : `Rest ${restLabel(r)}`
              }
              selected={exercise.restSeconds === r}
              onPress={() => onChange({ ...exercise, restSeconds: r })}
            />
          ))}
        </ScrollView>
      </View>

      <View style={styles.table}>
        {exercise.sets.length > 0 && (
          <View
            style={styles.tableHead}
            importantForAccessibility="no-hide-descendants"
            accessibilityElementsHidden
          >
            <Text style={[styles.colLabel, styles.colSet]}>SET</Text>
            {fields.weight && (
              <Text style={[styles.colLabel, styles.colField]}>
                {unit.toUpperCase()}
              </Text>
            )}
            {fields.reps && (
              <Text style={[styles.colLabel, styles.colField]}>REPS</Text>
            )}
            {!fields.weight && !fields.reps && (
              <Text style={[styles.colLabel, styles.colField]}>
                TIME IS LOGGED IN THE WORKOUT
              </Text>
            )}
            <View style={styles.colRemove} />
          </View>
        )}
        {exercise.sets.map((s, i) => (
          <SetRow
            key={s.key}
            set={s}
            label={labels[i] ?? String(i + 1)}
            position={i + 1}
            exerciseName={name}
            unit={unit}
            showWeight={fields.weight}
            showReps={fields.reps}
            invalid={badSets.get(s.key) ?? NONE}
            onType={() => onSetType(exercise.key, s.key)}
            onPatch={(patch) => patchSet(s.key, patch)}
            onRemove={() => removeSet(s.key)}
          />
        ))}
        <Pressable
          onPress={addSet}
          disabled={full}
          accessibilityRole="button"
          accessibilityLabel={`Add set to ${name}`}
          accessibilityState={{ disabled: full }}
          style={({ pressed }) => [
            styles.addSet,
            full && styles.disabled,
            pressed && styles.pressed,
          ]}
        >
          <Text style={styles.addSetText}>
            {full
              ? `${MAX_ROUTINE_SETS_PER_EXERCISE} sets is the most`
              : "+ Add set"}
          </Text>
        </Pressable>
      </View>
      {messages.map((m) => (
        <FieldError key={m} message={m} />
      ))}
    </View>
  );
});

function SetRow({
  set,
  label,
  position,
  exerciseName,
  unit,
  showWeight,
  showReps,
  invalid,
  onType,
  onPatch,
  onRemove,
}: {
  set: DraftSet;
  label: string;
  position: number;
  exerciseName: string;
  unit: WeightUnit;
  showWeight: boolean;
  showReps: boolean;
  invalid: ReadonlySet<SetColumn>;
  onType: () => void;
  onPatch: (patch: Partial<DraftSet>) => void;
  onRemove: () => void;
}) {
  const styles = useStyles();
  const c = useColors();
  const what = `${exerciseName} set ${position}`;
  return (
    <View style={styles.setRow}>
      <Pressable
        onPress={onType}
        hitSlop={4}
        accessibilityRole="button"
        accessibilityLabel={`${what}, ${setTypeName(set.type)}`}
        accessibilityHint="Changes the set type"
        style={({ pressed }) => [
          styles.colSet,
          styles.badge,
          set.type === "warmup" && styles.badgeWarmup,
          set.type === "drop" && styles.badgeDrop,
          set.type === "failure" && styles.badgeFailure,
          invalid.has("type") && styles.invalid,
          pressed && styles.pressed,
        ]}
      >
        <Text
          style={[
            styles.badgeText,
            set.type === "failure" && styles.badgeFailureText,
          ]}
        >
          {label}
        </Text>
      </Pressable>
      {showWeight && (
        <TextInput
          value={set.weight}
          onChangeText={(weight) => onPatch({ weight })}
          keyboardType="decimal-pad"
          placeholder="–"
          placeholderTextColor={c.muted}
          selectionColor={c.selection}
          cursorColor={c.primary}
          selectTextOnFocus
          maxLength={8}
          accessibilityLabel={`${what} weight in ${unit}`}
          style={[
            styles.colField,
            styles.input,
            invalid.has("weight") && styles.invalid,
          ]}
        />
      )}
      {showReps && (
        <TextInput
          value={set.reps}
          onChangeText={(reps) => onPatch({ reps })}
          keyboardType="number-pad"
          placeholder="–"
          placeholderTextColor={c.muted}
          selectionColor={c.selection}
          cursorColor={c.primary}
          selectTextOnFocus
          maxLength={4}
          accessibilityLabel={`${what} reps`}
          style={[
            styles.colField,
            styles.input,
            invalid.has("reps") && styles.invalid,
          ]}
        />
      )}
      {!showWeight && !showReps && (
        <Text style={[styles.colField, styles.typeName]}>
          {set.durationS && set.distanceM === null
            ? clockLabel(set.durationS)
            : setTypeName(set.type)}
        </Text>
      )}
      <View style={styles.colRemove}>
        <IconButton glyph="−" label={`Remove ${what}`} onPress={onRemove} />
      </View>
    </View>
  );
}

const useStyles = themedStyles((c) => ({
  block: {
    borderRadius: 8,
    padding: 14,
    gap: 12,
    backgroundColor: c.surface,
  },
  head: { flexDirection: "row", alignItems: "center", gap: 2 },
  order: {
    width: 28,
    height: 28,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: c.secondary,
    marginRight: 8,
  },
  orderText: { fontSize: 13, fontWeight: "800", fontVariant: ["tabular-nums"] },
  headText: { flex: 1, gap: 2 },
  name: { fontSize: 17, fontWeight: "700" },
  subtitle: { fontSize: 13, color: c.muted },
  restRow: { flexDirection: "row", alignItems: "center", gap: 10 },
  restLabelBad: { color: c.error },
  restLabel: { fontSize: 14, fontWeight: "600", color: c.muted },
  restChips: { gap: 6, paddingRight: 8 },
  table: { gap: 6 },
  tableHead: { flexDirection: "row", alignItems: "center", gap: 8 },
  colLabel: {
    fontSize: 13,
    color: c.muted,
    textAlign: "center",
  },
  colSet: { width: 40 },
  // minWidth 0 lets a TextInput shrink below its intrinsic width (RN Web sizes it by `size`).
  colField: { flex: 1, minWidth: 0 },
  colRemove: { width: 44, alignItems: "center" },
  setRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  badge: {
    height: 36,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: c.background,
  },
  badgeWarmup: { backgroundColor: c.secondary },
  badgeDrop: { backgroundColor: c.secondary },
  badgeFailure: {
    backgroundColor: c.background,
    borderWidth: 1.5,
    borderColor: c.error,
  },
  badgeText: { fontSize: 15, fontWeight: "800", fontVariant: ["tabular-nums"] },
  badgeFailureText: { color: c.error },
  input: {
    height: 40,
    borderRadius: 8,
    paddingHorizontal: 8,
    fontFamily: fonts.semiBold,
    fontSize: 16,
    textAlign: "center",
    color: c.text,
    backgroundColor: c.background,
    fontVariant: ["tabular-nums"],
    // Android pads a TextInput vertically and would sit the number high.
    paddingVertical: 0,
    textAlignVertical: "center",
  },
  invalid: { borderWidth: 1.5, borderColor: c.error },
  typeName: { fontSize: 14, color: c.muted, textAlign: "center" },
  addSet: {
    minHeight: 40,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: c.background,
    marginTop: 2,
  },
  addSetText: { fontSize: 14, fontWeight: "700", color: c.primary },
  disabled: { opacity: 0.5 },
  pressed: { opacity: 0.6 },
}));
