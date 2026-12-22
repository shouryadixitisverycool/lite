import {
  readSelfWorkoutDetail,
  type SelfWorkoutDetailEntry,
  type SqlDatabase,
  type WeightUnit,
} from "@lite/core";
import {
  Stack,
  useLocalSearchParams,
  useNavigation,
  useRouter,
} from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { useAppStore } from "@/data/app-store";
import { writeLocal } from "@/data/write";
import { Note, PrBadge, StatRow, Tag } from "@/friends/components";
import { durationLabel, setValueLabel } from "@/friends/logic";
import {
  countLabel,
  groupDigits,
  groupSupersets,
  muscleTags,
  noteText,
  rpeLabel,
  volumeLabel,
} from "@/friends/stats";
import { DeltaStrip } from "@/history/components";
import {
  longDateLabel,
  prBadgeLabel,
  reactorNames,
  shortDateLabel,
  vsLastTimeItems,
} from "@/history/logic";
import { useSaveAsRoutine } from "@/history/save-routine";
import { useSelfRead } from "@/history/use-self-read";
import { confirmAction, notify } from "@/settings/confirm";
import { Button } from "@/ui/button";
import { Haptic } from "@/ui/haptic";
import { Text, themedStyles } from "@/ui/theme";
import { NotesInput, TitleInput, useDrafts } from "@/workout/components";
import { cleanNotes, workoutEdits } from "@/workout/edits";
import { setLabels } from "@/workout/logic";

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
  const { id } = useLocalSearchParams<{ id: string }>();
  const read = useCallback(
    (db: SqlDatabase) =>
      readSelfWorkoutDetail(db, { ownerId: app.ownerId, workoutId: id }),
    [app.ownerId, id],
  );
  const { data, nowMs, refresh } = useSelfRead(read, "Couldn't load workout");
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
    router.canGoBack() ? router.back() : router.replace("/history");
  const header = <Stack.Screen options={{ title: "Workout" }} />;
  if (data === undefined || left.current) return header;

  if (data === null) {
    return (
      <View style={styles.screen}>
        {header}
        <View style={styles.card}>
          <Text style={styles.goneTitle}>This workout is gone</Text>
          <Text style={styles.muted}>
            It was deleted, maybe on another device.
          </Text>
          <View style={styles.goneAction}>
            <Button label="Back" kind="primary" onPress={goBack} />
          </View>
        </View>
      </View>
    );
  }

  const { workout } = data;
  if (workout.finishedAt === null) {
    return (
      <View style={styles.screen}>
        {header}
        <View style={styles.card}>
          <Text style={styles.goneTitle}>You're still training</Text>
          <Text style={styles.muted}>
            This workout is open. Finish it to see its summary here.
          </Text>
          <View style={styles.goneAction}>
            <Button
              label="Go to workout"
              kind="primary"
              onPress={() => router.dismissTo("/")}
            />
          </View>
        </View>
      </View>
    );
  }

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
      message: `"${title}" and its ${countLabel(data.completedSetCount, "set")} will be deleted, and PRs recomputed. You can't undo this.`,
      confirm: "Delete",
      destructive: true,
    }).then((ok) => ok && deleteNow());

  const vs = data.vsLastTime;
  const notes = workout.notes ?? "";

  return (
    <ScrollView
      contentContainerStyle={styles.screen}
      keyboardShouldPersistTaps="handled"
    >
      {header}
      <View style={styles.head}>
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
          {[
            longDateLabel(Date.parse(workout.startedAt)),
            durationLabel(data.durationMs),
          ]
            .filter(Boolean)
            .join(" · ")}
        </Text>
      </View>

      <View style={styles.card}>
        <StatRow
          stats={[
            {
              label: "Volume",
              value: volumeLabel(data.totalVolumeG, app.weightUnit),
            },
            { label: "Sets", value: groupDigits(data.completedSetCount) },
            { label: "Reps", value: groupDigits(data.totalCompletedReps) },
          ]}
        />
        <View style={styles.tags}>
          {data.prCount > 0 && (
            <Tag label={countLabel(data.prCount, "PR")} tone="pr" />
          )}
          {muscleTags(data.primaryMuscles, 4).map((m) => (
            <Tag key={m} label={m} />
          ))}
        </View>
      </View>

      {vs && (
        <View style={styles.card}>
          <Text style={styles.cardTitle} accessibilityRole="header">
            vs last time
          </Text>
          <Text style={styles.muted}>
            {[
              vs.matchedBy === "routine" ? "Same routine" : "Previous workout",
              vs.previousTitle.trim() || "Workout",
              shortDateLabel(Date.parse(vs.previousStartedAt), nowMs),
            ]
              .filter(Boolean)
              .join(" · ")}
          </Text>
          <DeltaStrip items={vsLastTimeItems(vs, app.weightUnit)} />
        </View>
      )}

      <NotesInput
        value={notes}
        placeholder="Add notes about this workout"
        label="Workout notes"
        drafts={drafts}
        onCommit={(text) =>
          write((tx) => edits.meta(tx, workout.id, { notes: cleanNotes(text) }))
        }
      />

      {groupSupersets(data.entries, (e) => e.supersetGroup).map((group) => {
        const cards = group.items.map((entry) => (
          <EntryCard
            key={entry.id}
            entry={entry}
            name={
              entry.exerciseName ??
              data.customExerciseNames[entry.exerciseId] ??
              "Unknown exercise"
            }
            unit={app.weightUnit}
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
          <View key={`superset-${group.items[0]?.id}`} style={styles.superset}>
            <Tag label="Superset" tone="accent" />
            {cards}
          </View>
        );
      })}

      <View style={styles.actions}>
        <Button
          label="Save as routine"
          busy={saving}
          disabled={deleting || data.completedSetCount === 0}
          onPress={saveAsRoutine}
        />
        <Button
          label="Delete workout"
          kind="danger"
          disabled={deleting || saving}
          onPress={remove}
        />
      </View>
    </ScrollView>
  );
}

