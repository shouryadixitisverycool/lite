import {
  type ExerciseProgressRange,
  equipmentLabel,
  exerciseKindLabel,
  muscleLabel,
  readExerciseProgress,
  resolveExercise,
  type SqlDatabase,
} from "@lite/core";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useMemo, useRef, useState } from "react";
import { ScrollView, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAppStore } from "@/data/app-store";
import { writeLocal } from "@/data/write";
import { alertWorkoutFinished } from "@/exercises/alerts";
import { setCustomExerciseArchived } from "@/exercises/data";
import { useExerciseCatalog } from "@/exercises/use-exercise-catalog";
import { compactVolume, roundOneRm, weightOrDash } from "@/history/logic";
import { Progress } from "@/history/progress";
import { useSelfRead } from "@/history/use-self-read";
import { displayGrams, displayNodes } from "@/iron/display";
import { Fault, IconButton, Pad, Screen } from "@/iron/kit";
import { bare } from "@/iron/load";
import { Missing, Reading } from "@/iron/missing";
import { Num } from "@/iron/parts";
import { Sheet } from "@/iron/sheet";
import { useStage } from "@/iron/use-stage";
import { notify } from "@/settings/confirm";
import { Haptic } from "@/ui/haptic";
import { Text, themedStyles } from "@/ui/theme";

/**
 * One exercise: your progress and all-time bests, muscles, equipment and the
 * library's step-by-step instructions. Custom exercises can be edited and
 * archived here.
 */
