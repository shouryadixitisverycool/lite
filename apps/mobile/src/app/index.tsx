import {
  type ExerciseItem,
  formatWeight,
  gramsToUnit,
  type RestTimer,
  resolveExercise,
  restSecondsAfter,
  type SyncStoreTx,
  startRest,
  type Uuid,
  unitToGrams,
} from "@lite/core";
import { Link, Stack, useFocusEffect, useRouter } from "expo-router";
import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { Alert, Modal, Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { type AppStore, useAppStore } from "@/data/app-store";
import { useExerciseCatalog } from "@/exercises/use-exercise-catalog";
import { cycleChangedRows } from "@/sync/sync-loop";
import { Button } from "@/ui/button";
import { Haptic } from "@/ui/haptic";
import { NumberPad } from "@/ui/number-pad";
import { NumberStepper } from "@/ui/number-stepper";
import { MAX_GRAMS, typedWeight } from "@/ui/stepper-controller";
import { type PadState, padPress } from "@/ui/stepper-logic";
import { Text, themedStyles } from "@/ui/theme";
import { Barbell } from "@/workout/barbell";
import {
  deckTarget,
  type Focus,
  hintFor,
  lastTimeLabel,
  progress,
  repWindow,
  setLabels,
  type WeightReps,
} from "@/workout/logic";
import { PrMark } from "@/workout/pr-mark";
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
  // The exercise or set the user picked. Null follows the current set.
  const [focus, setFocus] = useState<Focus>(null);
  // Set by sync events: a backoff or block means the outbox can't drain.
  // The deck's number pad covers the rest strip, which stays mounted under it.
  const [padOpen, setPadOpen] = useState(false);
  const [confirming, setConfirming] = useState(false);
  // A second tap on the closing sheet would push a second summary.
  const finishing = useRef(false);
  const [offline, setOffline] = useState(() =>
    ["backoff", "blocked"].includes(app.sync.engine.getState().status),
  );
  useMinuteTick();
  const insets = useSafeAreaInsets();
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
        // Re-read when the offline line could change. The write path already re-read its own change.
        if (e.type === "cycle_backoff" || e.type === "blocked") {
          setOffline(true);
          void refresh();
        } else if (e.type === "cycle_succeeded") {
          setOffline(false);
          if (cycleChangedRows(e)) void refresh();
        }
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
          // Options merge, so undo the workout screen's hidden header after Finish.
          options={{
            title: "Lite",
            headerShown: true,
            headerRight: renderFriendsLink,
          }}
        />
        <Button
          label="Start workout"
          kind="primary"
          onPress={() => {
            void write((tx) =>
              app.actions.startWorkout(tx, app.ownerId, app.newId(), now()),
            );
          }}
        />
        <Button label="Exercises" onPress={() => router.push("/exercises")} />
        {/* Stage 5 moves this under Recent (spec call 24). */}
        <Button
          label="All workouts"
          kind="plain"
          onPress={() => router.push("/history")}
        />
        <Link href="/dev/stepper">
          <Text style={styles.link}>Try the NumberStepper</Text>
        </Link>
      </View>
    );
  }

  const p = progress(view.entries);
  const workoutId = view.id;
  const target = deckTarget(view.entries, focus, p.currentSetId);
  const minutes = Math.max(
    0,
    Math.floor((Date.now() - view.startedAtMs) / 60_000),
  );
  const notSynced =
    offline && view.unsynced > 0 ? `, ${view.unsynced} not synced yet` : "";

  // Finish deletes the planned sets, then shows the summary (spec, "Finish").
  function finish() {
    if (finishing.current) return;
    finishing.current = true;
    setConfirming(false);
    void write((tx) => app.actions.finishWorkout(tx, workoutId, now())).then(
      (saved) => {
        if (!saved) {
          finishing.current = false;
          return;
        }
        setRest(null);
        router.push({
          pathname: "/summary/[id]",
          params: { id: workoutId, done: "1" },
        });
      },
    );
  }

  const deckEntry = view.entries.find((e) => e.id === target.entryId);
  const deckIndex =
    deckEntry?.sets.findIndex((s) => s.id === target.setId) ?? -1;
  const deckSet = deckEntry?.sets[deckIndex];
  const deckExercise = deckEntry
    ? resolveExercise(deckEntry.exerciseId, catalog.customById)
    : null;

  // Logs or unlogs a set. Logging starts its rest; from the deck it also moves the deck on.
  async function toggle(entry: EntryView, set: SetRow, fromDeck: boolean) {
    if (set.completedAt !== null) {
      await write((tx) => app.actions.uncompleteSet(tx, set.id));
      return;
    }
    if (!(await write((tx) => app.actions.completeSet(tx, set.id, now()))))
      return;
    Haptic.confirm();
    const i = entry.sets.indexOf(set);
    const s = restSecondsAfter(
      entry.sets.map((x) => x.type),
      i,
      entry.restSeconds,
    );
    setRest(s === null ? null : startRest(Date.now(), s));
    if (fromDeck) setFocus((f) => f && { entryId: f.entryId, setId: null });
  }

  return (
    <View style={[styles.workout, { paddingTop: insets.top }]}>
      <Stack.Screen options={{ headerShown: false }} />
      <View style={styles.header}>
        <View style={styles.grow}>
          <Text role="title">{view.title}</Text>
          <Text role="small">
            {minutes} min, {p.done} of {p.total} sets{notSynced}
          </Text>
        </View>
        <Button
          label="Friends"
          kind="plain"
          onPress={() => router.push("/friends")}
        />
        <Button
          label="Finish"
          onPress={() => {
            finishing.current = false;
            setConfirming(true);
          }}
        />
      </View>
      <FinishSheet
        visible={confirming}
        title={view.title}
        toDrop={p.toDrop}
        onFinish={finish}
        onCancel={() => setConfirming(false)}
      />
      <ScrollView style={styles.grow} contentContainerStyle={styles.list}>
        {view.entries.map((entry) => {
          const exercise = resolveExercise(
            entry.exerciseId,
            catalog.customById,
          );
          return entry.id === target.entryId ? (
            <OpenEntry
              key={entry.id}
              app={app}
              entry={entry}
              exercise={exercise}
              deckSetId={target.setId}
              onOpenExercise={() =>
                router.push({
                  pathname: "/exercises/[id]",
                  params: { id: entry.exerciseId },
                })
              }
              onPick={(setId) => setFocus({ entryId: entry.id, setId })}
              onToggle={(set) => void toggle(entry, set, false)}
              onAddSet={() => {
                const setId = app.newId();
                // The deck moves to the new set once it's saved (spec, "Add set").
                void write((tx) =>
                  app.actions.addSet(tx, entry.id, setId),
                ).then(
                  (saved) => saved && setFocus({ entryId: entry.id, setId }),
                );
              }}
            />
          ) : (
            <ClosedEntry
              key={entry.id}
              app={app}
              entry={entry}
              exercise={exercise}
              onOpen={() =>
                setFocus({
                  entryId: entry.id,
                  setId:
                    entry.sets.find((s) => s.completedAt === null)?.id ??
                    entry.sets.at(-1)?.id ??
                    null,
                })
              }
            />
          );
        })}
        <View style={styles.addExercise}>
          <Button
            label="Add exercise"
            kind="plain"
            onPress={() =>
              router.push({ pathname: "/exercises", params: { workoutId } })
            }
          />
        </View>
      </ScrollView>
      <View style={[styles.deck, { paddingBottom: insets.bottom }]}>
        {deckEntry && deckSet && (
          <Deck
            key={deckSet.id}
            app={app}
            entry={deckEntry}
            set={deckSet}
            hint={hintFor(deckIndex, deckEntry.lastTime, deckEntry.sets)}
            equipment={deckExercise?.equipment ?? null}
            write={write}
            onToggle={() => void toggle(deckEntry, deckSet, true)}
            onPadOpen={setPadOpen}
          />
        )}
        {/* Outside the keyed deck: a remount would hide the lock-screen rest notification. */}
        <View style={padOpen && styles.hidden}>
          <RestBar timer={rest} onChange={setRest} />
        </View>
      </View>
    </View>
  );
}

