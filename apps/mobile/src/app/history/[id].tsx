import {
  readSelfWorkoutDetail,
  type SelfWorkoutDetailEntry,
  type SqlDatabase,
  type WeightUnit,
} from "@lite/core";
import { useLocalSearchParams, useNavigation, useRouter } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAppStore } from "@/data/app-store";
import { writeLocal } from "@/data/write";
import { durationLabel } from "@/friends/logic";
import {
  countLabel,
  groupDigits,
  groupSupersets,
  muscleTags,
  noteText,
  rpeLabel,
} from "@/friends/stats";
import {
  compactVolume,
  prPillLabel,
  reactorNames,
  shortDateLabel,
  vsLastTimeItems,
} from "@/history/logic";
import { PILE_HEIGHT, usePile } from "@/history/pile";
import { useSaveAsRoutine } from "@/history/save-routine";
import { useSelfRead } from "@/history/use-self-read";
import { Glyph } from "@/iron/glyph";
import { IconButton, Pad, Screen } from "@/iron/kit";
import { Missing, Reading } from "@/iron/missing";
import { Brass, Num, SetToken } from "@/iron/parts";
import { useStage } from "@/iron/use-stage";
import { confirmAction, notify } from "@/settings/confirm";
import { Haptic } from "@/ui/haptic";
import { Text, themedStyles, useColors } from "@/ui/theme";
import { NotesInput, TitleInput, useDrafts } from "@/workout/components";
import { cleanNotes, workoutEdits } from "@/workout/edits";
import { setLabels } from "@/workout/logic";
import { setSession } from "@/workout/session";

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
  const { bottom } = useSafeAreaInsets();
  const c = useColors();
  const read = useCallback(
    (db: SqlDatabase) =>
      readSelfWorkoutDetail(db, { ownerId: app.ownerId, workoutId: id }),
    [app.ownerId, id],
  );
  const { data, error, nowMs, refresh } = useSelfRead(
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

  const pegs = useMemo(
    () =>
      data?.entries
        .map((e) =>
          e.sets
            .filter((s) => s.completedAt !== null)
            .map((s) => ({
              weightG: s.weightG,
              reps: s.reps,
              pr: s.prKinds.length > 0,
            })),
        )
        .filter((p) => p.length > 0),
    [data],
  );
  const scroll = useStage(
    usePile(data?.workout.finishedAt ? pegs : undefined, app.weightUnit, {
      drop: fresh === "1",
    }),
  );

  const goBack = () =>
    router.canGoBack() ? router.back() : router.replace("/history");
  if (data === undefined || left.current)
    return (
      <Screen onBack={goBack}>
        <Reading what="workout" error={error} onRetry={() => void refresh()} />
      </Screen>
    );
  if (data === null)
    return (
      <Screen onBack={goBack}>
        <Missing
          bare="fallen"
          title="This workout is gone"
          action="Back"
          onAction={goBack}
        />
      </Screen>
    );

  const { workout } = data;
  if (workout.finishedAt === null)
    return (
      <Screen onBack={goBack}>
        <Missing
          bare="bar"
          title="You're still training"
          action="Go to workout"
          onAction={() => {
            setSession({ parked: false });
            router.dismissTo("/");
          }}
        />
      </Screen>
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
        Haptic.confirm();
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
  // confirmAction, not Alert.alert: react-native-web's Alert does nothing.
  const remove = () =>
    void confirmAction({
      title: "Delete workout?",
      message: `${title}, ${countLabel(data.completedSetCount, "set")}`,
      confirm: "Delete",
      destructive: true,
    }).then((ok) => ok && deleteNow());

  const vs = data.vsLastTime;
  const unit = app.weightUnit;
  const muscles = muscleTags(data.primaryMuscles, 4);

  return (
    <Screen
      onBack={goBack}
      right={
        <>
          <IconButton
            glyph="rack"
            label="Save as routine"
            disabled={saving || deleting || data.completedSetCount === 0}
            onPress={saveAsRoutine}
          />
          <IconButton
            glyph="trash"
            label="Delete workout"
            tone="error"
            disabled={deleting || saving}
            onPress={remove}
          />
        </>
      }
    >
      <ScrollView
        {...scroll}
        contentContainerStyle={[styles.body, { paddingBottom: 40 + bottom }]}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.volume} pointerEvents="none">
          <Num
            value={compactVolume(data.totalVolumeG, unit)}
            label={[
              shortDateLabel(Date.parse(workout.startedAt), nowMs),
              durationLabel(data.durationMs),
            ]
              .filter(Boolean)
              .join("\u2003")}
            say={[
              `${compactVolume(data.totalVolumeG, unit)} lifted`,
              shortDateLabel(Date.parse(workout.startedAt), nowMs),
              durationLabel(data.durationMs),
            ]
              .filter(Boolean)
              .join(", ")}
            size={60}
          />
        </View>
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
        <View style={styles.nums}>
          <Num
            value={groupDigits(data.completedSetCount)}
            label={data.completedSetCount === 1 ? "set" : "sets"}
          />
          <Num value={groupDigits(data.totalCompletedReps)} label="reps" />
          {data.prCount > 0 && (
            <Num
              value={groupDigits(data.prCount)}
              label={data.prCount === 1 ? "PR" : "PRs"}
              brass
            />
          )}
        </View>
        {vs && (
          <View
            style={styles.vs}
            accessible
            accessibilityLabel={`Against ${vs.previousTitle.trim() || "last time"}: ${vsLastTimeItems(
              vs,
              unit,
            )
              .map((d) => `${d.label} ${d.value}`)
              .join(", ")}`}
          >
            <Glyph name="scale" size={26} color={c.muted} />
            {vsLastTimeItems(vs, unit)
              .filter((d) => d.label !== "Change")
              .map((d) => (
                <Text
                  key={d.label}
                  style={[styles.delta, d.trend <= 0 && styles.muted]}
                >
                  {d.value}
                  <Text style={styles.deltaLabel}>
                    {d.label === "Volume" ? "" : ` ${d.label.toLowerCase()}`}
                  </Text>
                </Text>
              ))}
          </View>
        )}
        {muscles.length > 0 && (
          <Text style={styles.muscles}>{muscles.join("\u2003")}</Text>
        )}
        {groupSupersets(data.entries, (e) => e.supersetGroup).map((group) => {
          const cards = group.items.map((entry) => (
            <Entry
              key={entry.id}
              entry={entry}
              name={
                entry.exerciseName ??
                data.customExerciseNames[entry.exerciseId] ??
                "Unknown exercise"
              }
              unit={unit}
              onOpen={() =>
                router.push({
                  pathname: "/exercises/[id]",
                  params: { id: entry.exerciseId },
                })
              }
            />
          ));
          if (group.supersetGroup === null) return cards;
          return (
            <View
              key={`superset-${group.items[0]?.id}`}
              style={styles.superset}
            >
              <View
                style={styles.brace}
                accessible
                accessibilityLabel="Superset"
              />
              {cards}
            </View>
          );
        })}
        <NotesInput
          value={workout.notes ?? ""}
          placeholder="Notes"
          label="Workout notes"
          drafts={drafts}
          onCommit={(text) =>
            write((tx) =>
              edits.meta(tx, workout.id, { notes: cleanNotes(text) }),
            )
          }
        />
        {fresh === "1" && (
          <Pad
            kind="iron"
            tall
            glyph="check"
            accessibilityLabel="Done"
            onPress={() => router.dismissTo("/")}
          />
        )}
      </ScrollView>
    </Screen>
  );
}

