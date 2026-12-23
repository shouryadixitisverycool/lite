import { resolveExerciseName } from "@lite/core";
import { useRouter } from "expo-router";
import type { ComponentRef } from "react";
import { useRef, useState } from "react";
import { Pressable, View } from "react-native";
import Animated, {
  runOnJS,
  type SharedValue,
  useAnimatedReaction,
  useAnimatedStyle,
} from "react-native-reanimated";
import { useAppStore } from "@/data/app-store";
import { useToggleReaction } from "@/friends/actions";
import {
  elapsedLabel,
  namesLabel,
  reactionSummary,
  setValueLabel,
  whenLabel,
} from "@/friends/logic";
import { countLabel } from "@/friends/stats";
import { Glyph } from "@/space/glyph";
import { growFrom } from "@/space/origin";
import { Haptic } from "@/ui/haptic";
import { Text, themedStyles, useColors } from "@/ui/theme";
import type { SpaceData } from "./space-data";
import { laneClimb, laneGap, lanePlace } from "./view-model";

/** A friend's newest record: live first, then their last workout. */
function topRecord(f: SpaceData["friends"][number]["overview"]) {
  const live =
    f.activity.kind === "training_now" ? f.activity.workout.id : null;
  const set = f.livePrSets[0] ?? f.lastWorkout?.prSets[0];
  const workoutId =
    f.livePrSets[0] && live ? live : (f.lastWorkout?.workout.id ?? null);
  return set && workoutId ? { ...set, workoutId } : null;
}

/**
 * The people in the space. Down at ground level they're a handle on the
 * horizon. Raised, each has a line of their own: who, what they're on now or
 * how long ago, and a clap for their newest record.
 */
