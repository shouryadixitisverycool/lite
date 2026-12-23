// Your friends side by side: whoever is training does the lift they're on, and
// the rest stand by. The rows under it say the same in words.
import {
  type FriendOverview,
  muscleLabel,
  resolveExercise,
  type Uuid,
} from "@lite/core";
import { useMemo } from "react";
import { View } from "react-native";
import { useAppStore } from "@/data/app-store";
import type { FigureSpec, Scene } from "@/stage/engine";
import { type MoveName, moveFor, moveOf, toolFor } from "@/stage/moves";
import { useRoom } from "@/stage/people";
import { BodyTouch, Follow, StageBox } from "@/stage/stage";
import { Text, themedStyles } from "@/ui/theme";
import { figureLoad } from "./figure-load";
import { bestSide, heatForExercise, warmest, yawFor } from "./heat";
import type { useCrew } from "./use-crew";

const HEIGHT = 262;
/** More than this and nobody can be told apart on a phone. The rows have everyone. */
const MOST = 4;
const LABELS = 50;

type Crew = ReturnType<typeof useCrew>;

/** Lying down takes more floor than standing. */
const roomFor = (move: MoveName) =>
  (moveOf(move).tall ?? 2) < 1.3 ? 1.6 : move === "idle" ? 0.8 : 1.15;

export function FriendsStage({
  friends,
  crew,
  onWorkout,
  onProfile,
}: {
  friends: readonly FriendOverview[];
  crew: Crew;
  onWorkout: (id: Uuid) => void;
  onProfile: (id: Uuid) => void;
}) {
  const styles = useStyles();
  const room = useRoom();
  const unit = useAppStore().weightUnit;
  const shown = useMemo(
    () =>
      [...friends]
        .sort(
          (a, b) =>
            Number(b.activity.kind === "training_now") -
            Number(a.activity.kind === "training_now"),
        )
        .slice(0, MOST)
        .map((f) => {
          const live = f.activity.kind === "training_now" ? f.activity : null;
          const exercise = live?.currentExerciseId
            ? (resolveExercise(live.currentExerciseId) ?? null)
            : null;
          return { f, live, exercise, move: moveFor(exercise) };
        }),
    [friends],
  );
  const scene = useMemo((): Scene => {
    const wide = shown.reduce(
      (n, s) => n + roomFor(s.live ? s.move : "idle"),
      0,
    );
    let x = -wide / 2;
    const figures = shown.map(({ f, live, exercise, move }): FigureSpec => {
      const own = roomFor(live ? move : "idle");
      x += own;
      const heat = live
        ? heatForExercise(exercise)
        : crew.heatOf(f.owner.userId);
      const grams = live ? crew.liftingOf(live.workout.id) : null;
      const at: [number, number] = [x - own / 2, live ? 0.15 : -0.25];
      return {
        id: f.owner.userId,
        person: crew.personOf(f.owner.userId),
        at,
        yaw: live
          ? yawFor(move, heat)
          : bestSide(heat) === "back"
            ? Math.PI - 0.4
            : -0.2,
        heat,
        move: live ? move : "idle",
        motion: live ? "reps" : "still",
        load:
          grams === null
            ? { tool: toolFor(exercise?.equipment ?? null) }
            : figureLoad(grams, exercise?.equipment ?? null, unit),
        ring: live ? { progress: 1, tone: "heat", pulse: true } : null,
      };
    });
    return {
      room,
      figures,
      camera: {
        at: [0, 0.98, 0],
        height: 2.15,
        width: Math.max(2.6, wide + 0.3),
        pitch: 0.16,
      },
      inset: { top: 4, bottom: LABELS },
      floor: { radius: 0 },
    };
  }, [shown, crew, room, unit]);
  const open = (id: Uuid) => {
    const s = shown.find((x) => x.f.owner.userId === id);
    if (s?.live) onWorkout(s.live.workout.id);
    else onProfile(id);
  };
  const spoken = shown
    .map(({ f, live, exercise }) => {
      const name = f.owner.displayName;
      if (live)
        return `${name} is training${exercise ? `, ${exercise.name}` : ""}`;
      const warm = warmest(crew.heatOf(f.owner.userId), 1)[0];
      return warm ? `${name} trained ${muscleLabel(warm)} lately` : name;
    })
    .join(". ");
  return (
    <StageBox scene={scene} style={styles.box}>
      <BodyTouch
        id={null}
        onPerson={open}
        label={spoken}
        style={styles.touch}
      />
      {shown.map(({ f, live, exercise }) => (
        <Follow
          key={f.owner.userId}
          id={f.owner.userId}
          point="feet"
          dy={16}
          width={Math.floor(344 / shown.length) + (live ? 14 : -14)}
        >
          <View style={styles.label} importantForAccessibility="no">
            <Text style={styles.name} numberOfLines={1}>
              {f.owner.displayName}
            </Text>
            {live && (
              <Text style={styles.what} numberOfLines={2}>
                {exercise?.name ?? "Training"}
              </Text>
            )}
          </View>
        </Follow>
      ))}
    </StageBox>
  );
}

const useStyles = themedStyles((c) => ({
  box: { height: HEIGHT, marginHorizontal: -16 },
  touch: { position: "absolute", inset: 0 },
  label: { alignItems: "center" },
  name: { fontSize: 15, fontWeight: "600" },
  what: {
    fontSize: 13,
    lineHeight: 16,
    color: c.muted,
    textAlign: "center",
  },
}));
