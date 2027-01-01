// Whoever trains now, large and moving at the top of Friends.
import type {
  FriendActivityStatus,
  FriendBodies,
  FriendOverview,
  Uuid,
  WeightUnit,
} from "@lite/core";
import { useEffect, useMemo, useRef, useState } from "react";
import { Animated, StyleSheet, useWindowDimensions, View } from "react-native";
import { usePan } from "@/iron/use-pan";
import { people, type Scene } from "@/stage/engine";
import { useGlWorks } from "@/stage/gl-support";
import { isLow, moveOf } from "@/stage/moves";
import { castCrew } from "@/stage/people";
import { figureSpec } from "@/stage/person-figure";
import { StageBox } from "@/stage/stage-box";
import { useRoom } from "@/stage/use-room";
import { Haptic } from "@/ui/haptic";
import { useLargeText } from "@/ui/large-text";
import { Pressable } from "@/ui/pressable";
import { useReduceMotion } from "@/ui/reduce-motion";
import { Text, themedStyles } from "@/ui/theme";
import { Ticks } from "@/ui/ticks";
import { PrMark } from "@/workout/pr-mark";
import type { ReactionTarget } from "./actions";
import { EmojiRow, LiveDot } from "./components";
import { friendLifting } from "./figure";
import {
  elapsedLabel,
  type ReactionSummary,
  reactedLabel,
  setValueLabel,
  spokenSetValue,
  trainingNowLabel,
} from "./logic";
import { fitted } from "./poster-words";

const HEIGHT = 260;
/** The part of the width the words get beside the figure. */
const WORDS = 0.5;
/** A swipe this long, or this fast, goes to the next friend. */
const FAR = 70;
const FAST = 0.4;

export type LiveFriend = FriendOverview & {
  activity: Extract<FriendActivityStatus, { kind: "training_now" }>;
};

