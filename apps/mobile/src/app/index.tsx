import {
  type ExerciseItem,
  formatWeight,
  RepsMissingError,
  type RestTimer,
  resolveExercise,
  restSecondsAfter,
  type SyncStoreTx,
  startRest,
  type Uuid,
} from "@lite/core";
import { Link, Stack, useFocusEffect, useRouter } from "expo-router";
import { useCallback, useEffect, useState } from "react";
import { Alert, Pressable, ScrollView, View } from "react-native";
import { type AppStore, useAppStore } from "@/data/app-store";
import { exerciseSubtitle } from "@/exercises/logic";
import { useExerciseCatalog } from "@/exercises/use-exercise-catalog";
import { cycleChangedRows } from "@/sync/sync-loop";
import { Haptic } from "@/ui/haptic";
import { NumberStepper } from "@/ui/number-stepper";
import { Text, themedStyles } from "@/ui/theme";
import { hintFor, progress, setLabels, type WeightReps } from "@/workout/logic";
import {
  type EntryView,
  readActiveWorkout,
  type SetRow,
  type WorkoutView,
} from "@/workout/read-workout";
import { RestBar } from "@/workout/rest-bar";
import { WorkoutFinishedError } from "@/workout/set-actions";

const now = () => new Date().toISOString();

/** The workout screen: log sets against last time's values (docs/UI.md, "The set row"). */
export default function WorkoutScreen() {
  const styles = useStyles();
  const app = useAppStore();
  const [view, setView] = useState<WorkoutView | null | undefined>(undefined);
  const [editing, setEditing] = useState<Uuid | null>(null);
  const router = useRouter();
  const catalog = useExerciseCatalog();
  // shortcut: the rest timer lives in memory, so restarting the app drops it. Persist endsAt if that matters on a phone.
  const [rest, setRest] = useState<RestTimer | null>(null);

  const refresh = useCallback(
    () =>
      app.store.read((db) => readActiveWorkout(db, app.ownerId)).then(setView),
    [app],
  );
  // Read on focus, since the picker adds exercises from its own screen.
  useFocusEffect(
    useCallback(() => {
      void refresh();
    }, [refresh]),
  );
  // And after every sync cycle, so a workout pulled from another device shows.
  useEffect(
    () =>
      app.sync.engine.subscribe((e) => {
        // The write path already re-read its own change.
        if (cycleChangedRows(e)) void refresh();
      }),
    [app, refresh],
  );

  // Every write goes through one store transaction, marks sync dirty, then the screen re-reads. Resolves false if the save failed.
  const write = (fn: (tx: SyncStoreTx) => Promise<unknown>) =>
    app.store
      .transaction(fn)
      .then(() => app.sync.trigger("local_write"))
      .then(refresh)
      .then(
        () => true,
        (e: unknown) => {
          // A tap queued behind Finish. The finish already re-read the screen.
          if (e instanceof WorkoutFinishedError) return false;
          if (e instanceof RepsMissingError) {
            Alert.alert("Add reps first", "Enter the reps, then tick the set.");
            return false;
          }
          Alert.alert("Couldn't save", String(e));
          return false;
        },
      );

  // Wait for the catalog too, or a custom exercise would show as
  // "Unknown exercise" with barbell steps until its read lands.
  if (view === undefined || !catalog.ready) return null;
  if (view === null) {
    return (
      <View style={styles.screen}>
        <Stack.Screen
          options={{ title: "Lite", headerRight: renderFriendsLink }}
        />
        <Button
          label="Start workout"
          onPress={() => {
            void write((tx) =>
              app.actions.startWorkout(tx, app.ownerId, app.newId(), now()),
            );
          }}
        />
        <Button label="Exercises" onPress={() => router.push("/exercises")} />
        {__DEV__ && (
          <Link href="/dev/stepper">
            <Text style={styles.link}>Try the NumberStepper</Text>
          </Link>
        )}
      </View>
    );
  }

  const p = progress(view.entries);
  const workoutId = view.id;

  function finish() {
    const go = () =>
      void write((tx) => app.actions.finishWorkout(tx, workoutId, now())).then(
        (saved) => saved && setRest(null),
      );
    if (p.toDrop === 0) return void go();
    Alert.alert(
      "Finish workout?",
      `Finish and drop ${p.toDrop} ${p.toDrop === 1 ? "set" : "sets"} you didn't do?`,
      [
        { text: "Cancel", style: "cancel" },
        { text: "Finish", style: "destructive", onPress: go },
      ],
    );
  }

  return (
    <>
      <ScrollView contentContainerStyle={styles.screen}>
        <Stack.Screen
          options={{ title: "Workout", headerRight: renderFriendsLink }}
        />
        {/* shortcut: plain text count. The Material 3 Expressive wavy indicator needs @expo/ui, which the app doesn't have yet. */}
        <Text style={styles.count}>
          {p.done}/{p.total} sets
        </Text>
        {view.entries.map((entry) => (
          <Entry
            key={entry.id}
            app={app}
            entry={entry}
            exercise={resolveExercise(entry.exerciseId, catalog.customById)}
            onOpenExercise={() =>
              router.push({
                pathname: "/exercises/[id]",
                params: { id: entry.exerciseId },
              })
            }
            currentSetId={p.currentSetId}
            editing={editing}
            setEditing={setEditing}
            write={write}
            onSetDone={(s) =>
              setRest(s === null ? null : startRest(Date.now(), s))
            }
          />
        ))}
        <Button
          label="Add exercise"
          onPress={() =>
            router.push({
              pathname: "/exercises",
              params: { workoutId },
            })
          }
        />
        <Button label="Finish" onPress={finish} />
      </ScrollView>
      <RestBar timer={rest} onChange={setRest} />
    </>
  );
}

