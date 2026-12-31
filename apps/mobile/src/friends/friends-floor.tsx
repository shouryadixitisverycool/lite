// Your friends side by side. Whoever is training does the lift they're on, and
// the others stand with what they worked lately. The list below has everyone.
import {
  type FriendBodies,
  type FriendOverview,
  muscleLabel,
  type Uuid,
  type WeightUnit,
} from "@lite/core";
import { type ComponentProps, useEffect, useMemo, useRef } from "react";
import {
  type StyleProp,
  useWindowDimensions,
  View,
  type ViewStyle,
} from "react-native";
import { usePan } from "@/iron/use-pan";
import { people, type Scene } from "@/stage/engine";
import { useGlWorks } from "@/stage/gl-support";
import { castCrew } from "@/stage/people";
import { figureSpec } from "@/stage/person-figure";
import { StageBox } from "@/stage/stage-box";
import { useRoom } from "@/stage/use-room";
import { useTurnActions, useTurnDrag } from "@/stage/use-turning";
import { Pressable } from "@/ui/pressable";
import { Text, themedStyles } from "@/ui/theme";
import { friendLifting, mostWorked } from "./figure";
import { floorOf, inOrder, MORE_WIDTH } from "./floor-plan";

const HEIGHT = 226;

export function FriendsFloor({
  friends,
  bodies,
  selfId,
  unit,
  isLive,
  onWorkout,
  onProfile,
}: {
  friends: readonly FriendOverview[];
  bodies: FriendBodies;
  selfId: Uuid;
  unit: WeightUnit;
  /** False when who is training may be out of date. Nobody gets a ring then. */
  isLive: boolean;
  onWorkout: (id: Uuid) => void;
  onProfile: (id: Uuid) => void;
}) {
  const styles = useStyles();
  const room = useRoom();
  const works = useGlWorks();
  const { width } = useWindowDimensions();
  const { shown, more, scene } = useMemo(() => {
    const { shown, more } = inOrder(friends);
    const cast = castCrew(selfId, bodies.friendIds);
    const here = shown.map((f) => {
      const id = f.owner.userId;
      const body = bodies.bodies[id];
      return { f, id, body, figure: friendLifting(body, unit) };
    });
    const right = more > 0 ? MORE_WIDTH : 0;
    const plan = floorOf(
      here.map((h) => h.figure),
      width - right,
      HEIGHT,
      right,
    );
    const scene: Scene = {
      room,
      figures: here.flatMap(({ f, id, figure }, i) => {
        const person = cast.get(id);
        if (!person) return [];
        return {
          id,
          person,
          at: [plan.spots[i]?.x ?? 0, 0] as const,
          ...figureSpec(figure, isLive && f.activity.kind === "training_now"),
        };
      }),
      camera: { ...plan.camera, pitch: 0.16 },
      inset: plan.inset,
      floor: { radius: 0 },
    };
    return {
      shown: here.map((h, i) => ({ ...h, width: plan.spots[i]?.width ?? 0 })),
      more,
      scene,
    };
  }, [friends, bodies, selfId, unit, isLive, width, room]);
  // They stop after a while. Anyone's next set gets them going again.
  const sets = shown.map((s) => s.figure.setId).join();
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs as a set changes
  useEffect(() => people.wake(), [sets]);
  // The rows below say all of this, so there's nothing to put in its place.
  if (!works) return null;
  return (
    <View style={styles.floor}>
      <StageBox
        testID="friends-floor"
        nodes={NO_EQUIPMENT}
        scene={scene}
        style={styles.stage}
      />
      <View style={styles.row}>
        {shown.map(({ f, id, body, figure, width }) => {
          const { activity } = f;
          const name = f.owner.displayName;
          const training = activity.kind === "training_now";
          const lift = body?.lift?.exercise.name;
          const worked = mostWorked(figure.heat, 2).map(muscleLabel);
          return (
            <Turned
              key={id}
              id={id}
              style={[styles.person, { width }]}
              onPress={() =>
                training ? onWorkout(activity.workout.id) : onProfile(id)
              }
              accessibilityLabel={
                training
                  ? `${name}, ${isLive ? "training now" : "last seen training"}${lift ? `, ${lift}` : ""}`
                  : worked.length > 0
                    ? `${name}, trained ${worked.join(" and ")} lately`
                    : name
              }
              accessibilityHint={
                !training
                  ? "Opens their profile"
                  : isLive
                    ? "Follow along live"
                    : "Shows every set"
              }
            >
              <Text
                style={styles.name}
                numberOfLines={1}
                maxFontSizeMultiplier={1.4}
              >
                {name}
              </Text>
              {training && lift && (
                <Text
                  style={styles.lift}
                  numberOfLines={3}
                  maxFontSizeMultiplier={1.2}
                >
                  {lift}
                </Text>
              )}
            </Turned>
          );
        })}
        {more > 0 && (
          <View
            style={[styles.person, styles.more]}
            accessible
            accessibilityLabel={`${more} more below`}
          >
            <Text
              style={styles.name}
              numberOfLines={1}
              maxFontSizeMultiplier={1.2}
            >
              +{more}
            </Text>
          </View>
        )}
      </View>
    </View>
  );
}

/** Someone's place on the floor. A tap opens it, and a sideways drag turns whoever is there. */
function Turned({
  id,
  style,
  children,
  ...button
}: Pick<
  ComponentProps<typeof Pressable>,
  "onPress" | "accessibilityLabel" | "accessibilityHint" | "children"
> & { id: Uuid; style: StyleProp<ViewStyle> }) {
  const hold = useMemo(() => people.hold(id), [id]);
  const drag = usePan({
    origin: useRef({ x: 0, y: 0 }),
    axis: "x",
    ...useTurnDrag(hold),
  });
  const { actions, seen, act } = useTurnActions(hold, false);
  return (
    <View {...drag}>
      <Pressable
        {...button}
        feedback="dim"
        style={style}
        onPressIn={() => hold.stop()}
        accessibilityRole="button"
        accessibilityValue={{ text: seen }}
        accessibilityActions={actions}
        onAccessibilityAction={act}
      >
        {children}
      </Pressable>
    </View>
  );
}

const NO_EQUIPMENT: readonly never[] = [];

const useStyles = themedStyles((c) => ({
  // Edge to edge, out of the screen's own padding.
  floor: { marginHorizontal: -16, marginTop: -12 },
  stage: { position: "absolute", top: 0, left: 0, right: 0, height: HEIGHT },
  row: { flexDirection: "row", justifyContent: "center" },
  person: {
    paddingTop: HEIGHT,
    paddingHorizontal: 2,
    alignItems: "center",
    minHeight: HEIGHT + 24,
  },
  more: { width: MORE_WIDTH, paddingHorizontal: 0 },
  name: { fontSize: 15, fontWeight: "600" },
  lift: { fontSize: 13, lineHeight: 17, color: c.muted, textAlign: "center" },
}));
