// A friend's finished workout as a poster. A tap reacts to it, holding it opens
// the other emoji, and the name opens the workout.
import {
  betterLift,
  MUSCLES,
  REACTION_EMOJI,
  type ReactionEmoji,
  type RecentFriendActivityItem,
  type Uuid,
  type WeightUnit,
} from "@lite/core";
import { memo, useMemo, useRef, useState } from "react";
import { Animated, Image, useWindowDimensions, View } from "react-native";
import type { Scene } from "@/stage/engine";
import { useGlWorks } from "@/stage/gl-support";
import { moveOf } from "@/stage/moves";
import type { Person } from "@/stage/people";
import { doingSet, figureSpec, standing } from "@/stage/person-figure";
import { usePicture } from "@/stage/stills";
import { useRoom } from "@/stage/use-room";
import { Haptic } from "@/ui/haptic";
import { useLargeText } from "@/ui/large-text";
import { Pressable } from "@/ui/pressable";
import { useReduceMotion } from "@/ui/reduce-motion";
import { Text, themedStyles, useColors } from "@/ui/theme";
import { PrMark } from "@/workout/pr-mark";
import type { ReactionTarget } from "./actions";
import { ReactionPicker } from "./components";
import {
  durationLabel,
  reactedLabel,
  reactionSummary,
  spokenSetValue,
  whenLabel,
} from "./logic";
import { bestWords, fitted } from "./poster-words";
import { countLabel, volumeLabel } from "./stats";

/** What a tap leaves. */
const FIRST: ReactionEmoji = "🔥";
const PLAIN = 236;
/** A record gets the big poster. */
const RECORD = 380;
/** Pixels a side. It's shown at up to 360 points. */
const PIXELS = 640;

