import {
  type ExerciseProgressRange,
  equipmentLabel,
  exerciseKindLabel,
  muscleLabel,
  resolveExercise,
} from "@lite/core";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useRef, useState } from "react";
import { Pressable, useWindowDimensions, View } from "react-native";
import { useAppStore } from "@/data/app-store";
import { writeLocal } from "@/data/write";
import { alertWorkoutFinished } from "@/exercises/alerts";
import { setCustomExerciseArchived } from "@/exercises/data";
import { useExerciseCatalog } from "@/exercises/use-exercise-catalog";
import { Lift } from "@/scene/lift";
import { useLift } from "@/scene/lift-data";
import { Glyph } from "@/space/glyph";
import { Key } from "@/space/key";
import { BLOCK_INK, HUES, muscleGroup } from "@/space/muscles";
import { Blank, Page, Unread } from "@/space/page";
import { Alert } from "@/ui/alert";
import { Haptic } from "@/ui/haptic";
import { Text, themedStyles } from "@/ui/theme";

/**
 * One exercise: your progress and all-time bests, muscles, equipment and the
 * library's step-by-step instructions. Custom exercises can be edited and
 * archived here.
 */
export default function ExerciseDetailsScreen() {
  const styles = useStyles();
  const app = useAppStore();
  const router = useRouter();
  const { id, workoutId } = useLocalSearchParams<{
    id: string;
    workoutId?: string;
  }>();
  const catalog = useExerciseCatalog();
  const [busy, setBusy] = useState(false);
  // Set synchronously, so a second tap before the re-render can't add twice.
  const inFlight = useRef(false);
  const { width } = useWindowDimensions();
  const [how, setHow] = useState(false);
  const exercise = resolveExercise(id, catalog.customById);
  const [range, setRange] = useState<ExerciseProgressRange>("6m");
  const lift = useLift(id, range);

  if (!catalog.ready)
    return (
      <Page>
        <Unread
          failure={catalog.failure}
          onRetry={() => void catalog.refresh()}
        />
      </Page>
    );
  if (!exercise)
    return (
      <Page>
        <Blank glyph="search" text="Not in your library" />
      </Page>
    );

  const custom = exercise.source === "custom";
  const canAdd = workoutId !== undefined && !exercise.archived;

  /**
   * One write at a time. `leaves` keeps the guard up after success, because
   * the screen is closing and a queued tap must not run again.
   */
  const run = <T,>(
    fn: () => Promise<T>,
    after: (result: T) => void,
    leaves: boolean,
  ) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    fn().then(
      (result) => {
        if (!leaves) inFlight.current = false;
        setBusy(false);
        after(result);
      },
      (e: unknown) => {
        inFlight.current = false;
        setBusy(false);
        Alert.alert("Couldn't save", String(e));
      },
    );
  };
  const add = () => {
    if (!workoutId) return;
    run(
      () =>
        writeLocal(app, (tx) =>
          app.actions.addExercise(tx, workoutId, exercise.id, {
            entryId: app.newId(),
            setId: app.newId(),
          }),
        ),
      (added) => {
        if (added) Haptic.land();
        else alertWorkoutFinished();
        // Back past the picker, straight to the workout.
        router.dismissTo("/");
      },
      true,
    );
  };
  const setArchived = (archived: boolean) =>
    run(
      async () => {
        await writeLocal(app, (tx) =>
          setCustomExerciseArchived(app.writer, tx, exercise.id, archived),
        );
        // Re-read before the buttons come back, so "Add to workout" is gone
        // by the time an archived exercise could be tapped.
        await catalog.refresh();
      },
      () => {},
      false,
    );

  return (
    <Page
      title={exercise.name}
      footer={
        // Pinned, so adding never means scrolling past the instructions.
        canAdd ? (
          <Key
            glyph="plus"
            tone="ink"
            size={64}
            style={{ width: 128 }}
            busy={busy}
            a11y="Add to workout"
            onPress={add}
          />
        ) : null
      }
    >
      {lift.failure && (
        <Unread failure={lift.failure} onRetry={() => void lift.refresh()} />
      )}
      {(lift.data || !lift.failure) && (
        <View style={styles.bleed}>
          <Lift
            data={lift.data}
            group={muscleGroup(exercise.primaryMuscles)}
            unit={app.weightUnit}
            nowMs={lift.nowMs}
            width={width}
            height={420}
            range={range}
            onRange={setRange}
            onOpenSession={(workout) =>
              router.push({
                pathname: "/history/[id]",
                params: { id: workout },
              })
            }
          />
        </View>
      )}
      <View style={styles.muscles}>
        {exercise.primaryMuscles.map((m) => (
          <Muscle key={m} muscle={m} main />
        ))}
        {exercise.secondaryMuscles.map((m) => (
          <Muscle key={m} muscle={m} />
        ))}
        <Text style={styles.muted}>
          {[
            equipmentLabel(exercise.equipment),
            exerciseKindLabel(exercise.kind),
            exercise.archived ? "Archived" : null,
          ]
            .filter(Boolean)
            .join("  ")}
        </Text>
      </View>
      {custom && (
        <View style={styles.row}>
          <Key
            wide
            glyph="edit"
            label="Edit"
            disabled={busy}
            onPress={() =>
              router.push({
                pathname: "/exercises/edit",
                params: { id: exercise.id },
              })
            }
          />
          <Key
            wide
            glyph="archive"
            label={exercise.archived ? "Unarchive" : "Archive"}
            disabled={busy}
            onPress={() => setArchived(!exercise.archived)}
          />
        </View>
      )}
      {exercise.instructions.length > 0 && (
        <View>
          <Pressable
            onPress={() => {
              Haptic.tick();
              setHow((h) => !h);
            }}
            accessibilityRole="button"
            accessibilityState={{ expanded: how }}
            accessibilityLabel="How to do it"
            style={styles.how}
          >
            <Text style={styles.howText}>How</Text>
            <Glyph name={how ? "up" : "down"} size={22} />
          </Pressable>
          {how &&
            exercise.instructions.map((step, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: a fixed list, and one library exercise repeats a step word for word.
              <View key={i} style={styles.step}>
                <Text style={styles.stepNumber}>{i + 1}</Text>
                <Text style={styles.stepText}>{step}</Text>
              </View>
            ))}
        </View>
      )}
    </Page>
  );
}