function EntryCard({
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
  const labels = setLabels(entry.sets.map((s) => s.type));
  const notes = noteText(entry.notes);
  return (
    <View style={styles.card}>
      <Pressable
        onPress={onOpen}
        accessibilityRole="button"
        accessibilityLabel={name}
        accessibilityHint="Shows this exercise's progress"
        style={({ pressed }) => pressed && styles.pressed}
      >
        <Text style={styles.exercise}>{name}</Text>
      </Pressable>
      {notes && <Note text={notes} />}
      {entry.sets.map((set, i) => {
        const value = setValueLabel(set, unit);
        const rpe = rpeLabel(set.rpe);
        const who = reactorNames(set.reactions);
        return (
          <View key={set.id} style={styles.setBlock}>
            <View style={styles.setRow}>
              <View style={styles.setLabel}>
                <Text style={styles.setLabelText} numberOfLines={1}>
                  {labels[i] ?? "Set"}
                </Text>
              </View>
              <View style={styles.setBody}>
                <Text style={styles.setValue}>{value || "Done"}</Text>
                {rpe && <Text style={styles.rpe}>{rpe}</Text>}
                {set.prKinds.map((k) => (
                  <PrBadge key={k}>{prBadgeLabel(k)}</PrBadge>
                ))}
              </View>
            </View>
            {set.reactions.length > 0 && (
              <Text
                style={styles.reactions}
                accessibilityLabel={`${who} reacted to this set`}
              >
                👏 {who}
              </Text>
            )}
          </View>
        );
      })}
    </View>
  );
}

const useStyles = themedStyles((c) => ({
  screen: { padding: 16, gap: 12, paddingBottom: 40 },
  pressed: { opacity: 0.6 },
  muted: { fontSize: 14, color: c.muted },
  head: { gap: 4, paddingHorizontal: 4 },
  meta: { fontSize: 14, color: c.muted },
  card: {
    borderRadius: 16,
    padding: 16,
    gap: 10,
    backgroundColor: c.surface,
  },
  cardTitle: { fontSize: 17, fontWeight: "700" },
  tags: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  goneTitle: { fontSize: 18, fontWeight: "700" },
  goneAction: { marginTop: 8, alignItems: "flex-start" },
  exercise: { fontSize: 17, fontWeight: "700", color: c.primary },
  setBlock: { gap: 2 },
  setRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: 36,
  },
  setLabel: {
    width: 28,
    height: 28,
    borderRadius: 14,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: c.secondary,
  },
  setLabelText: { fontSize: 13, fontWeight: "700" },
  setBody: {
    flex: 1,
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 6,
  },
  setValue: { fontSize: 16, fontVariant: ["tabular-nums"] },
  rpe: { fontSize: 13, fontWeight: "600", color: c.muted },
  reactions: { fontSize: 13, color: c.muted, marginLeft: 40 },
  superset: {
    gap: 8,
    borderLeftWidth: 3,
    borderLeftColor: c.primary,
    paddingLeft: 10,
  },
  actions: { gap: 6, marginTop: 8 },
}));
