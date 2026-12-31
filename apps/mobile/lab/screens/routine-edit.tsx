// A copy of src/app/routines/edit.tsx with other menus. Only for trying them out: change the app's own file for anything else.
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
import {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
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
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAppStore } from "@/data/app-store";
import { writeLocal } from "@/data/write";
import { exerciseSubtitle } from "@/exercises/logic";
import { useExerciseCatalog } from "@/exercises/use-exercise-catalog";
import { useRoutineActions } from "@/routines/actions";
import { FieldError, NotesField } from "@/routines/components";
import { useRoutineList } from "@/routines/data";
import { ExerciseBlock, useNote } from "@/routines/editor";
import { RoutineExercisePicker } from "@/routines/exercise-picker";
import {
  addSetOfType,
  changedFields,
  changeSetType,
  checkDraft,
  type DraftExercise,
  type DraftProblem,
  draftFromRoutine,
  EMPTY_DRAFT,
  newExercise,
  plural,
  type RoutineDraft,
  removeSet,
  type SetColumn,
  sameDraft,
  setFields,
  setTypeName,
  sideOf,
  splitSets,
  validationMessage,
} from "@/routines/logic";
import { useKeyboardRoom } from "@/routines/use-keyboard-room";
import { WeekdayPicker } from "@/routines/weekday-picker";
import { toggleWeekday } from "@/routines/weekdays";
import { confirmAction } from "@/settings/confirm";
import { notifyFailure } from "@/settings/failure";
import { Button } from "@/ui/button";
import { Chip } from "@/ui/chip";
import { Haptic } from "@/ui/haptic";
import { useLargeText } from "@/ui/large-text";
import { MessagePage } from "@/ui/message-page";
import { ScreenTitle } from "@/ui/screen-title";
import { TextField } from "@/ui/text-field";
import { Text, themedStyles, useColors } from "@/ui/theme";
import { useActiveWorkout } from "@/workout/active-workout";
import { workoutEdits } from "@/workout/edits";
import { setNumber } from "@/workout/logic";
import { typeActions } from "@/workout/set-type";
import { hasDoneAs } from "@/workout/sides-logic";
import {
  DoneAsRow,
  DoneAsSheet,
  planFor,
  type RightSides,
  useDoneAs,
} from "../menus/done-as";
import { FolderPicker } from "../menus/folders";
import { OrderFoot } from "../menus/link-row";
import { OrderSheet } from "../menus/order/sheet";
import { Pop } from "../menus/pop";
import { ExerciseRestSheet } from "../menus/rest-menus";
import { Slots } from "../menus/slots";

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