function Muscle({ muscle, main = false }: { muscle: string; main?: boolean }) {
  const styles = useStyles();
  const hue = HUES[muscleGroup([muscle])];
  return (
    <View
      style={[
        styles.muscle,
        { borderColor: hue.front },
        main && { backgroundColor: hue.front },
      ]}
      accessible
      accessibilityLabel={`${main ? "Primary" : "Secondary"}: ${muscleLabel(muscle)}`}
    >
      <Text style={[styles.muscleText, main && { color: BLOCK_INK }]}>
        {muscleLabel(muscle)}
      </Text>
    </View>
  );
}

const useStyles = themedStyles((c) => ({
  bleed: { marginHorizontal: -20 },
  muscles: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 8,
  },
  muscle: {
    borderWidth: 3,
    paddingHorizontal: 10,
    height: 36,
    justifyContent: "center",
  },
  muscleText: { fontSize: 18, lineHeight: 21, fontWeight: "600" },
  muted: { fontSize: 18, color: c.muted, fontWeight: "600" },
  row: { flexDirection: "row", gap: 10 },
  how: { flexDirection: "row", alignItems: "center", gap: 10, minHeight: 52 },
  howText: { fontSize: 26, fontWeight: "800" },
  step: { flexDirection: "row", gap: 14, paddingBottom: 14 },
  stepNumber: { width: 24, fontSize: 26, lineHeight: 28, fontWeight: "800" },
  stepText: { flex: 1, fontSize: 19, lineHeight: 25 },
}));
