import {
  gramsToUnit,
  MAX_ROUTINE_SETS_PER_EXERCISE,
  stepSizes,
  unitToGrams,
  type WeightUnit,
} from "@lite/core";
import { memo, useCallback, useMemo, useRef, useState } from "react";
import { Pressable, TextInput, View } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import { runOnJS } from "react-native-reanimated";
import { ceilingFor, REPS_PX, WEIGHT_PX } from "@/scene/block-size";
import { Field } from "@/space/field";
import { Glyph } from "@/space/glyph";
import { Key } from "@/space/key";
import { type Choice, Menu } from "@/space/menu";
import type { MuscleGroup } from "@/space/muscles";
import { Fault } from "@/space/page";
import { SetBlock } from "@/space/set-block";
import { Haptic } from "@/ui/haptic";
import { Text, themedStyles, type, useColors } from "@/ui/theme";
import { setLabels } from "@/workout/logic";
import {
  type DraftExercise,
  type DraftSet,
  newSet,
  restLabel,
  restOptions,
  SET_TYPES,
  type SetColumn,
  setFields,
  setTypeName,
} from "./logic";

const NONE: ReadonlySet<SetColumn> = new Set();

const num = (t: string): number | null => {
  const n = Number(t.trim().replace(",", "."));
  return t.trim() !== "" && Number.isFinite(n) ? n : null;
};

/**
 * One exercise in a routine: hollow blocks, because nothing's been lifted
 * yet. Tap one to open it, then pull it like the real thing or type.
 */
