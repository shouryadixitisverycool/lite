// Everything about one lift in a routine: its planned sets on two dials, then
// what they are, how long to rest, a note, and where it goes in the order.
import {
  type ExerciseItem,
  MAX_NOTES_LENGTH,
  MAX_ROUTINE_SETS_PER_EXERCISE,
  stepSizes,
  type WeightUnit,
} from "@lite/core";
import { ScrollView, StyleSheet, View } from "react-native";
import { HEAT } from "@/stage/people";
import { Haptic } from "@/ui/haptic";
import { Icon } from "@/ui/icon";
import { Act, Field, Press, Sheet, T, Token, useRoom, Wrong } from "@/ui/kit";
import { Dial } from "@/workout/dial";
import { setLabels } from "@/workout/logic";
import {
  type DraftExercise,
  type DraftSet,
  newSet,
  restLabel,
  restOptions,
  SET_TYPES,
  setFields,
  setTypeName,
} from "./logic";

/** Stands for "no target" on a dial. Outside anything a set can hold. */
const NONE = -1e6;
const MAX_REPS = 1000;

/** "60 × 8", "× 8", "60", or nothing when the set has no target. */
export function targetText(s: Pick<DraftSet, "weight" | "reps">): string {
  if (s.weight && s.reps) return `${s.weight} × ${s.reps}`;
  if (s.reps) return `× ${s.reps}`;
  return s.weight;
}

/** One planned set. The letter says warm-up, drop or failure; working sets show only their numbers. */
export function SetChip({
  set,
  label,
  selected = false,
  bad = false,
  name,
  unit,
  onPress,
}: {
  set: DraftSet;
  label: string;
  selected?: boolean | undefined;
  bad?: boolean | undefined;
  name: string;
  unit: WeightUnit;
  onPress: () => void;
}) {
  const room = useRoom();
  const target = targetText(set);
  const letter = /^\d+$/.test(label) ? (target ? null : label) : label;
  const ink = selected ? "onSolid" : "ink";
  // setLabels has a number or a letter for every type this version can edit.
  const known = label !== "Set";
  return (
    <Press
      label={`${name}, ${known ? `set ${label}, ${setTypeName(set.type)}` : "a set type lite doesn't know"}${set.weight ? `, ${set.weight} ${unit}` : ""}${set.reps ? `, ${set.reps} reps` : ""}${target ? "" : ", no target"}${bad ? ", needs fixing" : ""}`}
      onPress={onPress}
      selected={selected}
      style={[
        styles.chip,
        {
          backgroundColor: selected ? room.solid : room.pad,
          borderColor: bad ? HEAT : "transparent",
        },
      ]}
    >
      {bad && (
        <Icon
          name="how"
          size={16}
          color={selected ? room.onSolid : room.heatInk}
        />
      )}
      {letter && (
        <T as="small" tone={selected ? "onSolid" : "soft"}>
          {letter}
        </T>
      )}
      {target !== "" && (
        <T as="num" tone={ink} style={{ fontSize: 17 }}>
          {target}
        </T>
      )}
    </Press>
  );
}

export function AddSet({
  name,
  onPress,
}: {
  name: string;
  onPress: () => void;
}) {
  const room = useRoom();
  return (
    <Press
      label={`Add a set to ${name}`}
      onPress={onPress}
      haptic="click"
      style={[styles.chip, styles.add, { backgroundColor: room.pad }]}
    >
      <Icon name="plus" size={20} color={room.ink} />
    </Press>
  );
}