/**
 * React Navigation calls `headerRight` as a plain function, not as a
 * component, so FriendsLink's hooks must run inside its own element. Passing
 * FriendsLink directly put them in the navigator's render and crashed with
 * "Rendered more hooks than during the previous render".
 */
const renderFriendsLink = () => <FriendsLink />;

/** In the header, so Friends stays one tap away during a workout too. */
function FriendsLink() {
  const styles = useStyles();
  return (
    <Link href="/friends">
      <Text style={styles.link}>Friends</Text>
    </Link>
  );
}

function Entry(props: {
  app: AppStore;
  entry: EntryView;
  /** Null for an id this app doesn't know, like a library exercise from a newer app. */
  exercise: ExerciseItem | null;
  onOpenExercise(): void;
  currentSetId: Uuid | null;
  editing: Uuid | null;
  setEditing(id: Uuid | null): void;
  write(fn: (tx: SyncStoreTx) => Promise<unknown>): Promise<boolean>;
  /** A set was saved as done. `restSeconds` is null when no rest follows it. */
  onSetDone(restSeconds: number | null): void;
}) {
  const styles = useStyles();
  const { app, entry, write } = props;
  const types = entry.sets.map((s) => s.type);
  const { exercise } = props;
  const labels = setLabels(types);
  const name = exercise?.name ?? "Unknown exercise";
  const subtitle = exercise ? exerciseSubtitle(exercise) : "";
  return (
    <View style={styles.entry}>
      <Pressable
        onPress={props.onOpenExercise}
        accessibilityRole="button"
        accessibilityLabel={name}
        accessibilityHint="Shows the exercise's muscles and instructions"
        style={({ pressed }) => [
          styles.exerciseHead,
          pressed && styles.pressed,
        ]}
      >
        <Text style={styles.exercise}>{name}</Text>
        {subtitle.length > 0 && (
          <Text style={styles.exerciseMeta}>{subtitle}</Text>
        )}
      </Pressable>
      {entry.sets.map((set, i) => (
        <SetRowView
          key={set.id}
          app={app}
          set={set}
          label={labels[i] ?? ""}
          hint={hintFor(i, entry.lastTime)}
          equipment={exercise?.equipment ?? null}
          current={set.id === props.currentSetId}
          open={set.id === props.editing}
          onToggleOpen={() =>
            props.setEditing(set.id === props.editing ? null : set.id)
          }
          write={write}
          onDone={() =>
            props.onSetDone(restSecondsAfter(types, i, entry.restSeconds))
          }
        />
      ))}
      <Button
        label="Add set"
        onPress={() =>
          write((tx) => app.actions.addSet(tx, entry.id, app.newId()))
        }
      />
    </View>
  );
}

