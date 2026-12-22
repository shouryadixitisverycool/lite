import {
  createRoutine,
  MAX_NOTES_LENGTH,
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
  Animated,
  PanResponder,
  ScrollView,
  StyleSheet,
  View,
} from "react-native";
import { useCrew } from "@/crew/crew-store";
import { Finder } from "@/crew/finder";
import { Gone } from "@/crew/gone";
import { COLD, heatForExercise, heatOf } from "@/crew/heat";
import { Place } from "@/crew/place";
import { BodyRow } from "@/crew/rows";
import { useAppStore } from "@/data/app-store";
import { writeLocal } from "@/data/write";
import { useExerciseCatalog } from "@/exercises/use-exercise-catalog";
import { useRoutineActions } from "@/routines/actions";
import { useRoutineList } from "@/routines/data";
import { AddSet, LiftSheet, SetChip } from "@/routines/lift-sheet";
import {
  changedFields,
  checkDraft,
  type DraftExercise,
  type DraftProblem,
  draftFromRoutine,
  EMPTY_DRAFT,
  move,
  newExercise,
  newSet,
  plural,
  type RoutineDraft,
  sameDraft,
  validationMessage,
} from "@/routines/logic";
import { confirmAction, notify } from "@/settings/confirm";
import type { CameraSpec, FigureSpec } from "@/stage/engine";
import { moveFor, moveOf } from "@/stage/moves";
import { BodyTouch, stage } from "@/stage/stage";
import { Haptic } from "@/ui/haptic";
import { Icon } from "@/ui/icon";
import { Act, Bar, Field, Key, Sheet, Token, useRoom, Wrong } from "@/ui/kit";
import { setLabels } from "@/workout/logic";

type Loaded =
  | { status: "loading" }
  | { status: "missing" }
  | { status: "error"; message: string }
  | { status: "ready"; initial: RoutineDraft };
type Open =
  | { kind: "lift"; key: string; set: string | null }
  | { kind: "folder" }
  | { kind: "newFolder" };

const FOLDER_GONE =
  "That folder was deleted on another device. Pick another, or save without one.";
const NO_PROBLEMS: readonly DraftProblem[] = [];
const NO_SETS: ReadonlySet<string> = new Set();
const STANDING: CameraSpec = {
  at: [0, 0.94, 0],
  height: 2.0,
  width: 1.2,
  pitch: 0.1,
};

/**
 * Builds a routine (`/routines/edit`) or changes one (`?id=`). Your body wears
 * the draft and does the lift you touched last. Nothing is saved until Save,
 * so leaving with changes asks first. `?folderId=` starts it in that folder.
 */
