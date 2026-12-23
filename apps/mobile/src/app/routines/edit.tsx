import {
  createRoutine,
  MAX_ROUTINE_EXERCISES,
  MAX_TITLE_LENGTH,
  RoutineFolderNotFoundError,
  RoutineNotFoundError,
  RoutineValidationError,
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
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AccessibilityInfo,
  KeyboardAvoidingView,
  Pressable,
  ScrollView,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAppStore } from "@/data/app-store";
import { writeLocal } from "@/data/write";
import { useExerciseCatalog } from "@/exercises/use-exercise-catalog";
import { equipmentGlyph, Glyph } from "@/iron/glyph";
import { Fault, Field, IconButton, Pad, Screen } from "@/iron/kit";
import { Missing, Waiting } from "@/iron/missing";
import { Reorder } from "@/iron/reorder";
import { Choice, Sheet } from "@/iron/sheet";
import { BareFloor } from "@/iron/use-stage";
import { useRoutineActions } from "@/routines/actions";
import { NameForm } from "@/routines/components";
import { useRoutineList } from "@/routines/data";
import { PlannedSets, SetLoader } from "@/routines/editor";
import { RoutineExercisePicker } from "@/routines/exercise-picker";
import {
  changedFields,
  checkDraft,
  type DraftExercise,
  type DraftProblem,
  draftFromRoutine,
  EMPTY_DRAFT,
  newExercise,
  type RoutineDraft,
  SET_TYPES,
  type SetColumn,
  sameDraft,
  setTypeName,
  validationMessage,
} from "@/routines/logic";
import { confirmAction, notify } from "@/settings/confirm";
import { Haptic } from "@/ui/haptic";
import { Text, themedStyles, useColors } from "@/ui/theme";
import { RestPicker } from "@/workout/workout-screen";

type Loaded =
  | { status: "loading" }
  | { status: "missing" }
  | { status: "error"; message: string }
  | { status: "ready"; initial: RoutineDraft };

const FOLDER_GONE =
  "That folder was deleted on another device. Pick another, or save without one.";
const NO_MESSAGES: readonly string[] = [];
const NO_PROBLEMS: readonly DraftProblem[] = [];
const NO_BAD_SETS: ReadonlyMap<string, ReadonlySet<SetColumn>> = new Map();

