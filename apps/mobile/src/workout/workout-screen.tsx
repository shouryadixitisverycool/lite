import {
  DEFAULT_REST_SECONDS,
  type ExerciseItem,
  epley1RM,
  formatWeight,
  type PrKind,
  RepsMissingError,
  type RestTimer,
  resolveExercise,
  restSecondsAfter,
  type SetType,
  type SyncStoreTx,
  startRest,
  type Uuid,
} from "@lite/core";
import { Link, Stack, useNavigation, useRouter } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { type AppStore, useAppStore } from "@/data/app-store";
import { exerciseSubtitle } from "@/exercises/logic";
import type { ExerciseCatalog } from "@/exercises/use-exercise-catalog";
import { PrBadge } from "@/friends/components";
import { setValueLabel } from "@/friends/logic";
import { countLabel, oneRmLabel, volumeLabel } from "@/friends/stats";
import {
  type KnownSetType,
  moveEntry,
  nextSetType,
  prBadgeLabel,
  prBannerTitle,
  prPillLabel,
  REST_OPTIONS,
  restLabel,
  SET_TYPE_HINTS,
  SET_TYPE_LABELS,
  SET_TYPES,
} from "@/history/logic";
import { confirmAction, notify } from "@/settings/confirm";
import { Button } from "@/ui/button";
import { Haptic } from "@/ui/haptic";
import { NumberStepper } from "@/ui/number-stepper";
import { Text, themedStyles } from "@/ui/theme";
import {
  ActionSheet,
  type Drafts,
  NotesInput,
  PrBanner,
  type SheetAction,
  TitleInput,
  useDrafts,
  WorkoutClock,
} from "./components";
import { cleanNotes, workoutEdits } from "./edits";
import { hintFor, progress, setLabels, type WeightReps } from "./logic";
import type { EntryView, SetRow, WorkoutView } from "./read-workout";
import { RestBar } from "./rest-bar";
import { WorkoutFinishedError } from "./set-actions";

const now = () => new Date().toISOString();

/** How long the PR banner stays before it tucks itself away. */
const PR_BANNER_MS = 6000;

type Write = (fn: (tx: SyncStoreTx) => Promise<unknown>) => Promise<boolean>;

type SheetState =
  | { kind: "workout" }
  | { kind: "entry"; entryId: Uuid }
  | { kind: "rest"; entryId: Uuid }
  | { kind: "set"; entryId: Uuid; setId: Uuid }
  | null;

interface PrMoment {
  setId: Uuid;
  exerciseId: Uuid;
  kinds: PrKind[];
  /** Bumps on every PR, so a second PR restarts the banner's timer. */
  seq: number;
}

/**
 * The workout screen: log sets against last time's values (docs/UI.md, "The
 * set row"), edit the workout as you go, and celebrate PRs the moment they
 * land.
 */