/** The bottom sheet Finish opens, with how many planned sets it drops. Tapping outside keeps going. */
function FinishSheet(props: {
  visible: boolean;
  title: string;
  toDrop: number;
  onFinish(): void;
  onCancel(): void;
}) {
  const styles = useStyles();
  const insets = useSafeAreaInsets();
  const n = props.toDrop;
  return (
    <Modal
      visible={props.visible}
      transparent
      animationType="slide"
      onRequestClose={props.onCancel}
    >
      <Pressable
        style={styles.scrim}
        onPress={props.onCancel}
        accessibilityLabel="Keep going"
      />
      <View
        testID="finish-sheet"
        style={[styles.sheet, { paddingBottom: insets.bottom + 8 }]}
      >
        <Text role="title">Finish {props.title}?</Text>
        {n > 0 && (
          <Text style={styles.sheetLine}>
            {n === 1
              ? "1 planned set wasn't done and will be dropped."
              : `${n} planned sets weren't done and will be dropped.`}
          </Text>
        )}
        <View style={styles.sheetButtons}>
          <Button label="Finish" kind="primary" onPress={props.onFinish} />
          <Button label="Keep going" kind="plain" onPress={props.onCancel} />
        </View>
      </View>
    </Modal>
  );
}

/** Re-renders every 30 s, so the header's minutes stay current. */
function useMinuteTick() {
  const [, tick] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    const id = setInterval(tick, 30_000);
    return () => clearInterval(id);
  }, []);
}

