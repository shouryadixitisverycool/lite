import type { Uuid, WeightUnit } from "@lite/core";
import { Pressable, View } from "react-native";
import Animated, {
  FadeInDown,
  FadeInUp,
  ReduceMotion,
} from "react-native-reanimated";
import { setValueLabel } from "@/friends/logic";
import { countLabel, groupSupersets, rpeLabel } from "@/friends/stats";
import { prBadgeLabel, SET_TYPE_LABELS } from "@/history/logic";
import { Glyph } from "@/space/glyph";
import type { MuscleGroup } from "@/space/muscles";
import { blockText, SetBlock } from "@/space/set-block";
import { Text, themedStyles, useColors } from "@/ui/theme";
import { setLabels } from "@/workout/logic";
import { ceilingFor } from "./block-size";

export interface BodySet {
  id: Uuid;
  type: string;
  weightG: number | null;
  reps: number | null;
  durationS: number | null;
  distanceM: number | null;
  rpe: number | null;
  prKinds: readonly string[];
  /** Who clapped, in words. */
  claps: { count: number; names: string; mine: boolean };
  /** Just arrived while you were watching. */
  fresh?: boolean;
}

export interface BodyEntry {
  id: Uuid;
  name: string;
  group: MuscleGroup;
  notes: string | null;
  supersetGroup: number | null;
  sets: readonly BodySet[];
}

/**
 * A workout that happened: a row of blocks per exercise, yours or a friend's.
 * Record caps show what was a record, in words underneath.
 */
export function WorkoutBody({
  entries,
  unit,
  build = false,
  onExercise,
  onClap,
}: {
  entries: readonly BodyEntry[];
  unit: WeightUnit;
  /** Drop the blocks in one after another. For a workout you just finished. */
  build?: boolean;
  onExercise?: ((entry: BodyEntry) => void) | undefined;
  /** Clap for a record. Only on friends' workouts. */
  onClap?: ((setId: Uuid) => void) | undefined;
}) {
  const styles = useStyles();
  let n = 0;
  return (
    <>
      {groupSupersets(entries, (e) => e.supersetGroup).map((g) => (
        <View
          key={g.items[0]?.id}
          style={g.supersetGroup !== null && styles.superset}
          accessibilityLabel={g.supersetGroup !== null ? "Superset" : undefined}
        >
          {g.items.map((e) => {
            const labels = setLabels(e.sets.map((s) => s.type));
            const ceiling = ceilingFor(...e.sets.map((s) => s.weightG));
            return (
              <View key={e.id} style={styles.entry}>
                <Pressable
                  disabled={!onExercise}
                  onPress={() => onExercise?.(e)}
                  accessibilityRole={onExercise ? "button" : "header"}
                  accessibilityLabel={e.name}
                  style={styles.name}
                >
                  <Text style={styles.nameText}>{e.name}</Text>
                </Pressable>
                {e.notes ? <Text style={styles.note}>{e.notes}</Text> : null}
                <View style={styles.row}>
                  {e.sets.map((s, i) => {
                    const at = n++;
                    const text = blockText(s, unit);
                    const block = (
                      <SetBlock
                        set={s}
                        text={text}
                        group={e.group}
                        ceiling={ceiling}
                        done
                        pr={s.prKinds.length > 0}
                        tag={s.type === "normal" ? undefined : labels[i]}
                        label={[
                          SET_TYPE_LABELS[
                            s.type as keyof typeof SET_TYPE_LABELS
                          ] ?? "Set",
                          setValueLabel(s, unit),
                          rpeLabel(s.rpe),
                          s.prKinds.map(prBadgeLabel).join(", "),
                        ]
                          .filter(Boolean)
                          .join(", ")}
                      >
                        {s.rpe !== null ? (
                          <Text style={styles.rpe}>@{s.rpe}</Text>
                        ) : null}
                      </SetBlock>
                    );
                    if (!build && !s.fresh)
                      return <View key={s.id}>{block}</View>;
                    const drop = (build ? FadeInUp : FadeInDown)
                      .delay(build ? Math.min(at, 24) * 45 : 0)
                      .springify()
                      .damping(16)
                      .stiffness(260)
                      .reduceMotion(ReduceMotion.System);
                    return (
                      <Animated.View key={s.id} entering={drop}>
                        {block}
                      </Animated.View>
                    );
                  })}
                </View>
                {e.sets
                  .filter((s) => s.prKinds.length > 0)
                  .map((s) => (
                    <RecordLine
                      key={s.id}
                      set={s}
                      unit={unit}
                      name={e.name}
                      onClap={onClap}
                    />
                  ))}
              </View>
            );
          })}
        </View>
      ))}
    </>
  );
}

function RecordLine({
  set,
  unit,
  name,
  onClap,
}: {
  set: BodySet;
  unit: WeightUnit;
  name: string;
  onClap: ((setId: Uuid) => void) | undefined;
}) {
  const styles = useStyles();
  const c = useColors();
  const { count, names, mine } = set.claps;
  const kinds = set.prKinds.map(prBadgeLabel).join(", ");
  const value = setValueLabel(set, unit);
  return (
    <View style={styles.record}>
      <View style={styles.cap} />
      <Text style={styles.recordText} numberOfLines={2}>
        {kinds} {value}
      </Text>
      {onClap ? (
        <Pressable
          onPress={() => onClap(set.id)}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel={`Clap for ${name} ${value}${count > 0 ? `. ${countLabel(count, "clap")} from ${names}` : ""}`}
          accessibilityState={{ selected: mine }}
          style={[styles.clap, mine && { backgroundColor: c.primary }]}
        >
          <Glyph name="clap" size={20} color={mine ? c.onPrimary : c.text} />
          {count > 0 && (
            <Text style={[styles.clapText, mine && { color: c.onPrimary }]}>
              {count}
            </Text>
          )}
        </Pressable>
      ) : count > 0 ? (
        <View
          style={styles.from}
          accessible
          accessibilityLabel={`Claps from ${names}`}
        >
          <Glyph name="clap" size={20} />
          <Text style={styles.recordText}>{names}</Text>
        </View>
      ) : null}
    </View>
  );
}

const useStyles = themedStyles((c) => ({
  superset: { borderLeftWidth: 5, borderLeftColor: c.text, paddingLeft: 12 },
  entry: { paddingTop: 10 },
  name: { minHeight: 44, justifyContent: "center" },
  nameText: { fontSize: 25, lineHeight: 28, fontWeight: "800" },
  note: { fontSize: 18, color: c.muted, marginBottom: 4 },
  row: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "flex-end",
    gap: 6,
    rowGap: 10,
  },
  rpe: { fontSize: 15, lineHeight: 17, color: c.muted },
  record: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    minHeight: 40,
  },
  cap: {
    width: 22,
    height: 8,
    backgroundColor: c.pr,
    borderWidth: 1,
    borderColor: c.muted,
  },
  recordText: { flexShrink: 1, fontSize: 18, fontWeight: "600" },
  clap: {
    marginLeft: "auto",
    height: 38,
    minWidth: 48,
    paddingHorizontal: 10,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    borderRadius: 7,
    backgroundColor: c.secondary,
  },
  clapText: { fontSize: 19, fontWeight: "800" },
  from: {
    marginLeft: "auto",
    flexShrink: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
}));