type EditorSheet =
  | { kind: "setType"; exerciseKey: string; setKey: string }
  | { kind: "addSet"; exerciseKey: string }
  | { kind: "exercise"; exerciseKey: string }
  | { kind: "doneAs"; exerciseKey: string }
  | { kind: "order"; exerciseKey: string }
  | { kind: "folder" };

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
  const { restSettings } = useActiveWorkout();
  const { SetMenu } = useContext(Slots);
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
  // `seq` remounts the sheet's form each time it opens, so a cancelled name doesn't come back.
  const [sheet, setSheet] = useState<(EditorSheet & { seq: number }) | null>(
    null,
  );
  const lastSheet = useRef<(EditorSheet & { seq: number }) | null>(null);
  const lastTarget = useRef<DraftExercise | undefined>(undefined);
  // New answers to "How you do it". They wait for Save, like the rest of the draft.
  const [answers, setAnswers] = useState<Readonly<Record<Uuid, DoneAs>>>({});
  // For as long as the editor is open, so picking "Left, then right" again brings them back.
  const takenRights = useRef<RightSides>(new Map());
  const sheetSeq = useRef(0);
  const openSheet = useCallback((s: EditorSheet) => {
    // A keyboard that's already up would cover the sheet's lower buttons.
    Keyboard.dismiss();
    sheetSeq.current += 1;
    setSheet({ ...s, seq: sheetSeq.current });
  }, []);
  if (sheet) lastSheet.current = sheet;
  const askedId = useRef<Uuid | undefined>(undefined);
  if (sheet && "exerciseKey" in sheet)
    askedId.current = draft.exercises.find(
      (e) => e.key === sheet.exerciseKey,
    )?.exerciseId;
  const savedDoneAs = useDoneAs(askedId.current);
  const doneAs = answers[askedId.current ?? ""] ?? savedDoneAs;
  const scroll = useRef<ScrollViewInstance>(null);
  const keyboard = useKeyboardRoom(scroll, sheet !== null);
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
  const openSetType = useCallback(
    (exerciseKey: string, setKey: string) =>
      openSheet({ kind: "setType", exerciseKey, setKey }),
    [openSheet],
  );
  const openAddSet = useCallback(
    (exerciseKey: string) => openSheet({ kind: "addSet", exerciseKey }),
    [openSheet],
  );
  const openRest = useCallback(
    (exerciseKey: string) => openSheet({ kind: "exercise", exerciseKey }),
    [openSheet],
  );
  const openMenu = useCallback(
    (exerciseKey: string) => openSheet({ kind: "exercise", exerciseKey }),
    [openSheet],
  );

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
      await writeLocal(app, async (tx) => {
        for (const [id, answer] of newAnswers)
          await workoutEdits(app).doneAs(tx, id, answer);
        if (routineId && !routineChanged) return;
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
      });
      leavingNow = true;
      if (!mounted.current) return;
      Haptic.confirm();
      leave();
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
  const closeSheet = () => setSheet(null);
  const shownSheet = sheet ?? lastSheet.current;
  // What an exercise's sheet is about. A closing sheet keeps what it showed,
  // because the exercise or set may have just been removed.
  const target =
    shownSheet && "exerciseKey" in shownSheet
      ? sheet
        ? draft.exercises.find((e) => e.key === shownSheet.exerciseKey)
        : lastTarget.current
      : undefined;
  if (sheet) lastTarget.current = target;

  const targetKind = target && (items.get(target.exerciseId)?.kind ?? "");
  const pickDoneAs = (next: DoneAs) => {
    if (!target) return;
    const { exerciseId } = target;
    setAnswers(({ [exerciseId]: _, ...rest }) =>
      next === savedDoneAs ? rest : { ...rest, [exerciseId]: next },
    );
    // It's a setting of the exercise, so it counts for each time it's in here.
    change((d) => ({
      ...d,
      exercises: d.exercises.map((e) =>
        e.exerciseId === target.exerciseId
          ? {
              ...e,
              sets: planFor(e.sets, next, takenRights.current),
            }
          : e,
      ),
    }));
  };

  const setMenu = (on: EditorSheet, e: DraftExercise) => {
    const types = e.sets.map((s) => s.type);
    const setSets = (sets: DraftExercise["sets"]) =>
      changeExercise({ ...e, sets });
    if (on.kind !== "setType")
      return {
        title: "Add set",
        actions: typeActions(setNumber(types, types.length), (type) => {
          Haptic.tap();
          setSets(addSetOfType(e.sets, type));
        }),
      };
    const index = e.sets.findIndex((s) => s.key === on.setKey);
    const set = e.sets[index];
    if (!set) return { title: "", actions: [] };
    const number = setNumber(types, index);
    const kind = items.get(e.exerciseId)?.kind ?? "weightReps";
    return {
      title: set.type === "normal" ? `Set ${number}` : setTypeName(set.type),
      subtitle: exerciseName(e.exerciseId),
      actions: [
        ...typeActions(
          number,
          (type) => setSets(changeSetType(e.sets, on.setKey, type)),
          { current: set.type },
        ),
        ...(setFields(kind).includes("reps") && set.type !== "drop"
          ? [
              {
                label: set.split
                  ? "Join left and right"
                  : "Split left and right",
                onPress: () =>
                  setSets(splitSets(e.sets, on.setKey, !set.split)),
              },
            ]
          : []),
        {
          label: "Remove set",
          danger: true,
          onPress: () => setSets(removeSet(e.sets, on.setKey)),
        },
      ],
    };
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
            <View style={styles.folder}>
              <Chip
                label={folderName ?? "No folder"}
                accessibilityLabel={`Folder, ${folderName ?? "none"}`}
                trailingIcon="keyboard_arrow_down"
                invalid={problemsFor("folder").length > 0}
                haptic="tap"
                onPress={() => openSheet({ kind: "folder" })}
              />
            </View>
            {!note.shown && (
              <Chip
                icon="add"
                label="Note"
                accessibilityLabel="Add a note"
                haptic="tap"
                onPress={note.open}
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
                  onChange={changeExercise}
                  onMenu={openMenu}
                  onRest={openRest}
                  onSetType={openSetType}
                  onAddSet={openAddSet}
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
      <Pop visible={sheet?.kind === "folder"} onClose={closeSheet}>
        <FolderPicker
          folders={folders}
          folderId={draft.folderId}
          onPick={(folderId) => {
            closeSheet();
            change((d) => ({ ...d, folderId }));
          }}
          onCreate={async (name) => {
            const r = await actions.createFolder(name);
            if (!r.ok) return r.message;
            closeSheet();
            change((d) => ({ ...d, folderId: r.folderId }));
            return null;
          }}
        />
      </Pop>
      {target && (
        <ExerciseRestSheet
          visible={sheet?.kind === "exercise"}
          title={exerciseName(target.exerciseId)}
          about={plural(target.sets.length, "set")}
          own={target.restSeconds}
          defaultSeconds={restSettings.defaultSeconds}
          onChange={(restSeconds) => changeExercise({ ...target, restSeconds })}
          onClose={closeSheet}
        >
          {hasDoneAs(targetKind) && targetKind && (
            <DoneAsRow
              doneAs={doneAs}
              kind={targetKind}
              onPress={() =>
                openSheet({ kind: "doneAs", exerciseKey: target.key })
              }
            />
          )}
          <OrderFoot
            name={exerciseName(target.exerciseId)}
            index={draft.exercises.findIndex((e) => e.key === target.key)}
            count={draft.exercises.length}
            onOrder={() =>
              openSheet({ kind: "order", exerciseKey: target.key })
            }
            onRemove={() => {
              closeSheet();
              removeExercise(target.key);
            }}
          />
        </ExerciseRestSheet>
      )}
      {target && targetKind && doneAs && (
        <DoneAsSheet
          visible={sheet?.kind === "doneAs"}
          name={exerciseName(target.exerciseId)}
          kind={targetKind}
          doneAs={doneAs}
          tookRight={target.sets.some(
            (s) => !s.split && takenRights.current.has(s.key),
          )}
          onChange={pickDoneAs}
          onBack={() =>
            openSheet({ kind: "exercise", exerciseKey: target.key })
          }
          onClose={closeSheet}
        />
      )}
      <OrderSheet
        key={shownSheet?.kind === "order" ? shownSheet.seq : 0}
        visible={sheet?.kind === "order"}
        items={draft.exercises.map((e) => ({
          key: e.key,
          name: exerciseName(e.exerciseId),
          about: [plural(e.sets.length, "set"), e.notes.trim()]
            .filter(Boolean)
            .join(", "),
          superset: e.supersetGroup,
        }))}
        marked={shownSheet?.kind === "order" ? shownSheet.exerciseKey : null}
        onOrder={orderExercises}
        onBack={() =>
          shownSheet?.kind === "order" &&
          openSheet({ kind: "exercise", exerciseKey: shownSheet.exerciseKey })
        }
        onClose={closeSheet}
      />
      <SetMenu
        {...(shownSheet && target
          ? setMenu(shownSheet, target)
          : { title: "", actions: [] })}
        visible={
          !!target && (sheet?.kind === "setType" || sheet?.kind === "addSet")
        }
        onClose={closeSheet}
      />
    </KeyboardAvoidingView>
  );
}

const useStyles = themedStyles((c) => ({
  flex: { flex: 1 },
  screen: { padding: 16, paddingBottom: 24, gap: 12 },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 12 },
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
