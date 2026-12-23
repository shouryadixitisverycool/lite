import {
  gramsToUnit,
  MAX_ROUTINE_SETS_PER_EXERCISE,
  type WeightUnit,
} from "@lite/core";
import { useEffect, useMemo, useRef } from "react";
import { Pressable, ScrollView, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Fault, IconButton, Pad, useInView } from "@/iron/kit";
import { bare, loadColor, toGrams } from "@/iron/load";
import { useLoader } from "@/iron/loader";
import { useStage } from "@/iron/use-stage";
import { Haptic } from "@/ui/haptic";
import { Text, themedStyles, useColors } from "@/ui/theme";
import { useBack } from "@/ui/use-back";
import { setLabels } from "@/workout/logic";
import {
  type DraftExercise,
  type DraftSet,
  newSet,
  type SetColumn,
  setFields,
  setTypeName,
} from "./logic";

const NONE: ReadonlySet<SetColumn> = new Set();

const setText = (s: DraftSet, kind: string) => {
  const { weight, reps } = setFields(kind);
  const w = weight ? s.weight : "";
  const r = reps ? s.reps : "";
  if (w && r) return `${w}×${r}`;
  if (r) return `×${r}`;
  return w || "–";
};

/** One exercise's planned sets as tags. Tap one to load it, hold it for its type. */
export function PlannedSets({
  exercise,
  name,
  kind,
  unit,
  messages,
  badSets,
  onChange,
  onLoad,
  onSetType,
}: {
  exercise: DraftExercise;
  name: string;
  kind: string;
  unit: WeightUnit;
  /** Problems the last save attempt found in this exercise. */
  messages: readonly string[];
  /** The sets to mark, by key. */
  badSets: ReadonlyMap<string, ReadonlySet<SetColumn>>;
  onChange: (next: DraftExercise) => void;
  onLoad: (setKey: string) => void;
  onSetType: (setKey: string) => void;
}) {
  const styles = useStyles();
  const c = useColors();
  const labels = setLabels(exercise.sets.map((s) => s.type));
  const fields = setFields(kind);
  const loadable = fields.weight || fields.reps;
  const full = exercise.sets.length >= MAX_ROUTINE_SETS_PER_EXERCISE;
  return (
    <View style={styles.block}>
      <View style={styles.sets}>
        {exercise.sets.map((s, i) => {
          const grams = Number(s.weight)
            ? toGrams(Number(s.weight), unit)
            : null;
          const bad = (badSets.get(s.key) ?? NONE).size > 0;
          return (
            <Pressable
              key={s.key}
              onPress={() => (loadable ? onLoad(s.key) : onSetType(s.key))}
              onLongPress={() => {
                Haptic.click();
                onSetType(s.key);
              }}
              accessibilityRole="button"
              accessibilityLabel={[
                `${name} set ${i + 1}`,
                setTypeName(s.type),
                s.weight && `${s.weight} ${unit}`,
                s.reps && `${s.reps} reps`,
              ]
                .filter(Boolean)
                .join(", ")}
              accessibilityHint="Loads it. Hold for its type or to remove it"
              accessibilityActions={[
                { name: "longpress", label: "Set options" },
              ]}
              onAccessibilityAction={() => onSetType(s.key)}
              style={[styles.tag, bad && styles.bad]}
            >
              <View
                style={[
                  styles.stripe,
                  {
                    backgroundColor: grams ? loadColor(grams, unit) : c.muted,
                  },
                ]}
              />
              <Text style={styles.tagText}>
                {s.type === "normal" ? "" : `${labels[i]} `}
                {setText(s, kind)}
              </Text>
            </Pressable>
          );
        })}
        {!full && (
          <IconButton
            glyph="plus"
            label={`Add set to ${name}`}
            onPress={() => {
              Haptic.plateOn(0.2);
              onChange({
                ...exercise,
                sets: [...exercise.sets, newSet(exercise.sets.at(-1))],
              });
            }}
          />
        )}
      </View>
      {messages.map((m) => (
        <Fault key={m}>{m}</Fault>
      ))}
    </View>
  );
}

/**
 * Planning a set is loading it: the same bar, rack or stack as in the
 * workout. The change goes to every later set that still matched this one,
 * which is how straight sets are planned.
 */