const NO_PROGRESS = "Couldn't load progress";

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
  const { bottom } = useSafeAreaInsets();
  const exercise = resolveExercise(id, catalog.customById);
  const [range, setRange] = useState<ExerciseProgressRange>("6m");
  // Tagged with its range, so a slow read never shows old points under a new tab.
  const readProgress = useCallback(
    async (db: SqlDatabase, nowMs: number) => ({
      range,
      result: await readExerciseProgress(db, {
        ownerId: app.ownerId,
        exerciseId: id,
        nowMs,
        range,
      }),
    }),
    [app.ownerId, id, range],
  );
  const { width } = useWindowDimensions();
  const { top } = useSafeAreaInsets();
  const [scrub, setScrub] = useState<number | null>(null);
  const [steps, setSteps] = useState(false);
  const progress = useSelfRead(readProgress, NO_PROGRESS);

  const equipment = exercise?.equipment ?? null;
  const known = exercise !== null && catalog.ready;
  const summary = progress.data?.result.summary;
  const best = summary?.bestWeightG ?? null;
  // The equipment, loaded to your best. While you scrub, to that day's weight.
  const grams = scrub ?? best ?? displayGrams(equipment, app.weightUnit);
  const nodes = useMemo(
    () =>
      known
        ? displayNodes({
            equipment,
            grams,
            unit: app.weightUnit,
            // Right of the middle, clear of the number.
            pos: [width * 0.58, top + 52 + HERO * 0.5, 0],
            size: 92,
          })
        : [],
    [known, equipment, grams, app.weightUnit, width, top],
  );
  const scroll = useStage(nodes);

  if (!catalog.ready)
    return (
      <Screen onBack="auto">
        <Reading
          what="exercise"
          error={catalog.error}
          onRetry={() => void catalog.refresh()}
        />
      </Screen>
    );
  if (!exercise)
    return (
      <Screen onBack="auto">
        <Missing bare="crate" title="Not in your library" />
      </Screen>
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
        notify("Couldn't save", String(e));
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
        if (added) Haptic.confirm();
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

  const muscles = exercise.primaryMuscles.map(muscleLabel).join("\u2003");
  const also = exercise.secondaryMuscles.map(muscleLabel).join("\u2003");
  return (
    <Screen
      onBack="auto"
      right={
        <>
          {exercise.instructions.length > 0 && (
            <IconButton
              glyph="info"
              label="How to do it"
              onPress={() => setSteps(true)}
            />
          )}
          {custom && (
            <IconButton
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
          )}
          {custom && (
            <IconButton
              glyph={exercise.archived ? "up" : "inbox"}
              label={exercise.archived ? "Unarchive" : "Archive"}
              disabled={busy}
              onPress={() => setArchived(!exercise.archived)}
            />
          )}
        </>
      }
    >
      <ScrollView
        {...scroll}
        showsVerticalScrollIndicator={false}
        contentContainerStyle={[styles.body, { paddingBottom: 40 + bottom }]}
      >
        <View style={styles.hero} pointerEvents="none">
          {(scrub ?? best) !== null && (
            <Text style={styles.big} maxFontSizeMultiplier={1.1}>
              {bare(scrub ?? best ?? 0, app.weightUnit)}
              <Text style={styles.unit}> {app.weightUnit}</Text>
            </Text>
          )}
        </View>
        <Text style={styles.title} accessibilityRole="header">
          {exercise.name}
        </Text>
        <View>
          {muscles !== "" && (
            <Text
              style={styles.muscles}
              accessibilityLabel={`Primary muscles: ${muscles.replaceAll("\u2003", ", ")}`}
            >
              {muscles}
            </Text>
          )}
          {also !== "" && (
            <Text
              style={styles.also}
              accessibilityLabel={`Secondary muscles: ${also.replaceAll("\u2003", ", ")}`}
            >
              {also}
            </Text>
          )}
          <Text style={styles.also}>
            {[
              equipmentLabel(exercise.equipment),
              exercise.kind === "weightReps"
                ? null
                : exerciseKindLabel(exercise.kind),
              custom ? "Custom" : null,
              exercise.archived ? "Archived" : null,
            ]
              .filter(Boolean)
              .join("\u2003")}
          </Text>
        </View>
        {!progress.data && progress.error !== null && (
          <>
            <Fault>{NO_PROGRESS}</Fault>
            <Pad
              glyph="sync"
              label="Try again"
              onPress={() => void progress.refresh()}
            />
          </>
        )}
        {progress.data && summary && summary.totalSessions > 0 && (
          <>
            <Progress
              progress={progress.data.result}
              range={range}
              onRange={setRange}
              unit={app.weightUnit}
              onScrub={setScrub}
            />
            <View style={styles.nums}>
              {summary.bestOneRmG !== null && (
                <Num
                  value={weightOrDash(
                    roundOneRm(summary.bestOneRmG, app.weightUnit),
                    app.weightUnit,
                  )}
                  label="e1RM"
                  size={32}
                  brass
                />
              )}
              {best !== null && (
                <Num
                  value={weightOrDash(best, app.weightUnit)}
                  label="best"
                  size={32}
                />
              )}
              {summary.bestSetVolumeG !== null && (
                <Num
                  value={compactVolume(summary.bestSetVolumeG, app.weightUnit)}
                  label="best set"
                  size={32}
                />
              )}
              <Num
                value={String(summary.totalSessions)}
                label={summary.totalSessions === 1 ? "session" : "sessions"}
                size={32}
              />
            </View>
          </>
        )}
      </ScrollView>
      {/* Pinned, so adding never means scrolling. */}
      {canAdd && (
        <View style={[styles.bar, { paddingBottom: 14 + bottom }]}>
          <Pad
            kind="iron"
            tall
            glyph="plus"
            accessibilityLabel="Add to workout"
            busy={busy}
            onPress={add}
          />
        </View>
      )}
      <Sheet
        visible={steps}
        onClose={() => setSteps(false)}
        title={exercise.name}
      >
        {exercise.instructions.map((step, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: a fixed list, and one library exercise repeats a step word for word.
          <View key={i} style={styles.step}>
            <Text style={styles.stepNumber}>{i + 1}</Text>
            <Text style={styles.stepText}>{step}</Text>
          </View>
        ))}
      </Sheet>
    </Screen>
  );
}

const HERO = 250;

const useStyles = themedStyles((c) => ({
  body: { paddingHorizontal: 20, gap: 14 },
  // The equipment stands here, on the stage behind.
  hero: { height: HERO },
  big: { fontSize: 60, lineHeight: 64, fontWeight: "800" },
  unit: { fontSize: 24, color: c.muted },
  title: { fontSize: 34, lineHeight: 37, fontWeight: "800" },
  muscles: { fontSize: 21 },
  also: { fontSize: 19, color: c.muted },
  nums: { flexDirection: "row", flexWrap: "wrap", columnGap: 26, rowGap: 10 },
  bar: { paddingHorizontal: 14, paddingTop: 10 },
  step: { flexDirection: "row", gap: 14, paddingBottom: 8 },
  stepNumber: { width: 22, fontSize: 24, fontWeight: "800" },
  stepText: { flex: 1, fontSize: 19, lineHeight: 26 },
}));