export const ExerciseBlock = memo(function ExerciseBlock({
  exercise,
  name,
  group,
  equipment,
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
}: {
  exercise: DraftExercise;
  name: string;
  group: MuscleGroup;
  equipment: string | null;
  kind: string;
  index: number;
  count: number;
  unit: WeightUnit;
  /** Problems the last save attempt found in this exercise. */
  messages: readonly string[];
  /** The inputs to mark, by set key. */
  badSets: ReadonlyMap<string, ReadonlySet<SetColumn>>;
  badNotes: boolean;
  /** Its rest is out of range (only a pulled routine can do that). */
  badRest: boolean;
  onChange: (next: DraftExercise) => void;
  onMove: (key: string, by: -1 | 1) => void;
  onRemove: (key: string) => void;
}) {
  const styles = useStyles();
  const c = useColors();
  const [open, setOpen] = useState<string | null>(null);
  const [menu, setMenu] = useState<"main" | "rest" | null>(null);
  const [noting, setNoting] = useState(false);
  const fields = setFields(kind);
  const labels = setLabels(exercise.sets.map((s) => s.type));
  const full = exercise.sets.length >= MAX_ROUTINE_SETS_PER_EXERCISE;
  const at = exercise.sets.findIndex((s) => s.key === open);
  const current = exercise.sets[at];
  const patch = (key: string, p: Partial<DraftSet>) =>
    onChange({
      ...exercise,
      sets: exercise.sets.map((s) => (s.key === key ? { ...s, ...p } : s)),
    });
  const grams = (s: DraftSet) => {
    const n = num(s.weight);
    return n === null ? null : unitToGrams(n, unit);
  };
  const ceiling = ceilingFor(...exercise.sets.map(grams));

  const rows: Choice[][] =
    menu === "rest"
      ? [
          restOptions(exercise.restSeconds).map((r) => ({
            key: String(r),
            mark: r === null ? "1:30" : restLabel(r),
            label: r === null ? "Default" : "",
            a11y: r === null ? "Default rest" : `Rest ${restLabel(r)}`,
            selected: exercise.restSeconds === r,
            onPress: () => onChange({ ...exercise, restSeconds: r }),
          })),
        ]
      : [
          [
            { glyph: "clock", label: "Rest", onPress: () => setMenu("rest") },
            { glyph: "note", label: "Note", onPress: () => setNoting(true) },
            {
              glyph: "up",
              label: "Up",
              a11y: `Move ${name} up`,
              disabled: index === 0,
              onPress: () => onMove(exercise.key, -1),
            },
            {
              glyph: "down",
              label: "Down",
              a11y: `Move ${name} down`,
              disabled: index === count - 1,
              onPress: () => onMove(exercise.key, 1),
            },
            {
              glyph: "trash",
              label: "Remove",
              a11y: `Remove ${name}`,
              danger: true,
              onPress: () => onRemove(exercise.key),
            },
          ],
        ];

  return (
    <View style={styles.block}>
      <View style={styles.head}>
        <Text style={styles.name} numberOfLines={2} accessibilityRole="header">
          {name}
        </Text>
        {exercise.restSeconds !== null && (
          <Text style={[styles.rest, badRest && { color: c.error }]}>
            {restLabel(exercise.restSeconds)}
          </Text>
        )}
        <Pressable
          onPress={() => {
            Haptic.lift();
            setMenu("main");
          }}
          hitSlop={6}
          style={styles.more}
          accessibilityRole="button"
          accessibilityLabel={`${name} options`}
        >
          <Glyph name="more" size={22} color={c.muted} />
        </Pressable>
      </View>
      {(noting || exercise.notes !== "") && (
        <TextInput
          value={exercise.notes}
          onChangeText={(notes) => onChange({ ...exercise, notes })}
          autoFocus={noting && exercise.notes === ""}
          multiline
          placeholder="Note"
          placeholderTextColor={c.muted}
          accessibilityLabel={`Notes for ${name}`}
          style={[styles.note, badNotes && { borderLeftColor: c.error }]}
        />
      )}
      <View style={styles.row}>
        {exercise.sets.map((s, i) => {
          const bad = badSets.get(s.key) ?? NONE;
          const reps = num(s.reps);
          return (
            <View key={s.key} style={bad.size > 0 && styles.bad}>
              <SetBlock
                set={{ weightG: grams(s), reps }}
                text={[
                  fields.weight ? s.weight || "–" : "",
                  fields.reps ? `×${s.reps || "–"}` : "",
                ]}
                group={group}
                ceiling={ceiling}
                done={false}
                here={s.key === open}
                tag={s.type === "normal" ? undefined : labels[i]}
                label={`${name} set ${i + 1}, ${setTypeName(s.type)}, ${s.weight || "no"} ${unit}, ${s.reps || "no"} reps`}
                onPress={() => {
                  Haptic.lift();
                  setOpen((o) => (o === s.key ? null : s.key));
                }}
              />
            </View>
          );
        })}
        <Pressable
          onPress={() => {
            if (full) return Haptic.wall();
            Haptic.lift();
            const s = newSet(exercise.sets.at(-1));
            onChange({ ...exercise, sets: [...exercise.sets, s] });
          }}
          disabled={full}
          accessibilityRole="button"
          accessibilityLabel={`Add set to ${name}`}
          accessibilityState={{ disabled: full }}
          style={[styles.add, full && { opacity: 0.3 }]}
        >
          <Glyph name="plus" size={20} color={c.muted} />
        </Pressable>
      </View>
      {current && (
        <OpenSet
          key={current.key}
          set={current}
          what={`${name} set ${at + 1}`}
          unit={unit}
          step={stepSizes(equipment, unit).small}
          fields={fields}
          bad={badSets.get(current.key) ?? NONE}
          onPatch={(p) => patch(current.key, p)}
          onRemove={() => {
            Haptic.crumble();
            setOpen(null);
            onChange({
              ...exercise,
              sets: exercise.sets.filter((s) => s.key !== current.key),
            });
          }}
        />
      )}
      {messages.map((m) => (
        <Fault key={m} text={m} />
      ))}
      <Menu
        open={menu !== null}
        title={name}
        rows={rows}
        onClose={() => setMenu(null)}
      />
    </View>
  );
});