/**
 * React Navigation calls `headerRight` as a plain function, not as a
 * component, so FriendsLink's hooks must run inside its own element. Passing
 * FriendsLink directly put them in the navigator's render and crashed with
 * "Rendered more hooks than during the previous render".
 */
const renderFriendsLink = () => <FriendsLink />;

/** In the home header. The workout screen has its own Friends button. */
function FriendsLink() {
  const styles = useStyles();
  return (
    <Link href="/friends">
      <Text style={styles.link}>Friends</Text>
    </Link>
  );
}

/** A set cell's number: logged reps, or the hint's in `faint`. */
const cellReps = (set: SetRow, hint: WeightReps | null) =>
  set.reps ?? hint?.reps ?? null;

/** An exercise that isn't open: one line with its weight and a cell per set. Tapping opens it. */
function ClosedEntry(props: {
  app: AppStore;
  entry: EntryView;
  exercise: ExerciseItem | null;
  onOpen(): void;
}) {
  const styles = useStyles();
  const { entry, app } = props;
  const name = props.exercise?.name ?? "Unknown exercise";
  const first = entry.sets[0];
  const weightG = first
    ? (first.weightG ?? hintFor(0, entry.lastTime, entry.sets)?.weightG ?? null)
    : null;
  const logged = entry.sets.filter((s) => s.completedAt !== null).length;
  return (
    <Pressable
      onPress={props.onOpen}
      accessibilityRole="button"
      accessibilityLabel={`${name}, ${logged} of ${entry.sets.length} sets logged`}
      style={({ pressed }) => [styles.closed, pressed && styles.pressed]}
    >
      <View style={styles.grow}>
        <Text style={styles.strong}>{name}</Text>
        {weightG !== null && (
          <Text role="small">{formatWeight(weightG, app.weightUnit)}</Text>
        )}
      </View>
      <View style={styles.cells}>
        {entry.sets.map((set, i) => {
          const done = set.completedAt !== null;
          return (
            <View
              key={set.id}
              style={[styles.cell, done ? styles.cellDone : styles.cellTodo]}
            >
              <Text
                style={[
                  styles.cellText,
                  done ? styles.onDone : styles.faintText,
                ]}
              >
                {cellReps(set, hintFor(i, entry.lastTime, entry.sets)) ?? ""}
              </Text>
            </View>
          );
        })}
      </View>
    </Pressable>
  );
}