type EditorSheet =
  | { kind: "exercise"; exerciseKey: string }
  | { kind: "folder" }
  | { kind: "setType"; exerciseKey: string; setKey: string }
  | { kind: "newFolder" };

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
  const params = useLocalSearchParams<{ id?: string; folderId?: string }>();
  const routineId = params.id;
  const catalog = useExerciseCatalog();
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
  // The set on the bar, when one is being loaded.
  const [loading, setLoading] = useState<{
    exerciseKey: string;
    setKey: string;
  } | null>(null);
  const [ordering, setOrdering] = useState(false);
  // `seq` remounts the sheet's form each time it opens, so a cancelled name doesn't come back.
  const [sheet, setSheet] = useState<(EditorSheet & { seq: number }) | null>(
    null,
  );
  const lastSheet = useRef<(EditorSheet & { seq: number }) | null>(null);
  const sheetSeq = useRef(0);
  const openSheet = useCallback((s: EditorSheet) => {
    sheetSeq.current += 1;
    setSheet({ ...s, seq: sheetSeq.current });
  }, []);
  if (sheet) lastSheet.current = sheet;
  const [folderError, setFolderError] = useState<string | null>(null);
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
          if (live) setLoaded({ status: "error", message: String(e) });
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

  const dirty = loaded.status === "ready" && !sameDraft(loaded.initial, draft);
  // The navigation that was held back by the discard prompt. Replayed once
  // `leaving` has turned the guard off, since dispatching it while the guard
  // is still on just asks again.
  const heldAction = useRef<Parameters<typeof navigation.dispatch>[0] | null>(
    null,
  );
  usePreventRemove(
    picking || loading !== null || (dirty && !leaving),
    ({ data }) => {
      if (picking) return setPicking(false);
      if (loading) return setLoading(null);
      void confirmAction({
        title: routineId ? "Discard your changes?" : "Discard this routine?",
        confirm: "Discard",
        destructive: true,
      }).then((ok) => {
        if (!ok || !mounted.current) return;
        heldAction.current = data.action;
        setLeaving(true);
      });
    },
  );
  useEffect(() => {
    if (!leaving) return;
    const action = heldAction.current;
    heldAction.current = null;
    if (action) navigation.dispatch(action);
    // Opened straight from a link or a web reload, there's nothing to go back to.
    else if (router.canGoBack()) router.back();
    else router.replace("/routines");
  }, [leaving, navigation, router]);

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
  const removeExercise = useCallback(
    (key: string) =>
      change((d) => ({
        ...d,
        exercises: d.exercises.filter((e) => e.key !== key),
      })),
    [change],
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

  const save = async () => {
    if (savingRef.current || loaded.status !== "ready") return;
    const check = checkDraft(draft, unit);
    if (!check.ok) {
      setProblems(check.problems);
      // The marked field may be far down the screen; screen readers hear the first problem.
      const first = check.problems[0];
      if (first) AccessibilityInfo.announceForAccessibility(first.message);
      return;
    }
    const changed = changedFields(loaded.initial, draft);
    if (routineId && !Object.values(changed).some(Boolean)) {
      // Nothing to write; just leave.
      savingRef.current = true;
      setLeaving(true);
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
      await writeLocal(app, (tx) =>
        routineId
          ? updateRoutine(tx, app.writer, app.db, {
              ownerId: app.ownerId,
              routineId,
              // Only what changed here, so edits synced from another device
              // to the other fields survive.
              ...(changed.name && { name: draft.name }),
              ...(changed.folderId && { folderId: draft.folderId }),
              ...(changed.notes && { notes: check.notes }),
              ...(changed.exercises && { exercises: check.exercises }),
            })
          : createRoutine(tx, app.writer, app.db, {
              ownerId: app.ownerId,
              routineId: createId,
              name: draft.name,
              folderId: draft.folderId,
              notes: check.notes,
              exercises: check.exercises,
            }),
      );
      leavingNow = true;
      if (!mounted.current) return;
      Haptic.confirm();
      setLeaving(true);
    } catch (e) {
      if (!mounted.current) return;
      if (e instanceof RoutineValidationError) {
        const problem = validationMessage(e.reason);
        setProblems([problem]);
        AccessibilityInfo.announceForAccessibility(problem.message);
      } else if (e instanceof RoutineFolderNotFoundError) {
        setDraft((d) => ({ ...d, folderId: null }));
        void refreshList();
        setProblems([
          {
            field: { kind: "folder" },
            message: FOLDER_GONE,
          },
        ]);
        AccessibilityInfo.announceForAccessibility(FOLDER_GONE);
      } else if (e instanceof RoutineNotFoundError) {
        notify(
          "Routine not found",
          "It was deleted on another device, so these changes can't be saved.",
        );
        leavingNow = true;
        setLeaving(true);
      } else notify("Couldn't save the routine", String(e));
    } finally {
      if (!leavingNow) {
        savingRef.current = false;
        if (mounted.current) setSaving(false);
      }
    }
  };

  if (loaded.status === "loading")
    return (
      <Screen onBack="auto">
        <Waiting label="Loading the routine" />
      </Screen>
    );
  if (loaded.status === "missing" || loaded.status === "error")
    return (
      <Screen onBack="auto">
        <Missing
          bare="rack"
          title={
            loaded.status === "missing"
              ? "Routine not found"
              : "Couldn't load the routine"
          }
          detail={loaded.status === "error" ? loaded.message : undefined}
          action="Back"
          onAction={() =>
            router.canGoBack() ? router.back() : router.replace("/routines")
          }
        />
      </Screen>
    );

  if (picking)
    return (
      <RoutineExercisePicker
        catalog={catalog}
        remaining={MAX_ROUTINE_EXERCISES - draft.exercises.length}
        onCancel={() => setPicking(false)}
        onAdd={(ids) => {
          change((d) => ({
            ...d,
            exercises: [...d.exercises, ...ids.map(newExercise)],
          }));
          setPicking(false);
          Haptic.plateOn(0.5);
        }}
      />
    );

  const onBar = loading
    ? draft.exercises.find((e) => e.key === loading.exerciseKey)
    : undefined;
  if (loading && onBar) {
    const item = items.get(onBar.exerciseId);
    return (
      <SetLoader
        exercise={onBar}
        setKey={loading.setKey}
        name={exerciseName(onBar.exerciseId)}
        equipment={item?.equipment ?? null}
        kind={item?.kind ?? "weightReps"}
        unit={unit}
        onChange={changeExercise}
        onPick={(setKey) => setLoading({ ...loading, setKey })}
        onDone={() => setLoading(null)}
      />
    );
  }

  const faults = (kind: DraftProblem["field"]["kind"]) =>
    problems
      .filter((p) => p.field.kind === kind)
      .map((p) => <Fault key={p.message}>{p.message}</Fault>);
  const folders = list?.folders ?? [];
  const shown = sheet ?? lastSheet.current;
  const folder = folders.find((f) => f.id === draft.folderId);
  const inSheet =
    shown?.kind === "exercise"
      ? draft.exercises.find((e) => e.key === shown.exerciseKey)
      : undefined;
  const many = draft.exercises.length > 1;

  return (
    <Screen
      onBack="auto"
      right={
        <>
          {many && (
            <IconButton
              glyph={ordering ? "check" : "grip"}
              label={ordering ? "Done moving" : "Move exercises"}
              onPress={() => setOrdering((o) => !o)}
            />
          )}
          <IconButton
            glyph="folder"
            label={`Folder: ${folder?.name ?? "none"}`}
            tone={folder ? "text" : "muted"}
            onPress={() => openSheet({ kind: "folder" })}
          />
        </>
      }
    >
      <BareFloor />
      <KeyboardAvoidingView style={styles.flex} behavior="padding">
        <ScrollView
          contentContainerStyle={styles.body}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          showsVerticalScrollIndicator={false}
        >
          <Field
            large
            label="Name"
            accessibilityLabel="Routine name"
            value={draft.name}
            invalid={problems.some((p) => p.field.kind === "name")}
            onChangeText={(name) => change((d) => ({ ...d, name }))}
            maxLength={MAX_TITLE_LENGTH}
            autoFocus={!routineId}
            returnKeyType="done"
          />
          {faults("name")}
          {faults("folder")}
          {ordering ? (
            <Reorder
              items={draft.exercises}
              keyOf={(e) => e.key}
              nameOf={(e) => exerciseName(e.exerciseId)}
              rowHeight={60}
              onMove={(from, to) =>
                change((d) => {
                  const next = [...d.exercises];
                  const [e] = next.splice(from, 1);
                  if (e) next.splice(to, 0, e);
                  return { ...d, exercises: next };
                })
              }
              render={(e) => (
                <Text style={styles.name} numberOfLines={1}>
                  {exerciseName(e.exerciseId)}
                </Text>
              )}
            />
          ) : (
            draft.exercises.map((e) => {
              const item = items.get(e.exerciseId);
              const mine = problemsByExercise.get(e.key);
              const name = exerciseName(e.exerciseId);
              return (
                <View key={e.key} style={styles.exercise}>
                  <Pressable
                    onPress={() =>
                      openSheet({ kind: "exercise", exerciseKey: e.key })
                    }
                    accessibilityRole="button"
                    accessibilityLabel={`${name} options`}
                    style={styles.head}
                  >
                    <Glyph
                      name={equipmentGlyph(item?.equipment ?? null)}
                      size={28}
                      color={c.text}
                    />
                    <Text style={styles.name} numberOfLines={2}>
                      {name}
                    </Text>
                    {(mine?.badNotes || mine?.badRest) && (
                      <Glyph name="alert" size={22} color={c.error} />
                    )}
                    <Glyph name="more" size={24} color={c.muted} />
                  </Pressable>
                  {e.notes.trim() !== "" && (
                    <Text style={styles.note} numberOfLines={2}>
                      {e.notes.trim()}
                    </Text>
                  )}
                  <PlannedSets
                    exercise={e}
                    name={name}
                    kind={item?.kind ?? "weightReps"}
                    unit={unit}
                    messages={mine?.messages ?? NO_MESSAGES}
                    badSets={mine?.badSets ?? NO_BAD_SETS}
                    onChange={changeExercise}
                    onLoad={(setKey) =>
                      setLoading({ exerciseKey: e.key, setKey })
                    }
                    onSetType={(setKey) =>
                      openSheet({ kind: "setType", exerciseKey: e.key, setKey })
                    }
                  />
                </View>
              );
            })
          )}
          {faults("exercises")}
          <Pad
            glyph="plus"
            kind={draft.exercises.length === 0 ? "iron" : "steel"}
            accessibilityLabel="Add exercises"
            disabled={draft.exercises.length >= MAX_ROUTINE_EXERCISES}
            onPress={() => setPicking(true)}
          />
          <Field
            label="Notes"
            accessibilityLabel="Routine notes"
            multiline
            value={draft.notes}
            invalid={problems.some((p) => p.field.kind === "notes")}
            onChangeText={(notes) => change((d) => ({ ...d, notes }))}
            style={styles.notes}
          />
          {faults("notes")}
        </ScrollView>
        {(dirty || !routineId) && (
          <View style={[styles.bar, { paddingBottom: 14 + bottom }]}>
            <Pad
              kind="iron"
              tall
              glyph="check"
              accessibilityLabel={routineId ? "Save routine" : "Create routine"}
              busy={saving}
              onPress={() => void save()}
            />
          </View>
        )}
      </KeyboardAvoidingView>
      <Sheet
        visible={sheet !== null}
        onClose={() => setSheet(null)}
        title={inSheet ? exerciseName(inSheet.exerciseId) : undefined}
      >
        {inSheet && (
          <>
            <RestPicker
              value={inSheet.restSeconds}
              onChange={(restSeconds) =>
                changeExercise({ ...inSheet, restSeconds })
              }
            />
            <Field
              label="Note"
              accessibilityLabel={`Notes for ${exerciseName(inSheet.exerciseId)}`}
              multiline
              value={inSheet.notes}
              onChangeText={(notes) => changeExercise({ ...inSheet, notes })}
              style={styles.notes}
            />
            <Choice
              glyph="trash"
              label="Remove"
              accessibilityLabel={`Remove ${exerciseName(inSheet.exerciseId)}`}
              danger
              onPress={() => {
                setSheet(null);
                Haptic.drop(0.3);
                removeExercise(inSheet.key);
              }}
            />
          </>
        )}
        {shown?.kind === "setType" && (
          <SetTypeActions
            sheet={shown}
            draft={draft}
            onPick={(type) => {
              const { exerciseKey, setKey } = shown;
              setSheet(null);
              Haptic.click();
              change((d) => ({
                ...d,
                exercises: d.exercises.map((e) =>
                  e.key !== exerciseKey
                    ? e
                    : {
                        ...e,
                        sets: e.sets.map((s) =>
                          s.key === setKey ? { ...s, type } : s,
                        ),
                      },
                ),
              }));
            }}
            onRemove={() => {
              const { exerciseKey, setKey } = shown;
              setSheet(null);
              Haptic.plateOff(0.3);
              change((d) => ({
                ...d,
                exercises: d.exercises.map((e) =>
                  e.key !== exerciseKey
                    ? e
                    : { ...e, sets: e.sets.filter((s) => s.key !== setKey) },
                ),
              }));
            }}
          />
        )}
        {shown?.kind === "folder" && (
          <>
            {[null, ...folders].map((f) => (
              <Choice
                key={f?.id ?? "none"}
                glyph={f ? "folder" : "rack"}
                label={f?.name ?? "No folder"}
                selected={draft.folderId === (f?.id ?? null)}
                onPress={() => {
                  setSheet(null);
                  change((d) => ({ ...d, folderId: f?.id ?? null }));
                }}
              />
            ))}
            <Choice
              glyph="plus"
              label="New"
              accessibilityLabel="Create folder"
              onPress={() => {
                setFolderError(null);
                openSheet({ kind: "newFolder" });
              }}
            />
          </>
        )}
        {sheet !== null && shown?.kind === "newFolder" && (
          <NameForm
            key={shown.seq}
            initial=""
            busy={actions.busy !== null}
            error={folderError}
            onSubmit={(name) =>
              void (async () => {
                setFolderError(null);
                const r = await actions.createFolder(name);
                if (!mounted.current) return;
                if (r.ok) {
                  setSheet(null);
                  change((d) => ({ ...d, folderId: r.folderId }));
                } else if (r.message !== null) setFolderError(r.message);
              })()
            }
          />
        )}
      </Sheet>
    </Screen>
  );
}

