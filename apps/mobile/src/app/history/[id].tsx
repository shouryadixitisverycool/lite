import {
  readSelfWorkoutDetail,
  resolveExercise,
  type SqlDatabase,
} from "@lite/core";
import { useLocalSearchParams, useNavigation, useRouter } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { View } from "react-native";
import { useAppStore } from "@/data/app-store";
import { writeLocal } from "@/data/write";
import { useExerciseCatalog } from "@/exercises/use-exercise-catalog";
import { durationLabel } from "@/friends/logic";
import {
  countLabel,
  groupDigits,
  noteText,
  volumeLabel,
} from "@/friends/stats";
import { reactorNames, shortDateLabel, vsLastTimeItems } from "@/history/logic";
import { useSaveAsRoutine } from "@/history/save-routine";
import { useSelfRead } from "@/history/use-self-read";
import { toWorkout } from "@/scene/to-workout";
import { type BodyEntry, WorkoutBody } from "@/scene/workout-body";
import { notify } from "@/settings/confirm";
import { Hold } from "@/space/hold";
import { Key } from "@/space/key";
import { muscleGroup } from "@/space/muscles";
import { Blank, Facts, Page, Unread } from "@/space/page";
import { Text, themedStyles } from "@/ui/theme";
import { NotesInput, TitleInput, useDrafts } from "@/workout/components";
import { cleanNotes, workoutEdits } from "@/workout/edits";

/**
 * One of your finished workouts: totals, "vs last time", every set with its
 * PRs and who clapped for it. Title and notes edit in place; the workout can
 * become a routine or be deleted.
 */