/** The open exercise: its name, one row per set, and Add set. */
function OpenEntry(props: {
  app: AppStore;
  entry: EntryView;
  exercise: ExerciseItem | null;
  deckSetId: Uuid | null;
  onOpenExercise(): void;
  onPick(setId: Uuid): void;
  onToggle(set: SetRow): void;
  onAddSet(): void;
}) {
  const styles = useStyles();
  const { entry } = props;
  const labels = setLabels(entry.sets.map((s) => s.type));
  const name = props.exercise?.name ?? "Unknown exercise";
  const when =
    entry.lastTimeAtMs !== null
      ? lastTimeLabel(entry.lastTimeAtMs, Date.now())
      : null;
  return (
    <View style={styles.open}>
      <Pressable
        onPress={props.onOpenExercise}
        accessibilityRole="button"
        accessibilityLabel={name}
        accessibilityHint="Shows the exercise's muscles and instructions"
        style={({ pressed }) => [styles.openHead, pressed && styles.pressed]}
      >
        <Text role="heading">{name}</Text>
      </Pressable>
      {entry.sets.map((set, i) => (
        <SetRowView
          key={set.id}
          app={props.app}
          set={set}
          label={labels[i] ?? ""}
          hint={hintFor(i, entry.lastTime, entry.sets)}
          last={entry.lastTime[i] ?? null}
          when={when}
          inDeck={set.id === props.deckSetId}
          onPick={() => props.onPick(set.id)}
          onToggle={() => props.onToggle(set)}
        />
      ))}
      <View style={styles.addSet}>
        <Button label="Add set" kind="plain" onPress={props.onAddSet} />
      </View>
    </View>
  );
}

function SetRowView(props: {
  app: AppStore;
  set: SetRow;
  label: string;
  hint: WeightReps | null;
  /** Last time's set at this position, shown beside the row. */
  last: WeightReps | null;
  /** When last time was ("Sat"). */
  when: string | null;
  inDeck: boolean;
  onPick(): void;
  onToggle(): void;
}) {
  const styles = useStyles();
  const { app, set, hint, last } = props;
  const done = set.completedAt !== null;
  const own = set.weightG !== null || set.reps !== null;
  const value = valueText(
    set.weightG ?? hint?.weightG ?? null,
    set.reps ?? hint?.reps ?? null,
    app,
  );
  const lastText = last ? valueText(last.weightG, last.reps, app) : null;
  // A planned row whose hint equals last time would say it twice (spec call 13).
  const showLast =
    lastText !== null &&
    props.when !== null &&
    (done || own || lastText !== value);
  const pr = done && set.prKinds.length > 0;
  return (
    <View style={[styles.setRow, props.inDeck && styles.inDeck]}>
      <Pressable
        style={styles.rowMain}
        onPress={props.onPick}
        accessibilityRole="button"
        accessibilityLabel={`Set ${props.label}, ${value}${pr ? ", new best" : ""}`}
        accessibilityHint="Opens this set below"
      >
        <Text role="small" style={styles.setNumber}>
          {props.label}
        </Text>
        <Text role="value" style={[styles.value, !own && styles.faintValue]}>
          {value}
        </Text>
        {pr && (
          <View style={styles.prSpace}>
            <PrMark />
          </View>
        )}
        {showLast && (
          <Text role="small" numberOfLines={1} style={styles.grow}>
            {props.when} {lastText}
          </Text>
        )}
      </Pressable>
      <Pressable
        style={[styles.check, done ? styles.checkDone : styles.checkTodo]}
        onPress={props.onToggle}
        accessibilityRole="checkbox"
        accessibilityState={{ checked: done }}
        accessibilityLabel={`Set ${props.label} done`}
      >
        <Text style={[styles.checkText, done && styles.onDone]}>✓</Text>
      </Pressable>
    </View>
  );
}

