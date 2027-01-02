import {
  createRoutine,
  type DoneAs,
  MAX_ROUTINE_EXERCISES,
  MAX_TITLE_LENGTH,
  RoutineFolderNotFoundError,
  RoutineNotFoundError,
  RoutineValidationError,
  readDoneAs,
  readRoutine,
  resolveExerciseName,
  restForEntry,
  type Uuid,
  updateRoutine,
} from "@lite/core";
import {
  useLocalSearchParams,
  useNavigation,
  usePreventRemove,
  useRouter,
} from "expo-router";
import { useHeaderHeight } from "expo-router/react-navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AccessibilityInfo,
  ActivityIndicator,
  Alert,
  Dimensions,
  Keyboard,
  KeyboardAvoidingView,
  ScrollView,
  type ScrollViewInstance,
  View,
  type ViewInstance,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAppStore } from "@/data/app-store";
import { writeLocal } from "@/data/write";
import { exerciseSubtitle } from "@/exercises/logic";
import { useExerciseCatalog } from "@/exercises/use-exercise-catalog";
import { useRoutineActions } from "@/routines/actions";
import { FieldError, NotesField } from "@/routines/components";
import { useRoutineList } from "@/routines/data";
import { DoneAsRow, DoneAsSheet, useDoneAs } from "@/routines/done-as-sheet";
import { ExerciseBlock, useNote } from "@/routines/editor";
import { RoutineExercisePicker } from "@/routines/exercise-picker";
import { routineSaved } from "@/routines/last-saved";
import {
  changedFields,
  checkDraft,
  type DraftExercise,
  type DraftProblem,
  draftFromRoutine,
  EMPTY_DRAFT,
  newExercise,
  planFor,
  plural,
  type RoutineDraft,
  type SetColumn,
  sameDraft,
  setFields,
  sideOf,
  validationMessage,
} from "@/routines/logic";
import { FolderPicker } from "@/routines/routine-menus";
import { setMenuOf } from "@/routines/set-menu-of";
import { useKeyboardRoom } from "@/routines/use-keyboard-room";
import { WeekdayPicker } from "@/routines/weekday-picker";
import { toggleWeekday } from "@/routines/weekdays";
import { confirmAction } from "@/settings/confirm";
import { notifyFailure } from "@/settings/failure";
import { AddNote } from "@/ui/add-note";
import { Button } from "@/ui/button";
import { Chip } from "@/ui/chip";
import { Haptic } from "@/ui/haptic";
import { useLargeText } from "@/ui/large-text";
import { MessagePage } from "@/ui/message-page";
import { Popover, useBeside } from "@/ui/popover";
import { ScreenTitle } from "@/ui/screen-title";
import { TextField } from "@/ui/text-field";
import { Text, themedStyles, useColors } from "@/ui/theme";
import { useActiveWorkout } from "@/workout/active-workout";
import { workoutEdits } from "@/workout/edits";
import { ExerciseFoot } from "@/workout/exercise-foot";
import { sayKeptCount } from "@/workout/kept-count";
import { OrderSheet } from "@/workout/order-sheet";
import { DefaultLine, DialSheet } from "@/workout/rest-menu";
import { SetMenu } from "@/workout/set-menu";
import { hasDoneAs } from "@/workout/sides-logic";

type Loaded =
  | { status: "loading" }
  | { status: "missing" }
  | { status: "error" }
  | { status: "ready"; initial: RoutineDraft };

const FOLDER_GONE =
  "That folder was deleted on another device. Pick another, or save without one.";
/** On a screen under this height (the whole screen, since Android may shrink the window for the keyboard), the buttons at the bottom leave too little room above the keyboard. */
const SHORT_SCREEN = 700;
const NO_MESSAGES: readonly string[] = [];
const NO_PROBLEMS: readonly DraftProblem[] = [];
const NO_BAD_SETS: ReadonlyMap<string, ReadonlySet<SetColumn>> = new Map();