export function WorkoutScreen({
  view,
  refresh,
  catalog,
}: {
  view: WorkoutView;
  refresh: () => Promise<void>;
  catalog: Pick<ExerciseCatalog, "customById">;
}) {
  const styles = useStyles();
  const app = useAppStore();
  const router = useRouter();
  const navigation = useNavigation();
  const edits = workoutEdits(app);
  const [editing, setEditing] = useState<Uuid | null>(null);
  const [sheet, setSheet] = useState<SheetState>(null);
  // The entry whose note field is open, and a counter that focuses it.
  const [noteFor, setNoteFor] = useState<{ entryId: Uuid; n: number } | null>(
    null,
  );
  // Bumped to open and focus the workout notes field.
  const [notesFocus, setNotesFocus] = useState(0);
  const drafts = useDrafts();
  // Set synchronously, so a second Finish before the re-read can't push the summary twice.
  const finishing = useRef(false);
  // shortcut: the rest timer lives in memory, so restarting the app drops it. Persist endsAt if that matters on a phone.
  const [rest, setRest] = useState<RestTimer | null>(null);
  const [pr, setPr] = useState<PrMoment | null>(null);
  const prSeq = useRef(0);

  useEffect(() => {
    if (!pr) return;
    const t = setTimeout(() => setPr(null), PR_BANNER_MS);
    return () => clearTimeout(t);
  }, [pr]);
  // The moment ends for good once its set is unticked, deleted or loses the
  // PR, so a pull that re-completes it never brings the banner back.
  useEffect(() => {
    if (pr && !prStillDone(pr, view)) setPr(null);
  }, [pr, view]);

  // Every write goes through one store transaction, marks sync dirty, then the screen re-reads. Resolves false if the save failed.
  const write: Write = (fn) =>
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
            notify("Add reps first", "Enter the reps, then tick the set.");
            return false;
          }
          notify("Couldn't save", String(e));
          return false;
        },
      );

  const p = progress(view.entries);
  const workoutId = view.id;
  const exerciseOf = (exerciseId: Uuid) =>
    resolveExercise(exerciseId, catalog.customById);
  const nameOf = (exerciseId: Uuid) =>
    exerciseOf(exerciseId)?.name ?? "Unknown exercise";
  const liveVolume = view.entries
    .flatMap((e) => e.sets)
    .reduce(
      (sum, s) =>
        s.completedAt !== null && (s.weightG ?? 0) > 0 && (s.reps ?? 0) > 0
          ? sum + (s.weightG ?? 0) * (s.reps ?? 0)
          : sum,
      0,
    );

  const discardNow = () => {
    // The title and note edits go with the workout.
    drafts.drop();
    void write((tx) => edits.discard(tx, workoutId)).then((saved) => {
      // Still here, so later edits save as usual.
      if (!saved) return drafts.keep();
      setRest(null);
      setPr(null);
    });
  };
  // confirmAction, not Alert.alert: react-native-web's Alert does nothing.
  const discard = () =>
    void confirmAction({
      title: "Discard workout?",
      message: `${
        p.done > 0
          ? `This deletes the workout and its ${countLabel(p.done, "logged set")}.`
          : "Nothing is logged yet."
      } You can't undo this.`,
      confirm: "Discard",
      destructive: true,
    }).then((ok) => ok && discardNow());

  const finish = () => {
    const go = () => {
      if (finishing.current) return;
      finishing.current = true;
      // A title or note typed with the keyboard still up saves first.
      drafts.flush();
      void write((tx) => app.actions.finishWorkout(tx, workoutId, now())).then(
        (saved) => {
          if (!saved) {
            finishing.current = false;
            return;
          }
          setRest(null);
          setPr(null);
          // The summary, with "vs last time", is the reward for finishing. Skip it
          // if a slow write let the user move on, so it doesn't cover their next screen.
          if (navigation.isFocused())
            router.push({
              pathname: "/history/[id]",
              params: { id: workoutId },
            });
        },
      );
    };
    if (p.done === 0) {
      void confirmAction({
        title: "Nothing logged yet",
        message:
          "A workout needs at least one done set to finish. Discard it instead?",
        confirm: "Discard",
        destructive: true,
      }).then((ok) => ok && discardNow());
      return;
    }
    if (p.toDrop === 0) return void go();
    void confirmAction({
      title: "Finish workout?",
      message: `Finish and drop ${p.toDrop} ${p.toDrop === 1 ? "set" : "sets"} you didn't do?`,
      confirm: "Finish",
      destructive: true,
    }).then((ok) => ok && go());
  };

  const move = (entryId: Uuid, direction: -1 | 1) => {
    const next = moveEntry(
      view.entries.map((e) => e.id),
      entryId,
      direction,
    );
    if (next) void write((tx) => edits.reorder(tx, workoutId, next));
  };

  const removeEntry = (entry: EntryView) => {
    const go = () => void write((tx) => edits.removeEntry(tx, entry.id));
    const done = entry.sets.filter((s) => s.completedAt !== null).length;
    if (done === 0) return go();
    void confirmAction({
      title: `Remove ${nameOf(entry.exerciseId)}?`,
      message: `Its ${countLabel(done, "logged set")} will be deleted.`,
      confirm: "Remove",
      destructive: true,
    }).then((ok) => ok && go());
  };

  const onPr = (set: SetRow, entry: EntryView, kinds: PrKind[]) => {
    prSeq.current += 1;
    setPr({
      setId: set.id,
      exerciseId: entry.exerciseId,
      kinds,
      seq: prSeq.current,
    });
  };

  const sheetEntry =
    sheet && sheet.kind !== "workout"
      ? view.entries.find((e) => e.id === sheet.entryId)
      : undefined;
  const sheetIndex = sheetEntry ? view.entries.indexOf(sheetEntry) : -1;

  const deleteSet = (set: SetRow) => {
    const go = () => {
      if (editing === set.id) setEditing(null);
      void write((tx) => edits.deleteSet(tx, set.id));
    };
    if (set.completedAt === null) return go();
    // A logged set can hold PRs, and later ones recompute without it.
    void confirmAction({
      title: "Delete this set?",
      message: "It's logged, and you can't undo this.",
      confirm: "Delete",
      destructive: true,
    }).then((ok) => ok && go());
  };

  const content: SheetContent | null = (() => {
    if (sheet?.kind === "workout")
      return {
        title: view.title.trim() || "Workout",
        subtitle: `${p.done}/${p.total} sets done`,
        actions: [
          { label: "Finish workout", onPress: finish },
          {
            label: view.notes === null ? "Add notes" : "Edit notes",
            onPress: () => setNotesFocus((n) => n + 1),
          },
          { label: "Discard workout", danger: true, onPress: discard },
        ],
      };
    if (!sheetEntry) return null;
    const name = nameOf(sheetEntry.exerciseId);
    if (sheet?.kind === "entry")
      return {
        title: name,
        subtitle: `Rest ${restLabel(sheetEntry.restSeconds, DEFAULT_REST_SECONDS).toLowerCase()}`,
        actions: entryActions({
          entry: sheetEntry,
          index: sheetIndex,
          count: view.entries.length,
          name,
          onMove: (d) => move(sheetEntry.id, d),
          onNote: () =>
            setNoteFor((f) => ({ entryId: sheetEntry.id, n: (f?.n ?? 0) + 1 })),
          onRest: () => setSheet({ kind: "rest", entryId: sheetEntry.id }),
          onRemove: () => removeEntry(sheetEntry),
        }),
      };
    if (sheet?.kind === "rest")
      return {
        title: "Rest timer",
        subtitle: `After each set of ${name}`,
        actions: REST_OPTIONS.map((seconds) => ({
          label: restLabel(seconds, DEFAULT_REST_SECONDS),
          selected: sheetEntry.restSeconds === seconds,
          onPress: () =>
            void write((tx) =>
              edits.entryMeta(tx, sheetEntry.id, { restSeconds: seconds }),
            ),
        })),
      };
    if (sheet?.kind === "set")
      return setSheetContent({
        entry: sheetEntry,
        setId: sheet.setId,
        name,
        onType: (setId, type) =>
          void write((tx) => edits.setType(tx, setId, type)),
        onDelete: deleteSet,
      });
    return null;
  })();

  return (
    <>
      <Stack.Screen
        options={{
          title: "Workout",
          headerRight: () => (
            <HeaderActions onMenu={() => setSheet({ kind: "workout" })} />
          ),
        }}
      />
      <ScrollView
        contentContainerStyle={styles.screen}
        keyboardShouldPersistTaps="handled"
      >
        <View style={styles.titleCard}>
          <TitleInput
            value={view.title}
            drafts={drafts}
            onCommit={(title) =>
              write((tx) => edits.meta(tx, workoutId, { title }))
            }
          />
          <View style={styles.metaRow}>
            <WorkoutClock startedAt={view.startedAt} />
            <Text style={styles.metaDot}>·</Text>
            {/* shortcut: plain text count. The Material 3 Expressive wavy indicator needs @expo/ui, which the app doesn't have yet. */}
            <Text style={styles.count}>
              {p.done}/{p.total} sets
            </Text>
            {liveVolume > 0 && (
              <>
                <Text style={styles.metaDot}>·</Text>
                <Text style={styles.count}>
                  {volumeLabel(liveVolume, app.weightUnit)}
                </Text>
              </>
            )}
          </View>
          <View
            style={styles.progressTrack}
            importantForAccessibility="no-hide-descendants"
            accessibilityElementsHidden
          >
            <View
              style={[
                styles.progressFill,
                { width: `${p.total > 0 ? (p.done / p.total) * 100 : 0}%` },
              ]}
            />
          </View>
          {view.notes !== null || notesFocus > 0 ? (
            <NotesInput
              value={view.notes ?? ""}
              placeholder="How's it going? Notes for this workout"
              label="Workout notes"
              focusRequest={notesFocus}
              drafts={drafts}
              onCommit={(text) =>
                write((tx) =>
                  edits.meta(tx, workoutId, { notes: cleanNotes(text) }),
                )
              }
              // Stays open while a new note saves; only a blank one closes.
              onBlur={(draft) => {
                if (draft.trim() === "") setNotesFocus(0);
              }}
            />
          ) : (
            <Pressable
              onPress={() => setNotesFocus((n) => n + 1)}
              accessibilityRole="button"
              accessibilityLabel="Add workout notes"
              style={({ pressed }) => [
                styles.addNote,
                pressed && styles.pressed,
              ]}
            >
              <Text style={styles.addNoteText}>+ Add notes</Text>
            </Pressable>
          )}
        </View>

        {view.entries.length === 0 && (
          <View style={styles.empty}>
            <Text style={styles.emptyTitle}>Empty workout</Text>
            <Text style={styles.muted}>
              Add your first exercise. Last time's weights fill in as hints, so
              a planned set is one tap.
            </Text>
          </View>
        )}

        {view.entries.map((entry) => (
          <Entry
            key={entry.id}
            app={app}
            entry={entry}
            exercise={exerciseOf(entry.exerciseId)}
            onOpenExercise={() =>
              router.push({
                pathname: "/exercises/[id]",
                params: { id: entry.exerciseId },
              })
            }
            onMenu={() => setSheet({ kind: "entry", entryId: entry.id })}
            onSetMenu={(setId) =>
              setSheet({ kind: "set", entryId: entry.id, setId })
            }
            noteFocus={noteFor?.entryId === entry.id ? noteFor.n : 0}
            drafts={drafts}
            onNoteCommit={(text) =>
              write(async (tx) => {
                // Removed while its note was still being typed: nothing to save.
                if (!(await tx.getEntry(entry.id))) return;
                await edits.entryMeta(tx, entry.id, {
                  notes: cleanNotes(text),
                });
              })
            }
            onNoteBlur={(draft) => {
              // Stays open while a new note saves; only a blank one closes.
              if (draft.trim() === "")
                setNoteFor((f) => (f?.entryId === entry.id ? null : f));
            }}
            currentSetId={p.currentSetId}
            editing={editing}
            setEditing={setEditing}
            write={write}
            onDeleteSet={deleteSet}
            onSetDone={(s) =>
              setRest(s === null ? null : startRest(Date.now(), s))
            }
            onPr={(set, kinds) => onPr(set, entry, kinds)}
            freshPrSetId={pr?.setId ?? null}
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
        <View style={styles.footer}>
          <Button label="Finish" kind="primary" onPress={finish} />
          <Button label="Discard workout" kind="danger" onPress={discard} />
        </View>
      </ScrollView>
      {pr && prStillDone(pr, view) && (
        <PrBanner
          key={pr.seq}
          title={prBannerTitle(pr.kinds)}
          subtitle={prSubtitle(pr, view, nameOf(pr.exerciseId), app)}
          onDismiss={() => setPr(null)}
        />
      )}
      <RestBar timer={rest} onChange={setRest} />

      {/* One sheet for every menu, so going from the exercise menu to its
          rest picker swaps content instead of stacking a second Modal, which
          iOS refuses mid-dismissal. */}
      <ActionSheet
        visible={content !== null}
        title={content?.title ?? ""}
        subtitle={content?.subtitle ?? null}
        actions={content?.actions ?? []}
        onClose={() => setSheet(null)}
      />
    </>
  );
}

function entryActions(o: {
  entry: EntryView;
  index: number;
  count: number;
  name: string;
  onMove: (direction: -1 | 1) => void;
  onNote: () => void;
  onRest: () => void;
  onRemove: () => void;
}): SheetAction[] {
  return [
    {
      label: "Move up",
      disabled: o.index <= 0,
      accessibilityLabel: `Move ${o.name} up`,
      onPress: () => o.onMove(-1),
    },
    {
      label: "Move down",
      disabled: o.index < 0 || o.index >= o.count - 1,
      accessibilityLabel: `Move ${o.name} down`,
      onPress: () => o.onMove(1),
    },
    {
      label: o.entry.notes ? "Edit exercise note" : "Add exercise note",
      onPress: o.onNote,
    },
    {
      label: "Rest timer",
      hint: restLabel(o.entry.restSeconds, DEFAULT_REST_SECONDS),
      onPress: o.onRest,
    },
    {
      label: "Remove exercise",
      danger: true,
      accessibilityLabel: `Remove ${o.name}`,
      onPress: o.onRemove,
    },
  ];
}

interface SheetContent {
  title: string;
  subtitle: string | null;
  actions: SheetAction[];
}

function setSheetContent({
  entry,
  setId,
  name,
  onType,
  onDelete,
}: {
  entry: EntryView;
  setId: Uuid;
  name: string;
  onType: (setId: Uuid, type: SetType) => void;
  onDelete: (set: SetRow) => void;
}): SheetContent | null {
  const set = entry.sets.find((s) => s.id === setId);
  // The set was deleted, e.g. by Finish on another phone.
  if (!set) return null;
  const label = setLabels(entry.sets.map((s) => s.type))[
    entry.sets.indexOf(set)
  ];
  return {
    title: `Set ${label ?? ""}`.trim(),
    subtitle: name,
    actions: [
      ...SET_TYPES.map((type: KnownSetType) => ({
        label: SET_TYPE_LABELS[type],
        hint: SET_TYPE_HINTS[type],
        selected: set.type === type,
        onPress: () => {
          if (set.type !== type) onType(set.id, type);
        },
      })),
      { label: "Delete set", danger: true, onPress: () => onDelete(set) },
    ],
  };
}

/**
 * The banner celebrates a set that's still done and still holds a PR.
 * Unticking, deleting or turning it into a warm-up ends the moment.
 */
function prStillDone(pr: PrMoment, view: WorkoutView): boolean {
  return view.entries.some((e) =>
    e.sets.some(
      (s) =>
        s.id === pr.setId && s.completedAt !== null && s.prKinds.length > 0,
    ),
  );
}

/** "Bench Press · 80 kg × 5 · e1RM 93 kg". */
function prSubtitle(
  pr: PrMoment,
  view: WorkoutView,
  name: string,
  app: Pick<AppStore, "weightUnit">,
): string {
  const set = view.entries
    .flatMap((e) => e.sets)
    .find((s) => s.id === pr.setId);
  if (!set) return name;
  const value = setValueLabel(
    { weightG: set.weightG, reps: set.reps, durationS: null, distanceM: null },
    app.weightUnit,
  );
  const e1rm =
    pr.kinds.includes("oneRm") && set.weightG && set.reps && set.reps > 1
      ? oneRmLabel(epley1RM(set.weightG, set.reps), app.weightUnit)
      : "";
  return [name, value, e1rm].filter(Boolean).join(" · ");
}

/**
 * React Navigation calls `headerRight` as a plain function, not as a
 * component, so the hooks below must run inside their own element.
 * Calling a component with hooks there crashed with "Rendered more hooks
 * than during the previous render".
 */
function HeaderActions({ onMenu }: { onMenu: () => void }) {
  const styles = useStyles();
  return (
    <View style={styles.headerActions}>
      <Link href="/friends">
        <Text style={styles.link}>Friends</Text>
      </Link>
      <Pressable
        onPress={onMenu}
        hitSlop={8}
        accessibilityRole="button"
        accessibilityLabel="Workout options"
        style={({ pressed }) => [styles.menuButton, pressed && styles.pressed]}
      >
        <Text style={styles.menuDots}>•••</Text>
      </Pressable>
    </View>
  );
}

function Entry(props: {
  app: AppStore;
  entry: EntryView;
  /** Null for an id this app doesn't know, like a library exercise from a newer app. */
  exercise: ExerciseItem | null;
  onOpenExercise(): void;
  onMenu(): void;
  onSetMenu(setId: Uuid): void;
  /** Non-zero while the note field is open; a new value focuses it. */
  noteFocus: number;
  drafts: Drafts;
  onNoteCommit(text: string): Promise<boolean>;
  onNoteBlur(draft: string): void;
  currentSetId: Uuid | null;
  editing: Uuid | null;
  setEditing(id: Uuid | null): void;
  write: Write;
  onDeleteSet(set: SetRow): void;
  /** A set was saved as done. `restSeconds` is null when no rest follows it. */
  onSetDone(restSeconds: number | null): void;
  onPr(set: SetRow, kinds: PrKind[]): void;
  freshPrSetId: Uuid | null;
}) {
  const styles = useStyles();
  const { app, entry, write, exercise } = props;
  const types = entry.sets.map((s) => s.type);
  const labels = setLabels(types);
  const name = exercise?.name ?? "Unknown exercise";
  const subtitle = exercise ? exerciseSubtitle(exercise) : "";
  const rest =
    entry.restSeconds !== null
      ? `Rest ${restLabel(entry.restSeconds).toLowerCase()}`
      : null;
  return (
    <View style={styles.entry}>
      <View style={styles.entryHead}>
        <Pressable
          onPress={props.onOpenExercise}
          accessibilityRole="button"
          accessibilityLabel={name}
          accessibilityHint="Shows the exercise's progress, muscles and instructions"
          style={({ pressed }) => [
            styles.exerciseHead,
            pressed && styles.pressed,
          ]}
        >
          <Text style={styles.exercise}>{name}</Text>
          {(subtitle.length > 0 || rest) && (
            <Text style={styles.exerciseMeta}>
              {[subtitle, rest].filter(Boolean).join(" · ")}
            </Text>
          )}
        </Pressable>
        <Pressable
          onPress={props.onMenu}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel={`${name} options`}
          style={({ pressed }) => [styles.entryMenu, pressed && styles.pressed]}
        >
          <Text style={styles.menuDots}>•••</Text>
        </Pressable>
      </View>
      {(entry.notes !== null || props.noteFocus > 0) && (
        <NotesInput
          value={entry.notes ?? ""}
          placeholder="Note for this exercise, like seat height"
          label={`${name} note`}
          focusRequest={props.noteFocus}
          drafts={props.drafts}
          onCommit={props.onNoteCommit}
          onBlur={props.onNoteBlur}
        />
      )}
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
          fresh={set.id === props.freshPrSetId}
          onToggleOpen={() =>
            props.setEditing(set.id === props.editing ? null : set.id)
          }
          onBadge={() => props.onSetMenu(set.id)}
          write={write}
          onDelete={() => props.onDeleteSet(set)}
          onDone={(kinds) => {
            props.onSetDone(restSecondsAfter(types, i, entry.restSeconds));
            if (kinds.length > 0) props.onPr(set, kinds);
          }}
        />
      ))}
      <Pressable
        onPress={() =>
          void write((tx) => app.actions.addSet(tx, entry.id, app.newId()))
        }
        accessibilityRole="button"
        accessibilityLabel="Add set"
        style={({ pressed }) => [styles.addSet, pressed && styles.pressed]}
      >
        <Text style={styles.addSetText}>+ Add set</Text>
      </Pressable>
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
  /** The set behind the PR banner showing right now. Its badges get a ring. */
  fresh: boolean;
  onToggleOpen(): void;
  onBadge(): void;
  write: Write;
  onDelete(): void;
  onDone(kinds: PrKind[]): void;
}) {
  const styles = useStyles();
  const { app, set, hint, write } = props;
  const done = set.completedAt !== null;
  const reps = set.reps ?? hint?.reps ?? 0;
  const typeName = SET_TYPE_LABELS[set.type as KnownSetType] ?? "Set";
  const busy = useRef(false);

  async function check() {
    // One write per row at a time, so a quick second tap neither undoes the
    // set nor restarts the rest timer.
    if (busy.current) return;
    busy.current = true;
    try {
      await toggle();
    } finally {
      busy.current = false;
    }
  }

  async function toggle() {
    if (done) {
      await write((tx) => app.actions.uncompleteSet(tx, set.id));
      return;
    }
    const out: { earned: PrKind[] | null } = { earned: null };
    const saved = await write(async (tx) => {
      out.earned = await app.actions.completeSet(tx, set.id, now());
    });
    const { earned } = out;
    // Null: a second tap on a set that was already done. No haptic, no new rest.
    if (!saved || earned === null) return;
    // One haptic: the PR one outranks "set done" (docs/UI.md, "Haptics").
    if (earned.length > 0) Haptic.success();
    else Haptic.confirm();
    props.onDone(earned);
  }

  return (
    <View
      style={[
        styles.row,
        done ? styles.done : props.current ? styles.current : null,
      ]}
    >
      <View style={styles.rowLine}>
        <Pressable
          onPress={props.onBadge}
          onLongPress={() =>
            void write((tx) =>
              workoutEdits(app).setType(tx, set.id, nextSetType(set.type)),
            )
          }
          hitSlop={4}
          accessibilityRole="button"
          accessibilityLabel={`Set ${props.label}, ${typeName}`}
          accessibilityHint="Change the set type or delete the set"
          style={({ pressed }) => [
            styles.badge,
            set.type !== "normal" && styles.badgeTyped,
            pressed && styles.pressed,
          ]}
        >
          <Text style={styles.badgeText}>{props.label}</Text>
        </Pressable>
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
          <Text style={[styles.checkText, done && styles.checkTextDone]}>
            ✓
          </Text>
        </Pressable>
      </View>
      {done && set.prKinds.length > 0 && (
        <View
          style={[styles.prRow, props.fresh && styles.prRowFresh]}
          accessible
          accessibilityLabel={`PR: ${set.prKinds.map(prPillLabel).join(", ")}`}
        >
          {set.prKinds.map((k) => (
            <PrBadge key={k}>{prBadgeLabel(k)}</PrBadge>
          ))}
        </View>
      )}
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
              accessibilityLabel="One rep less"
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
              accessibilityLabel="One rep more"
              onPress={() => {
                Haptic.tick();
                void write((tx) =>
                  app.actions.addReps(tx, set.id, 1, hint?.reps ?? 0),
                );
              }}
            />
          </View>
          <Button label="Delete set" kind="danger" onPress={props.onDelete} />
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

const useStyles = themedStyles((c) => ({
  screen: { padding: 16, gap: 16, paddingBottom: 32 },
  pressed: { opacity: 0.6 },
  muted: { fontSize: 14, color: c.muted },
  link: { color: c.primary, fontSize: 16 },
  headerActions: { flexDirection: "row", alignItems: "center", gap: 16 },
  menuButton: {
    minWidth: 40,
    minHeight: 40,
    alignItems: "center",
    justifyContent: "center",
  },
  menuDots: {
    fontSize: 14,
    fontWeight: "900",
    color: c.muted,
    letterSpacing: 1,
  },
  titleCard: {
    borderRadius: 20,
    padding: 16,
    gap: 10,
    backgroundColor: c.surface,
  },
  metaRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  metaDot: { color: c.muted },
  count: { fontSize: 15, fontWeight: "600", fontVariant: ["tabular-nums"] },
  progressTrack: {
    height: 6,
    borderRadius: 3,
    overflow: "hidden",
    backgroundColor: c.background,
  },
  progressFill: { height: 6, borderRadius: 3, backgroundColor: c.success },
  addNote: { alignSelf: "flex-start", paddingVertical: 4 },
  addNoteText: { color: c.primary, fontSize: 15, fontWeight: "600" },
  empty: { alignItems: "center", gap: 6, paddingVertical: 24 },
  emptyTitle: { fontSize: 18, fontWeight: "700" },
  entry: { gap: 6 },
  entryHead: { flexDirection: "row", alignItems: "center", gap: 8 },
  exerciseHead: { flex: 1, paddingVertical: 4, gap: 2 },
  entryMenu: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: "center",
    justifyContent: "center",
  },
  exercise: { fontSize: 18, fontWeight: "700", color: c.primary },
  exerciseMeta: { fontSize: 13, color: c.muted },
  row: { borderRadius: 14, paddingHorizontal: 10, paddingVertical: 6 },
  rowLine: { flexDirection: "row", alignItems: "center", gap: 12 },
  current: { backgroundColor: c.surface },
  // The done colour marks done rows and nothing else (docs/UI.md).
  done: { backgroundColor: c.done },
  badge: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: c.secondary,
  },
  badgeTyped: { borderWidth: 2, borderColor: c.primary },
  badgeText: { fontSize: 15, fontWeight: "800" },
  fields: {
    flex: 1,
    flexDirection: "row",
    gap: 16,
    minHeight: 48,
    alignItems: "center",
  },
  field: { fontSize: 18, fontVariant: ["tabular-nums"] },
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
  checkDone: { borderColor: c.success, backgroundColor: c.success },
  checkText: { fontSize: 22, color: c.muted },
  checkTextDone: { color: c.background, fontWeight: "900" },
  prRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 4,
    paddingLeft: 48,
    paddingBottom: 4,
  },
  prRowFresh: { transform: [{ scale: 1.04 }] },
  editor: { gap: 12, paddingTop: 12 },
  reps: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 16,
  },
  repsValue: { fontSize: 24, minWidth: 96, textAlign: "center" },
  addSet: {
    minHeight: 40,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: c.surface,
  },
  addSetText: { fontSize: 15, fontWeight: "600" },
  footer: { gap: 4, marginTop: 8 },
}));
