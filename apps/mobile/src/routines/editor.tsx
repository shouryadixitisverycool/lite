import { MAX_ROUTINE_SETS_PER_EXERCISE, type WeightUnit } from "@lite/core";
import { type ComponentProps, memo, type Ref, useRef, useState } from "react";
import {
  TextInput,
  type TextInputInstance,
  useWindowDimensions,
  View,
} from "react-native";
import { clockLabel } from "@/friends/logic";
import { Chip } from "@/ui/chip";
import { Haptic } from "@/ui/haptic";
import { Icon } from "@/ui/icon";
import { IconButton } from "@/ui/icon-button";
import { Pressable } from "@/ui/pressable";
import { fonts, Text, themedStyles, useColors } from "@/ui/theme";
import { setLabels } from "@/workout/logic";
import { SetMark } from "@/workout/set-type";
import { FieldError, NotesField } from "./components";
import {
  addSet,
  type DraftExercise,
  type DraftSet,
  type FillColumn,
  RIGHT_OF,
  removeSet,
  restLabel,
  type SetColumn,
  setFields,
  setTypeName,
  sideOf,
  typeInSet,
} from "./logic";

const NONE: ReadonlySet<SetColumn> = new Set();

/**
 * One exercise in the routine editor: its name and menu, rest, notes, and the
 * planned sets. Weight is typed in the user's unit.
 */
