// The day you tap in the calendar: that workout with every exercise, under the month.
import type { SqlDatabase, Uuid, WeightUnit } from "@lite/core";
import { type ComponentRef, useCallback, useMemo, useRef } from "react";
import { Image, useWindowDimensions, View } from "react-native";
import { useAppStore } from "@/data/app-store";
import { durationLabel } from "@/friends/logic";
import { countLabel, muscleTags, volumeLabel } from "@/friends/stats";
import { carry } from "@/stage/carry";
import { BigText } from "@/ui/big-text";
import { Icon } from "@/ui/icon";
import { useLargeText } from "@/ui/large-text";
import { Pressable } from "@/ui/pressable";
import { Text, themedStyles } from "@/ui/theme";
import { tie } from "@/ui/tie";
import { dialCentre, minutesBetween, timeRange } from "@/workout/summary-logic";
import { liftsOf } from "./finished-lifts";
import { LiftLine } from "./lift-line";
import { readFinished } from "./read-finished";
import type { Trained } from "./trained";
import { useSelfRead } from "./use-self-read";
import { dayOf, type Opens, socialOf } from "./workout-row";
import { FULL, LARGE, useBodyPicture } from "./your-pictures";

function useLifts(id: Uuid, unit: WeightUnit) {
  const { ownerId } = useAppStore();
  const read = useCallback(
    (db: SqlDatabase) => readFinished(db, ownerId, id),
    [id, ownerId],
  );
  const { data } = useSelfRead(read, "Couldn't load workout");
  return useMemo(() => (data ? liftsOf(data, unit) : []), [data, unit]);
}

export function Opened({ w, unit, open }: Opens & { w: Trained }) {
  const styles = useStyles();
  const large = useLargeText();
  const { width } = useWindowDimensions();
  const { workout, startMs, title } = w;
  const lifts = useLifts(workout.id, unit);
  const { uri, failed } = useBodyPicture(
    workout.primaryMuscles,
    LARGE,
    undefined,
    FULL,
  );
  const picture = useRef<ComponentRef<typeof Image>>(null);
  const go = () => carry(picture.current, uri, () => open(workout.id), FULL);
  const endMs = startMs + (workout.durationMs ?? 0);
  const time = dialCentre(minutesBetween(startMs, endMs));
  const sets = tie(
    `${countLabel(workout.totalSets, "set")} in ${time.value} ${time.unit}`,
  );
  const volume = volumeLabel(workout.totalVolumeG, unit);
  const when = `${dayOf(startMs)}, ${timeRange(startMs, endMs)}`;
  const muscles = muscleTags(workout.primaryMuscles, 4).join(", ");
  const said = socialOf(w);
  const beside = !failed && !large;
  return (
    <View style={styles.box}>
      <Pressable
        feedback="dim"
        style={styles.top}
        onPress={go}
        accessibilityRole="button"
        accessibilityLabel={[
          title,
          when,
          volume,
          `${countLabel(workout.totalSets, "set")} in ${durationLabel(workout.durationMs ?? 0)}`,
          muscles,
          said,
          workout.private && "only you can see it",
        ]
          .filter(Boolean)
          .join(", ")}
        accessibilityHint="Opens the workout"
      >
        <View style={styles.grow}>
          <View style={styles.title}>
            <Text role="title" style={styles.shrink}>
              {title}
            </Text>
            {workout.private && <Icon name="lock" size="small" />}
            <Icon name="chevron_right" color="muted" />
          </View>
          <Text role="small">{when}</Text>
          <View style={styles.numbers}>
            <BigText
              size={44}
              width={width - 32 - (beside ? PICTURE.width - 4 : 0)}
            >
              {volume ?? sets}
            </BigText>
            {volume && <Text style={styles.strong}>{sets}</Text>}
          </View>
          {muscles !== "" && <Text role="small">{muscles}</Text>}
          {said !== "" && <Text role="small">{said}</Text>}
        </View>
        {beside && (
          <View style={styles.picture}>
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
      </Pressable>
      {lifts.map((l) => (
        <LiftLine
          key={l.entry.id}
          lift={l}
          unit={unit}
          showSets
          hint="Opens the workout"
          onPress={go}
        />
      ))}
    </View>
  );
}

const PICTURE = { width: 120, height: 168 };
const useStyles = themedStyles(() => ({
  box: { paddingBottom: 16 },
  top: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 8,
  },
  grow: { flex: 1, minWidth: 0 },
  shrink: { flexShrink: 1 },
  title: { flexDirection: "row", alignItems: "center", gap: 4 },
  numbers: { paddingVertical: 8 },
  strong: { fontWeight: "600" },
  // Its shadow runs on to the screen's edge.
  picture: {
    ...PICTURE,
    marginRight: -16,
    overflow: "hidden",
    alignItems: "center",
  },
  body: { width: PICTURE.height, height: PICTURE.height },
}));