/** "80 × 8", with dashes for a field nobody filled. */
function valueText(weightG: number | null, reps: number | null, app: AppStore) {
  const w =
    weightG === null ? "–" : String(gramsToUnit(weightG, app.weightUnit));
  return `${w} × ${reps ?? "–"}`;
}

type Field = "weight" | "reps";

/**
 * The pinned deck: the set being done, big, with the bar, the editor for the
 * selected field and the rest strip. The first tap on a number selects it, the
 * second opens the number pad in place of the editor and rest strip.
 */
function Deck(props: {
  app: AppStore;
  entry: EntryView;
  set: SetRow;
  hint: WeightReps | null;
  equipment: string | null;
  write(fn: (tx: SyncStoreTx) => Promise<unknown>): Promise<boolean>;
  onToggle(): void;
  /** Tells the screen to hide the rest strip while the pad is open. */
  onPadOpen(open: boolean): void;
}) {
  const styles = useStyles();
  const { app, set, hint, write } = props;
  const unit = app.weightUnit;
  const [field, setField] = useState<Field>("weight");
  const [pad, setPad] = useState<PadState | null>(null);
  const { onPadOpen } = props;
  const padShown = pad !== null;
  useEffect(() => {
    onPadOpen(padShown);
    return () => onPadOpen(false);
  }, [padShown, onPadOpen]);
  // The stepper's weight while dragging, before it commits.
  const [live, setLive] = useState<number | null>(null);
  const storedG = set.weightG ?? hint?.weightG ?? null;
  const reps = set.reps ?? hint?.reps ?? null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new stored weight ends the live preview
  useEffect(() => setLive(null), [storedG]);
  const weightG = live ?? storedG;
  const done = set.completedAt !== null;
  const shownWeight = weightG === null ? null : gramsToUnit(weightG, unit);

  const press = (f: Field) => {
    if (pad) {
      setPad(null);
      setField(f);
    } else if (f === field) {
      const start = f === "weight" ? shownWeight : reps;
      setPad({ draft: start === null ? "" : String(start), fresh: true });
    } else setField(f);
  };

  const draft = pad ? Number(pad.draft) : 0;
  const draftValid =
    pad !== null &&
    pad.draft !== "" &&
    pad.draft !== "." &&
    (field === "weight"
      ? draft <= gramsToUnit(MAX_GRAMS, unit)
      : Number.isInteger(draft) && draft <= 1000);

  function confirmPad() {
    setPad(null);
    if (field === "weight") {
      const typed = typedWeight(
        unitToGrams(draft, unit),
        storedG,
        hint?.weightG ?? null,
        unit,
      );
      if (!typed) return;
      if (typed.confirm) Haptic.confirm();
      void write((tx) => app.actions.setWeight(tx, set.id, typed.grams));
    } else {
      const base = hint?.reps ?? 0;
      void write((tx) =>
        app.actions.addReps(tx, set.id, draft - (set.reps ?? base), base),
      );
    }
  }

  const setReps = (n: number) => {
    Haptic.tick();
    const base = hint?.reps ?? 0;
    void write((tx) =>
      app.actions.addReps(tx, set.id, n - (set.reps ?? base), base),
    );
  };

  const shown = (f: Field, value: number | null) =>
    pad && field === f
      ? pad.draft || "0"
      : value === null
        ? "–"
        : String(value);
  const index = props.entry.sets.indexOf(set);

  return (
    <View>
      <View
        style={styles.marks}
        accessible
        accessibilityLabel={`Set ${index + 1} of ${props.entry.sets.length}`}
      >
        {props.entry.sets.map((s) => (
          <View
            key={s.id}
            style={[
              styles.mark,
              s.id === set.id
                ? styles.markHere
                : s.completedAt !== null && styles.markDone,
            ]}
          />
        ))}
      </View>
      <View style={styles.readout}>
        <Pressable
          onPress={() => press("weight")}
          accessibilityRole="button"
          accessibilityLabel={`Weight ${shown("weight", shownWeight)} ${unit}`}
          accessibilityHint={
            field === "weight" ? "Opens the number pad" : "Edits the weight"
          }
          style={[styles.field, field === "weight" && styles.fieldOn]}
        >
          <Text role="readout" style={styles.readoutText}>
            {shown("weight", shownWeight)}
          </Text>
        </Pressable>
        <Text style={styles.unit}>{unit}</Text>
        <Text style={styles.times}>×</Text>
        <Pressable
          onPress={() => press("reps")}
          accessibilityRole="button"
          accessibilityLabel={`${shown("reps", reps)} reps`}
          accessibilityHint={
            field === "reps" ? "Opens the number pad" : "Edits the reps"
          }
          style={[styles.field, field === "reps" && styles.fieldOn]}
        >
          <Text role="readout" style={styles.readoutText}>
            {shown("reps", reps)}
          </Text>
        </Pressable>
        <View style={styles.grow} />
        <Pressable
          style={[styles.bigCheck, done && styles.checkDone]}
          onPress={props.onToggle}
          accessibilityRole="checkbox"
          accessibilityState={{ checked: done }}
          accessibilityLabel="This set done"
        >
          <Text style={[styles.bigCheckText, done && styles.onDone]}>✓</Text>
        </Pressable>
      </View>
      {props.equipment === "barbell" && (
        <Barbell weight={shownWeight ?? 0} unit={unit} />
      )}
      {pad ? (
        <View style={styles.padWrap}>
          <NumberPad
            decimals={field === "weight"}
            doneDisabled={!draftValid}
            onKey={(k) => setPad((p) => p && padPress(p, k))}
            onDone={confirmPad}
          />
        </View>
      ) : (
        <View style={styles.editor}>
          {field === "weight" ? (
            <NumberStepper
              valueGrams={storedG ?? 0}
              equipment={props.equipment}
              unit={unit}
              lastTimeGrams={hint?.weightG ?? null}
              onChange={setLive}
              onOpenPad={() => press("weight")}
              onCommit={(g) =>
                void write((tx) => app.actions.setWeight(tx, set.id, g))
              }
            />
          ) : (
            <View style={styles.repStrip}>
              {repWindow(hint?.reps ?? reps ?? 8, reps).map((n) => (
                <Pressable
                  key={n}
                  style={[styles.rep, n === reps && styles.repOn]}
                  onPress={() => setReps(n)}
                  accessibilityRole="button"
                  accessibilityState={{ selected: n === reps }}
                  accessibilityLabel={`${n} reps`}
                >
                  <Text
                    style={[styles.repText, n === reps && styles.repTextOn]}
                  >
                    {n}
                  </Text>
                </Pressable>
              ))}
            </View>
          )}
        </View>
      )}
    </View>
  );
}