export const ExerciseBlock = memo(function ExerciseBlock({
  exercise,
  name,
  subtitle,
  kind,
  unit,
  messages,
  badSets,
  badNotes,
  badRest,
  onChange,
  onMenu,
  onRest,
  onSetType,
  onAddSet,
}: {
  exercise: DraftExercise;
  name: string;
  subtitle: string;
  kind: string;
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
  onMenu: (key: string) => void;
  onRest: (key: string) => void;
  onSetType: (exerciseKey: string, setKey: string) => void;
  /** Opens the types, to add a set of another one. */
  onAddSet: (exerciseKey: string) => void;
}) {
  const styles = useStyles();
  const fields = setFields(kind);
  const labels = setLabels(exercise.sets.map((s) => s.type));
  const changeSets = (sets: DraftSet[]) => onChange({ ...exercise, sets });
  const full = exercise.sets.length >= MAX_ROUTINE_SETS_PER_EXERCISE;
  const last = exercise.sets.at(-1);
  const note = useNote(exercise.notes);

  // The keyboard's Next goes across a row, then down to the next set.
  const inputs = useRef(new Map<string, TextInputInstance>());
  const columns: (keyof typeof RIGHT_OF)[] = [];
  if (fields.weight) columns.push("weight");
  if (fields.reps) columns.push("reps");
  const hasSides = (s: DraftSet) => s.split && fields.reps;
  /** A set's fields by line: one line, or the left and then the right. */
  const linesOf = (s: DraftSet): FillColumn[][] =>
    hasSides(s)
      ? [columns, columns.map((column) => RIGHT_OF[column])]
      : [columns];
  const order = exercise.sets.flatMap((s) =>
    linesOf(s)
      .flat()
      .map((column) => `${s.key} ${column}`),
  );

  return (
    <View style={styles.block}>
      <View style={styles.head}>
        <View style={styles.headText}>
          <Text
            style={styles.name}
            numberOfLines={2}
            accessibilityRole="header"
          >
            {name}
          </Text>
          {subtitle.length > 0 && (
            <Text style={styles.subtitle} numberOfLines={1}>
              {subtitle}
            </Text>
          )}
        </View>
        <View style={styles.menu}>
          <IconButton
            icon="more_horiz"
            label={`Options for ${name}`}
            onPress={() => onMenu(exercise.key)}
          />
        </View>
      </View>

      <View style={styles.chips}>
        <Chip
          label={
            exercise.restSeconds === null
              ? "Default rest"
              : `Rest ${restLabel(exercise.restSeconds)}`
          }
          accessibilityLabel={`Rest for ${name}, ${restLabel(exercise.restSeconds)}`}
          trailingIcon="keyboard_arrow_down"
          invalid={badRest}
          haptic="tap"
          onPress={() => onRest(exercise.key)}
        />
        {!note.shown && (
          <Chip
            icon="add"
            label="Note"
            accessibilityLabel={`Add a note for ${name}`}
            haptic="tap"
            onPress={note.open}
          />
        )}
      </View>
      {note.shown && (
        <NotesField
          {...note.field}
          compact
          value={exercise.notes}
          onChangeText={(notes) => onChange({ ...exercise, notes })}
          placeholder="Note"
          accessibilityLabel={`Notes for ${name}`}
          invalid={badNotes}
        />
      )}

      {/* Above the sets, so a long table doesn't push them off the screen. */}
      {messages.map((m) => (
        <FieldError key={m} message={m} />
      ))}

      <View style={styles.table}>
        {exercise.sets.length > 0 && (
          <View
            style={styles.setRow}
            // The inputs' labels already say the column.
            importantForAccessibility={
              columns.length > 0 ? "no-hide-descendants" : "auto"
            }
            accessibilityElementsHidden={columns.length > 0}
          >
            <Text style={[styles.colLabel, styles.colSet]}>Set</Text>
            {columns.map((column) => (
              <Text key={column} style={[styles.colLabel, styles.colField]}>
                {column === "weight" ? unit : "Reps"}
              </Text>
            ))}
            {columns.length === 0 && (
              <Text style={[styles.colLabel, styles.colField]}>
                Logged in the workout
              </Text>
            )}
          </View>
        )}
        {exercise.sets.map((s, i) => {
          const what = `${name} set ${i + 1}`;
          const invalid = badSets.get(s.key) ?? NONE;
          const split = hasSides(s);
          return (
            <View key={s.key} style={styles.setRow}>
              <Pressable
                haptic="tap"
                onPress={() => onSetType(exercise.key, s.key)}
                accessibilityRole="button"
                accessibilityLabel={`${what}, ${setTypeName(s.type)}`}
                accessibilityHint="Changes the set type or removes the set"
                style={[
                  styles.colSet,
                  styles.badge,
                  styles.tall,
                  invalid.has("type") && styles.invalid,
                ]}
              >
                <SetMark
                  label={labels[i] ?? String(i + 1)}
                  type={s.type}
                  caret
                />
              </Pressable>
              {columns.length > 0 && (
                <View style={styles.lines}>
                  {linesOf(s).map((line, right) => (
                    <View key={line[0]} style={styles.setRow}>
                      {line.map((column, at) => {
                        const id = `${s.key} ${column}`;
                        const next = order[order.indexOf(id) + 1];
                        const weight =
                          column === "weight" || column === "rightWeight";
                        const which = split
                          ? `${what} ${sideOf(column)}`
                          : what;
                        return (
                          <NumberCell
                            key={column}
                            ref={(input) => {
                              if (input) inputs.current.set(id, input);
                              else inputs.current.delete(id);
                            }}
                            letter={
                              split && at === 0 ? (right ? "R" : "L") : null
                            }
                            value={s[column]}
                            onChangeText={(text) =>
                              changeSets(
                                typeInSet(exercise.sets, s.key, column, text),
                              )
                            }
                            keyboardType={weight ? "decimal-pad" : "number-pad"}
                            maxLength={weight ? 8 : 4}
                            returnKeyType={next ? "next" : "done"}
                            submitBehavior={next ? "submit" : "blurAndSubmit"}
                            onSubmitEditing={() => {
                              if (next) inputs.current.get(next)?.focus();
                            }}
                            accessibilityLabel={
                              weight
                                ? `${which} weight in ${unit}`
                                : `${which} reps`
                            }
                            invalid={invalid.has(column)}
                          />
                        );
                      })}
                    </View>
                  ))}
                </View>
              )}
              {columns.length === 0 && (
                <Text style={[styles.colField, styles.timed]}>
                  {s.durationS && s.distanceM === null
                    ? clockLabel(s.durationS)
                    : "–"}
                </Text>
              )}
            </View>
          );
        })}
        <View style={styles.setRow}>
          {last && (
            <Pressable
              haptic="tap"
              onPress={() => changeSets(removeSet(exercise.sets, last.key))}
              accessibilityRole="button"
              accessibilityLabel={`Remove the last set from ${name}`}
              style={[styles.colSet, styles.badge]}
            >
              <Icon name="remove" size="small" />
            </Pressable>
          )}
          <Pressable
            haptic="tap"
            onPress={() => changeSets(addSet(exercise.sets))}
            onLongPress={() => {
              Haptic.tap();
              onAddSet(exercise.key);
            }}
            disabled={full}
            accessibilityRole="button"
            accessibilityLabel={`Add set to ${name}`}
            accessibilityState={{ disabled: full }}
            style={[
              styles.colField,
              styles.badge,
              styles.addSet,
              full && styles.disabled,
            ]}
          >
            {!full && <Icon name="add" size="small" />}
            <Text style={styles.addSetText}>
              {full
                ? `${MAX_ROUTINE_SETS_PER_EXERCISE} sets is the most`
                : "Add set"}
            </Text>
          </Pressable>
          {!full && (
            <Pressable
              haptic="tap"
              onPress={() => onAddSet(exercise.key)}
              accessibilityRole="button"
              accessibilityLabel={`Add a warm-up, drop or failure set to ${name}`}
              style={[styles.colSet, styles.badge]}
            >
              <Icon name="keyboard_arrow_down" size="small" />
            </Pressable>
          )}
        </View>
      </View>
    </View>
  );
});