export default function RoutineEditorScreen() {
  const app = useAppStore();
  const router = useRouter();
  const navigation = useNavigation();
  const { me } = useCrew();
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
  const [problems, setProblems] =
    useState<readonly DraftProblem[]>(NO_PROBLEMS);
  /** Lifts being chosen, in order. Null when not choosing. */
  const [picked, setPicked] = useState<readonly Uuid[] | null>(null);
  const [open, setOpen] = useState<Open | null>(null);
  /** The lift the body is doing. */
  const [doing, setDoing] = useState<string | null>(null);
  const [noting, setNoting] = useState(false);
  const [folderName, setFolderName] = useState("");
  const [folderError, setFolderError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const savingRef = useRef(false);
  const addedRef = useRef<readonly Uuid[] | null>(null);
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
  const nameOf = (id: Uuid) =>
    items.get(id)?.name ?? resolveExerciseName(id) ?? "Exercise";

  const dirty = loaded.status === "ready" && !sameDraft(loaded.initial, draft);
  const choosing = picked !== null;
  // The navigation that was held back by the discard question. Replayed once
  // `leaving` has turned the guard off, since dispatching it while the guard
  // is still on just asks again.
  const heldAction = useRef<Parameters<typeof navigation.dispatch>[0] | null>(
    null,
  );
  const asking = useRef(false);
  usePreventRemove(choosing || (dirty && !leaving), ({ data }) => {
    if (choosing) return setPicked(null);
    if (asking.current) return;
    asking.current = true;
    void confirmAction({
      title: routineId ? "Discard your changes?" : "Discard this routine?",
      message: "They aren't saved.",
      confirm: "Discard",
      cancel: "Keep editing",
      destructive: true,
    }).then((yes) => {
      asking.current = false;
      if (!yes || !mounted.current) return;
      heldAction.current = data.action;
      setLeaving(true);
    });
  });
  useEffect(() => {
    if (!leaving) return;
    const action = heldAction.current;
    heldAction.current = null;
    if (action) navigation.dispatch(action);
    // Opened straight from a link or a web reload, there's nothing to go back to.
    else if (router.canGoBack()) router.back();
    else router.replace("/routines");
  }, [leaving, navigation, router]);
  const back = () =>
    router.canGoBack() ? router.back() : router.replace("/routines");

  const change = useCallback((fn: (d: RoutineDraft) => RoutineDraft) => {
    setDraft(fn);
    setProblems((p) => (p.length === 0 ? p : NO_PROBLEMS));
  }, []);
  const changeLift = (next: DraftExercise) =>
    change((d) => ({
      ...d,
      exercises: d.exercises.map((e) => (e.key === next.key ? next : e)),
    }));
  const moveLift = useCallback(
    (key: string, by: -1 | 1) =>
      change((d) => ({
        ...d,
        exercises: move(
          d.exercises,
          d.exercises.findIndex((e) => e.key === key),
          by,
        ),
      })),
    [change],
  );
  const addSet = (e: DraftExercise) => {
    const x = items.get(e.exerciseId);
    if (x) stage.pump(me.id, muscles(x), 0.8);
    setDoing(e.key);
    changeLift({ ...e, sets: [...e.sets, newSet(e.sets.at(-1))] });
  };

  const save = async () => {
    if (savingRef.current || loaded.status !== "ready") return;
    const check = checkDraft(draft, unit);
    if (!check.ok) {
      Haptic.refuse();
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
        setProblems([{ field: { kind: "folder" }, message: FOLDER_GONE }]);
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
  const saveFolder = async () => {
    setFolderError(null);
    const r = await actions.createFolder(folderName);
    if (!mounted.current) return;
    if (r.ok) {
      setOpen(null);
      change((d) => ({ ...d, folderId: r.folderId }));
    } else if (r.message !== null) setFolderError(r.message);
  };

  // The body wears what the routine works, harder for more sets.
  const heat = useMemo(
    () =>
      heatOf(
        draft.exercises.map((e) => ({
          primary: items.get(e.exerciseId)?.primaryMuscles ?? [],
          secondary: items.get(e.exerciseId)?.secondaryMuscles ?? [],
          sets: e.sets.length,
        })),
      ),
    [draft.exercises, items],
  );
  const doingItem = items.get(
    draft.exercises.find((e) => e.key === doing)?.exerciseId ?? "",
  );
  const moveName = doingItem
    ? moveFor(doingItem)
    : draft.exercises.length === 0
      ? "offer"
      : "idle";
  const figures = useMemo<FigureSpec[]>(
    () => [
      {
        id: me.id,
        person: me,
        at: [0, 0],
        heat,
        move: moveName,
        motion: doingItem ? "reps" : "still",
        yaw: doingItem ? moveOf(moveName).yaw : 0,
      },
    ],
    [doingItem, heat, me, moveName],
  );
  const camera = useMemo<CameraSpec>(() => {
    if (!doingItem) return STANDING;
    const tall = moveOf(moveName).tall ?? 1.9;
    return {
      at: [0, tall / 2, 0],
      height: tall + 0.14,
      width: 1.7,
      pitch: 0.12,
    };
  }, [doingItem, moveName]);

  if (loaded.status === "loading")
    return (
      <Place
        person={me}
        figures={figures}
        camera={STANDING}
        open={0.5}
        onBack={back}
      />
    );
  if (loaded.status === "missing")
    return (
      <Gone
        title="Routine not found"
        message="It was deleted, maybe on another device."
        onBack={back}
      />
    );
  if (loaded.status === "error")
    return (
      <Gone
        title="Couldn't load the routine"
        message={loaded.message}
        onBack={back}
      />
    );

  if (picked !== null) {
    const limit = MAX_ROUTINE_EXERCISES - draft.exercises.length;
    const add = () => {
      // Two quick taps land before the first one renders.
      if (addedRef.current === picked) return;
      addedRef.current = picked;
      const added = picked.map(newExercise);
      change((d) => ({ ...d, exercises: [...d.exercises, ...added] }));
      setDoing(added.at(-1)?.key ?? null);
      setPicked(null);
    };
    return (
      <Finder
        catalog={catalog}
        verb="Adds it, or takes it out"
        picked={picked}
        limit={limit}
        onBack={() => setPicked(null)}
        onInfo={(x) =>
          router.push({ pathname: "/exercises/[id]", params: { id: x.id } })
        }
        onPick={(x) => {
          if (picked.includes(x.id))
            return setPicked(picked.filter((id) => id !== x.id));
          if (picked.length >= limit) return Haptic.refuse();
          stage.pump(me.id, muscles(x), 1);
          setPicked([...picked, x.id]);
        }}
        {...(picked.length > 0 && {
          dock: (
            <View style={styles.fill}>
              <Bar
                icon="check"
                label={String(picked.length)}
                spoken={`Add ${plural(picked.length, "exercise")}`}
                haptic="confirm"
                onPress={add}
              />
            </View>
          ),
        })}
      />
    );
  }

  const said = (kind: DraftProblem["field"]["kind"]) =>
    problems.filter((p) => p.field.kind === kind).map((p) => p.message);
  const wrongFor = (key: string) => {
    const mine = problems.filter(
      (p) =>
        (p.field.kind === "exercise" && p.field.key === key) ||
        (p.field.kind === "set" && p.field.exerciseKey === key),
    );
    return {
      messages: [...new Set(mine.map((p) => p.message))],
      sets:
        mine.length === 0
          ? NO_SETS
          : new Set(
              mine.flatMap((p) =>
                p.field.kind === "set" ? [p.field.setKey] : [],
              ),
            ),
    };
  };
  const folders = list?.folders ?? [];
  const folder = folders.find((f) => f.id === draft.folderId);
  const lift =
    open?.kind === "lift"
      ? (draft.exercises.find((e) => e.key === open.key) ?? null)
      : null;
  const liftAt = lift ? draft.exercises.indexOf(lift) : -1;
  const wrong = lift ? wrongFor(lift.key) : { messages: [], sets: NO_SETS };
  const showNote = noting || draft.notes !== "" || said("notes").length > 0;
  return (
    <Place
      person={me}
      figures={figures}
      camera={camera}
      open={0.42}
      touch={
        <BodyTouch
          id={me.id}
          style={styles.fill}
          label={
            doingItem
              ? `Doing ${doingItem.name}`
              : `Your body, wearing ${draft.name || "this routine"}`
          }
          onPerson={() => {
            Haptic.touch();
            setDoing(null);
          }}
        />
      }
      dock={
        <>
          <Key
            icon="plus"
            size={60}
            label="Add exercises"
            disabled={draft.exercises.length >= MAX_ROUTINE_EXERCISES}
            onPress={() => setPicked([])}
          />
          <View style={styles.fill}>
            <Bar
              icon="check"
              label="Save"
              tone={draft.exercises.length === 0 ? "pad" : "solid"}
              spoken={routineId ? "Save routine" : "Create routine"}
              haptic={null}
              busy={saving}
              onPress={() => void save()}
            />
          </View>
        </>
      }
    >
      <Field
        label="Name"
        accessibilityLabel="Routine name"
        value={draft.name}
        onChangeText={(name) => change((d) => ({ ...d, name }))}
        maxLength={MAX_TITLE_LENGTH}
        returnKeyType="done"
        style={styles.name}
        error={said("name")[0]}
        right={
          <View style={styles.tokens}>
            {!showNote && (
              <Key
                icon="note"
                size={44}
                tone="bare"
                label="Add a note"
                onPress={() => setNoting(true)}
              />
            )}
            <Token
              icon="folder"
              label={folder?.name ?? ""}
              spoken={folder ? `Folder ${folder.name}` : "Put it in a folder"}
              selected={folder !== undefined}
              onPress={() => setOpen({ kind: "folder" })}
            />
          </View>
        }
      />
      {showNote && (
        <Field
          label="Note"
          icon="note"
          accessibilityLabel="Routine note"
          multiline
          autoFocus={noting && draft.notes === ""}
          maxLength={MAX_NOTES_LENGTH + 1}
          value={draft.notes}
          onChangeText={(notes) => change((d) => ({ ...d, notes }))}
          error={said("notes")[0]}
        />
      )}
      {[...said("folder"), ...said("exercises")].map((m) => (
        <Wrong key={m}>{m}</Wrong>
      ))}
      {draft.exercises.length === 0 && (
        <Bar
          tall
          icon="plus"
          label="Lift"
          spoken="Add exercises"
          onPress={() => setPicked([])}
        />
      )}
      <Order keys={draft.exercises.map((e) => e.key)} onMove={moveLift}>
        {(key, grip) => {
          const e = draft.exercises.find((x) => x.key === key);
          if (!e) return null;
          const x = items.get(e.exerciseId);
          const name = nameOf(e.exerciseId);
          const bad = wrongFor(key);
          const labels = setLabels(e.sets.map((s) => s.type));
          const show = (set: string | null) => {
            setDoing(key);
            setOpen({ kind: "lift", key, set });
          };
          return (
            <View>
              {/* The grip sits beside the row, so letting go of it can't open the row. */}
              <View style={styles.lift}>
                <View style={styles.fill}>
                  <BodyRow
                    person={me}
                    crop
                    size={56}
                    heat={x ? heatForExercise(x) : COLD}
                    title={name.replace(/ - .*$/, "")}
                    sub={e.notes || null}
                    label={`${name}, ${plural(e.sets.length, "set")}${e.notes ? `. ${e.notes}` : ""}`}
                    hint="Opens its sets, rest and note"
                    onPress={() => show(e.sets[0]?.key ?? null)}
                  />
                </View>
                {grip}
              </View>
              {bad.messages.map((m) => (
                <Wrong key={m}>{m}</Wrong>
              ))}
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                style={styles.sets}
                contentContainerStyle={styles.setsIn}
                keyboardShouldPersistTaps="handled"
              >
                {e.sets.map((s, i) => (
                  <SetChip
                    key={s.key}
                    set={s}
                    label={labels[i] ?? ""}
                    name={name}
                    unit={unit}
                    bad={bad.sets.has(s.key)}
                    onPress={() => show(s.key)}
                  />
                ))}
                <AddSet name={name} onPress={() => addSet(e)} />
              </ScrollView>
            </View>
          );
        }}
      </Order>

      <LiftSheet
        lift={lift}
        item={lift ? items.get(lift.exerciseId) : undefined}
        name={lift ? nameOf(lift.exerciseId) : ""}
        unit={unit}
        setKey={open?.kind === "lift" ? open.set : null}
        onSet={(set) =>
          setOpen((o) => (o?.kind === "lift" ? { ...o, set } : o))
        }
        badSets={wrong.sets}
        messages={wrong.messages}
        first={liftAt <= 0}
        last={liftAt === draft.exercises.length - 1}
        onChange={changeLift}
        onMove={(by) => lift && moveLift(lift.key, by)}
        onRemove={() => {
          setOpen(null);
          if (lift)
            change((d) => ({
              ...d,
              exercises: d.exercises.filter((e) => e.key !== lift.key),
            }));
        }}
        onClose={() => setOpen(null)}
      />
      <Sheet
        visible={open?.kind === "folder" || open?.kind === "newFolder"}
        onClose={() => setOpen(null)}
      >
        {open?.kind === "folder" && (
          <>
            <Act
              icon="close"
              label="No folder"
              selected={draft.folderId === null}
              onPress={() => {
                setOpen(null);
                change((d) => ({ ...d, folderId: null }));
              }}
            />
            {folders.map((f) => (
              <Act
                key={f.id}
                icon="folder"
                label={f.name}
                selected={draft.folderId === f.id}
                onPress={() => {
                  setOpen(null);
                  change((d) => ({ ...d, folderId: f.id }));
                }}
              />
            ))}
            <Act
              icon="plus"
              label="New folder"
              onPress={() => {
                setFolderName("");
                setFolderError(null);
                setOpen({ kind: "newFolder" });
              }}
            />
          </>
        )}
        {open?.kind === "newFolder" && (
          <>
            <Field
              label="Folder name"
              icon="folder"
              autoFocus
              value={folderName}
              onChangeText={(t) => {
                setFolderName(t);
                setFolderError(null);
              }}
              error={folderError}
              returnKeyType="done"
              onSubmitEditing={() => void saveFolder()}
            />
            <Bar
              icon="check"
              label="Save"
              spoken="Create folder"
              busy={actions.busy !== null}
              onPress={() => void saveFolder()}
            />
          </>
        )}
      </Sheet>
    </Place>
  );
}

const muscles = (x: { primaryMuscles: readonly string[] }) =>
  heatForExercise({
    primaryMuscles: x.primaryMuscles,
    secondaryMuscles: [],
  }).flatMap((h, i) => (h > 0 ? [i] : []));

/** A list you reorder by its grips. Rows trade places as the held one passes them. */
function Order({
  keys,
  onMove,
  children,
}: {
  keys: readonly string[];
  onMove: (key: string, by: -1 | 1) => void;
  children: (key: string, grip: React.ReactNode) => React.ReactNode;
}) {
  const room = useRoom();
  const heights = useRef(new Map<string, number>());
  const live = useRef({ keys, onMove });
  live.current = { keys, onMove };
  const [held, setHeld] = useState<string | null>(null);
  const y = useRef(new Animated.Value(0)).current;
  /** How far the row's own place has moved while it was held. */
  const shift = useRef(0);
  const drag = (key: string, dy: number) => {
    const { keys: all, onMove: go } = live.current;
    const i = all.indexOf(key);
    const at = dy - shift.current;
    const next = all[i + (at > 0 ? 1 : -1)];
    const h = next === undefined ? 0 : (heights.current.get(next) ?? 0);
    if (h > 0 && Math.abs(at) > h * 0.55) {
      const by = at > 0 ? 1 : -1;
      shift.current += by * h;
      // Until the new order renders, so one long pull can't act on the old one.
      const swapped = [...all];
      swapped.splice(i, 1);
      swapped.splice(i + by, 0, key);
      live.current = { keys: swapped, onMove: go };
      Haptic.click();
      go(key, by);
    }
    y.setValue(dy - shift.current);
  };
  const drop = () => {
    shift.current = 0;
    Haptic.tick();
    if (stage.calm) {
      y.setValue(0);
      return setHeld(null);
    }
    Animated.spring(y, {
      toValue: 0,
      speed: 24,
      bounciness: 8,
      useNativeDriver: false,
    }).start(() => setHeld(null));
  };
  return keys.map((key) => (
    <Animated.View
      key={key}
      onLayout={(e) =>
        heights.current.set(key, e.nativeEvent.layout.height + GAP)
      }
      style={
        held === key && {
          transform: [{ translateY: y }, { scale: 1.03 }],
          zIndex: 2,
          borderRadius: 24,
          backgroundColor: room.wall,
        }
      }
    >
      {children(
        key,
        keys.length > 1 ? (
          <Grip
            onHold={() => {
              shift.current = 0;
              y.setValue(0);
              Haptic.touch();
              setHeld(key);
            }}
            onDrag={(dy) => drag(key, dy)}
            onDrop={drop}
          />
        ) : null,
      )}
    </Animated.View>
  ));
}

function Grip(props: {
  onHold: () => void;
  onDrag: (dy: number) => void;
  onDrop: () => void;
}) {
  const room = useRoom();
  const live = useRef(props);
  live.current = props;
  const pan = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onPanResponderGrant: () => live.current.onHold(),
      onPanResponderMove: (_, g) => live.current.onDrag(g.dy),
      onPanResponderRelease: () => live.current.onDrop(),
      onPanResponderTerminate: () => live.current.onDrop(),
      onPanResponderTerminationRequest: () => false,
    }),
  ).current;
  // The sheet has Earlier and Later for anyone who can't drag.
  return (
    <View
      {...pan.panHandlers}
      style={styles.grip}
      accessible={false}
      importantForAccessibility="no-hide-descendants"
      testID="grip"
    >
      <Icon name="grip" size={24} color={room.soft} />
    </View>
  );
}

const GAP = 14;
const styles = StyleSheet.create({
  fill: { flex: 1 },
  name: { fontFamily: "AnybodyWide", fontSize: 21, letterSpacing: -0.4 },
  tokens: { flexDirection: "row", alignItems: "center", gap: 2 },
  lift: { flexDirection: "row", alignItems: "center" },
  sets: { flexGrow: 0, marginHorizontal: -18 },
  setsIn: { gap: 7, paddingHorizontal: 18 },
  grip: {
    width: 48,
    height: 56,
    alignItems: "center",
    justifyContent: "center",
  },
});