export function Lanes({
  friends,
  data,
  tilt,
  climb,
  onClimb,
  up,
  floorY,
  top,
  nowMs,
  refresh,
  onRaise,
}: {
  friends: SpaceData["friends"];
  data: SpaceData;
  tilt: SharedValue<number>;
  /** How far up past the front lanes you've gone. */
  climb: SharedValue<number>;
  /** Goes one screen further up, or back down from the end. */
  onClimb: () => void;
  up: boolean;
  floorY: number;
  top: number;
  /** Server time, like the friends' own timestamps. */
  nowMs: number;
  refresh: () => Promise<void>;
  onRaise: () => void;
}) {
  const styles = useStyles();
  const c = useColors();
  const router = useRouter();
  const live = friends.filter(
    (f) => f.overview.activity.kind === "training_now",
  );
  const rows = useAnimatedStyle(() => ({
    opacity: Math.max(0, tilt.value * 2 - 1),
  }));
  const handle = useAnimatedStyle(() => ({
    transform: [{ translateY: tilt.value * 26 }],
  }));
  const climbed = useAnimatedStyle(() => ({
    transform: [{ translateY: climb.value }],
  }));
  const count = friends.length + 1;
  const gap = laneGap(count, floorY, top);
  const reach = laneClimb(count, floorY, top);
  // Who's still further up, from where you've climbed to.
  const all = Math.ceil(reach / gap);
  const [beyond, setBeyond] = useState(all);
  useAnimatedReaction(
    () => Math.max(0, Math.ceil((reach - climb.value) / gap - 0.05)),
    (now, before) => {
      if (now !== before) runOnJS(setBeyond)(now);
    },
    [reach, gap],
  );
  return (
    <>
      <Animated.View style={[styles.handle, { top: top - 58 }, handle]}>
        <Pressable
          onPress={onRaise}
          hitSlop={10}
          accessibilityRole="button"
          accessibilityLabel={
            up
              ? "Back to just you"
              : `Friends${live.length > 0 ? `, ${live.map((f) => f.overview.owner.displayName).join(", ")} training now` : ""}`
          }
          style={styles.handleRow}
        >
          {!up && friends.length === 0 && (
            <View style={[styles.initial, styles.nobody]}>
              <Glyph name="plus" size={16} />
            </View>
          )}
          {!up &&
            friends.slice(0, 4).map((f) => {
              const on = f.overview.activity.kind === "training_now";
              return (
                <View
                  key={f.overview.owner.userId}
                  style={[styles.initial, on && styles.initialOn]}
                >
                  <Text
                    style={[styles.initialText, on && styles.initialTextOn]}
                    maxFontSizeMultiplier={1}
                  >
                    {[
                      ...f.overview.owner.displayName.trim(),
                    ][0]?.toUpperCase() ?? "?"}
                  </Text>
                </View>
              );
            })}
          <Glyph name={up ? "up" : "down"} size={22} weight={3} />
        </Pressable>
      </Animated.View>
      <Animated.View
        style={[styles.fill, rows]}
        pointerEvents={up ? "box-none" : "none"}
        accessibilityElementsHidden={!up}
        importantForAccessibility={up ? "auto" : "no-hide-descendants"}
        aria-hidden={!up}
      >
        {friends.length === 0 && (
          <Pressable
            onPress={() => router.push("/add-friend")}
            accessibilityRole="button"
            accessibilityLabel="Add your first friend"
            style={[
              styles.ghost,
              {
                top:
                  lanePlace(1, 2, 1, floorY, top).y - laneGap(2, floorY, top),
                height: laneGap(2, floorY, top),
              },
            ]}
          >
            <Glyph name="person" size={30} color={c.muted} />
            <Glyph name="plus" size={22} color={c.muted} />
          </Pressable>
        )}
        {reach > 0 && (
          <Pressable
            onPress={onClimb}
            hitSlop={10}
            accessibilityRole="button"
            accessibilityLabel={
              beyond > 0
                ? countLabel(beyond, "more friend")
                : "Back down to your lane"
            }
            style={[styles.more, { top: top - 32 }]}
          >
            <Glyph name={beyond > 0 ? "toss" : "drop"} size={20} />
            {beyond > 0 && <Text style={styles.count}>{beyond}</Text>}
          </Pressable>
        )}
        <View
          style={[styles.window, { top, height: floorY - top }]}
          pointerEvents="box-none"
        >
          <Animated.View
            style={[styles.fill, climbed]}
            pointerEvents="box-none"
          >
            {friends.map((f, i) => (
              <Row
                key={f.overview.owner.userId}
                friend={f}
                data={data}
                y={floorY - top - gap * (i + 2)}
                nowMs={nowMs}
                refresh={refresh}
              />
            ))}
            <View
              style={[styles.row, { top: floorY - top - gap + 3 }]}
              pointerEvents="none"
            >
              <Text style={styles.name}>You</Text>
            </View>
          </Animated.View>
        </View>
      </Animated.View>
    </>
  );
}