/**
 * A note stays behind an "Add a note" chip until it has text. While it's
 * focused it stays open, so clearing it doesn't take the field away.
 */
export function useNote(text: string) {
  const [editing, setEditing] = useState(false);
  return {
    shown: editing || text.length > 0,
    open: () => setEditing(true),
    close: () => setEditing(false),
    field: {
      autoFocus: editing,
      onFocus: () => setEditing(true),
      onBlur: () => setEditing(false),
    },
  };
}

function NumberCell({
  invalid,
  letter,
  ...props
}: Omit<ComponentProps<typeof TextInput>, "style"> & {
  ref: Ref<TextInputInstance>;
  invalid: boolean;
  /** The side this line is for. The input's label says it too. */
  letter: "L" | "R" | null;
}) {
  const styles = useStyles();
  const c = useColors();
  const [focused, setFocused] = useState(false);
  const { width, fontScale } = useWindowDimensions();
  // A small phone or large text has no room to centre the number past the letter.
  const tight = letter !== null && width / fontScale < 340;
  return (
    <View style={styles.colField}>
      <TextInput
        {...props}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        placeholder="–"
        placeholderTextColor={c.muted}
        selectionColor={c.selection}
        cursorColor={c.primary}
        selectTextOnFocus
        // Past this, a weight like 102.5 no longer fits half a small phone.
        maxFontSizeMultiplier={tight ? 1.5 : 1.6}
        style={[
          styles.input,
          letter !== null && styles.lettered,
          tight && styles.letteredTight,
          focused && styles.focused,
          invalid && styles.invalid,
        ]}
      />
      {letter !== null && (
        <View
          style={[styles.letter, tight && styles.letterTight]}
          importantForAccessibility="no-hide-descendants"
          accessibilityElementsHidden
        >
          <Text role="small" maxFontSizeMultiplier={tight ? 1.2 : 1.6}>
            {letter}
          </Text>
        </View>
      )}
    </View>
  );
}

const useStyles = themedStyles((c) => ({
  block: {
    borderRadius: 8,
    padding: 16,
    gap: 12,
    backgroundColor: c.surface,
  },
  head: { flexDirection: "row", alignItems: "flex-start" },
  // The 48 button reaches into the padding, so its dots line up with the name and the sets.
  menu: { margin: -12 },
  headText: { flex: 1, gap: 2, marginRight: 12 },
  name: { fontSize: 18, fontWeight: "700" },
  subtitle: { fontSize: 14, color: c.muted },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 12 },
  table: { gap: 6 },
  setRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  colLabel: { fontSize: 13, color: c.muted, textAlign: "center" },
  // Wider when large text needs it.
  colSet: { minWidth: 48 },
  // minWidth 0 lets a TextInput shrink below its intrinsic width (RN Web sizes it by `size`).
  colField: { flex: 1, minWidth: 0 },
  lines: { flex: 1, gap: 6 },
  // As tall as both sides, so they read as one set.
  tall: { alignSelf: "stretch" },
  // Over the first field, so split and even sets keep the same columns.
  letter: {
    position: "absolute",
    left: 10,
    top: 0,
    bottom: 0,
    justifyContent: "center",
    pointerEvents: "none",
  },
  lettered: { paddingLeft: 22, paddingRight: 22 },
  letterTight: { left: 6 },
  letteredTight: { paddingLeft: 18, paddingRight: 0 },
  badge: {
    minHeight: 48,
    // Room beside a wide number at large text.
    paddingHorizontal: 4,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: c.secondary,
  },
  input: {
    minHeight: 48,
    borderRadius: 8,
    // Always there, so focus doesn't change the cell's width.
    borderWidth: 2,
    borderColor: c.background,
    paddingHorizontal: 6,
    fontFamily: fonts.semiBold,
    fontSize: 18,
    textAlign: "center",
    color: c.text,
    backgroundColor: c.background,
    fontVariant: ["tabular-nums"],
    // Android pads a TextInput vertically and would sit the number high.
    paddingVertical: 0,
    textAlignVertical: "center",
  },
  focused: { borderColor: c.text },
  invalid: { borderWidth: 2, borderColor: c.error },
  timed: { fontSize: 18, fontWeight: "600", textAlign: "center" },
  addSet: { flexDirection: "row", gap: 4 },
  addSetText: { fontSize: 15, fontWeight: "600" },
  disabled: { opacity: 0.5 },
}));