function Entry({
  entry,
  name,
  unit,
  onOpen,
}: {
  entry: SelfWorkoutDetailEntry;
  name: string;
  unit: WeightUnit;
  onOpen: () => void;
}) {
  const styles = useStyles();
  const c = useColors();
  const labels = setLabels(entry.sets.map((s) => s.type));
  const notes = noteText(entry.notes);
  const who = [
    ...new Map(
      entry.sets
        .flatMap((s) => s.reactions)
        .map((r) => [r.displayName ?? "", r]),
    ).values(),
  ];
  return (
    <View style={styles.entry}>
      <Pressable
        onPress={onOpen}
        accessibilityRole="button"
        accessibilityLabel={name}
        accessibilityHint="Shows its progress"
        style={styles.entryHead}
      >
        <Text style={styles.name} numberOfLines={2}>
          {name}
        </Text>
        <Brass count={entry.sets.filter((s) => s.prKinds.length > 0).length} />
      </Pressable>
      {notes && <Text style={styles.note}>{notes}</Text>}
      <View style={styles.sets}>
        {entry.sets.map((set, i) => (
          <SetToken
            key={set.id}
            set={set}
            unit={unit}
            letter={labels[i] ?? "Set"}
            pr={set.prKinds.length > 0}
            prLabel={set.prKinds.map(prPillLabel).join(" + ")}
            rpe={rpeLabel(set.rpe)}
          />
        ))}
      </View>
      {who.length > 0 && (
        <View
          style={styles.rung}
          accessible
          accessibilityLabel={`${reactorNames(who)} rang the bell`}
        >
          <Glyph name="bell" size={20} color={c.brass} />
          <Text style={styles.rungText}>{reactorNames(who)}</Text>
        </View>
      )}
    </View>
  );
}

const useStyles = themedStyles((c) => ({
  body: { paddingHorizontal: 20, gap: 16 },
  // The pile stands here, on the stage behind.
  volume: { height: PILE_HEIGHT },
  nums: { flexDirection: "row", gap: 34 },
  vs: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 16 },
  delta: { fontSize: 24, fontWeight: "800" },
  deltaLabel: { fontSize: 17, color: c.muted },
  muted: { color: c.muted },
  muscles: { fontSize: 19, color: c.muted },
  entry: { gap: 8, marginTop: 6 },
  entryHead: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    minHeight: 44,
  },
  name: { flex: 1, fontSize: 24, lineHeight: 27 },
  note: { fontSize: 18, color: c.muted },
  sets: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  rung: { flexDirection: "row", alignItems: "center", gap: 6 },
  rungText: { fontSize: 18, color: c.brass },
  superset: { paddingLeft: 17, gap: 8 },
  brace: {
    position: "absolute",
    left: 0,
    top: 0,
    bottom: 0,
    width: 5,
    backgroundColor: c.text,
  },
}));