/**
 * Creates a routine (`/routines/edit`) or edits one (`?id=`). Holds a draft
 * until Save, so leaving with changes asks first. `?folderId=` starts a new
 * routine in that folder.
 */
export default function RoutineEditorScreen() {
  const styles = useStyles();
  const c = useColors();
  const app = useAppStore();
  const router = useRouter();
  const navigation = useNavigation();
  const { bottom } = useSafeAreaInsets();
  // Large text leaves Save no room beside Add exercises.
  const stacked = useLargeText();
  const params = useLocalSearchParams<{ id?: string; folderId?: string }>();
  const routineId = params.id;
  const catalog = useExerciseCatalog();
  // KeyboardAvoidingView only knows its place under the header, so it would come up short by that much.
  const headerHeight = useHeaderHeight();
  const { data: list, refresh: refreshList } = useRoutineList();
  const actions = useRoutineActions(refreshList);
  // The unit the draft's numbers were typed in. A sync can change the
  // profile's unit mid-edit; converting with the new one would rewrite them.
  const [unit] = useState(app.weightUnit);

  const [loaded, setLoaded] = useState<Loaded>(
    routineId
      ? { status: "loading" }
      : {
          status: "ready",
          initial: { ...EMPTY_DRAFT, folderId: params.folderId ?? null },
        },
  );
  const [draft, setDraft] = useState<RoutineDraft>(
    loaded.status === "ready" ? loaded.initial : EMPTY_DRAFT,
  );
  const [problems, setProblems] = useState<readonly DraftProblem[]>([]);
  const [picking, setPicking] = useState(false);
  // The exercise whose sheet is open, by its key.
  const [sheet, setSheet] = useState<string | null>(null);
  // What takes that sheet's place: the list to put the exercises in order, or how you do this one.
  const [page, setPage] = useState<"order" | "doneAs" | null>(null);
  // New answers to "How you do it". They wait for Save, like the rest of the draft.
  const [answers, setAnswers] = useState<Readonly<Record<Uuid, DoneAs>>>({});
  const lastTarget = useRef<
    { exercise: DraftExercise; place: number; count: number } | undefined
  >(undefined);
  // The set whose menu is open, or a null key to add one.
  const [menuSet, setMenuSet] = useState<{
    exerciseKey: string;
    setKey: string | null;
  } | null>(null);
  const { spot: setSpot, open: openBeside, close: closeBeside } = useBeside();
  const folderChip = useRef<ViewInstance>(null);
  const {
    spot: folderSpot,
    open: openFolders,
    close: closeFolders,
  } = useBeside();
  const { restSettings } = useActiveWorkout();
  const [folderOpens, setFolderOpens] = useState(0);
  const scroll = useRef<ScrollViewInstance>(null);
  const keyboard = useKeyboardRoom(
    scroll,
    sheet !== null || menuSet !== null || folderSpot !== null,
  );
  // Its exercise's sets when the menu came up, which can be a moment after the tap,
  // or as you last split or joined them in it.
  const menuSets = useRef<{
    spot: object | null;
    sets: DraftExercise["sets"];
    justJoined: boolean;
  } | null>(null);
  // Where each exercise's card starts in the list, by its key.
  const blockTops = useRef(new Map<string, number>());
  const note = useNote(draft.notes);
  const closeNote = useRef(note.close);
  // The picker replaces the list, so the list comes back at the top, and a
  // focused note is gone without a blur event.
  useEffect(() => {
    if (!picking) return;
    closeNote.current();
    keyboard.reset();
  }, [picking, keyboard.reset]);
  const [saving, setSaving] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const savingRef = useRef(false);
  const mounted = useRef(true);
  // One id per new routine, so a retry after a refused save reuses it.
  const newId = useRef<Uuid | null>(null);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    if (!routineId) return;
    let live = true;
    app.store
      .read((db) => readRoutine(db, { ownerId: app.ownerId, routineId }))
      .then(
        (r) => {
          if (!live) return;
          if (!r) return setLoaded({ status: "missing" });
          const initial = draftFromRoutine(r, unit);
          setLoaded({ status: "ready", initial });
          setDraft(initial);
        },
        (e: unknown) => {
          if (!live) return;
          console.warn("Couldn't load the routine", e);
          setLoaded({ status: "error" });
        },
      );
    return () => {
      live = false;
    };
  }, [app.store, app.ownerId, routineId, unit]);

  const items = useMemo(
    () => new Map(catalog.items.map((e) => [e.id, e])),
    [catalog.items],
  );
  const exerciseName = useCallback(
    (id: Uuid) => items.get(id)?.name ?? resolveExerciseName(id) ?? "Exercise",
    [items],
  );

  const savedDoneAs = useDoneAs(
    draft.exercises.find((e) => e.key === sheet)?.exerciseId,
  );
  // Without those of exercises you took out again.
  const newAnswers = Object.entries(answers).filter(([id]) =>
    draft.exercises.some((e) => e.exerciseId === id),
  );
  const dirty =
    loaded.status === "ready" &&
    (newAnswers.length > 0 || !sameDraft(loaded.initial, draft));
  const disablePrevention = usePreventRemove(
    picking || (dirty && !leaving),
    ({ repeat }) => {
      if (picking) return setPicking(false);
      void confirmAction({
        title: routineId ? "Discard your changes?" : "Discard this routine?",
        confirm: "Discard",
        destructive: true,
      }).then((ok) => {
        if (!ok) return;
        setLeaving(true);
        repeat();
      });
    },
  );
  // The guard goes off in the same update that leaves. On its own it changes
  // the native header, and Android crashes if that lands on a closing screen.
  const leave = () => {
    setLeaving(true);
    disablePrevention();
    // Opened straight from a link or a web reload, there's nothing to go back to.
    if (navigation.canGoBack()) navigation.goBack();
    else router.replace("/routines");
  };

  const change = useCallback((fn: (d: RoutineDraft) => RoutineDraft) => {
    setDraft(fn);
    setProblems((p) => (p.length === 0 ? p : NO_PROBLEMS));
  }, []);
  const changeExercise = useCallback(
    (next: DraftExercise) =>
      change((d) => ({
        ...d,
        exercises: d.exercises.map((e) => (e.key === next.key ? next : e)),
      })),
    [change],
  );
  const orderExercises = useCallback(
    (keys: readonly string[]) =>
      change((d) => {
        const byKey = new Map(d.exercises.map((e) => [e.key, e]));
        return { ...d, exercises: keys.flatMap((k) => byKey.get(k) ?? []) };
      }),
    [change],
  );
  const removeExercise = useCallback(
    (key: string) =>
      change((d) => ({
        ...d,
        exercises: d.exercises.filter((e) => e.key !== key),
      })),
    [change],
  );
  const openSetMenu = useCallback(
    (
      exerciseKey: string,
      setKey: string | null,
      button: ViewInstance | null,
    ) => {
      setMenuSet({ exerciseKey, setKey });
      openBeside(button);
    },
    [openBeside],
  );
  const openMenu = useCallback((exerciseKey: string) => {
    // A keyboard that's already up would cover the sheet's lower buttons.
    Keyboard.dismiss();
    setSheet(exerciseKey);
  }, []);

  // Per exercise, so a block only re-renders when its own problems change.
  const problemsByExercise = useMemo(() => {
    const map = new Map<
      string,
      {
        messages: string[];
        badSets: Map<string, Set<SetColumn>>;
        badNotes: boolean;
        badRest: boolean;
      }
    >();
    for (const p of problems) {
      const key =
        p.field.kind === "exercise"
          ? p.field.key
          : p.field.kind === "set"
            ? p.field.exerciseKey
            : null;
      if (key === null) continue;
      let entry = map.get(key);
      if (!entry) {
        entry = {
          messages: [],
          badSets: new Map(),
          badNotes: false,
          badRest: false,
        };
        map.set(key, entry);
      }
      if (!entry.messages.includes(p.message)) entry.messages.push(p.message);
      if (p.field.kind === "set") {
        const cols = entry.badSets.get(p.field.setKey) ?? new Set();
        cols.add(p.field.column);
        entry.badSets.set(p.field.setKey, cols);
      } else if (p.field.kind === "exercise" && p.field.part === "notes")
        entry.badNotes = true;
      else if (p.field.kind === "exercise" && p.field.part === "rest")
        entry.badRest = true;
    }
    return map;
  }, [problems]);

  /** The picked exercises you do left, then right. Their planned sets start split. */
  const readSplits = async (ids: readonly Uuid[]): Promise<Set<Uuid>> => {
    try {
      const { ownerId } = app;
      const doneAs = await app.store.read((db) =>
        Promise.all(
          ids.map((exerciseId) => readDoneAs(db, { ownerId, exerciseId })),
        ),
      );
      return new Set(
        ids.filter(
          (id, i) =>
            (answers[id] ?? doneAs[i]) === "leftRight" &&
            hasDoneAs(items.get(id)?.kind),
        ),
      );
    } catch {
      // Even sets still start split in the workout, so the routine can go on without it.
      return new Set();
    }
  };

  /** The exercise and set a problem is in, for screen readers. */
  const placeOf = (field: DraftProblem["field"]): string[] => {
    if (field.kind !== "exercise" && field.kind !== "set") return [];
    const key = field.kind === "set" ? field.exerciseKey : field.key;
    const exercise = draft.exercises.find((e) => e.key === key);
    if (!exercise) return [];
    const name = exerciseName(exercise.exerciseId);
    if (field.kind === "exercise") return [name];
    const set = exercise.sets.findIndex((s) => s.key === field.setKey);
    const place = `set ${set + 1}`;
    if (!exercise.sets[set]?.split || field.column === "type")
      return [name, place];
    return [name, `${place} ${sideOf(field.column)}`];
  };

  // Marks the problems and brings the first one up. It may be far down the
  // screen, and the keyboard would pull the list back to the field in use.
  const report = (found: readonly DraftProblem[]) => {
    Haptic.reject();
    setProblems(found);
    const first = found[0];
    if (!first) return;
    Keyboard.dismiss();
    const { field } = first;
    AccessibilityInfo.announceForAccessibility(
      [...placeOf(field), first.message].join(", "),
    );
    // The bar at the bottom shows these.
    if (field.kind === "exercises") return;
    const key =
      field.kind === "exercise"
        ? field.key
        : field.kind === "set"
          ? field.exerciseKey
          : null;
    const y = key === null ? 0 : (blockTops.current.get(key) ?? 0) - 8;
    scroll.current?.scrollTo({ y: Math.max(0, y) });
  };

  const save = async () => {
    if (savingRef.current || loaded.status !== "ready") return;
    const check = checkDraft(draft, unit);
    if (!check.ok) return report(check.problems);
    const changed = changedFields(loaded.initial, draft);
    const routineChanged = Object.values(changed).some(Boolean);
    if (routineId && !routineChanged && newAnswers.length === 0) {
      // Nothing to write; just leave.
      savingRef.current = true;
      leave();
      return;
    }
    savingRef.current = true;
    setSaving(true);
    newId.current ??= app.newId();
    const createId = newId.current;
    // Once the screen is on its way out, keep the guard up: a second tap in
    // that moment would create the routine again under the same id.
    let leavingNow = false;
    try {
      const keptCounts = await writeLocal(app, async (tx) => {
        const kept: Uuid[] = [];
        for (const [id, answer] of newAnswers)
          if ((await workoutEdits(app).doneAs(tx, id, answer)).keptCount)
            kept.push(id);
        if (routineId && !routineChanged) return kept;
        await (routineId
          ? updateRoutine(tx, app.writer, app.db, {
              ownerId: app.ownerId,
              routineId,
              // Only what changed here, so edits synced from another device
              // to the other fields survive.
              ...(changed.name && { name: draft.name }),
              ...(changed.folderId && { folderId: draft.folderId }),
              ...(changed.weekdays && { weekdays: draft.weekdays }),
              ...(changed.notes && { notes: check.notes }),
              ...(changed.exercises && {
                exercises: check.exercises,
                rightSides: check.rightSides,
              }),
            })
          : createRoutine(tx, app.writer, app.db, {
              ownerId: app.ownerId,
              routineId: createId,
              name: draft.name,
              folderId: draft.folderId,
              weekdays: draft.weekdays,
              notes: check.notes,
              exercises: check.exercises,
              rightSides: check.rightSides,
            }));
        return kept;
      });
      leavingNow = true;
      routineSaved(routineId ?? createId);
      if (!mounted.current) return;
      Haptic.confirm();
      leave();
      if (keptCounts.length > 0) sayKeptCount(keptCounts.map(exerciseName));
    } catch (e) {
      if (!mounted.current) return;
      if (e instanceof RoutineValidationError) {
        report([validationMessage(e.reason)]);
      } else if (e instanceof RoutineFolderNotFoundError) {
        setDraft((d) => ({ ...d, folderId: null }));
        void refreshList();
        report([{ field: { kind: "folder" }, message: FOLDER_GONE }]);
      } else if (e instanceof RoutineNotFoundError) {
        Haptic.reject();
        Alert.alert(
          "Routine not found",
          "It was deleted on another device, so these changes can't be saved.",
        );
        leavingNow = true;
        leave();
      } else {
        Haptic.reject();
        notifyFailure(
          "Couldn't save the routine",
          e,
          "Your changes are still here. Try again.",
        );
      }
    } finally {
      if (!leavingNow) {
        savingRef.current = false;
        if (mounted.current) setSaving(false);
      }
    }
  };

  const title = routineId ? "Edit routine" : "New routine";
  if (loaded.status === "loading")
    return (
      <View style={styles.missing}>
        <ScreenTitle title={title} />
        <ActivityIndicator
          color={c.primary}
          style={styles.loading}
          accessibilityLabel="Loading the routine"
        />
      </View>
    );
  if (loaded.status === "missing" || loaded.status === "error")
    return (
      <>
        <ScreenTitle title={title} />
        <MessagePage
          failed={loaded.status === "error"}
          title={
            loaded.status === "missing"
              ? "Routine not found"
              : "Couldn't load the routine"
          }
          text={
            loaded.status === "missing"
              ? "It was deleted, maybe on another device."
              : "Go back and open it again."
          }
          button="Back to routines"
          onPress={() =>
            router.canGoBack() ? router.back() : router.replace("/routines")
          }
        />
      </>
    );

  if (picking)
    return (
      <>
        <ScreenTitle title="Add exercises" />
        <RoutineExercisePicker
          catalog={catalog}
          remaining={MAX_ROUTINE_EXERCISES - draft.exercises.length}
          onCancel={() => setPicking(false)}
          onAdd={(ids) => {
            // Closes first, so a second tap can't add them twice.
            setPicking(false);
            void readSplits(ids).then((split) => {
              change((d) => ({
                ...d,
                exercises: [
                  ...d.exercises,
                  ...ids.map((id) => newExercise(id, split.has(id))),
                ],
              }));
              Haptic.confirm();
            });
          }}
        />
      </>
    );

  const problemsFor = (kind: DraftProblem["field"]["kind"]) =>
    problems.filter((p) => p.field.kind === kind).map((p) => p.message);
  const nameProblems = problemsFor("name");
  const folders = list?.folders ?? [];
  // The list may still be loading, so a folder it doesn't have reads "Folder".
  const folderName =
    draft.folderId === null
      ? null
      : (folders.find((f) => f.id === draft.folderId)?.name ?? "Folder");
  const empty = draft.exercises.length === 0;
  const closeSheet = () => {
    setSheet(null);
    setPage(null);
  };
  const menuExercise = draft.exercises.find(
    (e) => e.key === menuSet?.exerciseKey,
  );
  // A closing sheet keeps what it showed, because the exercise may have just been removed.
  if (sheet) {
    const place = draft.exercises.findIndex((e) => e.key === sheet);
    const exercise = draft.exercises[place];
    lastTarget.current = exercise && {
      exercise,
      place,
      count: draft.exercises.length,
    };
  }
  const target = lastTarget.current;
  const own = target?.exercise.restSeconds ?? null;
  const targetId = target?.exercise.exerciseId;
  const targetKind = targetId && items.get(targetId)?.kind;
  const doneAs = targetId
    ? (answers[targetId] ?? savedDoneAs.doneAs)
    : undefined;
  const pickDoneAs = (next: DoneAs) => {
    if (!targetId) return;
    setAnswers(({ [targetId]: _, ...rest }) =>
      next === savedDoneAs.doneAs ? rest : { ...rest, [targetId]: next },
    );
    // It's a setting of the exercise, so it goes for each time it's in here.
    change((d) => ({
      ...d,
      exercises: d.exercises.map((e) =>
        e.exerciseId === targetId ? { ...e, sets: planFor(e.sets, next) } : e,
      ),
    }));
  };
  // What a workout uses when the routine has no rest for it.
  const usualRest =
    target &&
    restForEntry(
      { exerciseId: target.exercise.exerciseId, restSeconds: null },
      restSettings.exercises,
    );
  const defaultRest = usualRest ?? restSettings.defaultSeconds;
  if (menuExercise && menuSets.current?.spot !== setSpot)
    menuSets.current = {
      spot: setSpot,
      sets: menuExercise.sets,
      justJoined: false,
    };

  return (
    <KeyboardAvoidingView
      style={styles.flex}
      behavior="padding"
      keyboardVerticalOffset={headerHeight}
    >
      <ScreenTitle title={title} />
      <View
        ref={keyboard.frame}
        onLayout={keyboard.reveal}
        onFocus={keyboard.reveal}
        collapsable={false}
        style={styles.flex}
      >
        <ScrollView
          ref={scroll}
          onScroll={keyboard.onScroll}
          onContentSizeChange={keyboard.onContentSizeChange}
          scrollEventThrottle={16}
          contentContainerStyle={styles.screen}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
        >
          <TextField
            value={draft.name}
            onChangeText={(name) => change((d) => ({ ...d, name }))}
            onClear={() => change((d) => ({ ...d, name: "" }))}
            placeholder="Routine name"
            accessibilityLabel="Routine name"
            invalid={nameProblems.length > 0}
            maxLength={MAX_TITLE_LENGTH}
            autoFocus={!routineId && draft.name === ""}
            returnKeyType="done"
          />
          {nameProblems.map((m) => (
            <FieldError key={m} message={m} />
          ))}

          <View style={styles.chips}>
            {/* Cuts a long folder name short at the screen's edge. */}
            <View ref={folderChip} collapsable={false} style={styles.folder}>
              <Chip
                label={folderName ?? "No folder"}
                accessibilityLabel={`Folder, ${folderName ?? "none"}`}
                trailingIcon="keyboard_arrow_down"
                invalid={problemsFor("folder").length > 0}
                haptic="tap"
                onPress={() => {
                  setFolderOpens((n) => n + 1);
                  openFolders(folderChip.current);
                }}
              />
            </View>
            {!note.shown && (
              <AddNote
                label="Add a note"
                onPress={note.open}
                style={styles.addNote}
              />
            )}
          </View>
          {problemsFor("folder").map((m) => (
            <FieldError key={m} message={m} />
          ))}
          <WeekdayPicker
            days={draft.weekdays}
            onToggle={(day) =>
              change((d) => ({
                ...d,
                weekdays: toggleWeekday(d.weekdays, day),
              }))
            }
          />
          {note.shown && (
            <NotesField
              {...note.field}
              value={draft.notes}
              onChangeText={(notes) => change((d) => ({ ...d, notes }))}
              placeholder="Note"
              accessibilityLabel="Routine notes"
              invalid={problemsFor("notes").length > 0}
            />
          )}
          {problemsFor("notes").map((m) => (
            <FieldError key={m} message={m} />
          ))}

          {draft.exercises.map((e) => {
            const item = items.get(e.exerciseId);
            const mine = problemsByExercise.get(e.key);
            return (
              <View
                key={e.key}
                onLayout={(ev) =>
                  blockTops.current.set(e.key, ev.nativeEvent.layout.y)
                }
              >
                <ExerciseBlock
                  exercise={e}
                  name={exerciseName(e.exerciseId)}
                  subtitle={item ? exerciseSubtitle(item) : ""}
                  kind={item?.kind ?? "weightReps"}
                  unit={unit}
                  messages={mine?.messages ?? NO_MESSAGES}
                  badSets={mine?.badSets ?? NO_BAD_SETS}
                  badNotes={mine?.badNotes ?? false}
                  badRest={mine?.badRest ?? false}
                  usualRest={restForEntry(
                    { exerciseId: e.exerciseId, restSeconds: null },
                    restSettings.exercises,
                  )}
                  onChange={changeExercise}
                  onMenu={openMenu}
                  onSetMenu={openSetMenu}
                />
              </View>
            );
          })}
          {empty && <Text style={styles.empty}>No exercises yet</Text>}
        </ScrollView>
      </View>
      {!(keyboard.open && Dimensions.get("screen").height < SHORT_SCREEN) && (
        <View
          style={[
            styles.footer,
            // The keyboard already covers the system's bar.
            { paddingBottom: 8 + (keyboard.open ? 0 : bottom) },
          ]}
        >
          {/* A deleted folder is already cleared, so there is nothing to fix. */}
          {problems.some((p) => p.field.kind !== "folder") && (
            <FieldError
              message={
                problemsFor("exercises")[0] ?? "Fix the marked fields to save."
              }
            />
          )}
          <View style={[styles.footerButtons, stacked && styles.stacked]}>
            <View style={!stacked && (empty ? styles.grow : styles.shrink)}>
              <Button
                haptic="none"
                label="Add exercises"
                kind={empty ? "primary" : "secondary"}
                disabled={draft.exercises.length >= MAX_ROUTINE_EXERCISES}
                onPress={() => setPicking(true)}
              />
            </View>
            <View style={!stacked && (empty ? styles.shrink : styles.grow)}>
              <Button
                haptic="none"
                label="Save"
                kind={empty ? "secondary" : "primary"}
                busy={saving}
                onPress={() => void save()}
              />
            </View>
          </View>
        </View>
      )}
      {target && (
        <DialSheet
          visible={sheet !== null && page === null}
          title={exerciseName(target.exercise.exerciseId)}
          subtitle={plural(target.exercise.sets.length, "set")}
          about="Rest after each set"
          seconds={own ?? defaultRest}
          // From Off, the pad starts at the default.
          padSeconds={own || defaultRest}
          onChange={(restSeconds) =>
            changeExercise({ ...target.exercise, restSeconds })
          }
          onClose={closeSheet}
          under={
            <DefaultLine
              own={own !== null}
              defaultSeconds={defaultRest}
              usual={usualRest != null}
              onDefault={() =>
                changeExercise({ ...target.exercise, restSeconds: null })
              }
            />
          }
        >
          {targetKind && hasDoneAs(targetKind) && (
            <DoneAsRow
              doneAs={doneAs}
              failed={savedDoneAs.failed}
              kind={targetKind}
              onPress={() => (doneAs ? setPage("doneAs") : savedDoneAs.retry())}
            />
          )}
          <ExerciseFoot
            name={exerciseName(target.exercise.exerciseId)}
            index={target.place}
            count={target.count}
            onOrder={() => setPage("order")}
            onRemove={() => {
              closeSheet();
              removeExercise(target.exercise.key);
            }}
          />
        </DialSheet>
      )}
      {target && targetKind && doneAs && (
        <DoneAsSheet
          visible={sheet !== null && page === "doneAs"}
          name={exerciseName(target.exercise.exerciseId)}
          kind={targetKind}
          doneAs={doneAs}
          sets={target.exercise.sets}
          onChange={pickDoneAs}
          onBack={() => setPage(null)}
          onClose={closeSheet}
        />
      )}
      {target && (
        <OrderSheet
          visible={sheet !== null && page === "order"}
          items={draft.exercises.map((e) => ({
            key: e.key,
            name: exerciseName(e.exerciseId),
            about: [plural(e.sets.length, "set"), e.notes.trim()]
              .filter(Boolean)
              .join(", "),
            superset: e.supersetGroup,
          }))}
          marked={target.exercise.key}
          onOrder={orderExercises}
          onBack={() => setPage(null)}
          onClose={closeSheet}
        />
      )}
      <Popover spot={folderSpot} onClose={closeFolders}>
        <FolderPicker
          // Starts at the list each time.
          key={folderOpens}
          folders={folders}
          folderId={draft.folderId}
          busy={actions.busy !== null}
          onPick={(folderId) => {
            closeFolders();
            change((d) => ({ ...d, folderId }));
          }}
          onCreate={async (name) => {
            const r = await actions.createFolder(name);
            if (!r.ok) return r.message;
            closeFolders();
            change((d) => ({ ...d, folderId: r.folderId }));
            return null;
          }}
        />
      </Popover>
      <SetMenu
        spot={setSpot}
        content={
          menuSet && menuExercise
            ? setMenuOf({
                exercise: menuExercise,
                before: menuSets.current?.sets ?? menuExercise.sets,
                setKey: menuSet.setKey,
                name: exerciseName(menuExercise.exerciseId),
                canSplit: setFields(
                  items.get(menuExercise.exerciseId)?.kind ?? "weightReps",
                ).includes("reps"),
                justJoined: menuSets.current?.justJoined === true,
                onSets: (sets) => {
                  if (menuSets.current) menuSets.current.justJoined = false;
                  changeExercise({ ...menuExercise, sets });
                },
                onSplit: (sets, justJoined) => {
                  menuSets.current = { spot: setSpot, sets, justJoined };
                  changeExercise({ ...menuExercise, sets });
                },
              })
            : null
        }
        onClose={() => {
          closeBeside();
          setMenuSet(null);
        }}
      />
    </KeyboardAvoidingView>
  );
}

const useStyles = themedStyles((c) => ({
  flex: { flex: 1 },
  screen: { padding: 16, paddingBottom: 24, gap: 12 },
  chips: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 12,
  },
  // As tall as the chip beside it. The rest of its 48 is over the gaps.
  addNote: { marginVertical: -6 },
  empty: { paddingVertical: 48, textAlign: "center", color: c.muted },
  // Docked, so Save and Add exercises stay in reach of a thumb.
  footer: {
    gap: 8,
    paddingHorizontal: 16,
    paddingTop: 8,
    borderTopWidth: 1,
    borderColor: c.line,
    backgroundColor: c.background,
  },
  footerButtons: { flexDirection: "row", alignItems: "center", gap: 8 },
  stacked: { flexDirection: "column", alignItems: "stretch" },
  folder: { maxWidth: "100%" },
  grow: { flex: 1 },
  shrink: { flexShrink: 1 },
  missing: { flex: 1, padding: 24, gap: 12 },
  loading: { marginTop: 48 },
}));
