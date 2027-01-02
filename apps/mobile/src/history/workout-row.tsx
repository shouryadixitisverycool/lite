// A workout in the list of all of them: you with what you trained lit up, and its best lift.
import type { Uuid, WeightUnit } from "@lite/core";
import { type ComponentRef, memo, useRef } from "react";
import { Image, View } from "react-native";
import { countLabel, muscleTags } from "@/friends/stats";
import { carry } from "@/stage/carry";
import { Icon } from "@/ui/icon";
import { useLargeText } from "@/ui/large-text";
import { Pressable } from "@/ui/pressable";
import { Text, themedStyles } from "@/ui/theme";
import { PrMark } from "@/workout/pr-mark";
import { DAYS_SHORT } from "./logic";
import { bestText, type Trained } from "./trained";
import { frameOf, SMALL, useBodyPicture } from "./your-pictures";

export interface Opens {
  /** False when another tap already opened one. */
  open: (id: Uuid) => boolean;
  unit: WeightUnit;
}

/** "Sun 27" */
export const dayOf = (ms: number) => {
  const d = new Date(ms);
  return `${DAYS_SHORT[d.getDay()]} ${d.getDate()}`;
};

/** "3 reactions, 2 comments", or nothing. */
export const socialOf = ({ workout: w }: Trained) =>
  [
    w.reactionCount > 0 && countLabel(w.reactionCount, "reaction"),
    w.commentCount > 0 && countLabel(w.commentCount, "comment"),
  ]
    .filter(Boolean)
    .join(", ");

export const WorkoutRow = memo(function WorkoutRow({
  w,
  unit,
  open,
}: Opens & { w: Trained }) {
  const styles = useStyles();
  const large = useLargeText();
  const { uri, failed } = useBodyPicture(w.workout.primaryMuscles, SMALL);
  const picture = useRef<ComponentRef<typeof Image>>(null);
  const social = socialOf(w);
  const best = w.best && bestText(w.best, unit);
  return (
    <Pressable
      feedback="dim"
      style={styles.row}
      onPress={() =>
        carry(
          picture.current,
          uri,
          () => open(w.workout.id),
          frameOf(w.workout.primaryMuscles),
        )
      }
      accessibilityRole="button"
      accessibilityLabel={[
        w.title,
        dayOf(w.startMs),
        muscleTags(w.workout.primaryMuscles, 3).join(", "),
        w.best && `${w.best.name}, ${best}`,
        w.best?.record && "New best",
        socialOf(w),
        w.workout.private && "only you can see it",
      ]
        .filter(Boolean)
        .join(", ")}
    >
      {!failed && (
        <View style={styles.thumb}>
          {uri && (
            <Image
              ref={picture}
              source={{ uri }}
              style={styles.body}
              accessible={false}
            />
          )}
        </View>
      )}
      <View style={[styles.main, large && styles.column]}>
        <View style={large ? undefined : styles.grow}>
          <View style={styles.title}>
            <Text style={[styles.strong, styles.shrink]}>{w.title}</Text>
            {w.workout.private && <Icon name="lock" size="small" />}
          </View>
          <Text role="small">{dayOf(w.startMs)}</Text>
          {social !== "" && <Text role="small">{social}</Text>}
        </View>
        {w.best && (
          <View style={[styles.lift, large && styles.start]}>
            <View style={styles.number}>
              {w.best.record && <PrMark />}
              <Text role="value">{best}</Text>
            </View>
            <Text role="small" style={!large && styles.right}>
              {w.best.name}
            </Text>
          </View>
        )}
      </View>
    </Pressable>
  );
});

const useStyles = themedStyles(() => ({
  title: { flexDirection: "row", alignItems: "center", gap: 6 },
  shrink: { flexShrink: 1 },
  strong: { fontWeight: "600" },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: 84,
    paddingVertical: 6,
    paddingHorizontal: 16,
  },
  thumb: { width: 48, height: 72, overflow: "hidden", alignItems: "center" },
  body: { width: 72, height: 72 },
  main: { flex: 1, flexDirection: "row", alignItems: "center", gap: 12 },
  column: { flexDirection: "column", alignItems: "flex-start", gap: 4 },
  grow: { flex: 1, minWidth: 0 },
  lift: { alignItems: "flex-end", maxWidth: "58%" },
  start: { alignItems: "flex-start", maxWidth: "100%" },
  number: { flexDirection: "row", alignItems: "center", gap: 6 },
  right: { textAlign: "right" },
}));