function OpenSet({
  set,
  what,
  unit,
  step,
  fields,
  bad,
  onPatch,
  onRemove,
}: {
  set: DraftSet;
  what: string;
  unit: WeightUnit;
  step: number;
  fields: { weight: boolean; reps: boolean };
  bad: ReadonlySet<SetColumn>;
  onPatch: (p: Partial<DraftSet>) => void;
  onRemove: () => void;
}) {
  const styles = useStyles();
  const c = useColors();
  const from = useRef({ weight: 0, reps: 0, sent: "" });
  const js = useRef({ begin() {}, pull(_x: number, _y: number) {} });
  js.current = {
    begin() {
      from.current = {
        weight: num(set.weight) ?? 0,
        reps: num(set.reps) ?? 0,
        sent: "",
      };
      Haptic.lift();
    },
    pull(x, y) {
      const f = from.current;
      const up = Math.abs(y) > Math.abs(x);
      const next =
        up && fields.weight
          ? {
              weight: String(
                gramsToUnit(
                  unitToGrams(
                    Math.max(0, f.weight + Math.trunc(-y / WEIGHT_PX) * step),
                    unit,
                  ),
                  unit,
                ),
              ),
            }
          : fields.reps
            ? { reps: String(Math.max(0, f.reps + Math.trunc(x / REPS_PX))) }
            : null;
      const sent = JSON.stringify(next);
      if (!next || sent === f.sent) return;
      if (f.sent !== "") Haptic.tick();
      f.sent = sent;
      onPatch(next);
    },
  };
  const begin = useCallback(() => js.current.begin(), []);
  const pull = useCallback((x: number, y: number) => js.current.pull(x, y), []);
  const drag = useMemo(
    () =>
      Gesture.Pan()
        .minDistance(6)
        .onStart(() => {
          runOnJS(begin)();
        })
        .onUpdate((e) => {
          runOnJS(pull)(e.translationX, e.translationY);
        }),
    [begin, pull],
  );
  return (
    <View style={styles.open}>
      <View style={styles.inputs}>
        {(fields.weight || fields.reps) && (
          <GestureDetector gesture={drag}>
            <View
              style={styles.grip}
              collapsable={false}
              accessibilityElementsHidden
              importantForAccessibility="no-hide-descendants"
            >
              <Glyph name="up" size={18} color={c.muted} />
              <View style={styles.across}>
                <Glyph name="left" size={18} color={c.muted} />
                <View style={styles.knob} />
                <Glyph name="right" size={18} color={c.muted} />
              </View>
              <Glyph name="down" size={18} color={c.muted} />
            </View>
          </GestureDetector>
        )}
        {fields.weight && (
          <View style={styles.input}>
            <Field
              label={`${what} weight in ${unit}`}
              placeholder={unit}
              value={set.weight}
              onChangeText={(weight) => onPatch({ weight })}
              keyboardType="decimal-pad"
              selectTextOnFocus
              maxLength={8}
              size={34}
              error={bad.has("weight") ? " " : null}
            />
          </View>
        )}
        {fields.reps && (
          <View style={styles.input}>
            <Field
              label={`${what} reps`}
              placeholder="reps"
              value={set.reps}
              onChangeText={(reps) => onPatch({ reps })}
              keyboardType="number-pad"
              selectTextOnFocus
              maxLength={4}
              size={34}
              error={bad.has("reps") ? " " : null}
            />
          </View>
        )}
      </View>
      <View style={styles.types}>
        {SET_TYPES.map((t) => (
          <Key
            key={t}
            wide
            size={42}
            label={t === "drop" ? "Drop" : setTypeName(t)}
            a11y={setTypeName(t)}
            selected={set.type === t}
            onPress={() => onPatch({ type: t })}
          />
        ))}
        <Key
          size={42}
          glyph="trash"
          tone="danger"
          a11y={`Remove ${what}`}
          onPress={onRemove}
        />
      </View>
    </View>
  );
}

const useStyles = themedStyles((c) => ({
  block: { paddingTop: 12, gap: 6 },
  head: { flexDirection: "row", alignItems: "center", gap: 10 },
  name: { flex: 1, fontSize: 25, lineHeight: 28, fontWeight: "800" },
  rest: { fontSize: 18, fontWeight: "600", color: c.muted },
  more: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  note: {
    ...type(19),
    color: c.text,
    borderLeftWidth: 4,
    borderLeftColor: c.secondary,
    paddingLeft: 12,
    paddingVertical: 4,
  },
  row: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "flex-end",
    gap: 6,
    rowGap: 10,
  },
  bad: { borderBottomWidth: 4, borderBottomColor: c.error },
  add: {
    width: 44,
    height: 44,
    marginBottom: 24,
    borderWidth: 2,
    borderStyle: "dashed",
    borderColor: c.muted,
    alignItems: "center",
    justifyContent: "center",
  },
  open: {
    backgroundColor: c.surface,
    marginHorizontal: -20,
    paddingHorizontal: 20,
    paddingVertical: 14,
    gap: 12,
  },
  inputs: { flexDirection: "row", gap: 14, alignItems: "flex-start" },
  input: { flex: 1 },
  grip: {
    width: 72,
    height: 72,
    alignItems: "center",
    justifyContent: "space-between",
  },
  across: { flexDirection: "row", alignItems: "center", gap: 3 },
  knob: { width: 24, height: 24, backgroundColor: c.text },
  types: { flexDirection: "row", gap: 6 },
}));