export function SetLoader({
  exercise,
  setKey,
  name,
  equipment,
  kind,
  unit,
  onChange,
  onPick,
  onDone,
}: {
  exercise: DraftExercise;
  setKey: string;
  name: string;
  equipment: string | null;
  kind: string;
  unit: WeightUnit;
  onChange: (next: DraftExercise) => void;
  onPick: (setKey: string) => void;
  onDone: () => void;
}) {
  const styles = useStyles();
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const index = Math.max(
    0,
    exercise.sets.findIndex((s) => s.key === setKey),
  );
  const set = exercise.sets[index];
  const padTop = height - insets.bottom - 14 - 78;
  const tray = padTop - 128;
  const headTop = insets.top + 8;
  const box = useMemo(
    () => ({ width, top: headTop + 78, tray }),
    [width, headTop, tray],
  );
  // The loader can save a weight and a rep count in one go, before a render.
  // Each has to build on the other, not on what was last drawn.
  const latest = useRef(exercise);
  latest.current = exercise;
  const patch = (p: (s: DraftSet) => Partial<DraftSet>) => {
    const exercise = latest.current;
    const set = exercise.sets[index];
    if (!set) return;
    const change = p(set);
    const same = (s: DraftSet) =>
      s.weight === set.weight && s.reps === set.reps;
    latest.current = {
      ...exercise,
      sets: exercise.sets.map((s, i) =>
        s.key === set.key || (i > index && same(s) && s.type === set.type)
          ? { ...s, ...change }
          : s,
      ),
    };
    onChange(latest.current);
  };
  const weight = Number(set?.weight.replace(",", ".") || 0);
  const reps = Number(set?.reps || 0);
  const stored =
    set?.loadedWeight && set.loadedWeight.text === set.weight
      ? set.loadedWeight.grams
      : toGrams(Number.isFinite(weight) ? weight : 0, unit);
  const loader = useLoader({
    id: setKey,
    equipment: kind === "repsOnly" ? "bodyweight" : equipment,
    unit,
    grams: stored,
    reps: Number.isInteger(reps) ? reps : 0,
    lastGrams: null,
    mode: "front",
    box,
    onWeight: (g) => patch(() => ({ weight: String(gramsToUnit(g, unit)) })),
    onReps: (d) =>
      patch((s) => ({ reps: String(Math.max(0, Number(s.reps || 0) + d)) })),
  });
  useStage(loader.nodes);
  const { strip, place } = useInView(setKey);
  const done = () => {
    loader.flush();
    Haptic.rack(0.4);
    onDone();
  };
  useBack(() => {
    done();
    return true;
  });
  // The set was removed under us.
  useEffect(() => {
    if (!set) onDone();
  }, [set, onDone]);
  if (!set) return null;
  return (
    <View style={styles.flex}>
      <View style={[styles.head, { top: headTop }]}>
        <Text style={styles.name} numberOfLines={1} adjustsFontSizeToFit>
          {name}
        </Text>
      </View>
      {loader.controls}
      <ScrollView
        ref={strip}
        horizontal
        showsHorizontalScrollIndicator={false}
        style={[styles.strip, { top: padTop - 68 }]}
        contentContainerStyle={styles.stripIn}
      >
        {exercise.sets.map((s, i) => {
          const on = s.key === setKey;
          return (
            <Pressable
              key={s.key}
              onLayout={place(s.key)}
              onPress={() => {
                loader.flush();
                Haptic.click();
                onPick(s.key);
              }}
              accessibilityRole="tab"
              accessibilityLabel={`Set ${i + 1}`}
              accessibilityState={{ selected: on }}
              style={[styles.dot, on && styles.dotOn]}
            >
              <Text style={styles.tagText}>
                {on
                  ? `${bare(loader.grams, unit)}×${loader.reps}`
                  : setText(s, kind)}
              </Text>
            </Pressable>
          );
        })}
      </ScrollView>
      <View style={[styles.pad, { top: padTop }]}>
        <Pad
          kind="iron"
          tall
          glyph="check"
          accessibilityLabel="Done"
          onPress={done}
        />
      </View>
    </View>
  );
}

const useStyles = themedStyles((c) => ({
  flex: { flex: 1 },
  block: { gap: 8 },
  sets: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  tag: {
    minHeight: 48,
    minWidth: 62,
    borderRadius: 8,
    paddingRight: 10,
    flexDirection: "row",
    alignItems: "center",
    gap: 9,
    overflow: "hidden",
    backgroundColor: c.well,
  },
  stripe: { width: 7, alignSelf: "stretch" },
  tagText: { fontSize: 22, fontWeight: "800" },
  bad: { borderWidth: 3, borderColor: c.error },
  head: { position: "absolute", left: 20, right: 20, zIndex: 2 },
  name: { fontSize: 28, lineHeight: 34 },
  strip: { position: "absolute", left: 0, right: 0, height: 56 },
  stripIn: { paddingHorizontal: 14, gap: 8 },
  dot: {
    height: 52,
    minWidth: 62,
    paddingHorizontal: 10,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: c.well,
  },
  dotOn: { borderWidth: 3, borderColor: c.text },
  pad: { position: "absolute", left: 14, right: 14 },
}));
