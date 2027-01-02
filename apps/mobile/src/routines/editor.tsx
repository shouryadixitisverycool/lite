import { MAX_ROUTINE_SETS_PER_EXERCISE, type WeightUnit } from "@lite/core";
import {
  type ComponentProps,
  Fragment,
  memo,
  type Ref,
  useRef,
  useState,
} from "react";
import {
  TextInput,
  type TextInputInstance,
  useWindowDimensions,
  View,
  type ViewInstance,
} from "react-native";
import { clockLabel } from "@/friends/logic";
import { AddNote } from "@/ui/add-note";
import { Chip } from "@/ui/chip";
import { Haptic } from "@/ui/haptic";
import { Icon } from "@/ui/icon";
import { IconButton } from "@/ui/icon-button";
import { useLargeText } from "@/ui/large-text";
import { Pressable } from "@/ui/pressable";
import { fonts, Text, themedStyles, useColors } from "@/ui/theme";
import { isAssisted, plannedHelp, plannedText } from "@/workout/help";
import { HelpPill } from "@/workout/help-pill";
import { setLabels } from "@/workout/logic";
import { SetMark } from "@/workout/set-type";
import {
  digitsLabel,
  digitsToSeconds,
  MAX_TIME_S,
  secondsToDigits,
} from "@/workout/stopwatch";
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
const NO_IDS: ReadonlySet<string> = new Set();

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
  usualRest,
  onChange,
  onMenu,
  onSetMenu,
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
  /** The rest a workout uses when the routine has none for it, if that's your own for this exercise. */
  usualRest: number | null;
  onChange: (next: DraftExercise) => void;
  /** Its rest, moving it and removing it. The rest chip opens it too. */
  onMenu: (key: string) => void;
  /** Opens a set's menu beside `button`. Without a key it's the types, to add a set of another one. */
  onSetMenu: (
    exerciseKey: string,
    setKey: string | null,
    button: ViewInstance | null,
  ) => void;
}) {
  const styles = useStyles();
  const large = useLargeText();
  const rest = exercise.restSeconds ?? usualRest;
  const columns = setFields(kind);
  const assisted = isAssisted(kind);
  // Weights that are "added" while there's no number to go by.
  const [added, setAdded] = useState(NO_IDS);
  /** Notes which weights are added and which are help, so clearing one keeps it. */
  const noted = () => {
    const ids = new Set(added);
    for (const s of exercise.sets)
      for (const column of ["weight", "rightWeight"] as const) {
        const id = `${s.key} ${column}`;
        if (plannedHelp(s[column], !added.has(id))) ids.delete(id);
        else ids.add(id);
      }
    return ids;
  };
  const labels = setLabels(exercise.sets.map((s) => s.type));
  const changeSets = (sets: DraftSet[]) => onChange({ ...exercise, sets });
  const full = exercise.sets.length >= MAX_ROUTINE_SETS_PER_EXERCISE;
  const last = exercise.sets.at(-1);
  const note = useNote(exercise.notes);

  // The keyboard's Next goes across a row, then down to the next set.
  const inputs = useRef(new Map<string, TextInputInstance>());
  /** The buttons with a set's number, by set key. */
  const badges = useRef(new Map<string, ViewInstance>());
  const caret = useRef<ViewInstance>(null);
  const hasSides = (s: DraftSet) => s.split && columns.includes("reps");
  /** A set's fields by line: one line, or the left and then the right. */
  const linesOf = (s: DraftSet): FillColumn[][] =>
    hasSides(s)
      ? [columns, columns.map((c) => (c === "durationS" ? c : RIGHT_OF[c]))]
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
            numberOfLines={large ? undefined : 2}
            accessibilityRole="header"
          >
            {name}
          </Text>
          {subtitle.length > 0 && (
            <Text style={styles.subtitle} numberOfLines={large ? undefined : 1}>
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
            rest === null
              ? "Default rest"
              : `Rest ${restLabel(rest).toLowerCase()}`
          }
          accessibilityLabel={`Rest for ${name}, ${restLabel(rest)}`}
          trailingIcon="keyboard_arrow_down"
          invalid={badRest}
          haptic="tap"
          onPress={() => onMenu(exercise.key)}
        />
        {!note.shown && (
          <AddNote
            label={`Add a note for ${name}`}
            onPress={note.open}
            style={styles.addNote}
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
              <Fragment key={column}>
                <Text style={[styles.colLabel, styles.colField]}>
                  {column === "weight"
                    ? unit
                    : column === "reps"
                      ? "Reps"
                      : "Time"}
                </Text>
                {assisted && column === "weight" && (
                  <View style={styles.pill} />
                )}
              </Fragment>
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
                ref={(badge: ViewInstance | null) => {
                  if (badge) badges.current.set(s.key, badge);
                  else badges.current.delete(s.key);
                }}
                haptic="tap"
                onPress={() =>
                  onSetMenu(
                    exercise.key,
                    s.key,
                    badges.current.get(s.key) ?? null,
                  )
                }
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
                        const shared = {
                          ref: (input: TextInputInstance | null) => {
                            if (input) inputs.current.set(id, input);
                            else inputs.current.delete(id);
                          },
                          returnKeyType: next ? "next" : "done",
                          submitBehavior: next ? "submit" : "blurAndSubmit",
                          onSubmitEditing: () => {
                            if (next) inputs.current.get(next)?.focus();
                          },
                        } as const;
                        if (column === "durationS")
                          return (
                            <TimeCell
                              key={column}
                              {...shared}
                              seconds={s.durationS}
                              onChangeSeconds={(seconds) =>
                                changeSets(
                                  typeInSet(
                                    exercise.sets,
                                    s.key,
                                    column,
                                    seconds,
                                  ),
                                )
                              }
                              accessibilityLabel={`${what} time`}
                              invalid={false}
                            />
                          );
                        const weight =
                          column === "weight" || column === "rightWeight";
                        const which = split
                          ? `${what} ${sideOf(column)}`
                          : what;
                        const text = s[column];
                        const help =
                          assisted &&
                          weight &&
                          plannedHelp(text, !added.has(id));
                        const change = (typed: string) =>
                          changeSets(
                            typeInSet(exercise.sets, s.key, column, typed),
                          );
                        const cell = (
                          <NumberCell
                            key={column}
                            {...shared}
                            letter={
                              split && at === 0 ? (right ? "R" : "L") : null
                            }
                            value={
                              assisted && weight
                                ? plannedText(text, false)
                                : text
                            }
                            onChangeText={(typed) => {
                              if (!assisted || !weight) return change(typed);
                              setAdded(noted());
                              change(plannedText(typed, help));
                            }}
                            keyboardType={weight ? "decimal-pad" : "number-pad"}
                            maxLength={weight ? 8 : 4}
                            accessibilityLabel={
                              weight
                                ? `${which} weight in ${unit}`
                                : `${which} reps`
                            }
                            invalid={invalid.has(column)}
                          />
                        );
                        if (!assisted || !weight) return cell;
                        return (
                          <Fragment key={column}>
                            {cell}
                            <View style={styles.pill}>
                              <HelpPill
                                on={help}
                                none={
                                  Number(text.replace(",", ".")) === 0 &&
                                  text !== ""
                                }
                                of={which}
                                onFlip={() => {
                                  Haptic.tick();
                                  const ids = noted();
                                  if (help) ids.add(id);
                                  else ids.delete(id);
                                  setAdded(ids);
                                  change(plannedText(text, !help));
                                }}
                              />
                            </View>
                          </Fragment>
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
              onSetMenu(exercise.key, null, caret.current);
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
              ref={caret}
              haptic="tap"
              onPress={() => onSetMenu(exercise.key, null, caret.current)}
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
    shown: editing || text.trim() !== "",
    open: () => setEditing(true),
    close: () => setEditing(false),
    field: {
      autoFocus: editing,
      onFocus: () => setEditing(true),
      onBlur: () => setEditing(false),
    },
  };
}

type NumberCellProps = Omit<ComponentProps<typeof TextInput>, "style"> & {
  ref: Ref<TextInputInstance>;
  invalid: boolean;
  /** The side this line is for. The input's label says it too. */
  letter?: "L" | "R" | null;
};

/** A planned time. Digits fill from the right, like the workout's pad: 1, 1, 0 is 1:10. */
function TimeCell({
  seconds,
  onChangeSeconds,
  ...props
}: Omit<NumberCellProps, "value" | "onChangeText"> & {
  seconds: number | null;
  onChangeSeconds: (seconds: number | null) => void;
}) {
  // What's typed while focused. The seconds alone would turn "90" into 1:30 before the next digit.
  const [digits, setDigits] = useState<string | null>(null);
  const stored = seconds ? secondsToDigits(seconds) : "";
  const shown = digits ?? stored;
  return (
    <NumberCell
      {...props}
      value={shown && digitsLabel(shown)}
      onFocus={() => setDigits(stored)}
      onBlur={() => setDigits(null)}
      onChangeText={(text) => {
        const typed = text.replace(/\D/g, "").replace(/^0+/, "");
        const next = digitsToSeconds(typed);
        if (typed.length > 6 || next > MAX_TIME_S) return;
        setDigits(typed);
        onChangeSeconds(next || null);
      }}
      keyboardType="number-pad"
    />
  );
}

function NumberCell({ invalid, letter = null, ...props }: NumberCellProps) {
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
        onFocus={(e) => {
          setFocused(true);
          props.onFocus?.(e);
        }}
        onBlur={(e) => {
          setFocused(false);
          props.onBlur?.(e);
        }}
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
  chips: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 12,
  },
  // As tall as the chip beside it. The rest of its 48 is over the gaps.
  addNote: { marginVertical: -6 },
  table: { gap: 6 },
  setRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  colLabel: { fontSize: 13, color: c.muted, textAlign: "center" },
  // Wider when large text needs it.
  colSet: { minWidth: 48 },
  // minWidth 0 lets a TextInput shrink below its intrinsic width (RN Web sizes it by `size`).
  colField: { flex: 1, minWidth: 0 },
  pill: { width: 68, alignItems: "center" },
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
  addSetText: { fontSize: 16, fontWeight: "600" },
  disabled: { opacity: 0.5 },
}));