export function LiftSheet({
  lift,
  item,
  name,
  unit,
  setKey,
  onSet,
  badSets,
  messages,
  first,
  last,
  onChange,
  onMove,
  onRemove,
  onClose,
}: {
  /** Null closes it. */
  lift: DraftExercise | null;
  item: ExerciseItem | undefined;
  name: string;
  unit: WeightUnit;
  setKey: string | null;
  onSet: (key: string) => void;
  badSets: ReadonlySet<string>;
  messages: readonly string[];
  first: boolean;
  last: boolean;
  onChange: (next: DraftExercise) => void;
  onMove: (by: -1 | 1) => void;
  onRemove: () => void;
  onClose: () => void;
}) {
  const at = lift
    ? Math.max(
        0,
        lift.sets.findIndex((s) => s.key === setKey),
      )
    : 0;
  const set = lift?.sets[at];
  const fields = setFields(item?.kind ?? "weightReps");
  const labels = setLabels(lift?.sets.map((s) => s.type) ?? []);
  const step = stepSizes(item?.equipment ?? null, unit).small;
  const barbell = item?.equipment === "barbell";
  const bar = unit === "lb" ? 45 : 20;
  // A machine or band can take weight off you, so only a bar stops at zero.
  const min = barbell ? 0 : unit === "lb" ? -1100 : -500;
  const max = unit === "lb" ? 2200 : 1000;
  const clamp = (v: number) =>
    Math.max(min, Math.min(max, Math.round(v * 100) / 100));
  const patch = (change: Partial<DraftSet>) => {
    if (!lift || !set) return;
    onChange({
      ...lift,
      sets: lift.sets.map((s) => (s.key === set.key ? { ...s, ...change } : s)),
    });
  };
  const add = () => {
    if (!lift || lift.sets.length >= MAX_ROUTINE_SETS_PER_EXERCISE)
      return Haptic.refuse();
    const next = newSet(lift.sets.at(-1));
    onChange({ ...lift, sets: [...lift.sets, next] });
    onSet(next.key);
  };
  const drop = () => {
    if (!lift || !set) return;
    const next = lift.sets[at + 1] ?? lift.sets[at - 1];
    onChange({ ...lift, sets: lift.sets.filter((s) => s.key !== set.key) });
    if (next) onSet(next.key);
  };
  const working = lift?.sets.filter((s) => s.type !== "warmup") ?? [];
  const spread =
    set !== undefined &&
    set.type !== "warmup" &&
    working.some((s) => s.weight !== set.weight || s.reps !== set.reps);
  const parse = (whole: boolean, low: number, high: number) => (t: string) => {
    if (t.trim() === "") return NONE;
    const n = Number(t);
    if (!Number.isFinite(n)) return null;
    return Math.max(low, Math.min(high, whole ? Math.round(n) : n));
  };
  const weight = set?.weight ? Number(set.weight.replace(",", ".")) : NONE;
  const reps = set?.reps ? Number(set.reps) : NONE;
  return (
    <Sheet
      visible={lift !== null}
      onClose={onClose}
      title={name}
      pinned={
        lift && (
          <View style={styles.pinned}>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              style={styles.row}
              contentContainerStyle={styles.chips}
              keyboardShouldPersistTaps="handled"
            >
              {lift.sets.map((s, i) => (
                <SetChip
                  key={s.key}
                  set={s}
                  label={labels[i] ?? ""}
                  name={name}
                  unit={unit}
                  selected={s.key === set?.key}
                  bad={badSets.has(s.key)}
                  onPress={() => onSet(s.key)}
                />
              ))}
              <AddSet name={name} onPress={add} />
            </ScrollView>
            {messages.map((m) => (
              <Wrong key={m}>{m}</Wrong>
            ))}
            {set && (fields.weight || fields.reps) && (
              <View style={styles.dials} key={set.key}>
                {fields.weight && (
                  <Dial
                    name={`Weight in ${unit}`}
                    value={Number.isFinite(weight) ? weight : NONE}
                    suggested={false}
                    unit={unit}
                    decimal
                    format={(v) => (v === NONE ? "–" : String(v))}
                    step={(v, n) =>
                      n === 0
                        ? v
                        : v !== NONE
                          ? clamp(v + n * step)
                          : n < 0
                            ? NONE
                            : clamp((barbell ? bar : 0) + (n - 1) * step)
                    }
                    feel={(a, b) =>
                      Math.floor(a / 20) !== Math.floor(b / 20)
                        ? "click"
                        : "tick"
                    }
                    parse={parse(false, min, max)}
                    onCommit={(v) =>
                      patch({ weight: v === NONE ? "" : String(v) })
                    }
                  />
                )}
                {fields.reps && (
                  <Dial
                    name="Reps"
                    value={Number.isFinite(reps) ? reps : NONE}
                    suggested={false}
                    unit="reps"
                    decimal={false}
                    format={(v) => (v === NONE ? "–" : String(v))}
                    step={(v, n) =>
                      n === 0
                        ? v
                        : v !== NONE
                          ? Math.max(0, Math.min(MAX_REPS, v + n))
                          : n < 0
                            ? NONE
                            : n
                    }
                    feel={(_, b) => (b % 5 === 0 ? "click" : "tick")}
                    parse={parse(true, 0, MAX_REPS)}
                    onCommit={(v) =>
                      patch({ reps: v === NONE ? "" : String(v) })
                    }
                  />
                )}
              </View>
            )}
          </View>
        )
      }
    >
      {lift && (
        <>
          {set && (
            <View
              style={styles.wrap}
              accessibilityRole="radiogroup"
              accessibilityLabel="Set type"
            >
              {SET_TYPES.map((t) => (
                <Token
                  key={t}
                  role="radio"
                  label={setTypeName(t)}
                  selected={set.type === t}
                  onPress={() => patch({ type: t })}
                />
              ))}
            </View>
          )}
          {set && (
            <View style={styles.wrap}>
              {spread && (
                <Token
                  icon="same"
                  label="All sets"
                  spoken="Give every working set this target"
                  onPress={() => {
                    Haptic.confirm();
                    onChange({
                      ...lift,
                      sets: lift.sets.map((s) =>
                        s.type === "warmup"
                          ? s
                          : {
                              ...s,
                              weight: set.weight,
                              reps: set.reps,
                              loadedWeight: set.loadedWeight,
                            },
                      ),
                    });
                  }}
                />
              )}
              {(set.weight !== "" || set.reps !== "") && (
                <Token
                  icon="close"
                  label="Target"
                  spoken="Clear this set's target"
                  onPress={() => patch({ weight: "", reps: "" })}
                />
              )}
              <Token
                icon="trash"
                label={`Set ${at + 1}`}
                spoken={`Delete set ${at + 1}`}
                onPress={drop}
              />
            </View>
          )}
          <View
            style={styles.rest}
            accessibilityRole="radiogroup"
            accessibilityLabel="Rest after each set"
          >
            <RestIcon />
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.chips}
            >
              {restOptions(lift.restSeconds).map((r) => (
                <Token
                  key={String(r)}
                  role="radio"
                  label={r === null ? "Auto" : restLabel(r)}
                  spoken={
                    r === null ? "Your usual rest" : `Rest ${restLabel(r)}`
                  }
                  selected={lift.restSeconds === r}
                  onPress={() => onChange({ ...lift, restSeconds: r })}
                />
              ))}
            </ScrollView>
          </View>
          <Field
            label="Note"
            icon="note"
            multiline
            maxLength={MAX_NOTES_LENGTH}
            value={lift.notes}
            onChangeText={(notes) => onChange({ ...lift, notes })}
            accessibilityLabel={`Note for ${name}`}
          />
          <View style={styles.wrap}>
            <Token
              icon="up"
              label="Earlier"
              spoken={`Move ${name} earlier`}
              disabled={first}
              onPress={() => onMove(-1)}
            />
            <Token
              icon="down"
              label="Later"
              spoken={`Move ${name} later`}
              disabled={last}
              onPress={() => onMove(1)}
            />
          </View>
          <Act
            icon="trash"
            label="Remove lift"
            spoken={`Remove ${name}`}
            danger
            onPress={onRemove}
          />
        </>
      )}
    </Sheet>
  );
}

function RestIcon() {
  const room = useRoom();
  return <Icon name="clock" size={22} color={room.soft} />;
}

const styles = StyleSheet.create({
  pinned: { gap: 12, paddingBottom: 14 },
  row: { flexGrow: 0, flexShrink: 0, marginHorizontal: -18 },
  chips: { gap: 7, paddingHorizontal: 18 },
  chip: {
    minHeight: 46,
    minWidth: 46,
    borderRadius: 23,
    borderWidth: 2.5,
    paddingHorizontal: 13,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 7,
  },
  add: { borderColor: "transparent", paddingHorizontal: 0 },
  dials: { flexDirection: "row", gap: 10 },
  wrap: { flexDirection: "row", flexWrap: "wrap", gap: 7 },
  rest: { flexDirection: "row", alignItems: "center", marginRight: -18 },
});