export default function SelfWorkoutScreen() {
  const styles = useStyles();
  const app = useAppStore();
  const router = useRouter();
  const navigation = useNavigation();
  const { id, fresh } = useLocalSearchParams<{ id: string; fresh?: string }>();
  const catalog = useExerciseCatalog();
  const read = useCallback(
    (db: SqlDatabase) =>
      readSelfWorkoutDetail(db, { ownerId: app.ownerId, workoutId: id }),
    [app.ownerId, id],
  );
  const { data, failure, nowMs, refresh } = useSelfRead(
    read,
    "Couldn't load workout",
  );
  const { save, saving } = useSaveAsRoutine(id);
  const [deleting, setDeleting] = useState(false);
  // Set when the delete lands and the screen goes back, so the "gone" card doesn't flash while leaving.
  const left = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const drafts = useDrafts();
  // The title as typed, so "Save as routine" names the routine what the field shows.
  const titleDraft = useRef<string | null>(null);

  const goBack = () =>
    router.canGoBack() ? router.back() : router.replace("/");
  if (left.current) return <Page />;
  if (data === undefined)
    return (
      <Page>
        <Unread failure={failure} onRetry={() => void refresh()} />
      </Page>
    );
  if (data === null)
    return (
      <Page>
        <Blank glyph="trash" text="This workout was deleted" />
      </Page>
    );

  const { workout } = data;
  if (workout.finishedAt === null)
    return (
      <Page>
        <Blank text="Still open">
          <Key
            glyph="play"
            tone="ink"
            size={72}
            style={{ width: 128 }}
            onPress={() => router.dismissTo(toWorkout())}
            a11y="Go to your workout"
          />
        </Blank>
      </Page>
    );

  const edits = workoutEdits(app);
  // Resolves false if the save failed, so the field goes back to the saved text.
  const write = (fn: Parameters<typeof writeLocal>[1]) =>
    writeLocal(app, fn)
      .then(refresh)
      .then(
        () => true,
        (e: unknown) => {
          notify("Couldn't save", String(e));
          return false;
        },
      );
  const title = workout.title.trim() || "Workout";
  const saveAsRoutine = () => {
    // A title typed with the keyboard still up saves first, and names the routine.
    drafts.flush();
    save(titleDraft.current?.trim() || title);
  };

  const deleteNow = () => {
    // Edits to a workout being deleted don't need saving.
    drafts.drop();
    setDeleting(true);
    void writeLocal(app, (tx) => edits.discard(tx, workout.id)).then(
      () => {
        // Already left by a back swipe, or another screen is on top: popping now
        // would leave the wrong screen, so coming back shows the "gone" card instead.
        if (!mounted.current || !navigation.isFocused()) return;
        left.current = true;
        goBack();
      },
      (e: unknown) => {
        if (!mounted.current) return;
        // Still here, so later edits save as usual.
        drafts.keep();
        setDeleting(false);
        notify("Couldn't delete workout", String(e));
      },
    );
  };
  const vs = data.vsLastTime;
  const entries: BodyEntry[] = data.entries.map((e) => ({
    id: e.id,
    name:
      e.exerciseName ??
      data.customExerciseNames[e.exerciseId] ??
      "Unknown exercise",
    group: muscleGroup(
      resolveExercise(e.exerciseId, catalog.customById)?.primaryMuscles,
    ),
    notes: noteText(e.notes),
    supersetGroup: e.supersetGroup,
    sets: e.sets.map((s) => ({
      ...s,
      rpe: s.rpe ?? null,
      claps: {
        count: s.reactions.length,
        names: reactorNames(s.reactions),
        mine: false,
      },
    })),
  }));
  const exerciseIds = new Map(data.entries.map((e) => [e.id, e.exerciseId]));

  return (
    <Page>
      <View>
        <TitleInput
          value={workout.title}
          drafts={drafts}
          onDraftChange={(t) => {
            titleDraft.current = t;
          }}
          onCommit={(t) =>
            write((tx) => edits.meta(tx, workout.id, { title: t }))
          }
        />
        <Text style={styles.meta}>
          {shortDateLabel(Date.parse(workout.startedAt), nowMs)}
        </Text>
      </View>
      <Facts
        items={[
          { label: "Time", value: durationLabel(data.durationMs) },
          {
            label: "Volume",
            value: volumeLabel(data.totalVolumeG, app.weightUnit),
          },
          { label: "Sets", value: groupDigits(data.completedSetCount) },
          { label: "Reps", value: groupDigits(data.totalCompletedReps) },
        ]}
      />
      {vs && (
        <View>
          <Text style={styles.meta}>
            vs {vs.previousTitle.trim() || "Workout"}{" "}
            {shortDateLabel(Date.parse(vs.previousStartedAt), nowMs)}
          </Text>
          <Facts items={vsLastTimeItems(vs, app.weightUnit)} />
        </View>
      )}
      <WorkoutBody
        entries={entries}
        unit={app.weightUnit}
        build={fresh === "1"}
        onExercise={(e) =>
          router.push({
            pathname: "/exercises/[id]",
            params: { id: exerciseIds.get(e.id) ?? "" },
          })
        }
      />
      <NotesInput
        value={workout.notes ?? ""}
        placeholder="Notes"
        label="Workout notes"
        drafts={drafts}
        onCommit={(text) =>
          write((tx) => edits.meta(tx, workout.id, { notes: cleanNotes(text) }))
        }
      />
      <View style={styles.actions}>
        <Key
          wide
          glyph="copy"
          label="Routine"
          a11y="Save as routine"
          busy={saving}
          disabled={deleting || data.completedSetCount === 0}
          onPress={saveAsRoutine}
        />
      </View>
      <Hold
        glyph="trash"
        label="Delete"
        a11y="Delete workout"
        disabled={deleting || saving}
        onDone={deleteNow}
        ask={{
          title: `Delete ${title}?`,
          message: `${countLabel(data.completedSetCount, "set")}. No undo.`,
          confirm: "Delete",
        }}
      />
    </Page>
  );
}

const useStyles = themedStyles((c) => ({
  meta: { fontSize: 20, fontWeight: "600", color: c.muted },
  actions: { flexDirection: "row", marginTop: 8 },
}));