function Row({
  friend: { overview: f },
  data,
  y,
  nowMs,
  refresh,
}: {
  friend: SpaceData["friends"][number];
  data: SpaceData;
  y: number;
  nowMs: number;
  refresh: () => Promise<void>;
}) {
  const styles = useStyles();
  const c = useColors();
  const app = useAppStore();
  const router = useRouter();
  const react = useToggleReaction(refresh);
  const ref = useRef<ComponentRef<typeof View>>(null);
  const name = f.owner.displayName;
  const nameOf = (id: string) =>
    resolveExerciseName(id, data.overview.customExerciseNames) ??
    "Unknown exercise";
  const training = f.activity.kind === "training_now" ? f.activity : null;
  const status = training
    ? [
        training.currentExerciseId ? nameOf(training.currentExerciseId) : null,
        elapsedLabel(Date.parse(training.workout.startedAt), nowMs),
      ]
        .filter(Boolean)
        .join("  ")
    : f.lastWorkout
      ? (whenLabel(Date.parse(f.lastWorkout.workout.startedAt), nowMs) ?? "")
      : "New";
  const record = topRecord(f);
  const claps = record
    ? reactionSummary(record.reactions, app.ownerId, data.overview.ownerNames)
    : null;
  const recordText = record
    ? [
        record.exerciseId ? nameOf(record.exerciseId) : null,
        setValueLabel(record.set, app.weightUnit),
      ]
        .filter(Boolean)
        .join(" ")
    : "";
  return (
    <View style={[styles.row, { top: y + 3 }]} pointerEvents="box-none">
      <Pressable
        ref={ref}
        onPress={() =>
          growFrom(ref, () => {
            Haptic.zoomIn();
            router.push({
              pathname: "/friend/[userId]",
              params: { userId: f.owner.userId },
            });
          })
        }
        hitSlop={{ top: 6, bottom: 10, left: 8, right: 8 }}
        accessibilityRole="button"
        accessibilityLabel={`${name}, ${training ? "training now, " : ""}${status}`}
        style={styles.who}
      >
        {training && <View style={styles.live} />}
        <Text style={styles.name} numberOfLines={1}>
          {name}
        </Text>
        <Text style={styles.status} numberOfLines={1}>
          {status}
        </Text>
      </Pressable>
      {training && (
        <Pressable
          onPress={() => {
            Haptic.zoomIn();
            router.push({
              pathname: "/friend-workout/[id]",
              params: { id: training.workout.id },
            });
          }}
          hitSlop={10}
          accessibilityRole="button"
          accessibilityLabel={`Follow ${name} live`}
          style={styles.mini}
        >
          <Glyph name="play" size={16} />
        </Pressable>
      )}
      {record && claps && (
        <Pressable
          onPress={() =>
            react({
              targetOwnerId: f.owner.userId,
              workoutId: record.workoutId,
              setId: record.set.id,
            })
          }
          hitSlop={10}
          accessibilityRole="button"
          accessibilityLabel={`Clap for ${name}'s ${recordText} record${claps.count > 0 ? `. ${countLabel(claps.count, "clap")} from ${namesLabel(claps.names)}` : ""}`}
          accessibilityState={{ selected: claps.reactedByMe }}
          style={[styles.mini, claps.reactedByMe && styles.miniOn]}
        >
          <Glyph
            name="clap"
            size={18}
            color={claps.reactedByMe ? c.onPrimary : c.text}
          />
          {claps.count > 0 && (
            <Text
              style={[
                styles.count,
                claps.reactedByMe && { color: c.onPrimary },
              ]}
            >
              {claps.count}
            </Text>
          )}
        </Pressable>
      )}
    </View>
  );
}

const useStyles = themedStyles((c) => ({
  fill: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0 },
  // Lanes past either end stop at the title and the dates.
  window: { position: "absolute", left: 0, right: 0, overflow: "hidden" },
  more: {
    position: "absolute",
    left: 16,
    height: 28,
    minWidth: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
  },
  handle: { position: "absolute", right: 16 },
  handleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    height: 40,
    minWidth: 44,
    justifyContent: "flex-end",
  },
  initial: {
    width: 24,
    height: 28,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: c.secondary,
  },
  nobody: {
    backgroundColor: "transparent",
    borderWidth: 2,
    borderStyle: "dashed",
    borderColor: c.muted,
  },
  // Where a friend would stand.
  ghost: {
    position: "absolute",
    left: 16,
    right: 16,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
    borderWidth: 2,
    borderStyle: "dashed",
    borderColor: c.muted,
  },
  initialOn: { backgroundColor: c.success, height: 34 },
  initialText: { fontSize: 17, lineHeight: 20, fontWeight: "800" },
  initialTextOn: { color: c.background },
  row: {
    position: "absolute",
    left: 16,
    right: 16,
    height: 30,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  who: { flex: 1, flexDirection: "row", alignItems: "center", gap: 8 },
  live: { width: 11, height: 11, backgroundColor: c.success },
  name: { fontSize: 22, lineHeight: 26, fontWeight: "800" },
  status: { flexShrink: 1, fontSize: 17, color: c.muted, fontWeight: "600" },
  mini: {
    height: 30,
    minWidth: 40,
    paddingHorizontal: 8,
    flexDirection: "row",
    gap: 5,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: c.secondary,
    borderRadius: 7,
  },
  miniOn: { backgroundColor: c.primary },
  count: { fontSize: 17, lineHeight: 20, fontWeight: "800" },
}));