function SetTypeActions({
  sheet,
  draft,
  onPick,
  onRemove,
}: {
  sheet: { exerciseKey: string; setKey: string };
  draft: RoutineDraft;
  onPick: (type: string) => void;
  onRemove: () => void;
}) {
  const exercise = draft.exercises.find((e) => e.key === sheet.exerciseKey);
  const set = exercise?.sets.find((s) => s.key === sheet.setKey);
  if (!set) return null;
  return (
    <>
      {SET_TYPES.map((t) => (
        <Choice
          key={t}
          label={setTypeName(t)}
          selected={set.type === t}
          onPress={() => onPick(t)}
        />
      ))}
      <Choice
        glyph="trash"
        label="Remove"
        accessibilityLabel="Remove set"
        danger
        onPress={onRemove}
      />
    </>
  );
}

const useStyles = themedStyles((c) => ({
  flex: { flex: 1 },
  body: { paddingHorizontal: 20, gap: 16, paddingBottom: 32 },
  exercise: { gap: 8 },
  head: { minHeight: 48, flexDirection: "row", alignItems: "center", gap: 12 },
  name: { flex: 1, fontSize: 24, lineHeight: 26 },
  note: { fontSize: 18, color: c.muted },
  notes: { paddingVertical: 14, textAlignVertical: "top" },
  bar: { paddingHorizontal: 14, paddingTop: 8 },
}));