export const Poster = memo(function Poster({
  item,
  person,
  exercise,
  unit,
  nowMs,
  selfId,
  ownerNames,
  choosing,
  onChoose,
  onOpen,
  onReact,
}: {
  item: RecentFriendActivityItem;
  /** Who it is in 3D. */
  person: Person | undefined;
  /** What the best set was of. */
  exercise: string | null;
  unit: WeightUnit;
  /** Server time. */
  nowMs: number;
  selfId: Uuid;
  ownerNames: Readonly<Record<string, string>>;
  /** The six emoji are open on this one. */
  choosing: boolean;
  /** Opens them on a workout, or closes them. */
  onChoose: (workoutId: Uuid | null) => void;
  onOpen: (workoutId: Uuid) => void;
  onReact: (target: ReactionTarget) => void;
}) {
  const styles = useStyles();
  const c = useColors();
  const room = useRoom(c.surface);
  const works = useGlWorks();
  const large = useLargeText();
  const still = useReduceMotion() !== false;
  const { width } = useWindowDimensions();
  const { owner, summary, bestExercise } = item;
  const { workout, bestSet } = summary;
  const reactions = useMemo(
    () => reactionSummary(summary.workoutReactions, selfId, ownerNames),
    [summary, selfId, ownerNames],
  );
  /** With two sides they hold the one the number is of. */
  const grams = bestSet && betterLift(bestSet.set).weightG;
  const best = bestSet && bestWords(bestSet, unit);
  const record = (bestSet?.set.prKinds.length ?? 0) > 0;
  const least = record ? RECORD : PLAIN;
  const side = Math.min(least, (width - 32) * (record ? 0.95 : 0.66));

  const { uri } = usePicture(
    person
      ? [
          person.id,
          person.body,
          person.figure,
          person.head,
          person.hat,
          bestSet?.set.id,
          grams,
          bestSet?.exerciseId,
          bestExercise ? "" : "unknown",
          summary.primaryMuscles,
          unit,
        ].join()
      : null,
    room,
    (): Omit<Scene, "room"> => {
      const heat = MUSCLES.map((m) =>
        summary.primaryMuscles.includes(m) ? 0.9 : 0,
      );
      const figure = {
        ...(bestExercise && bestSet
          ? doingSet(bestExercise, { id: bestSet.set.id, weightG: grams }, unit)
          : standing([])),
        heat,
      };
      const { tall = 1.95, wide = 1.3 } = moveOf(figure.move);
      return {
        figures: person
          ? [
              {
                id: person.id,
                person,
                at: [0, 0],
                ...figureSpec(figure, false),
              },
            ]
          : [],
        camera: {
          at: [0, tall / 2 - 0.02, 0],
          height: tall + 0.12,
          width: wide + 0.35,
        },
        floor: { radius: 0.75 },
      };
    },
    PIXELS,
  );

  const [finger, setFinger] = useState(0);
  /** Where the button under the name starts. */
  const [under, setUnder] = useState(0);
  /** The emoji and the names of who reacted. */
  const [chooser, setChooser] = useState(80);
  const [height, setHeight] = useState(least);
  const [burst, setBurst] = useState<string>(FIRST);
  const pop = useRef(new Animated.Value(0)).current;
  const react = (emoji: ReactionEmoji) => {
    onChoose(null);
    onReact({
      targetOwnerId: owner.userId,
      workoutId: workout.id,
      setId: null,
      emoji,
    });
    if (still || reactions.mine === emoji) return;
    setBurst(emoji);
    pop.setValue(0);
    Animated.sequence([
      Animated.spring(pop, {
        toValue: 1,
        stiffness: 160,
        damping: 14,
        mass: 1,
        useNativeDriver: true,
      }),
      Animated.timing(pop, {
        toValue: 2,
        duration: 260,
        useNativeDriver: true,
      }),
    ]).start();
  };

  const tap = () => {
    if (choosing) return onChoose(null);
    react(REACTION_EMOJI.find((e) => e === reactions.mine) ?? FIRST);
  };
  const hold = (y: number) => {
    setFinger(y);
    Haptic.tick();
    onChoose(workout.id);
  };

  const name = owner.displayName;
  const title = workout.title.trim() || "Workout";
  const when = whenLabel(Date.parse(workout.startedAt), nowMs);
  const spoken = useMemo(
    () =>
      [
        name,
        title,
        when,
        bestSet && exercise,
        bestSet && spokenSetValue(bestSet.set, unit),
        summary.prSets.length > 0 && countLabel(summary.prSets.length, "PR"),
        volumeLabel(summary.totalVolumeG, unit),
        countLabel(summary.completedSetCount, "set"),
        durationLabel(summary.durationMs),
      ]
        .filter(Boolean)
        .join(", "),
    [name, title, when, bestSet, exercise, unit, summary],
  );
  // The words keep off the figure's middle. Large text gets the whole width.
  const beside = works && !large;
  const words = beside ? "56%" : "100%";
  // So the name goes over their head, and what the set was under their feet.
  const [caption, setCaption] = useState(0);
  const lift = works && large ? caption : 0;
  const tall = works && large ? Math.max(least, side + under) : least;
  const numberSize =
    best &&
    fitted(best.big, (width - 64) * (record ? 0.75 : 0.5), record ? 128 : 72);
  const got = reactions.count > 0 && !choosing && (
    <View style={[styles.got, !beside && styles.below]} aria-hidden>
      {reactions.groups.slice(0, 3).map((g) => (
        <Text key={g.emoji} style={styles.emoji}>
          {g.emoji}
        </Text>
      ))}
      {reactions.count > 1 && (
        <Text style={styles.bold}>{reactions.count}</Text>
      )}
    </View>
  );
  return (
    <View
      testID="poster"
      style={[
        styles.poster,
        { minHeight: Math.max(tall + lift, choosing ? chooser + 16 : 0) },
      ]}
      onLayout={(e) => setHeight(e.nativeEvent.layout.height)}
    >
      {uri && (
        <Image
          source={{ uri }}
          fadeDuration={still ? 0 : 150}
          style={[styles.picture, { width: side, height: side, bottom: lift }]}
          accessible={false}
        />
      )}
      <View style={styles.head}>
        <Pressable
          feedback="dim"
          onPress={() => onOpen(workout.id)}
          accessibilityRole="button"
          accessibilityLabel={spoken}
          accessibilityHint="Shows every set"
          style={[styles.who, { width: words }]}
        >
          <Text role="title" numberOfLines={large ? undefined : 2}>
            {name}
          </Text>
          <Text style={styles.quiet} numberOfLines={large ? undefined : 2}>
            {when
              ? `${title}, ${when.replace(/^[TY]/, (d) => d.toLowerCase())}`
              : title}
          </Text>
        </Pressable>
        {beside && (
          // The rest of the poster reacts too. A screen reader has the button below.
          <Pressable
            feedback="dim"
            accessible={false}
            focusable={false}
            tabIndex={-1}
            aria-hidden
            style={styles.corner}
            onPress={tap}
            onLongPress={({ nativeEvent }) => hold(nativeEvent.locationY)}
          >
            {got}
          </Pressable>
        )}
      </View>
      <Pressable
        feedback="dim"
        style={styles.react}
        onLayout={(e) => setUnder(e.nativeEvent.layout.y)}
        accessibilityRole="button"
        accessibilityLabel={
          reactions.mine
            ? `Take back your ${reactions.mine} to ${name}'s ${title}`
            : `React ${FIRST} to ${name}'s ${title}`
        }
        accessibilityHint={reactedLabel(reactions.groups) || undefined}
        accessibilityActions={REACTION_EMOJI.map((e) => ({
          name: e,
          label: e === reactions.mine ? `Take back ${e}` : `React with ${e}`,
        }))}
        onAccessibilityAction={({ nativeEvent }) => {
          const emoji = REACTION_EMOJI.find(
            (e) => e === nativeEvent.actionName,
          );
          if (emoji) react(emoji);
        }}
        onPress={tap}
        onLongPress={({ nativeEvent }) => hold(under + nativeEvent.locationY)}
      >
        {!beside && got}
        <View style={styles.best} aria-hidden>
          {record && <PrMark />}
          {best && numberSize && (
            <>
              <View style={styles.number}>
                <Text
                  role="readout"
                  allowFontScaling={false}
                  style={{ fontSize: numberSize, lineHeight: numberSize * 1.1 }}
                >
                  {best.big}
                </Text>
                {best.unit !== "" && <Text role="value">{best.unit}</Text>}
              </View>
              <Text
                // The big figure's feet reach further left.
                style={[
                  styles.bold,
                  { maxWidth: record && beside ? "42%" : words },
                ]}
                onLayout={(e) => setCaption(e.nativeEvent.layout.height + 14)}
              >
                {[exercise, best.rest].filter(Boolean).join(", ")}
              </Text>
            </>
          )}
        </View>
      </Pressable>
      <Animated.View
        aria-hidden
        style={[
          styles.burst,
          {
            opacity: pop.interpolate({
              inputRange: [0, 0.2, 1, 2],
              outputRange: [0, 1, 1, 0],
              extrapolate: "clamp",
            }),
            transform: [
              {
                scale: pop.interpolate({
                  inputRange: [0, 1, 2],
                  outputRange: [0.3, 1, 1.3],
                }),
              },
            ],
          },
        ]}
      >
        <Text style={styles.burstText} allowFontScaling={false}>
          {burst}
        </Text>
      </Animated.View>
      {choosing && (
        <View
          testID="choose"
          // Just above the finger, and all of it on the poster.
          style={[
            styles.choose,
            {
              top: Math.max(
                8,
                Math.min(finger - chooser - 32, height - chooser - 8),
              ),
            },
          ]}
          onLayout={(e) => setChooser(e.nativeEvent.layout.height)}
        >
          <ReactionPicker summary={reactions} onPick={react} />
        </View>
      )}
    </View>
  );
});