const useStyles = themedStyles((c, dark) => ({
  screen: { padding: 16, gap: 16 },
  link: { color: c.primary, fontSize: 16 },
  workout: { flex: 1, backgroundColor: c.background },
  hidden: { display: "none" },
  grow: { flex: 1, minWidth: 0 },
  pressed: { opacity: 0.6 },
  strong: { fontWeight: "600" },
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 16,
  },
  list: { paddingBottom: 8 },
  closed: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderColor: c.line,
  },
  cells: { flexDirection: "row", gap: 6 },
  cell: {
    width: 36,
    height: 36,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
  },
  // The done colour marks logged sets and nothing else (docs/UI.md).
  cellDone: { backgroundColor: c.done },
  cellTodo: dark
    ? { backgroundColor: c.secondary }
    : { borderWidth: 1.5, borderColor: c.line },
  cellText: { fontSize: 16, fontWeight: "600" },
  faintText: { color: c.faint },
  onDone: { color: c.onDone },
  open: { borderBottomWidth: 1, borderColor: c.line, paddingBottom: 8 },
  openHead: { paddingHorizontal: 16, paddingTop: 12, paddingBottom: 4 },
  setRow: {
    height: 52,
    flexDirection: "row",
    alignItems: "center",
    paddingRight: 16,
  },
  inDeck: {
    marginHorizontal: 12,
    paddingRight: 2,
    borderWidth: 2,
    borderColor: c.primary,
    borderRadius: 8,
  },
  rowMain: {
    flex: 1,
    alignSelf: "stretch",
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingLeft: 16,
  },
  setNumber: { width: 16 },
  value: { minWidth: 92 },
  faintValue: { color: c.faint, fontFamily: "Archivo-Regular" },
  prSpace: { marginLeft: -4 },
  scrim: { flex: 1, backgroundColor: "rgba(0,0,0,0.45)" },
  sheet: {
    backgroundColor: c.surface,
    borderTopLeftRadius: 16,
    borderTopRightRadius: 16,
    paddingHorizontal: 16,
    paddingTop: 24,
  },
  sheetLine: { color: c.muted, marginTop: 8 },
  sheetButtons: { marginTop: 24, gap: 4 },
  check: {
    width: 48,
    height: 48,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
  },
  checkTodo: dark
    ? { backgroundColor: c.secondary }
    : { borderWidth: 1.5, borderColor: c.line },
  checkDone: { backgroundColor: c.done },
  checkText: { fontSize: 22, color: c.faint },
  addSet: { paddingHorizontal: 8, alignItems: "flex-start" },
  addExercise: { padding: 8, alignItems: "flex-start" },
  deck: dark
    ? { backgroundColor: c.surface }
    : { backgroundColor: c.surface, borderTopWidth: 1, borderColor: c.line },
  marks: {
    flexDirection: "row",
    gap: 4,
    paddingHorizontal: 16,
    paddingTop: 14,
  },
  mark: { width: 20, height: 6, borderRadius: 3, backgroundColor: c.line },
  markDone: { backgroundColor: c.done },
  markHere: { backgroundColor: c.primary },
  readout: {
    flexDirection: "row",
    alignItems: "flex-end",
    gap: 6,
    paddingHorizontal: 16,
    paddingTop: 4,
  },
  field: {
    paddingBottom: 6,
    borderBottomWidth: 3,
    borderColor: "transparent",
  },
  fieldOn: { borderColor: c.primary },
  readoutText: { lineHeight: 84 },
  unit: { fontSize: 18, color: c.muted, paddingBottom: 14 },
  times: { fontSize: 28, color: c.muted, paddingBottom: 22 },
  bigCheck: {
    width: 64,
    height: 64,
    borderRadius: 8,
    marginBottom: 10,
    backgroundColor: c.primary,
    alignItems: "center",
    justifyContent: "center",
  },
  bigCheckText: { fontSize: 32, color: c.onPrimary },
  editor: { paddingHorizontal: 16, paddingTop: 8, paddingBottom: 16 },
  padWrap: { paddingTop: 8 },
  repStrip: { flexDirection: "row", gap: 8 },
  rep: {
    flex: 1,
    height: 56,
    borderRadius: 8,
    backgroundColor: c.secondary,
    alignItems: "center",
    justifyContent: "center",
  },
  repOn: { backgroundColor: c.primary },
  repText: { fontSize: 20, fontWeight: "600", color: c.muted },
  repTextOn: { color: c.onPrimary },
}));