function SetRowView(props: {
  app: AppStore;
  set: SetRow;
  label: string;
  hint: WeightReps | null;
  equipment: string | null;
  current: boolean;
  open: boolean;
  onToggleOpen(): void;
  write(fn: (tx: SyncStoreTx) => Promise<unknown>): Promise<boolean>;
  onDone(): void;
}) {
  const styles = useStyles();
  const { app, set, hint, write } = props;
  const done = set.completedAt !== null;
  const reps = set.reps ?? hint?.reps ?? 0;

  async function check() {
    if (done) {
      await write((tx) => app.actions.uncompleteSet(tx, set.id));
      return;
    }
    if (await write((tx) => app.actions.completeSet(tx, set.id, now()))) {
      Haptic.confirm();
      props.onDone();
    }
  }

  return (
    <View
      style={[
        styles.row,
        done ? styles.done : props.current ? styles.current : null,
      ]}
    >
      <View style={styles.rowLine}>
        <Text style={styles.label}>{props.label}</Text>
        <Pressable
          style={styles.fields}
          onPress={props.onToggleOpen}
          accessibilityRole="button"
          accessibilityLabel="Edit weight and reps"
        >
          <Field
            value={set.weightG}
            hint={hint?.weightG}
            format={(g) => formatWeight(g, app.weightUnit)}
          />
          <Field
            value={set.reps}
            hint={hint?.reps}
            format={(r) => `${r} reps`}
          />
        </Pressable>
        <Pressable
          style={[styles.check, done && styles.checkDone]}
          onPress={() => void check()}
          accessibilityRole="checkbox"
          accessibilityState={{ checked: done }}
          accessibilityLabel={`Set ${props.label} done`}
        >
          <Text style={styles.checkText}>✓</Text>
        </Pressable>
      </View>
      {props.open && (
        <View style={styles.editor}>
          <NumberStepper
            valueGrams={set.weightG ?? hint?.weightG ?? 0}
            equipment={props.equipment}
            unit={app.weightUnit}
            lastTimeGrams={hint?.weightG ?? null}
            onCommit={(weightG) =>
              void write((tx) => app.actions.setWeight(tx, set.id, weightG))
            }
          />
          {/* shortcut: NumberStepper is weight-only (grams, unit pad), so reps get plain − and + buttons. Generalize the stepper if reps need drag. */}
          <View style={styles.reps}>
            <Button
              label="−"
              onPress={() => {
                Haptic.tick();
                void write((tx) =>
                  app.actions.addReps(tx, set.id, -1, hint?.reps ?? 0),
                );
              }}
            />
            <Text style={styles.repsValue}>{reps} reps</Text>
            <Button
              label="+"
              onPress={() => {
                Haptic.tick();
                void write((tx) =>
                  app.actions.addReps(tx, set.id, 1, hint?.reps ?? 0),
                );
              }}
            />
          </View>
        </View>
      )}
    </View>
  );
}

/** A logged value, or last time's value greyed out when the field is empty. */
function Field(props: {
  value: number | null;
  hint: number | null | undefined;
  format(n: number): string;
}) {
  const styles = useStyles();
  if (props.value !== null)
    return <Text style={styles.field}>{props.format(props.value)}</Text>;
  return (
    <Text style={[styles.field, styles.hint]}>
      {props.hint != null ? props.format(props.hint) : "–"}
    </Text>
  );
}

function Button(props: { label: string; onPress(): void }) {
  const styles = useStyles();
  return (
    <Pressable
      style={styles.button}
      onPress={props.onPress}
      accessibilityRole="button"
    >
      <Text style={styles.buttonText}>{props.label}</Text>
    </Pressable>
  );
}

const useStyles = themedStyles((c) => ({
  screen: { padding: 16, gap: 16 },
  link: { color: c.primary, fontSize: 16 },
  count: { fontSize: 18, fontWeight: "600" },
  entry: { gap: 4 },
  exerciseHead: { paddingVertical: 4, gap: 2 },
  pressed: { opacity: 0.6 },
  exercise: { fontSize: 18, fontWeight: "600" },
  exerciseMeta: { fontSize: 13, color: c.muted },
  row: { borderRadius: 12, paddingHorizontal: 12, paddingVertical: 8 },
  rowLine: { flexDirection: "row", alignItems: "center", gap: 12 },
  current: { backgroundColor: c.surface },
  // The done colour marks done rows and nothing else (docs/UI.md).
  done: { backgroundColor: c.done },
  label: { width: 32, fontSize: 16, fontWeight: "600", textAlign: "center" },
  fields: {
    flex: 1,
    flexDirection: "row",
    gap: 16,
    minHeight: 48,
    alignItems: "center",
  },
  field: { fontSize: 18 },
  hint: { color: c.muted },
  check: {
    width: 48,
    height: 48,
    borderRadius: 24,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 2,
    borderColor: c.muted,
  },
  checkDone: { borderColor: c.success },
  checkText: { fontSize: 22 },
  editor: { gap: 12, paddingTop: 12 },
  reps: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 16,
  },
  repsValue: { fontSize: 24, minWidth: 96, textAlign: "center" },
  button: {
    minHeight: 48,
    paddingHorizontal: 16,
    borderRadius: 24,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: c.secondary,
  },
  buttonText: { fontSize: 16 },
}));