const useStyles = themedStyles((c) => ({
  poster: {
    marginHorizontal: 16,
    borderRadius: 24,
    backgroundColor: c.surface,
    overflow: "hidden",
  },
  picture: { position: "absolute", right: 0 },
  head: { flexDirection: "row" },
  who: {
    flexShrink: 1,
    minHeight: 48,
    paddingLeft: 16,
    paddingTop: 14,
  },
  quiet: { color: c.muted },
  // As wide as the emoji in it, so the name gives way.
  corner: { flexGrow: 1, alignItems: "flex-end", padding: 12 },
  react: { flexGrow: 1 },
  best: {
    marginTop: "auto",
    paddingHorizontal: 16,
    paddingTop: 24,
    paddingBottom: 14,
    gap: 2,
    pointerEvents: "none",
  },
  number: { flexDirection: "row", alignItems: "baseline", gap: 6 },
  bold: { fontWeight: "600" },
  got: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    minHeight: 36,
    paddingHorizontal: 12,
    borderRadius: 18,
    backgroundColor: c.secondary,
    pointerEvents: "none",
  },
  below: { alignSelf: "flex-start", marginLeft: 16, marginTop: 12 },
  emoji: { fontSize: 18, lineHeight: 24 },
  burst: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: "center",
    justifyContent: "center",
    pointerEvents: "none",
  },
  // look-ok text-size: one emoji over the whole poster
  burstText: { fontSize: 120, lineHeight: 150 },
  choose: { position: "absolute", left: 8, right: 8 },
}));