export function LiveStage({
  friends,
  bodies,
  selfId,
  unit,
  isLive,
  onScreen,
  nowMs,
  nameOf,
  reactions,
  onWorkout,
  onReact,
}: {
  /** Whoever is training, at least one. */
  friends: readonly LiveFriend[];
  bodies: FriendBodies;
  selfId: Uuid;
  unit: WeightUnit;
  /** False when this may be out of date, so it doesn't say they're training now. */
  isLive: boolean;
  /** False once it's scrolled away. The 3D stops then. */
  onScreen: boolean;
  /** Server time. */
  nowMs: number;
  nameOf: (exerciseId: string) => string | undefined;
  reactions: (list: FriendOverview["liveReactions"]) => ReactionSummary;
  onWorkout: (id: Uuid) => void;
  onReact: (target: ReactionTarget) => void;
}) {
  const styles = useStyles();
  const { width } = useWindowDimensions();
  const works = useGlWorks();
  const large = useLargeText();
  const still = useReduceMotion() !== false;
  const room = useRoom();
  // By id, so whoever you're looking at stays when another one starts.
  const [shown, setShown] = useState(friends[0]?.owner.userId ?? null);
  const at = friends.findIndex((f) => f.owner.userId === shown);
  const index = Math.max(0, at);
  const friend = friends[index];
  const id = friend?.owner.userId ?? null;
  if (at < 0 && id !== null) setShown(id);
  const body = id === null ? undefined : bodies.bodies[id];

  const slide = useRef(new Animated.Value(0)).current;
  const pan = usePan({
    origin: useRef({ x: 0, y: 0 }),
    axis: "x",
    claim: () => friends.length > 1,
    onMove: ({ dx }) =>
      slide.setValue(friends[index + (dx < 0 ? 1 : -1)] ? dx : dx * 0.3),
    onEnd: ({ dx, vx }, cancelled) => {
      const flicked = Math.abs(vx) >= FAST;
      const way = (flicked ? vx : dx) < 0 ? 1 : -1;
      const next = friends[index + way];
      const goes =
        !cancelled && next && (flicked ? vx * dx > 0 : Math.abs(dx) >= FAR);
      if (goes) {
        Haptic.tick();
        setShown(next.owner.userId);
      }
      if (still) return slide.setValue(0);
      if (goes) slide.setValue(way * width * 0.5);
      Animated.spring(slide, {
        toValue: 0,
        stiffness: 260,
        damping: 28,
        mass: 1,
        useNativeDriver: true,
      }).start();
    },
  });

  const words = works && !large ? WORDS : 1;
  // Large text needs the whole width, so what the set was goes under the figure.
  const under = works && large;
  const scene = useMemo((): Scene | null => {
    const person = id && castCrew(selfId, bodies.friendIds).get(id);
    if (!person || !onScreen) return null;
    const figure = friendLifting(body, unit);
    const { tall = 1.95, wide = 1.3 } = moveOf(figure.move);
    return {
      room,
      subject: id,
      figures: [{ id, person, at: [0, 0], ...figureSpec(figure, isLive) }],
      camera: {
        at: [0, tall / 2 - 0.04, 0],
        height: tall + 0.2,
        width: isLow(figure.move) ? 2 : Math.max(wide, 1.7),
      },
      inset: { top: 4, bottom: 8, left: width * 0.4, right: 0 },
      floor: { radius: 0.9 },
    };
  }, [id, body, bodies.friendIds, selfId, unit, isLive, onScreen, room, width]);
  // They stop after a while. The next set gets them going again.
  const setId = body?.lift?.set.id;
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs as the set changes
  useEffect(() => people.wake(), [setId]);

  if (!friend || id === null) return null;
  const { activity } = friend;
  const name = friend.owner.displayName;
  const title = friend.liveWorkoutTitle?.trim() || null;
  const elapsed = elapsedLabel(Date.parse(activity.workout.startedAt), nowMs);
  const status = trainingNowLabel(activity, nameOf, isLive);
  const set = body?.lift?.set;
  const value = set ? setValueLabel(set, unit) : "";
  const record = friend.livePrSets.some((p) => p.set.id === set?.id);
  const summary = reactions(friend.liveReactions);
  const wordsWidth = width * (under ? WORDS : words) - 24;
  const nameSize = fitted(name, wordsWidth, 52);
  return (
    <View>
      <View style={styles.stage} {...pan}>
        {works && (
          <StageBox
            testID="live-stage"
            nodes={NO_EQUIPMENT}
            scene={scene}
            style={[StyleSheet.absoluteFill, under && styles.above]}
          />
        )}
        <Animated.View
          style={[styles.grow, { transform: [{ translateX: slide }] }]}
        >
          <Pressable
            feedback="dim"
            onPress={() => onWorkout(activity.workout.id)}
            accessibilityRole="button"
            accessibilityLabel={[
              `${name}${isLive ? " is training now" : ", last seen training"}`,
              title,
              status,
              set && spokenSetValue(set, unit),
              record && "New best",
            ]
              .filter(Boolean)
              .join(", ")}
            accessibilityHint={isLive ? "Follow along live" : "Shows every set"}
            style={styles.open}
          >
            <View style={[styles.words, { width: `${words * 100}%` }]}>
              <View style={under && styles.beside}>
                <View style={styles.now}>
                  {isLive && <LiveDot />}
                  <Text style={styles.bold}>
                    {!isLive
                      ? "Last seen training"
                      : elapsed === null || elapsed === "Just started"
                        ? "Training now"
                        : `Now, ${elapsed}`}
                  </Text>
                </View>
                <Text
                  role="readout"
                  allowFontScaling={false}
                  numberOfLines={2}
                  style={{ fontSize: nameSize, lineHeight: nameSize * 1.18 }}
                >
                  {name}
                </Text>
              </View>
              <View style={styles.push} />
              {record && <PrMark />}
              {value !== "" && (
                <Text role="title" style={styles.value}>
                  {value}
                </Text>
              )}
              <Text style={styles.quiet}>{status}</Text>
            </View>
          </Pressable>
        </Animated.View>
      </View>
      <Ticks
        items={friends.map((f) => ({
          key: f.owner.userId,
          name: f.owner.displayName,
        }))}
        index={index}
        onPick={(i) => {
          Haptic.tick();
          setShown(friends[i]?.owner.userId ?? null);
        }}
      />
      <View style={styles.emoji}>
        <EmojiRow
          // A tap that began on someone else's goes nowhere.
          key={activity.workout.id}
          to={`${name}'s workout`}
          mine={summary.mine}
          onPick={(emoji) =>
            onReact({
              targetOwnerId: id,
              workoutId: activity.workout.id,
              setId: null,
              emoji,
            })
          }
        />
        {/* Always there, so a first reaction doesn't move the page. */}
        <Text role="small" aria-hidden={summary.count === 0}>
          {summary.count > 0 ? reactedLabel(summary.groups) : " "}
        </Text>
      </View>
    </View>
  );
}

const NO_EQUIPMENT: readonly never[] = [];

const useStyles = themedStyles((c) => ({
  // It grows when large text needs more, and the 3D with it.
  stage: { minHeight: HEIGHT, overflow: "hidden" },
  above: { bottom: "auto", height: HEIGHT },
  beside: { width: `${WORDS * 100}%`, minHeight: HEIGHT },
  grow: { flex: 1 },
  open: { flex: 1 },
  words: { flex: 1, paddingLeft: 16, paddingTop: 8, paddingBottom: 12 },
  now: { flexDirection: "row", alignItems: "center", gap: 8 },
  bold: { flexShrink: 1, fontWeight: "600" },
  push: { flex: 1, minHeight: 12 },
  value: { fontWeight: "600" },
  quiet: { color: c.muted },
  emoji: { paddingHorizontal: 16, gap: 4 },
}));
