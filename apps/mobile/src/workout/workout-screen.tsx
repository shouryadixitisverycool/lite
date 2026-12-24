import {
  type ExerciseItem,
  effectiveRestSecondsAfter,
  epley1RM,
  formatWeight,
  gramsToUnit,
  type PrKind,
  RepsMissingError,
  resolveEffectiveSides,
  resolveExercise,
  restForEntry,
  type SetType,
  type Sides,
  type SyncStoreTx,
  startRest,
  TimeMissingError,
  type Uuid,
  unitToGrams,
} from "@lite/core";
import { Stack, useNavigation, usePathname, useRouter } from "expo-router";
import {
  type Ref,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
} from "react";
import {
  type GestureResponderEvent,
  KeyboardAvoidingView,
  type LayoutChangeEvent,
  Modal,
  Pressable as NativePressable,
  ScrollView,
  useWindowDimensions,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { justFinished } from "@/achievements/use-moment";
import { type AppStore, useAppStore } from "@/data/app-store";
import { exerciseSubtitle } from "@/exercises/logic";
import type { ExerciseCatalog } from "@/exercises/use-exercise-catalog";
import { Segmented } from "@/friends/components";
import { durationLabel, setValueLabel } from "@/friends/logic";
import { countLabel, oneRmLabel } from "@/friends/stats";
import {
  type KnownSetType,
  moveEntry,
  nextSetType,
  prBannerTitle,
  restLabel,
  SET_TYPE_LABELS,
} from "@/history/logic";
import { useKit } from "@/iron/gym";
import { type Kit, nextLighter, rigFor } from "@/iron/load";
import { confirmAction, notify } from "@/settings/confirm";
import { type SyncTrouble, syncTrouble } from "@/settings/logic";
import { useGlWorks } from "@/stage/gl-support";
import { Button } from "@/ui/button";
import { Haptic } from "@/ui/haptic";
import { Icon } from "@/ui/icon";
import { IconButton } from "@/ui/icon-button";
import { NumberPad } from "@/ui/number-pad";
import { NumberStepper } from "@/ui/number-stepper";
import { Pop, Pressable } from "@/ui/pressable";
import { MAX_GRAMS, typedWeight } from "@/ui/stepper-controller";
import { type PadState, padPress } from "@/ui/stepper-logic";
import { tabForPath } from "@/ui/tab-paths";
import { fonts, Text, themedStyles } from "@/ui/theme";
import { useAndroidBack } from "@/ui/use-android-back";
import { useActiveWorkout, useStopwatchState } from "./active-workout";
import { Barbell } from "./barbell";
import {
  ActionSheet,
  type Drafts,
  NotesInput,
  PrBanner,
  privacyAction,
  type SheetAction,
  TitleInput,
  useDrafts,
} from "./components";
import { cleanNotes, workoutEdits } from "./edits";
import { type Lift, LiftStage, type StageHandle } from "./lift-stage";
import { endLiveWeight, showLiveWeight, useLiveWeight } from "./live-weight";
import {
  countLogged,
  deckTarget,
  dropTarget,
  type Focus,
  groupSets,
  hintFor,
  isDrop,
  isWarmup,
  type Lighter,
  lastFor,
  lastGroupFor,
  lastLogged,
  lastTimeLabel,
  MAX_REPS,
  progress,
  repStart,
  setLabels,
  setNumber,
  shownWeightG,
  timeHint,
  type WeightReps,
} from "./logic";
import { PrMark } from "./pr-mark";
import type { EntryView, SetRow, WorkoutView } from "./read-workout";
import { RepStrip } from "./rep-strip";
import { RestBar } from "./rest-bar";
import { RestSheet, restActions } from "./rest-sheet";
import { WorkoutFinishedError } from "./set-actions";
import { SetMark, typeActions } from "./set-type";
import { SidesPill, SidesSheet } from "./sides";
import { countsSides, exampleSet } from "./sides-logic";
import { type StageView, useStageView } from "./stage-view";
import {
  digitsLabel,
  digitsToSeconds,
  MAX_TIME_S,
  pressTimeKey,
  type Stopwatch,
  secondsToDigits,
  spokenTime,
  startStopwatch,
  stopwatchState,
  timeDifference,
  timeLabel,
} from "./stopwatch";
import { revealSet, useRevealAdded } from "./use-reveal-added";
import { openFocus } from "./zen-logic";
import { ZenScreen } from "./zen-screen";
import { ZenSheet } from "./zen-sheet";
import { setZen, useZen, useZenOn } from "./zen-store";

const now = () => new Date().toISOString();

/** How long the PR banner stays before it tucks itself away. */
const PR_BANNER_MS = 6000;

/** Sets of this exercise log one time instead of weight and reps. */
const isTimed = (exercise: ExerciseItem | null) =>
  exercise?.kind === "duration";

/** The exercise's next weight down, for a drop's hint. */
const lighterFor =
  (
    exercise: ExerciseItem | null,
    app: Pick<AppStore, "weightUnit">,
    kit: Kit,
  ): Lighter =>
  (grams) =>
    nextLighter(
      grams,
      exercise?.equipment ?? null,
      app.weightUnit,
      exercise?.kind ?? null,
      kit,
    );

/** What a set or one of its drops is called: "Set 1", "Set 1, drop 2". */
const memberName = (label: string, place: number) =>
  `Set ${label}${place > 0 ? `, drop ${place}` : ""}`;

/** A set with its drops, and the place of one of them in it. */
const groupOf = (entry: EntryView, setId: Uuid) => {
  const group =
    groupSets(entry.sets).find((g) => g.some((s) => s.id === setId)) ?? [];
  return { group, place: group.findIndex((s) => s.id === setId) };
};

/** With less height than this between the system bars, the open number pad takes the 3D weight's place. */
const ROOM_FOR_BOTH = 800;
/** How much of that is text, which grows with the phone's text size. */
const TEXT_ROOM = 150;

/** "saving" is after it closes, until its number is stored. */
type PadPhase = "closed" | "open" | "saving";

/** The deck's number pad, for a check, Finish or another set that comes before its Done. */
interface PadHandle {
  setId: Uuid;
  /** Saves a typed number. False when it isn't one that can be saved, or the save failed. */
  save(): Promise<boolean>;
  /** Saves a valid number, drops any other, and closes the pad. */
  close(): void;
}

type Write = (fn: (tx: SyncStoreTx) => Promise<unknown>) => Promise<boolean>;

type SheetState =
  | { kind: "workout" }
  | { kind: "entry"; entryId: Uuid }
  | { kind: "rest"; entryId: Uuid }
  | { kind: "sides"; entryId: Uuid }
  | { kind: "restTime"; entryId: Uuid }
  | { kind: "set"; entryId: Uuid; setId: Uuid }
  | { kind: "addSet"; entryId: Uuid }
  | null;

interface PrMoment {
  setId: Uuid;
  exerciseId: Uuid;
  kinds: PrKind[];
  /** Bumps on every PR, so a second PR restarts the banner's timer. */
  seq: number;
}

/**
 * The workout screen (UI v1 spec, "Workout"): the exercises scroll on top and
 * the set you're on sits in the pinned deck with the rest strip. The title,
 * notes, set types, order and rest edit as you go, and a PR shows the moment
 * it lands.
 */
export function WorkoutScreen({
  view,
  refresh,
  catalog,
  onEnding,
  onLeave,
}: {
  view: WorkoutView;
  refresh: () => Promise<void>;
  catalog: Pick<ExerciseCatalog, "customById">;
  /** True while Finish or Discard saves, so the route doesn't leave too. False hands leaving back to the route. */
  onEnding: (ending: boolean) => void;
  /** Back to the screen underneath. The workout keeps running. */
  onLeave: () => void;
}) {
  const styles = useStyles();
  const app = useAppStore();
  const kit = useKit(app.weightUnit);
  const router = useRouter();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  // On a tab path the tab bar sits under the deck and keeps clear of the home indicator.
  const deckBottom = tabForPath(usePathname()) === null ? insets.bottom : 0;
  const edits = workoutEdits(app);
  // The open exercise, and the set in it the user picked. Null until the first render.
  const [focus, setFocus] = useState<Focus>(null);
  // The exercise you added last, once it had its chance to open.
  const [seenNew, setSeenNew] = useState<string | null>(null);
  // Without working 3D, the deck has its flat stepper and bar.
  const in3D = useGlWorks();
  const { height: windowHeight, fontScale } = useWindowDimensions();
  const roomForBoth =
    windowHeight - insets.top - insets.bottom >=
    ROOM_FOR_BOTH + TEXT_ROOM * Math.max(0, fontScale - 1);
  const stage = useRef<StageHandle>(null);
  // The deck's number pad covers the rest strip, which stays mounted under it.
  const [padPhase, setPadPhase] = useState<PadPhase>("closed");
  const padOpen = padPhase === "open";
  const [confirming, setConfirming] = useState(false);
  // Holding Finish asks who can see this workout. A tap doesn't.
  const [askingPrivacy, setAskingPrivacy] = useState(false);
  // Who can see it, as picked on the finish sheet. Null leaves it as it is.
  const [pickedPrivate, setPickedPrivate] = useState<boolean | null>(null);
  const [sheet, setSheet] = useState<SheetState>(null);
  // The entry whose note field is open, which of its two notes, and a counter that focuses it.
  const [noteFor, setNoteFor] = useState<{
    entryId: Uuid;
    kind: NoteKind;
    n: number;
  } | null>(null);
  // Bumped to open and focus the workout notes field.
  const [notesFocus, setNotesFocus] = useState(0);
  const drafts = useDrafts();
  // Lasting notes aren't part of the workout, so discarding it still saves them.
  const lastingDrafts = useDrafts();
  const noteFocus = (entryId: Uuid, kind: NoteKind) =>
    noteFor?.entryId === entryId && noteFor.kind === kind ? noteFor.n : 0;
  const added = useRevealAdded();
  // Set synchronously, so a second Finish before the re-read can't push the summary twice.
  const finishing = useRef(false);
  // Sets whose check is being written.
  const toggling = useRef(new Set<Uuid>());
  const addingDrop = useRef(false);
  const pad = useRef<PadHandle>(null);
  const {
    rest,
    restSetId,
    setRest,
    endRestOf,
    passRestOn,
    restDirection,
    restSettings,
    setExerciseRest,
    stopwatch,
    setStopwatch,
  } = useActiveWorkout();
  const [pr, setPr] = useState<PrMoment | null>(null);
  const prSeq = useRef(0);
  // The last set ticked here, so its check pops. One that another phone ticked doesn't.
  const [justTicked, setJustTicked] = useState<Uuid | null>(null);
  const trouble = useSyncTrouble(app, view.unsynced, refresh);
  useMinuteTick();
  const zen = useZenOn(view.id, view.entries);
  const zenStarted = useZen().started;
  const [zenSheet, setZenSheet] = useState(false);

  useEffect(() => {
    // Zen has no banner. It waits until you leave.
    if (!pr || zen) return;
    const t = setTimeout(() => setPr(null), PR_BANNER_MS);
    return () => clearTimeout(t);
  }, [pr, zen]);
  // The moment ends for good once its set is unticked, deleted or loses the
  // PR, so a pull that re-completes it never brings the banner back.
  useEffect(() => {
    if (pr && !prStillDone(pr, view)) setPr(null);
  }, [pr, view]);
  // The pop too, so a pull that ticks the set again stays still.
  useEffect(() => {
    const done = view.entries.some((e) =>
      e.sets.some((x) => x.id === justTicked && x.completedAt !== null),
    );
    if (!done) setJustTicked(null);
  }, [justTicked, view]);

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
            Haptic.reject();
            notify("Add reps first", "Enter the reps, then tick the set.");
            return false;
          }
          if (e instanceof TimeMissingError) {
            Haptic.reject();
            notify(
              "Add a time first",
              "Tap Start or type the time, then tick the set.",
            );
            return false;
          }
          notify("Couldn't save", String(e));
          return false;
        },
      );

  const p = progress(view.entries);
  const workoutId = view.id;
  const startedMs = Date.parse(view.startedAt);
  const exerciseOf = (exerciseId: Uuid) =>
    resolveExercise(exerciseId, catalog.customById);
  const nameOf = (exerciseId: Uuid) =>
    exerciseOf(exerciseId)?.name ?? "Unknown exercise";
  /** The routine's rest, or else the one remembered on this phone. Null: the default. */
  const restOf = (entry: EntryView) =>
    restForEntry(entry, restSettings.exercises);
  /** A rest from the routine changes for this workout only. Default drops both. */
  const pickRest = (entry: EntryView, seconds: number | null) => {
    if (seconds === null || entry.restSeconds === null)
      setExerciseRest(entry.exerciseId, seconds);
    if (entry.restSeconds !== null)
      void write((tx) =>
        edits.entryMeta(tx, entry.id, { restSeconds: seconds }),
      );
  };
  // The set being timed. Its set can go or get logged from another device, and that ends the stopwatch.
  const timingEntry = stopwatch
    ? view.entries.find((e) =>
        e.sets.some((s) => s.id === stopwatch.setId && s.completedAt === null),
      )
    : undefined;
  const timing = timingEntry ? stopwatch : null;
  const orphaned = stopwatch !== null && timing === null;
  useEffect(() => {
    if (orphaned) setStopwatch(null);
  }, [orphaned, setStopwatch]);
  const isEmpty = (entryId: string) =>
    view.entries.find((e) => e.id === entryId)?.sets.length === 0;
  // The set being timed holds the deck, also after a restart. Any other pick stops it first.
  const target = deckTarget(
    view.entries,
    timing && timingEntry
      ? { entryId: timingEntry.id, setId: timing.setId }
      : zen
        ? openFocus(view.entries, focus)
        : focus,
  );
  // The open exercise stays open when you move it, untick a set in it, or another phone logs one elsewhere.
  if (target.entryId !== null && target.entryId !== focus?.entryId)
    setFocus({ entryId: target.entryId, setId: null });
  // One without sets makes way for the exercise you add.
  const newEntry = view.entries.find(added.isNew);
  if (newEntry && newEntry.id !== seenNew) {
    setSeenNew(newEntry.id);
    if (target.entryId && isEmpty(target.entryId))
      setFocus({ entryId: newEntry.id, setId: null });
  }
  const elapsed = durationLabel(Math.max(0, Date.now() - startedMs)) ?? "";
  const notSynced =
    trouble === "stopped" && view.unsynced > 0
      ? `, ${view.unsynced} not synced yet`
      : "";

  const discardNow = () => {
    // The title and note edits go with the workout.
    drafts.drop();
    onEnding(true);
    void write((tx) => edits.discard(tx, workoutId)).then((saved) => {
      if (saved) {
        setRest(workoutId, null);
        setStopwatch(null);
        setPr(null);
      }
      // Still here, so later edits save as usual.
      else drafts.keep();
      onEnding(false);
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

  // Plates still settling and a number still on the pad, saved before the deck moves on. False if they can't be.
  const savePad = async () =>
    (!stage.current || (await stage.current.save())) &&
    (!pad.current || pad.current.save());

  // Sets timed since the screen opened, with that time. A time from a routine or typed in is a plan, so it offers Start and not "Start again".
  const [timedSets, setTimedSets] = useState<ReadonlyMap<Uuid, number>>(
    new Map(),
  );
  const wasTimed = (set: SetRow) =>
    !!set.durationS && timedSets.get(set.id) === set.durationS;
  // The stop being saved, so a second tap waits for it instead of saving a later time.
  const stopping = useRef<Promise<boolean> | null>(null);
  /** Ends the stopwatch and keeps its time on the set, unlogged. A countdown leaves nothing to keep. False if the save failed, and then it runs on. */
  const stopTiming = (): Promise<boolean> => {
    if (stopping.current) return stopping.current;
    if (!timing || !timingEntry) return Promise.resolve(true);
    const { setId } = timing;
    const { seconds } = stopwatchState(timing, Date.now());
    const run = async () => {
      if (
        seconds > 0 &&
        !(await write((tx) => app.actions.setTime(tx, setId, seconds)))
      )
        return false;
      if (seconds > 0) setTimedSets((ids) => new Map(ids).set(setId, seconds));
      setStopwatch(null);
      setFocus({ entryId: timingEntry.id, setId });
      return true;
    };
    stopping.current = run().finally(() => {
      stopping.current = null;
    });
    return stopping.current;
  };
  const startTiming = (set: SetRow) => {
    setRest(workoutId, null);
    const targetS = wasTimed(set) ? null : set.durationS || null;
    setStopwatch(startStopwatch(workoutId, set.id, Date.now(), targetS));
  };
  /** Saves what the deck still holds, a typed number or a running time, before it moves on. */
  const settleDeck = async () => (await stopTiming()) && (await savePad());

  const pick = async (next: Focus) => {
    if (next?.setId !== timing?.setId && !(await settleDeck())) return;
    if (next?.setId !== target.setId) Haptic.tick();
    setFocus(next);
  };
  const leave = async () => {
    // The save can be slow. By then a second tap or another screen may have taken over.
    if ((await savePad()) && navigation.isFocused()) onLeave();
  };

  const openZen = async () => {
    // What you typed or loaded on this screen saves first. A running stopwatch runs on.
    if (!(await savePad())) return;
    drafts.flush();
    lastingDrafts.flush();
    if (zenStarted) setZen({ picked: { workoutId, on: true } });
    else setZenSheet(true);
  };

  // Finish deletes the planned sets, then shows the summary (spec, "Finish").
  const finishNow = () => {
    if (finishing.current) return;
    finishing.current = true;
    setConfirming(false);
    // A title or note typed with the keyboard still up saves first.
    drafts.flush();
    lastingDrafts.flush();
    onEnding(true);
    void write(async (tx) => {
      // Before the finish, so hiding it also stops the "finished" alert to friends.
      // Holding Finish saves what the sheet showed, tapped or not.
      const choice = pickedPrivate ?? (askingPrivacy ? view.private : null);
      if (choice !== null) await edits.setPrivate(tx, workoutId, choice);
      await app.actions.finishWorkout(tx, workoutId, now());
    }).then((saved) => {
      if (!saved) {
        finishing.current = false;
        return onEnding(false);
      }
      Haptic.confirm();
      setRest(workoutId, null);
      setPr(null);
      // The summary, with "vs last time", is the reward for finishing. Skip it
      // if a slow write let the user move on, so it doesn't cover their next screen.
      // Replace, so back from the summary goes home, not to an ended workout.
      if (navigation.isFocused()) {
        justFinished(workoutId);
        router.replace({
          pathname: "/history/[id]",
          params: { id: workoutId, done: "1" },
        });
      } else onEnding(false);
    });
  };
  const finish = async (askPrivacy: boolean) => {
    if (!(await stopTiming())) return;
    if (p.done === 0) {
      Haptic.tap();
      void confirmAction({
        title: "Nothing logged yet",
        message:
          "A workout needs at least one done set to finish. Discard it instead?",
        confirm: "Discard",
        destructive: true,
      }).then((ok) => ok && discardNow());
      return;
    }
    // A number still on the pad saves first. One that can't be saved stays there to fix.
    if (!(await savePad())) return;
    Haptic.tap();
    setPickedPrivate(null);
    setAskingPrivacy(askPrivacy);
    setConfirming(true);
  };

  const move = (entryId: Uuid, direction: -1 | 1) => {
    const next = moveEntry(
      view.entries.map((e) => e.id),
      entryId,
      direction,
    );
    if (next) void write((tx) => edits.reorder(tx, workoutId, next));
  };

  const sidesOf = (entry: EntryView) =>
    resolveEffectiveSides(entry, catalog.customById);
  const setSides = (entry: EntryView, sides: Sides) => {
    // The banner names records that this may take away.
    if (pr?.exerciseId === entry.exerciseId && sides !== sidesOf(entry))
      setPr(null);
    return write((tx) => edits.setSides(tx, entry.id, sides));
  };

  const addExercise = () => {
    router.push({ pathname: "/exercises", params: { workoutId } });
  };

  const removeEntry = (entry: EntryView) => {
    const go = () => void write((tx) => edits.removeEntry(tx, entry.id));
    const done = countLogged(groupSets(entry.sets));
    if (done === 0) return go();
    void confirmAction({
      title: `Remove ${nameOf(entry.exerciseId)}?`,
      message: `Its ${countLabel(done, "logged set")} will be deleted.`,
      confirm: "Remove",
      destructive: true,
    }).then((ok) => ok && go());
  };

  // Logs or unlogs a set. Logging starts its rest, may land a PR and moves the deck on.
  async function toggle(entry: EntryView, set: SetRow) {
    // One write per set at a time, so a quick second tap neither undoes the
    // set nor restarts the rest timer.
    if (toggling.current.has(set.id)) return;
    toggling.current.add(set.id);
    try {
      // The weight on the bar and the number on the pad are what the user sees, so they're what gets logged.
      if (stage.current && !(await stage.current.save())) return;
      // Another set's number saves too, because the deck may move on from it.
      if (pad.current && !(await pad.current.save())) return;
      // The countdown and 0:00 aren't a time, and logging the hint instead isn't what the deck shows.
      if (
        timing?.setId === set.id &&
        stopwatchState(timing, Date.now()).seconds === 0
      )
        return;
      // Logging another set moves on too, and starts its rest. Unticking one doesn't.
      if (set.completedAt === null && !(await stopTiming())) return;
      await toggleNow(entry, set);
    } finally {
      toggling.current.delete(set.id);
    }
  }

  /** Ends the rest if a set or one of its drops started it. */
  function endGroupRest(group: readonly SetRow[]) {
    for (const s of group) endRestOf(s.id);
  }

  async function toggleNow(entry: EntryView, set: SetRow) {
    if (set.completedAt !== null) {
      const saved = await write((tx) => app.actions.uncompleteSet(tx, set.id));
      // Its rest goes with it, also when one of its drops started it. The rest after a later set stays.
      if (!saved) return;
      Haptic.tick();
      endGroupRest(groupOf(entry, set.id).group);
      // Its exercise stays open, also when the deck moved on while this saved. A set you picked stays.
      setFocus((f) =>
        f && (f.setId || isEmpty(f.entryId))
          ? f
          : { entryId: entry.id, setId: null },
      );
      return;
    }
    const out: { earned: PrKind[] | null } = { earned: null };
    const saved = await write(async (tx) => {
      out.earned = await app.actions.completeSet(
        tx,
        set.id,
        now(),
        lighterFor(exerciseOf(entry.exerciseId), app, kit),
      );
    });
    const { earned } = out;
    // Null: a second tap on a set that was already done. No haptic, no new rest.
    if (!saved || earned === null) return;
    // One haptic: the PR one outranks "set done" (docs/UI.md, "Haptics").
    if (earned.length > 0) Haptic.success();
    else Haptic.confirm();
    setJustTicked(set.id);
    const types = entry.sets.map((x) => x.type);
    const { group } = groupOf(entry, set.id);
    const s = effectiveRestSecondsAfter(
      entry,
      entry.sets,
      entry.sets.indexOf(set),
      restSettings,
    );
    const head = group[0] ?? set;
    const n = setLabels(types)[entry.sets.indexOf(head)] ?? "";
    setRest(workoutId, s === null ? null : startRest(Date.now(), s), {
      id: set.id,
      // Warm-ups and failure sets have a letter for a number.
      label: `${nameOf(entry.exerciseId)}${/^\d+$/.test(n) ? `, set ${n}` : ""}`,
    });
    if (earned.length > 0) {
      prSeq.current += 1;
      setPr({
        setId: set.id,
        exerciseId: entry.exerciseId,
        kinds: earned,
        seq: prSeq.current,
      });
    }
    // The deck moves on. What you picked while this saved stays, and so does
    // another set of this exercise that you still have to log.
    const waiting = entry.sets.some(
      (s) => s.id === focus?.setId && s.id !== set.id && s.completedAt === null,
    );
    // What's still open in the set itself comes first.
    const open = group.find((x) => x.id !== set.id && x.completedAt === null);
    setFocus((f) =>
      f && (f === focus || f.setId === set.id) && !waiting
        ? { entryId: entry.id, setId: open?.id ?? null }
        : f,
    );
  }

  const sheetEntry =
    sheet && sheet.kind !== "workout"
      ? view.entries.find((e) => e.id === sheet.entryId)
      : undefined;
  const sheetIndex = sheetEntry ? view.entries.indexOf(sheetEntry) : -1;

  const deckEntry = view.entries.find((e) => e.id === target.entryId);
  const deckIndex =
    deckEntry?.sets.findIndex((s) => s.id === target.setId) ?? -1;
  const deckSet = deckEntry?.sets[deckIndex];
  const deckHint =
    (deckEntry &&
      hintFor(
        deckIndex,
        deckEntry.lastTime,
        deckEntry.sets,
        lighterFor(exerciseOf(deckEntry.exerciseId), app, kit),
      )) ??
    null;
  const deckTimed =
    deckEntry !== undefined && isTimed(exerciseOf(deckEntry.exerciseId));

  // With every set done, the weight you used last on the open exercise stays in view.
  const liftEntry = deckEntry;
  const liftSet = deckSet ?? (deckEntry && lastLogged([deckEntry])?.set);
  const liftExercise = liftEntry ? exerciseOf(liftEntry.exerciseId) : null;
  const liftHint =
    liftEntry && liftSet
      ? hintFor(
          liftEntry.sets.indexOf(liftSet),
          liftEntry.lastTime,
          liftEntry.sets,
          lighterFor(liftExercise, app, kit),
        )
      : null;
  const lift: Lift | null =
    liftEntry && liftSet && !isTimed(liftExercise)
      ? {
          entryId: liftEntry.id,
          setId: liftSet.id,
          done: liftSet.completedAt !== null,
          exerciseId: liftEntry.exerciseId,
          name: nameOf(liftEntry.exerciseId),
          equipment: liftExercise?.equipment ?? null,
          kind: liftExercise?.kind ?? null,
          grams: liftSet.weightG ?? liftHint?.weightG ?? 0,
          lastGrams: liftHint?.weightG ?? null,
          ownGrams: liftEntry.ownWeightsG,
          primaryMuscles: liftExercise?.primaryMuscles ?? [],
          secondaryMuscles: liftExercise?.secondaryMuscles ?? [],
        }
      : null;

  const restingEntryId =
    view.entries.find((e) => e.sets.some((s) => s.id === restSetId))?.id ??
    null;
  // With no muscles to show, and for your own weight, there is only one thing
  // to see. With every set done there is no button, so the weight stays.
  const swaps =
    lift !== null &&
    deckSet !== undefined &&
    lift.primaryMuscles.length > 0 &&
    rigFor(lift.equipment, app.weightUnit, lift.kind).kind !== "body";
  const stageView = useStageView({
    entryId: lift?.entryId ?? null,
    swaps: in3D && swaps,
    closes: deckSet !== undefined && !deckTimed,
    rest,
    restingHere: restingEntryId !== null && restingEntryId === lift?.entryId,
    busy: padPhase !== "closed",
  });
  const deckClosed = stageView.show === "closed";
  const { deckGrows } = added;
  // A closing deck gives the list room, so nothing goes out of view.
  useLayoutEffect(() => {
    if (!deckClosed || padPhase !== "closed") deckGrows();
  }, [deckClosed, padPhase, deckGrows]);
  const touchScreen = (e: GestureResponderEvent) =>
    stageView.touchScreen(e.nativeEvent.touches.length > 0);

  const addSet = async (entry: EntryView, type: SetType = "normal") => {
    if (!(await settleDeck())) return;
    Haptic.tap();
    const setId = app.newId();
    // One at the end shows with "Add set" under it. The deck brings any other into view.
    if (type !== "warmup") revealSet(setId);
    // The deck moves to the new set once it's saved (spec, "Add set").
    if (await write((tx) => app.actions.addSet(tx, entry.id, setId, type)))
      setFocus({ entryId: entry.id, setId });
  };

  /**
   * Adds a drop to a set and opens it in the deck, or first what's still open above it. The set
   * isn't over, so its rest ends.
   */
  const addDrop = async (entry: EntryView, set: SetRow) => {
    // One at a time, so a quick second tap doesn't add another.
    if (addingDrop.current) return;
    addingDrop.current = true;
    try {
      if (!(await settleDeck())) return;
      Haptic.tap();
      const dropId = app.newId();
      if (!(await write((tx) => app.actions.addDrop(tx, set.id, dropId))))
        return;
      const { group } = groupOf(entry, set.id);
      endGroupRest(group);
      const open = group.find((s) => s.completedAt === null);
      setFocus({ entryId: entry.id, setId: open?.id ?? dropId });
    } finally {
      addingDrop.current = false;
    }
  };

  const changeType = async (entry: EntryView, setId: Uuid, type: SetType) => {
    if (!(await write((tx) => edits.setType(tx, setId, type)))) return;
    if (type !== "drop") return;
    // It joins the set above. With anything open in the two, that set isn't over.
    const groups = groupSets(entry.sets);
    const at = groups.findIndex((g) => g[0]?.id === setId);
    const joined = groups.slice(Math.max(0, at - 1), at + 1).flat();
    if (joined.some((s) => s.completedAt === null)) endGroupRest(joined);
  };

  // One tap adds a drop to the set you just logged, until something in it is open.
  const lastDone = lastLogged(view.entries);
  const lastGroup = lastDone
    ? groupOf(lastDone.entry, lastDone.set.id).group
    : [];
  const dropOn =
    lastDone &&
    !isTimed(exerciseOf(lastDone.entry.exerciseId)) &&
    !isWarmup(lastGroup[0]) &&
    lastGroup.every((s) => s.completedAt !== null)
      ? (lastGroup[0] ?? null)
      : null;

  const deleteSet = (set: SetRow) => {
    const others = (
      view.entries.find((e) => e.sets.some((s) => s.id === set.id))?.sets ?? []
    ).filter((s) => s.id !== set.id);
    // Without this logged set the exercise is still a finished one you opened, so it stays open.
    const next =
      set.completedAt === null || others.some((s) => s.completedAt === null)
        ? null
        : (others.at(-1)?.id ?? set.id);
    const go = () => {
      setFocus((f) => (f?.setId === set.id ? { ...f, setId: next } : f));
      // Unticking what's left of the set still ends its rest.
      const heir = view.entries
        .flatMap((e) => groupSets(e.sets))
        .find((g) => g.some((s) => s.id === set.id))
        ?.find((s) => s.id !== set.id);
      if (heir) passRestOn(set.id, heir.id);
      void write((tx) => edits.deleteSet(tx, set.id));
    };
    if (set.completedAt === null) return go();
    // A logged set can hold PRs, and later ones recompute without it.
    void confirmAction({
      title: isDropOf(view, set) ? "Delete this drop?" : "Delete this set?",
      message: "It's logged, and you can't undo this.",
      confirm: "Delete",
      destructive: true,
    }).then((ok) => ok && go());
  };

  const content: SheetContent | null = (() => {
    if (sheet?.kind === "workout")
      return {
        title: view.title.trim() || "Workout",
        subtitle: `${p.done} of ${p.total} sets done`,
        actions: [
          // An empty workout has its own button in the list.
          ...(view.entries.length > 0
            ? [
                {
                  label: "Add exercise",
                  haptic: "none" as const,
                  onPress: addExercise,
                },
              ]
            : []),
          // The leave control took Friends' header spot. The bar on Friends comes back here.
          {
            label: "Friends",
            haptic: "none",
            onPress: () => router.push("/friends"),
          },
          {
            label: view.notes === null ? "Add notes" : "Edit notes",
            onPress: () => setNotesFocus((n) => n + 1),
          },
          privacyAction(
            view.private,
            (isPrivate) =>
              void write((tx) => edits.setPrivate(tx, workoutId, isPrivate)),
          ),
          { label: "Discard workout", danger: true, onPress: discard },
        ],
      };
    if (!sheetEntry) return null;
    const name = nameOf(sheetEntry.exerciseId);
    if (sheet?.kind === "entry")
      return {
        title: name,
        subtitle: `Rest ${restLabel(restOf(sheetEntry), restSettings.defaultSeconds).toLowerCase()}`,
        actions: entryActions({
          entry: sheetEntry,
          index: sheetIndex,
          count: view.entries.length,
          name,
          rest: restLabel(restOf(sheetEntry), restSettings.defaultSeconds),
          onMove: (d) => move(sheetEntry.id, d),
          onNote: (kind) =>
            setNoteFor((f) => ({
              entryId: sheetEntry.id,
              kind,
              n: (f?.n ?? 0) + 1,
            })),
          onRest: () => setSheet({ kind: "rest", entryId: sheetEntry.id }),
          onRemove: () => removeEntry(sheetEntry),
        }),
      };
    if (sheet?.kind === "rest")
      return {
        title: "Rest timer",
        subtitle: `After each set of ${name}`,
        actions: restActions({
          seconds: restOf(sheetEntry),
          defaultSeconds: restSettings.defaultSeconds,
          onPick: (seconds) => pickRest(sheetEntry, seconds),
          onOther: () => setSheet({ kind: "restTime", entryId: sheetEntry.id }),
        }),
      };
    if (sheet?.kind === "set")
      return setSheetContent({
        entry: sheetEntry,
        setId: sheet.setId,
        name,
        timed: isTimed(exerciseOf(sheetEntry.exerciseId)),
        onType: (setId, type) => void changeType(sheetEntry, setId, type),
        onAddDrop: (set) => void addDrop(sheetEntry, set),
        onDelete: deleteSet,
      });
    if (sheet?.kind === "addSet") {
      const types = sheetEntry.sets.map((s) => s.type);
      const parent = dropTarget(sheetEntry.sets);
      return {
        title: "Add set",
        subtitle: name,
        actions: typeActions(
          setNumber(types, types.length),
          (type) =>
            void (type === "drop" && parent
              ? addDrop(sheetEntry, parent)
              : addSet(sheetEntry, type)),
          // A time has no weight to drop.
          {
            drops:
              parent !== null && !isTimed(exerciseOf(sheetEntry.exerciseId)),
          },
        ),
      };
    }
    return null;
  })();

  const finishSheet = (
    <FinishSheet
      visible={confirming}
      title={view.title.trim() || "workout"}
      toDrop={p.toDrop}
      isPrivate={pickedPrivate ?? view.private}
      askPrivacy={askingPrivacy}
      onPrivate={setPickedPrivate}
      onFinish={finishNow}
      onCancel={() => setConfirming(false)}
    />
  );

  if (zen) {
    const undo = async () => {
      const last = lastLogged(view.entries);
      if (!last) return;
      await toggle(last.entry, last.set);
      // Back to that set, also when the deck had moved on to its drop.
      setFocus({ entryId: last.entry.id, setId: last.set.id });
    };
    return (
      <>
        {/* A swipe back would leave the workout, not Zen. */}
        <Stack.Screen options={{ headerShown: false, gestureEnabled: false }} />
        <ZenScreen
          view={view}
          next={
            deckEntry && deckSet ? { entry: deckEntry, set: deckSet } : null
          }
          exercise={liftExercise}
          hint={deckHint}
          hintS={
            deckEntry
              ? timeHint(deckIndex, deckEntry.lastTime, deckEntry.sets)
              : null
          }
          timedBefore={deckSet !== undefined && wasTimed(deckSet)}
          rest={rest}
          restDirection={restDirection}
          keepRinging={
            restSettings.keepRinging &&
            (restSettings.sound || restSettings.vibration)
          }
          stopwatch={timing}
          unit={app.weightUnit}
          kit={kit}
          onLog={() => {
            if (deckEntry && deckSet) void toggle(deckEntry, deckSet);
          }}
          onUndo={() => void undo()}
          onRest={(timer) => setRest(workoutId, timer)}
          onStart={() => deckSet && startTiming(deckSet)}
          onCancel={() => void stopTiming()}
          onWeight={async (grams) =>
            deckSet !== undefined &&
            write((tx) => app.actions.setWeight(tx, deckSet.id, grams))
          }
          onReps={async (reps) =>
            deckSet !== undefined &&
            write((tx) => app.actions.setReps(tx, deckSet.id, reps))
          }
          onFinish={() => void finish(false)}
          onLeave={() => setZen({ picked: { workoutId, on: false } })}
        />
        {finishSheet}
      </>
    );
  }

  return (
    <View
      style={[styles.workout, { paddingTop: insets.top }]}
      onTouchStart={(e) =>
        stageView.touchScreen(true, e.nativeEvent.touches.length === 1)
      }
      onTouchEnd={touchScreen}
      onTouchCancel={touchScreen}
    >
      <Stack.Screen options={{ headerShown: false, gestureEnabled: true }} />
      <View style={styles.header}>
        <Pressable
          onPress={() => void leave()}
          hitSlop={4}
          accessibilityRole="button"
          accessibilityLabel="Leave workout"
          accessibilityHint="Goes back. The workout keeps running."
          style={styles.leave}
        >
          <Icon name="keyboard_arrow_down" />
        </Pressable>
        <View style={styles.grow}>
          <TitleInput
            value={view.title}
            drafts={drafts}
            onCommit={(title) =>
              write((tx) => edits.meta(tx, workoutId, { title }))
            }
          />
          <Text role="small">
            {elapsed}, {p.done} of {p.total} sets
            {view.private ? ", private" : ""}
            {notSynced}
          </Text>
          {trouble === "unreachable" && (
            <Text role="small" style={styles.syncTrouble}>
              Can't reach your server
              {view.unsynced > 0 ? `, ${view.unsynced} not synced yet` : ""}
            </Text>
          )}
          {trouble === "rejected" && (
            <Pressable
              feedback="dim"
              onPress={() =>
                router.push({ pathname: "/settings", params: { errors: "1" } })
              }
              hitSlop={4}
              accessibilityRole="link"
              accessibilityLabel="Sync stopped: the server rejected a change"
              accessibilityHint="Opens Settings with the changes the server refused"
              style={styles.syncLink}
            >
              <Text role="small" style={styles.syncTrouble}>
                Sync stopped: the server rejected a change
              </Text>
              <Icon name="chevron_right" size="small" color="error" />
            </Pressable>
          )}
        </View>
        {p.total > 0 && (
          <Button
            label="Zen"
            kind="plain"
            accessibilityLabel="Zen mode"
            onPress={() => void openZen()}
          />
        )}
        <Button
          label="Finish"
          haptic="none"
          onPress={() => void finish(false)}
          onLongPress={() => void finish(true)}
          longPressLabel="Finish and choose who can see it"
        />
        <Pressable
          haptic="tap"
          onPress={() => setSheet({ kind: "workout" })}
          hitSlop={4}
          accessibilityRole="button"
          accessibilityLabel="Workout options"
          style={styles.menu}
        >
          <Icon name="more_horiz" color="muted" />
        </Pressable>
      </View>
      {/* Only the list makes room for the keyboard, which may cover the deck: a note needs the space more. */}
      <KeyboardAvoidingView style={styles.grow} behavior="padding">
        <ScrollView
          {...added.list}
          onScrollBeginDrag={() => stageView.dragScreen(true)}
          onScrollEndDrag={() => stageView.dragScreen(false)}
          contentContainerStyle={styles.list}
          keyboardShouldPersistTaps="handled"
        >
          {(view.notes !== null || notesFocus > 0) && (
            <View style={styles.notes}>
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
            </View>
          )}
          {view.entries.length === 0 && (
            <View style={styles.empty}>
              <Text role="heading">Empty workout</Text>
              <Text role="small">
                Add your first exercise. Last time's weights fill in as hints,
                so a planned set is one tap.
              </Text>
            </View>
          )}
          {view.entries.map((entry) => {
            const exercise = exerciseOf(entry.exerciseId);
            return entry.id === target.entryId ? (
              <OpenEntry
                key={entry.id}
                app={app}
                entry={entry}
                onLayout={(e) => added.onEntryLayout(entry, e)}
                onRowLayout={added.onRowLayout}
                onValueLayout={added.onValueLayout}
                showSet={added.showSet}
                exercise={exercise}
                rest={restOf(entry)}
                sides={sidesOf(entry)}
                onSides={() => setSheet({ kind: "sides", entryId: entry.id })}
                onSwitchSides={() =>
                  setSides(entry, sidesOf(entry) === 2 ? 1 : 2)
                }
                deckSetId={target.setId}
                stopwatch={timing}
                justTicked={justTicked}
                dropOn={dropOn?.id ?? null}
                onAddDrop={(set) => void addDrop(entry, set)}
                onOpenExercise={() => {
                  // Its page shows the note too.
                  lastingDrafts.flush();
                  router.push({
                    pathname: "/exercises/[id]",
                    params: { id: entry.exerciseId },
                  });
                }}
                onMenu={() => setSheet({ kind: "entry", entryId: entry.id })}
                onSetMenu={(setId) =>
                  setSheet({ kind: "set", entryId: entry.id, setId })
                }
                onCycleType={(set) => {
                  Haptic.tick();
                  // Never into a drop, which would join the set above, or into a warm-up with drops.
                  let next = nextSetType(set.type);
                  if (next === "warmup" && hasDrops(entry, set))
                    next = nextSetType(next);
                  if (next === "drop") next = nextSetType(next);
                  void write((tx) => edits.setType(tx, set.id, next));
                }}
                noteFocus={noteFocus(entry.id, "workout")}
                lastingNoteFocus={noteFocus(entry.id, "lasting")}
                drafts={drafts}
                lastingDrafts={lastingDrafts}
                onLastingNoteCommit={(text) =>
                  write((tx) => edits.lastingNote(tx, entry.exerciseId, text))
                }
                onNoteCommit={(text) =>
                  write(async (tx) => {
                    // Removed while its note was still being typed: nothing to save.
                    if (!(await tx.getEntry(entry.id))) return;
                    await edits.entryMeta(tx, entry.id, {
                      notes: cleanNotes(text),
                    });
                  })
                }
                onNoteBlur={(kind, draft) => {
                  // Stays open while a new note saves; only a blank one closes.
                  if (draft.trim() === "")
                    setNoteFor((f) =>
                      f?.entryId === entry.id && f.kind === kind ? null : f,
                    );
                }}
                onPick={(setId) => void pick({ entryId: entry.id, setId })}
                onToggle={(set) => void toggle(entry, set)}
                onAddSet={() => void addSet(entry)}
                onAddMenu={() =>
                  setSheet({ kind: "addSet", entryId: entry.id })
                }
              />
            ) : (
              <ClosedEntry
                key={entry.id}
                app={app}
                entry={entry}
                onLayout={(e) => added.onEntryLayout(entry, e)}
                exercise={exercise}
                onAddDrop={
                  dropOn && entry.sets.includes(dropOn)
                    ? () => void addDrop(entry, dropOn)
                    : null
                }
                onOpen={() =>
                  void pick({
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
          {view.entries.length === 0 && (
            <View style={styles.addExercise}>
              <Button
                label="Add exercise"
                haptic="none"
                kind="plain"
                onPress={addExercise}
              />
            </View>
          )}
        </ScrollView>
      </KeyboardAvoidingView>
      <View style={[styles.deck, { paddingBottom: deckBottom }]}>
        {deckEntry && deckSet && deckTimed && (
          <TimedDeck
            key={deckSet.id}
            ref={pad}
            app={app}
            entry={deckEntry}
            set={deckSet}
            hintS={timeHint(deckIndex, deckEntry.lastTime, deckEntry.sets)}
            lastS={
              lastFor(deckIndex, deckEntry.lastTime, deckEntry.sets)
                ?.durationS || null
            }
            stopwatch={timing}
            justTicked={deckSet.id === justTicked}
            timedBefore={wasTimed(deckSet)}
            write={write}
            onStart={() => startTiming(deckSet)}
            onStop={() => void stopTiming()}
            onToggle={() => void toggle(deckEntry, deckSet)}
            onPadPhase={setPadPhase}
          />
        )}
        {in3D && lift && (
          <LiftStage
            ref={stage}
            lift={lift}
            idle={!deckSet}
            unit={app.weightUnit}
            view={stageView}
            restingEntryId={restingEntryId}
            isDone={(id) =>
              view.entries.some((e) =>
                e.sets.some((s) => s.id === id && s.completedAt !== null),
              )
            }
            hidden={deckClosed || (padOpen && !roomForBoth)}
            padBusy={padPhase !== "closed"}
            onClosePad={() => pad.current?.close()}
            onLive={showLiveWeight}
            onWeight={async (setId, grams) => {
              const saved = await write((tx) =>
                app.actions.setWeight(tx, setId, grams),
              );
              endLiveWeight(setId, grams, saved);
              return saved;
            }}
          />
        )}
        {deckEntry && deckSet && !deckTimed && (
          <Deck
            // By unit too, so a number typed in kg can't be saved as lb.
            key={`${deckSet.id} ${app.weightUnit}`}
            ref={pad}
            app={app}
            entry={deckEntry}
            set={deckSet}
            hint={deckHint}
            in3D={in3D}
            view={stageView}
            swaps={in3D && swaps}
            equipment={exerciseOf(deckEntry.exerciseId)?.equipment ?? null}
            write={write}
            justTicked={deckSet.id === justTicked}
            onToggle={() => void toggle(deckEntry, deckSet)}
            onPadPhase={setPadPhase}
          />
        )}
        {/* Outside the keyed deck: a remount would hide the lock-screen rest notification. */}
        {/* A timed set has its Start there, so the strip shows only while resting. */}
        <View
          style={
            (padOpen || !restSettings.on || (deckSet && deckTimed && !rest)) &&
            styles.hidden
          }
        >
          <RestBar
            timer={rest}
            direction={restDirection}
            onChange={(timer) => setRest(workoutId, timer)}
          />
        </View>
      </View>
      {pr && prStillDone(pr, view) && (
        <View style={[styles.bannerSpot, { top: insets.top }]}>
          <PrBanner
            key={pr.seq}
            title={prBannerTitle(pr.kinds)}
            subtitle={prSubtitle(pr, view, nameOf(pr.exerciseId), app)}
            onDismiss={() => setPr(null)}
          />
        </View>
      )}

      {finishSheet}
      {zenSheet && (
        <ZenSheet workoutId={workoutId} onClose={() => setZenSheet(false)} />
      )}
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
      <SidesSheet
        open={
          sheet?.kind === "sides" && sheetEntry
            ? {
                name: nameOf(sheetEntry.exerciseId),
                sides: sidesOf(sheetEntry),
                example: exampleSet([
                  ...sheetEntry.lastTime,
                  ...sheetEntry.sets.filter((s) => s.completedAt !== null),
                ]),
              }
            : null
        }
        unit={app.weightUnit}
        onChange={(sides) => {
          if (sheetEntry) void setSides(sheetEntry, sides);
        }}
        onClose={() => setSheet(null)}
      />
      {sheet?.kind === "restTime" && sheetEntry && (
        <RestSheet
          title={nameOf(sheetEntry.exerciseId)}
          seconds={restOf(sheetEntry) || restSettings.defaultSeconds}
          onDone={(seconds) => {
            setSheet(null);
            pickRest(sheetEntry, seconds);
          }}
          onClose={() => setSheet(null)}
        />
      )}
    </View>
  );
}

/**
 * Why sync is stuck, for the header. It holds through a retry's own cycle
 * until one succeeds. The count only changes when a push lands, which re-reads
 * nothing on its own, so while sets wait this re-reads after every cycle.
 */
function useSyncTrouble(
  app: AppStore,
  unsynced: number,
  refresh: () => Promise<void>,
): SyncTrouble | null {
  const [trouble, setTrouble] = useState(() =>
    syncTrouble(app.sync.engine.getState()),
  );
  const waiting = useRef(unsynced);
  waiting.current = unsynced;
  useEffect(
    () =>
      app.sync.engine.subscribe((e) => {
        if (e.type === "cycle_backoff") {
          setTrouble("unreachable");
          void refresh();
        } else if (e.type === "blocked") {
          setTrouble(syncTrouble({ status: "blocked", block: e.block }));
          void refresh();
        } else if (e.type === "cycle_succeeded") {
          setTrouble(null);
          if (waiting.current > 0) void refresh();
        }
      }),
    [app, refresh],
  );
  return trouble;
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
 * The bottom sheet Finish opens, with how many planned sets it drops and
 * whether the workout is private. Holding Finish adds the choice of who can
 * see it. Tapping outside keeps going.
 */
function FinishSheet(props: {
  visible: boolean;
  title: string;
  toDrop: number;
  isPrivate: boolean;
  askPrivacy: boolean;
  onPrivate(isPrivate: boolean): void;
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
      statusBarTranslucent
    >
      <View style={styles.sheetRoot}>
        <NativePressable
          style={styles.scrim}
          onPress={props.onCancel}
          accessibilityRole="button"
          accessibilityLabel="Keep going"
        />
        <View
          testID="finish-sheet"
          style={[styles.sheet, { paddingBottom: insets.bottom + 8 }]}
        >
          <Text role="title">Finish {props.title}?</Text>
          {n > 0 && (
            <Text role="small" style={styles.sheetLine}>
              {n === 1
                ? "1 planned set wasn't done and will be dropped."
                : `${n} planned sets weren't done and will be dropped.`}
            </Text>
          )}
          {props.askPrivacy ? (
            <View style={styles.sheetPrivacy}>
              <Text role="small">Who can see it</Text>
              <Segmented
                label="Who can see it"
                value={props.isPrivate ? "me" : "friends"}
                onChange={(v) => props.onPrivate(v === "me")}
                options={[
                  { value: "friends", label: "Friends" },
                  { value: "me", label: "Only me", icon: "lock" },
                ]}
              />
            </View>
          ) : (
            props.isPrivate && (
              <View style={styles.sheetPrivate}>
                <Icon name="lock" size="small" color="muted" />
                <Text role="small">Only you can see this</Text>
              </View>
            )
          )}
          <View style={styles.sheetButtons}>
            <Button
              label="Finish"
              kind="primary"
              haptic="none"
              onPress={props.onFinish}
            />
            <Button label="Keep going" kind="plain" onPress={props.onCancel} />
          </View>
        </View>
      </View>
    </Modal>
  );
}

/** The note that stays with the exercise, or the one for this workout only. */
type NoteKind = "lasting" | "workout";

function entryActions(o: {
  entry: EntryView;
  index: number;
  count: number;
  name: string;
  rest: string;
  onMove: (direction: -1 | 1) => void;
  onNote: (kind: NoteKind) => void;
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
      label: o.entry.lastingNote ? "Edit exercise note" : "Add exercise note",
      onPress: () => o.onNote("lasting"),
    },
    {
      label: o.entry.notes
        ? "Edit note for this workout"
        : "Add note for this workout",
      onPress: () => o.onNote("workout"),
    },
    {
      label: "Rest timer",
      hint: o.rest,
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
  timed,
  onType,
  onAddDrop,
  onDelete,
}: {
  entry: EntryView;
  setId: Uuid;
  name: string;
  timed: boolean;
  onType: (setId: Uuid, type: SetType) => void;
  onAddDrop: (set: SetRow) => void;
  onDelete: (set: SetRow) => void;
}): SheetContent | null {
  const set = entry.sets.find((s) => s.id === setId);
  // The set was deleted, e.g. by Finish on another phone.
  if (!set) return null;
  const types = entry.sets.map((s) => s.type);
  const number = setNumber(types, entry.sets.indexOf(set));
  const groups = groupSets(entry.sets);
  const { group, place } = groupOf(entry, setId);
  const head = group[0] ?? set;
  const above = groups[groups.findIndex((g) => g[0] === head) - 1];
  const headLabel = setLabels(types)[entry.sets.indexOf(head)] ?? "";
  return {
    title:
      place > 0 || set.type === "normal"
        ? memberName(headLabel, place)
        : (SET_TYPE_LABELS[set.type as KnownSetType] ?? "Set"),
    subtitle: name,
    actions: [
      ...typeActions(
        number,
        (type) => {
          if (set.type !== type) onType(set.id, type);
        },
        {
          current: set.type,
          // A drop needs a working set above it, and a weight to drop.
          drops: !timed && !!above && !isWarmup(above[0]),
          warmups: !hasDrops(entry, set),
        },
      ),
      ...(timed || isWarmup(head)
        ? []
        : [
            {
              label: "Add drop",
              haptic: "none" as const,
              onPress: () => onAddDrop(set),
            },
          ]),
      {
        label:
          place > 0
            ? `Delete drop ${place}`
            : group.length > 1
              ? "Delete set, keep its drops"
              : "Delete set",
        danger: true,
        onPress: () => onDelete(set),
      },
    ],
  };
}

/** Whether a drop comes right after a set. */
const hasDrops = (entry: EntryView, set: SetRow) =>
  isDrop(entry.sets, entry.sets.indexOf(set) + 1);

/** Whether a set is a drop under another. */
const isDropOf = (view: WorkoutView, set: SetRow) =>
  view.entries.some((e) => groupOf(e, set.id).place > 0);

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
    {
      weightG: set.weightG,
      reps: set.reps,
      durationS: set.durationS,
      distanceM: null,
    },
    app.weightUnit,
  );
  const e1rm =
    pr.kinds.includes("oneRm") && set.weightG && set.reps && set.reps > 1
      ? oneRmLabel(epley1RM(set.weightG, set.reps), app.weightUnit)
      : "";
  return [name, value, e1rm].filter(Boolean).join(" · ");
}

/** A set cell's number: logged reps, or the hint's in `faint`. */
const cellReps = (set: SetRow, hint: WeightReps | null) =>
  set.reps ?? hint?.reps ?? null;

/** The same for a timed set. */
const cellTime = (set: SetRow, hintS: number | null) => {
  const seconds = set.durationS || hintS;
  return seconds === null ? null : timeLabel(seconds);
};

/** An exercise that isn't open: one line with its weight and a cell per set. Tapping opens it. */
function ClosedEntry(props: {
  app: AppStore;
  entry: EntryView;
  exercise: ExerciseItem | null;
  onLayout(e: LayoutChangeEvent): void;
  onOpen(): void;
  /** Adds a drop to its last set. Null unless you just logged that one. */
  onAddDrop: (() => void) | null;
}) {
  const styles = useStyles();
  const { entry, app } = props;
  const name = props.exercise?.name ?? "Unknown exercise";
  const timed = isTimed(props.exercise);
  const weightG = timed ? null : shownWeightG(entry.lastTime, entry.sets);
  const groups = groupSets(entry.sets);
  const kit = useKit(app.weightUnit);
  const lighter = lighterFor(props.exercise, app, kit);
  return (
    <View style={styles.closed} onLayout={props.onLayout}>
      <Pressable
        feedback="dim"
        onPress={props.onOpen}
        accessibilityRole="button"
        accessibilityLabel={`${name}, ${countLogged(groups)} of ${groups.length} sets logged`}
        style={styles.closedMain}
      >
        <View style={styles.grow}>
          <Text style={styles.strong}>{name}</Text>
          {weightG !== null && (
            <Text role="small">{formatWeight(weightG, app.weightUnit)}</Text>
          )}
        </View>
        <View style={styles.cells}>
          {groups.map((group) => {
            const logged = group.find((s) => s.completedAt !== null);
            const set = logged ?? group[0];
            if (!set) return null;
            const i = entry.sets.indexOf(set);
            const done = logged !== undefined;
            return (
              <View
                key={group[0]?.id}
                style={[
                  styles.cell,
                  timed && styles.cellWide,
                  done ? styles.cellDone : styles.cellTodo,
                ]}
              >
                <Text
                  style={[
                    styles.cellText,
                    done ? styles.onDone : styles.faintText,
                  ]}
                >
                  {(timed
                    ? cellTime(set, timeHint(i, entry.lastTime, entry.sets))
                    : cellReps(
                        set,
                        hintFor(i, entry.lastTime, entry.sets, lighter),
                      )) ?? ""}
                </Text>
              </View>
            );
          })}
        </View>
      </Pressable>
      {props.onAddDrop && (
        <IconButton
          icon="arrow_downward"
          color="text"
          haptic="none"
          label={`Add a drop to ${name}`}
          onPress={props.onAddDrop}
        />
      )}
    </View>
  );
}

/** The open exercise: its name and menu, its notes, one row per set, and Add set. */
function OpenEntry(props: {
  app: AppStore;
  entry: EntryView;
  exercise: ExerciseItem | null;
  /** Its own rest, or null for the default. */
  rest: number | null;
  /** How many times its sets count toward volume. */
  sides: Sides;
  onSides(): void;
  onSwitchSides(): Promise<boolean>;
  onLayout(e: LayoutChangeEvent): void;
  onRowLayout(id: Uuid, e: LayoutChangeEvent): void;
  onValueLayout(id: Uuid, rowId: Uuid, e: LayoutChangeEvent): void;
  showSet: (id: Uuid, above: Uuid | null) => () => void;
  deckSetId: Uuid | null;
  /** The running stopwatch, for the row of its set. */
  stopwatch: Stopwatch | null;
  /** The set the user just ticked. */
  justTicked: Uuid | null;
  /** The set you logged last, while it can take another drop. */
  dropOn: Uuid | null;
  onAddDrop(set: SetRow): void;
  onOpenExercise(): void;
  onMenu(): void;
  onSetMenu(setId: Uuid): void;
  onCycleType(set: SetRow): void;
  /** Non-zero while this workout's note field is open; a new value focuses it. */
  noteFocus: number;
  /** The same for the lasting note. */
  lastingNoteFocus: number;
  drafts: Drafts;
  lastingDrafts: Drafts;
  onNoteCommit(text: string): Promise<boolean>;
  onLastingNoteCommit(text: string): Promise<boolean>;
  onNoteBlur(kind: NoteKind, draft: string): void;
  onPick(setId: Uuid): void;
  onToggle(set: SetRow): void;
  onAddSet(): void;
  /** Opens the types, to add a set of another one. */
  onAddMenu(): void;
}) {
  const styles = useStyles();
  const { entry, deckSetId, showSet } = props;
  // The exercise that just closed keeps its drop button in view.
  const above = entry.sets.some((s) => s.id === props.dropOn)
    ? null
    : props.dropOn;
  // As the deck moves on, its set comes into view above it.
  useEffect(
    () => (deckSetId ? showSet(deckSetId, above) : undefined),
    [deckSetId, above, showSet],
  );
  const kit = useKit(props.app.weightUnit);
  const lighter = lighterFor(props.exercise, props.app, kit);
  const labels = setLabels(entry.sets.map((s) => s.type));
  const timed = isTimed(props.exercise);
  const name = props.exercise?.name ?? "Unknown exercise";
  const subtitle = [
    props.exercise ? exerciseSubtitle(props.exercise) : "",
    props.rest !== null ? `rest ${restLabel(props.rest).toLowerCase()}` : "",
  ]
    .filter(Boolean)
    .join(", ");
  const when =
    entry.lastTimeAtMs !== null
      ? lastTimeLabel(entry.lastTimeAtMs, Date.now())
      : null;
  return (
    <View style={styles.open} onLayout={props.onLayout}>
      <View style={styles.openHead}>
        <Pressable
          feedback="dim"
          onPress={props.onOpenExercise}
          accessibilityRole="button"
          accessibilityLabel={name}
          accessibilityHint="Shows the exercise's progress, muscles and instructions"
          style={styles.grow}
        >
          <Text role="heading">{name}</Text>
          {subtitle.length > 0 && <Text role="small">{subtitle}</Text>}
        </Pressable>
        {countsSides(props.exercise?.kind) && (
          <SidesPill
            name={name}
            sides={props.sides}
            onPress={props.onSides}
            onSwitch={props.onSwitchSides}
          />
        )}
        <Pressable
          haptic="tap"
          onPress={props.onMenu}
          hitSlop={4}
          accessibilityRole="button"
          accessibilityLabel={`${name} options`}
          style={styles.menu}
        >
          <Icon name="more_horiz" color="muted" />
        </Pressable>
      </View>
      {(entry.lastingNote !== null || props.lastingNoteFocus > 0) && (
        <View style={styles.notes}>
          <NotesInput
            value={entry.lastingNote ?? ""}
            placeholder="Shows every time, like seat height"
            label={`${name} note`}
            focusRequest={props.lastingNoteFocus}
            drafts={props.lastingDrafts}
            onCommit={props.onLastingNoteCommit}
            onBlur={(draft) => props.onNoteBlur("lasting", draft)}
          />
        </View>
      )}
      {(entry.notes !== null || props.noteFocus > 0) && (
        <View style={styles.notes}>
          <Text role="small">This workout only</Text>
          <NotesInput
            value={entry.notes ?? ""}
            placeholder="How did it go?"
            label={`${name} note for this workout`}
            focusRequest={props.noteFocus}
            drafts={props.drafts}
            onCommit={props.onNoteCommit}
            onBlur={(draft) => props.onNoteBlur("workout", draft)}
          />
        </View>
      )}
      {groupSets(entry.sets).map((group) => {
        const head = group[0];
        if (!head) return null;
        const first = entry.sets.indexOf(head);
        return (
          <SetRowView
            key={head.id}
            app={props.app}
            members={group.map((set, place) => {
              const i = first + place;
              return {
                set,
                hint: hintFor(i, entry.lastTime, entry.sets, lighter),
                timed: timed
                  ? {
                      hintS: timeHint(i, entry.lastTime, entry.sets),
                      stopwatch:
                        props.stopwatch?.setId === set.id
                          ? props.stopwatch
                          : null,
                    }
                  : null,
              };
            })}
            label={labels[first] ?? ""}
            last={lastGroupFor(first, entry.lastTime, entry.sets)}
            when={when}
            deckSetId={deckSetId}
            justTicked={props.justTicked}
            onLayout={(e) => props.onRowLayout(head.id, e)}
            onValueLayout={(id, e) => props.onValueLayout(id, head.id, e)}
            onMenu={props.onSetMenu}
            onCycleType={props.onCycleType}
            onPick={props.onPick}
            onToggle={props.onToggle}
            onAddDrop={
              head.id === props.dropOn ? () => props.onAddDrop(head) : null
            }
          />
        );
      })}
      <View style={styles.addSet}>
        <Button
          label="Add set"
          kind="plain"
          haptic="none"
          onPress={props.onAddSet}
          onLongPress={() => {
            Haptic.tap();
            props.onAddMenu();
          }}
        />
        <IconButton
          icon="keyboard_arrow_down"
          label={
            timed
              ? "Add a warm-up or failure set"
              : "Add a warm-up, drop or failure set"
          }
          onPress={props.onAddMenu}
        />
      </View>
    </View>
  );
}

/** A set or one of its drops, with what the row needs to show it. */
interface Member {
  set: SetRow;
  hint: WeightReps | null;
  /** For a timed set: its hint, and the stopwatch while it runs on this set. */
  timed: { hintS: number | null; stopwatch: Stopwatch | null } | null;
}

/** What a set was last time, or null for a time nobody kept. */
const lastText = (
  last: EntryView["lastTime"][number],
  timed: boolean,
  app: AppStore,
) =>
  !timed
    ? valueText(last.weightG, last.reps, app)
    : last.durationS
      ? timeLabel(last.durationS)
      : null;

/** One set and its drops, under one number and one check. */
function SetRowView(props: {
  app: AppStore;
  members: Member[];
  label: string;
  /** The same set last time, then its drops. */
  last: EntryView["lastTime"];
  /** When last time was ("Sat"). */
  when: string | null;
  deckSetId: Uuid | null;
  justTicked: Uuid | null;
  onLayout(e: LayoutChangeEvent): void;
  onValueLayout(setId: Uuid, e: LayoutChangeEvent): void;
  onMenu(setId: Uuid): void;
  onCycleType(set: SetRow): void;
  onPick(setId: Uuid): void;
  onToggle(set: SetRow): void;
  /** Null when this isn't the set you just logged. */
  onAddDrop: (() => void) | null;
}) {
  const styles = useStyles();
  const { app, members, label, last } = props;
  const sets = members.map((m) => m.set);
  const inDeck = sets.findIndex((s) => s.id === props.deckSetId);
  const open = sets.findIndex((s) => s.completedAt === null);
  const done = open < 0;
  // The number and the check are for one of them: the open one, and the next to log or the last logged.
  const mine = Math.max(0, inDeck);
  const next = done ? sets.length - 1 : open;
  const mySet = sets[mine];
  const nextSet = sets[next];
  if (!mySet || !nextSet) return null;
  const typeName = SET_TYPE_LABELS[mySet.type as KnownSetType] ?? "Set";
  // Drops, now or last time, put last time on a line of its own.
  const withDrops = members.length > 1 || last.length > 1;
  const lastLine = last
    .map((l) => lastText(l, members[0]?.timed !== null, app))
    .filter(Boolean)
    .join(", ");
  const showLine = withDrops && lastLine !== "" && props.when !== null;
  return (
    <View style={styles.setRow} onLayout={props.onLayout}>
      {/* Over the row, so selecting a set moves nothing in it. */}
      {inDeck >= 0 && <View pointerEvents="none" style={styles.inDeck} />}
      <Pressable
        haptic="tap"
        onPress={() => props.onMenu(mySet.id)}
        // A drop has nothing to cycle to that keeps it in its set.
        onLongPress={() =>
          mine > 0 ? props.onMenu(mySet.id) : props.onCycleType(mySet)
        }
        accessibilityRole="button"
        accessibilityLabel={
          mine > 0
            ? `${memberName(label, mine)} options`
            : `Set ${label}, ${typeName}`
        }
        accessibilityHint={
          mine > 0
            ? "Change or delete this drop"
            : "Change the set type or delete the set"
        }
        style={styles.setLabel}
      >
        <SetMark
          label={label}
          type={sets[0]?.type ?? "normal"}
          caret={inDeck >= 0}
          boxed={inDeck >= 0}
        />
      </Pressable>
      <View style={styles.rowMiddle}>
        <View style={styles.values}>
          {members.map((m, place) => (
            <SetValue
              key={m.set.id}
              app={app}
              member={m}
              name={memberName(label, place)}
              isDrop={place > 0}
              isLast={place === members.length - 1}
              // With drops, a line under the open one says which it is.
              marked={members.length > 1 && place === inDeck}
              // The one check can't say which of them are logged.
              shared={members.length > 1}
              waits={
                m.set.completedAt === null &&
                sets.some((s) => s.completedAt !== null)
              }
              overLast={showLine}
              last={withDrops ? null : (last[0] ?? null)}
              when={props.when}
              onLayout={(e) => props.onValueLayout(m.set.id, e)}
              onPick={() => props.onPick(m.set.id)}
              onMenu={() => {
                Haptic.tap();
                props.onMenu(m.set.id);
              }}
            />
          ))}
        </View>
        {showLine && (
          <View style={styles.lastLine}>
            <Text role="small">
              {props.when} {lastLine}
            </Text>
          </View>
        )}
      </View>
      {props.onAddDrop && (
        <IconButton
          icon="arrow_downward"
          color="text"
          haptic="none"
          label={`Add a drop to set ${label}`}
          onPress={props.onAddDrop}
        />
      )}
      <Pop when={done && sets.some((s) => s.id === props.justTicked)}>
        <Pressable
          style={styles.check}
          onPress={() => props.onToggle(nextSet)}
          accessibilityRole="checkbox"
          accessibilityState={{ checked: done }}
          accessibilityLabel={`${memberName(label, next)} done`}
        >
          <View
            style={[
              styles.checkBox,
              done ? styles.checkDone : styles.checkTodo,
            ]}
          >
            <Icon name="check" color={done ? "onAccent" : "faint"} />
          </View>
        </Pressable>
      </Pop>
    </View>
  );
}

/** The weight and reps of a set or a drop. A tap opens it in the deck, holding it opens its sheet. */
function SetValue(props: {
  app: AppStore;
  member: Member;
  name: string;
  isDrop: boolean;
  /** The last one takes the rest of the line. */
  isLast: boolean;
  marked: boolean;
  /** Its row has other values too. */
  shared: boolean;
  /** Still open while another in its row is logged. */
  waits: boolean;
  /** Last time's line is under it. */
  overLast: boolean;
  /** Last time's, shown beside it. */
  last: EntryView["lastTime"][number] | null;
  when: string | null;
  onLayout(e: LayoutChangeEvent): void;
  onPick(): void;
  onMenu(): void;
}) {
  const styles = useStyles();
  const { app, last } = props;
  const { set, hint, timed } = props.member;
  const running = useStopwatchState(timed?.stopwatch ?? null);
  const weightG = useLiveWeight(set.id) ?? set.weightG;
  const done = set.completedAt !== null;
  const own = timed
    ? running !== null || !!set.durationS
    : weightG !== null || set.reps !== null;
  const seconds = running?.seconds ?? (set.durationS || timed?.hintS || 0);
  const value = timed
    ? timeLabel(seconds)
    : valueText(
        weightG ?? hint?.weightG ?? null,
        set.reps ?? hint?.reps ?? null,
        app,
      );
  const before = last && lastText(last, timed !== null, app);
  // A planned row whose hint equals last time would say it twice (spec call 13).
  const showLast =
    before !== null && props.when !== null && (done || own || before !== value);
  const pr = done && set.prKinds.length > 0;
  return (
    <Pressable
      feedback="dim"
      style={[
        styles.setValue,
        props.isLast && styles.lastValue,
        props.overLast && styles.overLast,
      ]}
      onLayout={props.onLayout}
      onPress={props.onPick}
      onLongPress={props.onMenu}
      accessibilityRole="button"
      accessibilityLabel={`${props.name}, ${timed ? spokenTime(seconds) : value}${props.shared && done ? ", logged" : ""}${pr ? ", new best" : ""}`}
      accessibilityHint={`Opens this ${props.isDrop ? "drop" : "set"} below`}
    >
      {props.isDrop && <Icon name="arrow_downward" size="small" />}
      <View style={[styles.underline, props.marked && styles.underlined]}>
        <Text role="value" style={(!own || props.waits) && styles.faintValue}>
          {value}
        </Text>
      </View>
      {pr && (
        <View style={styles.record}>
          <PrMark />
        </View>
      )}
      {showLast && (
        <Text role="small" style={styles.lastBeside}>
          {props.when} {before}
        </Text>
      )}
    </Pressable>
  );
}

/** "80 × 8", with dashes for a field nobody filled. */
function valueText(weightG: number | null, reps: number | null, app: AppStore) {
  const w =
    weightG === null ? "–" : String(gramsToUnit(weightG, app.weightUnit));
  return `${w} × ${reps ?? "–"}`;
}

/**
 * The deck's number pad: the draft, its save, and the handle the screen uses
 * before it moves on. The caller says which drafts are valid and saves one.
 */
function useDeckPad(o: {
  ref: Ref<PadHandle>;
  setId: Uuid;
  /** What the pad types, for the alert. */
  what: "number" | "time";
  valid(draft: string): boolean;
  /** The draft puts the weight on last time's. */
  reachesLastTime?(draft: string): boolean;
  save(draft: string): Promise<boolean>;
  onPadPhase(phase: PadPhase): void;
}) {
  const { onPadPhase } = o;
  const [pad, setPad] = useState<PadState | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const phase = pad ? "open" : isSaving ? "saving" : "closed";
  useEffect(() => {
    onPadPhase(phase);
    return () => onPadPhase("closed");
  }, [phase, onPadPhase]);

  const typed = pad !== null && !pad.fresh;
  const draftValid = pad !== null && pad.draft !== "" && o.valid(pad.draft);
  const checkOff = typed && !draftValid;

  // The pad's save in flight. It closes the pad at once, so a tap that comes
  // meanwhile waits for it, and taps take effect in the order they came.
  const saving = useRef<Promise<boolean> | null>(null);
  const confirmPad = () => {
    if (!pad) return Promise.resolve(true);
    setPad(null);
    const save = o.save(pad.draft);
    saving.current = save;
    setIsSaving(true);
    void save.then(() => {
      if (saving.current !== save) return;
      saving.current = null;
      setIsSaving(false);
    });
    return save;
  };
  /** For Done and a tap on the number, whose result is the save. A save before a check or Finish leaves the haptic to them. */
  const padHaptic = () => {
    if (pad && draftValid && o.reachesLastTime?.(pad.draft)) Haptic.confirm();
    else Haptic.tap();
  };
  const donePad = () => {
    padHaptic();
    void confirmPad();
  };
  /** Saves a typed value that's valid and drops one that isn't: the way out of one that can't be saved. */
  const closePad = () => {
    if (typed && draftValid) void confirmPad();
    setPad(null);
  };
  // Back closes the pad first, like a tap on the value it edits.
  useAndroidBack(pad ? closePad : null);

  const cantSave = () => {
    Haptic.reject();
    notify(
      `Can't save that ${o.what}`,
      `Fix it on the number pad, or tap the ${o.what} to go back to the saved one.`,
    );
  };
  async function savePad() {
    if (!typed) return saving.current ?? true;
    if (draftValid) return confirmPad();
    cantSave();
    return false;
  }
  useImperativeHandle(o.ref, () => ({
    setId: o.setId,
    save: savePad,
    close: closePad,
  }));

  return {
    pad,
    setPad,
    draftValid,
    checkOff,
    donePad,
    closePad,
    padHaptic,
    cantSave,
  };
}

/** One mark per set of the exercise on top of the deck, with a short one for each drop. */
function SetMarks({ entry, setId }: { entry: EntryView; setId: Uuid }) {
  const styles = useStyles();
  const groups = groupSets(entry.sets);
  const index = groups.findIndex((g) => g.some((s) => s.id === setId));
  const { place } = groupOf(entry, setId);
  return (
    <View
      style={styles.marks}
      accessible
      accessibilityLabel={`Set ${index + 1} of ${groups.length}${place > 0 ? `, drop ${place}` : ""}`}
    >
      {groups.map((group) => (
        <View key={group[0]?.id} style={styles.markGroup}>
          {group.map((s, i) => (
            <View
              key={s.id}
              style={[
                styles.mark,
                i > 0 && styles.markDrop,
                s.id === setId
                  ? styles.markHere
                  : s.completedAt !== null && styles.markDone,
              ]}
            />
          ))}
        </View>
      ))}
    </View>
  );
}

function BigCheck(props: {
  small?: boolean;
  done: boolean;
  justTicked: boolean;
  disabled: boolean;
  onToggle(): void;
}) {
  const styles = useStyles();
  const { done, disabled } = props;
  return (
    <Pop when={done && props.justTicked}>
      <Pressable
        style={[
          styles.bigCheck,
          props.small && styles.smallCheck,
          done && styles.checkDone,
          disabled && styles.disabled,
        ]}
        onPress={props.onToggle}
        disabled={disabled}
        accessibilityRole="checkbox"
        accessibilityState={{ checked: done, disabled }}
        accessibilityLabel="This set done"
      >
        <Icon
          name="check"
          size="large"
          color={done ? "onAccent" : "onPrimary"}
        />
      </Pressable>
    </Pop>
  );
}

type Field = "weight" | "reps";

/**
 * The pinned deck: the set being done, big. With the 3D weight above it, a tap
 * on a number opens the number pad in place of the reps and the rest strip.
 * Without 3D it also has the flat bar and an editor for the selected number: the
 * first tap on a number selects it, the second opens the pad.
 */
function Deck(props: {
  ref: Ref<PadHandle>;
  app: AppStore;
  entry: EntryView;
  set: SetRow;
  hint: WeightReps | null;
  in3D: boolean;
  view: StageView;
  /** The 3D area has both a weight and you to show. */
  swaps: boolean;
  equipment: string | null;
  write: Write;
  justTicked: boolean;
  onToggle(): void;
  /** Tells the screen to hide the rest strip while the pad is open. */
  onPadPhase(phase: PadPhase): void;
}) {
  const styles = useStyles();
  const { app, set, hint, write, in3D, view } = props;
  const { letGo } = view;
  // The next set gets a deck of its own.
  useEffect(() => letGo, [letGo]);
  // One row: the numbers, a button for the rest of the deck, and the check.
  const small = view.show === "closed";
  // Without the stepper and the rep counts, a number only has the pad.
  const direct = in3D || small;
  const unit = app.weightUnit;
  const [field, setField] = useState<Field>("weight");
  // The stepper's weight while dragging, before it commits.
  const [live, setLive] = useState<number | null>(null);
  const storedG = set.weightG ?? hint?.weightG ?? null;
  const reps = set.reps ?? hint?.reps ?? null;
  // The strip keeps its place here while the pad covers it.
  const strip = useRef({
    first: repStart((hint?.reps ?? reps ?? 8) - 2, reps),
    reps,
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new stored weight ends the live preview
  useEffect(() => setLive(null), [storedG]);
  const stageG = useLiveWeight(set.id);
  const weightG = stageG ?? live ?? storedG;
  // Bumped to remount the stepper, which keeps a dragged weight of its own.
  const [stepper, setStepper] = useState(0);
  const done = set.completedAt !== null;
  const shownWeight = weightG === null ? null : gramsToUnit(weightG, unit);

  const press = (f: Field) => {
    const start = f === "weight" ? shownWeight : reps;
    const open = { draft: start === null ? "" : String(start), fresh: true };
    if (pad) {
      // Tapping the number itself is the way out of one that can't be saved.
      if (checkOff && f !== field) return cantSave();
      padHaptic();
      closePad();
      setField(f);
      // In 3D the pad moves on to the other number.
      if (direct && f !== field) setPad(open);
    } else if (direct || f === field) {
      Haptic.tap();
      setField(f);
      setPad(open);
    } else {
      Haptic.tick();
      setField(f);
    }
  };

  const {
    pad,
    setPad,
    draftValid,
    checkOff,
    donePad,
    closePad,
    padHaptic,
    cantSave,
  } = useDeckPad({
    ref: props.ref,
    setId: set.id,
    what: "number",
    valid: (text) =>
      text !== "." &&
      (field === "weight"
        ? Number(text) <= gramsToUnit(MAX_GRAMS, unit)
        : Number.isInteger(Number(text)) && Number(text) <= MAX_REPS),
    reachesLastTime: (text) =>
      field === "weight" && typed(text)?.confirm === true,
    save: saveDraft,
    onPadPhase: props.onPadPhase,
  });

  async function setWeight(grams: number) {
    const saved = await write((tx) => app.actions.setWeight(tx, set.id, grams));
    if (!saved) {
      setLive(null);
      setStepper((n) => n + 1);
    }
    return saved;
  }
  const setReps = (n: number) =>
    write((tx) => app.actions.setReps(tx, set.id, n));

  const typed = (text: string) =>
    typedWeight(
      unitToGrams(Number(text), unit),
      storedG,
      hint?.weightG ?? null,
      unit,
    );

  async function saveDraft(text: string) {
    if (field === "reps") return setReps(Number(text));
    const next = typed(text);
    return next ? setWeight(next.grams) : true;
  }

  const shown = (f: Field, value: number | null) =>
    pad && field === f
      ? pad.draft || "0"
      : value === null
        ? "–"
        : String(value);

  // With both always editable, a number stands out only while you type it.
  const selected = direct && !pad ? null : field;
  const opener = (
    <Pressable
      haptic="tick"
      onPress={view.swap}
      accessibilityRole="button"
      accessibilityLabel={small ? "Show more controls" : "Show fewer controls"}
      hitSlop={small ? undefined : { top: 10, bottom: 6, left: 4, right: 16 }}
      style={small ? styles.opener : [styles.swap, styles.closer]}
    >
      <Icon
        name={small ? "keyboard_arrow_up" : "keyboard_arrow_down"}
        color="muted"
      />
    </Pressable>
  );

  return (
    <View>
      {!small && (
        <View style={(view.canClose || props.swaps) && styles.marksBesideSwap}>
          <SetMarks entry={props.entry} setId={set.id} />
        </View>
      )}
      {!small && !pad && view.canClose && opener}
      {!small && !pad && !view.canClose && props.swaps && (
        <Pressable
          haptic="tick"
          onPress={view.swap}
          hitSlop={{ top: 10, bottom: 6, left: 12, right: 16 }}
          accessibilityRole="button"
          accessibilityLabel={
            view.show === "figure" ? "Show the weight" : "Show the muscles"
          }
          style={styles.swap}
        >
          <Text style={styles.swapText} maxFontSizeMultiplier={1.3}>
            {view.show === "figure" ? "Weight" : "Muscles"}
          </Text>
        </Pressable>
      )}
      <View style={[styles.readout, small && styles.readoutSmall]}>
        <Pressable
          feedback="dim"
          onPress={() => press("weight")}
          accessibilityRole="button"
          accessibilityLabel={`Weight ${shown("weight", shownWeight)} ${unit}`}
          accessibilityHint={
            direct || field === "weight"
              ? "Opens the number pad"
              : "Edits the weight"
          }
          style={[
            styles.field,
            small && styles.fieldSmall,
            selected === "weight" && styles.fieldOn,
          ]}
        >
          <Text
            role="readout"
            style={[styles.readoutText, small && styles.readoutTextSmall]}
            numberOfLines={1}
            adjustsFontSizeToFit
          >
            {shown("weight", shownWeight)}
          </Text>
        </Pressable>
        <Text style={[styles.unit, small && styles.unitSmall]}>{unit}</Text>
        <Text style={[styles.times, small && styles.timesSmall]}>×</Text>
        <Pressable
          feedback="dim"
          onPress={() => press("reps")}
          accessibilityRole="button"
          // "5 reps" is one of the choices below it.
          accessibilityLabel={
            in3D ? `Reps ${shown("reps", reps)}` : `${shown("reps", reps)} reps`
          }
          accessibilityHint={
            direct || field === "reps"
              ? "Opens the number pad"
              : "Edits the reps"
          }
          style={[
            styles.field,
            small && styles.fieldSmall,
            selected === "reps" && styles.fieldOn,
          ]}
        >
          <Text
            role="readout"
            style={[styles.readoutText, small && styles.readoutTextSmall]}
            numberOfLines={1}
            adjustsFontSizeToFit
          >
            {shown("reps", reps)}
          </Text>
        </Pressable>
        <View style={styles.grow} />
        {small && !pad && opener}
        <BigCheck
          small={small}
          done={done}
          justTicked={props.justTicked}
          disabled={checkOff}
          onToggle={props.onToggle}
        />
      </View>
      {!in3D && !small && props.equipment === "barbell" && (
        <Barbell
          exerciseId={props.entry.exerciseId}
          weight={shownWeight ?? 0}
          unit={unit}
        />
      )}
      {pad ? (
        <View style={styles.padWrap}>
          <NumberPad
            decimals={field === "weight"}
            doneDisabled={!draftValid}
            onKey={(k) => setPad((p) => p && padPress(p, k))}
            onDone={donePad}
          />
        </View>
      ) : small ? null : (
        <View
          style={styles.editor}
          onTouchStart={() => view.touch(true)}
          onTouchEnd={() => view.touch(false)}
          onTouchCancel={() => view.touch(false)}
        >
          {!in3D && field === "weight" ? (
            <NumberStepper
              key={stepper}
              valueGrams={storedG ?? 0}
              equipment={props.equipment}
              unit={unit}
              lastTimeGrams={hint?.weightG ?? null}
              onChange={setLive}
              onOpenPad={() => press("weight")}
              onCommit={(g) => void setWeight(g)}
            />
          ) : (
            <RepStrip
              place={strip}
              reps={reps}
              onPick={setReps}
              onDrag={view.drag}
            />
          )}
        </View>
      )}
    </View>
  );
}

/**
 * The deck for a timed set (docs/UI.md, "Timed sets"): one time with last
 * time's beside it, and the stopwatch's button. Tapping the time opens the
 * number pad in place of the button.
 */
function TimedDeck(props: {
  ref: Ref<PadHandle>;
  app: AppStore;
  entry: EntryView;
  set: SetRow;
  hintS: number | null;
  /** Last time's set at this position. */
  lastS: number | null;
  /** The stopwatch, while it runs on this set. */
  stopwatch: Stopwatch | null;
  /** The set's time came from the stopwatch, so Start says "Start again". */
  timedBefore: boolean;
  write: Write;
  justTicked: boolean;
  onStart(): void;
  /** Keeps the time, or cancels the countdown. */
  onStop(): void;
  onToggle(): void;
  onPadPhase(phase: PadPhase): void;
}) {
  const styles = useStyles();
  const { app, set, hintS, lastS, write } = props;
  const running = useStopwatchState(props.stopwatch);
  const counting = running !== null && running.countdown !== null;
  const targetS = props.stopwatch?.targetS ?? null;
  const done = set.completedAt !== null;
  const own = set.durationS || null;
  const stored = own ?? hintS;
  const { pad, setPad, draftValid, checkOff, donePad, closePad, padHaptic } =
    useDeckPad({
      ref: props.ref,
      setId: set.id,
      what: "time",
      valid: (digits) => {
        const seconds = digitsToSeconds(digits);
        return seconds > 0 && seconds <= MAX_TIME_S;
      },
      save: (digits) =>
        write((tx) => app.actions.setTime(tx, set.id, digitsToSeconds(digits))),
      onPadPhase: props.onPadPhase,
    });

  const pressTime = () => {
    padHaptic();
    if (pad) return closePad();
    setPad({
      draft: stored === null ? "" : secondsToDigits(stored),
      fresh: true,
    });
  };

  const seconds = running?.seconds ?? stored ?? 0;
  const shown = pad
    ? digitsLabel(pad.draft)
    : counting
      ? String(running.countdown)
      : timeLabel(seconds);
  const spoken = pad
    ? `Time ${spokenTime(digitsToSeconds(pad.draft))}`
    : counting
      ? `Starts in ${running.countdown}`
      : `Time ${spokenTime(seconds)}`;
  const difference =
    own !== null && lastS !== null && !running && !pad
      ? timeDifference(own, lastS)
      : null;

  return (
    <View>
      <SetMarks entry={props.entry} setId={set.id} />
      <View style={styles.readout}>
        <Pressable
          feedback="dim"
          // Not `disabled`, or a screen reader calls the running time disabled.
          onPress={running ? undefined : pressTime}
          accessibilityRole={running ? "timer" : "button"}
          accessibilityLabel={spoken}
          accessibilityHint={
            running
              ? undefined
              : pad
                ? "Closes the number pad"
                : "Opens the number pad"
          }
          style={[styles.field, pad && styles.fieldOn]}
        >
          <Text
            role="readout"
            style={[
              styles.readoutText,
              !pad && !running && own === null && styles.faintText,
            ]}
            numberOfLines={1}
            adjustsFontSizeToFit
          >
            {shown}
          </Text>
        </Pressable>
        <View style={styles.lastTime}>
          {counting ? (
            <Text role="small" numberOfLines={1} adjustsFontSizeToFit>
              Get ready
            </Text>
          ) : (
            <>
              {targetS !== null && (
                <Text
                  role="small"
                  style={styles.lastTimeValue}
                  accessibilityLabel={`Planned time ${spokenTime(targetS)}`}
                  numberOfLines={1}
                  adjustsFontSizeToFit
                >
                  of {timeLabel(targetS)}
                </Text>
              )}
              {lastS !== null && (
                <View
                  accessible
                  accessibilityLabel={`Last time ${spokenTime(lastS)}${difference ? `, ${difference}` : ""}`}
                >
                  <Text role="small" numberOfLines={1} adjustsFontSizeToFit>
                    Last time
                  </Text>
                  <Text
                    role="small"
                    style={styles.lastTimeValue}
                    numberOfLines={1}
                    adjustsFontSizeToFit
                  >
                    {timeLabel(lastS)}
                  </Text>
                  {difference && (
                    <Text role="small" numberOfLines={1} adjustsFontSizeToFit>
                      {difference}
                    </Text>
                  )}
                </View>
              )}
            </>
          )}
        </View>
        <BigCheck
          done={done}
          justTicked={props.justTicked}
          // The countdown and 0:00 aren't a time to log.
          disabled={checkOff || running?.seconds === 0}
          onToggle={props.onToggle}
        />
      </View>
      {pad ? (
        <View style={styles.padWrap}>
          <NumberPad
            decimals={false}
            doneDisabled={!draftValid}
            onKey={(k) => setPad((p) => p && pressTimeKey(p, k))}
            onDone={donePad}
          />
        </View>
      ) : (
        // A logged set keeps its time. Unticking it brings Start back.
        !done && (
          <View style={[styles.editor, styles.timedButton]}>
            {counting ? (
              <Button
                label="Cancel"
                accessibilityLabel="Cancel the stopwatch"
                onPress={props.onStop}
              />
            ) : running ? (
              <Button label="Stop" kind="primary" onPress={props.onStop} />
            ) : props.timedBefore ? (
              <Button label="Start again" onPress={props.onStart} />
            ) : (
              <Button label="Start" kind="primary" onPress={props.onStart} />
            )}
          </View>
        )
      )}
    </View>
  );
}

const useStyles = themedStyles((c, dark) => ({
  workout: { flex: 1, backgroundColor: c.background },
  hidden: { display: "none" },
  grow: { flex: 1, minWidth: 0 },
  syncTrouble: { flexShrink: 1, color: c.error },
  syncLink: { flexDirection: "row", alignItems: "center" },
  disabled: { opacity: 0.4 },
  strong: { fontWeight: "600" },
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingLeft: 4,
    paddingRight: 4,
    paddingTop: 12,
    paddingBottom: 16,
  },
  leave: {
    width: 44,
    height: 48,
    alignItems: "center",
    justifyContent: "center",
  },
  menu: {
    width: 44,
    height: 48,
    alignItems: "center",
    justifyContent: "center",
  },
  list: { paddingBottom: 8 },
  notes: { paddingHorizontal: 16, paddingBottom: 8 },
  empty: { gap: 6, paddingHorizontal: 16, paddingVertical: 24 },
  bannerSpot: { position: "absolute", left: 0, right: 0 },
  closed: {
    flexDirection: "row",
    alignItems: "center",
    borderBottomWidth: 1,
    borderColor: c.line,
  },
  closedMain: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  cells: { flexDirection: "row", flexWrap: "wrap", gap: 6, maxWidth: "60%" },
  cell: {
    width: 36,
    height: 36,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
  },
  // A logged set is orange, like all training (docs/UI.md, "Orange and ink").
  cellDone: { backgroundColor: c.accent },
  cellTodo: dark
    ? { backgroundColor: c.secondary }
    : { borderWidth: 1.5, borderColor: c.line },
  // A time is wider than a rep count.
  cellWide: { width: "auto", minWidth: 36, paddingHorizontal: 6 },
  cellText: { fontSize: 16, fontWeight: "600" },
  faintText: { color: c.faint },
  onDone: { color: c.onAccent },
  open: { borderBottomWidth: 1, borderColor: c.line, paddingBottom: 8 },
  openHead: {
    flexDirection: "row",
    alignItems: "center",
    paddingLeft: 16,
    paddingRight: 4,
    paddingTop: 8,
  },
  setRow: {
    minHeight: 52,
    flexDirection: "row",
    alignItems: "center",
    // The boxes start and end 16 from the edges, like the rest of the list.
    paddingLeft: 12,
    paddingRight: 12,
  },
  // 4 clear of the set number's box and the check box, with corners that follow theirs.
  inDeck: {
    position: "absolute",
    top: 0,
    bottom: 0,
    left: 10,
    right: 10,
    borderWidth: 2,
    borderColor: c.primary,
    borderRadius: 14,
  },
  setLabel: {
    minWidth: 48,
    alignSelf: "stretch",
    alignItems: "center",
    justifyContent: "center",
  },
  rowMiddle: { flex: 1, minWidth: 0 },
  // More drops than fit go on the next line.
  values: { flexDirection: "row", flexWrap: "wrap" },
  setValue: {
    minHeight: 48,
    minWidth: 48,
    maxWidth: "100%",
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    alignContent: "center",
    gap: 1,
    paddingRight: 5,
  },
  lastValue: { flexGrow: 1, paddingRight: 0 },
  // Its touch area reaches over last time's line, which lets taps through.
  overLast: { paddingBottom: 10 },
  underline: { borderBottomWidth: 2, borderColor: "transparent" },
  underlined: { borderColor: c.primary },
  record: { marginLeft: 5 },
  lastBeside: { paddingLeft: 11 },
  lastLine: { marginTop: -10, paddingBottom: 8, pointerEvents: "none" },
  faintValue: { color: c.faint, fontFamily: fonts.regular },
  // What a finger can hit. The box inside is what you see.
  check: {
    width: 48,
    height: 48,
    alignItems: "center",
    justifyContent: "center",
  },
  checkBox: {
    width: 40,
    height: 40,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
  },
  checkTodo: dark
    ? { backgroundColor: c.secondary }
    : { borderWidth: 1.5, borderColor: c.line },
  checkDone: { backgroundColor: c.accent },
  addSet: { paddingHorizontal: 4, flexDirection: "row", alignItems: "center" },
  addExercise: { padding: 4, alignItems: "flex-start" },
  sheetRoot: { flex: 1, justifyContent: "flex-end" },
  scrim: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: "rgba(0,0,0,0.45)",
  },
  sheet: {
    backgroundColor: c.surface,
    borderTopLeftRadius: 16,
    borderTopRightRadius: 16,
    paddingHorizontal: 16,
    paddingTop: 24,
  },
  sheetLine: { marginTop: 8 },
  sheetPrivacy: { marginTop: 18, gap: 8 },
  sheetPrivate: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    marginTop: 8,
  },
  sheetButtons: { marginTop: 24, gap: 4 },
  deck: dark
    ? { backgroundColor: c.surface }
    : { backgroundColor: c.surface, borderTopWidth: 1, borderColor: c.line },
  marks: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 4,
    paddingHorizontal: 16,
    paddingTop: 14,
  },
  marksBesideSwap: { paddingRight: 124 },
  swap: {
    position: "absolute",
    top: 0,
    right: 16,
    // Over the numbers, whose row starts beside it.
    zIndex: 1,
    minHeight: 32,
    paddingHorizontal: 12,
    borderRadius: 8,
    justifyContent: "center",
    backgroundColor: c.secondary,
  },
  swapText: { fontSize: 14, fontWeight: "600" },
  markGroup: { flexDirection: "row", gap: 2 },
  markDrop: { width: 8 },
  mark: { width: 20, height: 6, borderRadius: 3, backgroundColor: c.line },
  markDone: { backgroundColor: c.accent },
  markHere: { backgroundColor: c.primary },
  readout: {
    flexDirection: "row",
    alignItems: "flex-end",
    gap: 6,
    paddingHorizontal: 16,
    paddingTop: 4,
    // Phones draw the numbers lower than their line height. This keeps the check clear of `swap`.
    minHeight: 96,
  },
  // Long numbers scale down, so the check stays on a narrow screen.
  field: {
    flexShrink: 1,
    // An empty "–" is narrower than a finger.
    minWidth: 48,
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
  readoutSmall: { alignItems: "center", paddingVertical: 8, minHeight: 0 },
  fieldSmall: {
    minWidth: 40,
    minHeight: 48,
    justifyContent: "center",
    paddingBottom: 0,
  },
  readoutTextSmall: { fontSize: 44, lineHeight: 48 },
  unitSmall: { paddingBottom: 0 },
  timesSmall: { fontSize: 20, paddingBottom: 0 },
  smallCheck: { width: 48, height: 48, marginBottom: 0 },
  opener: {
    width: 48,
    height: 48,
    alignItems: "center",
    justifyContent: "center",
  },
  closer: { width: 48, alignItems: "center" },
  // As tall as a primary button in `editor`, so the deck keeps still when a secondary one takes its place.
  timedButton: { minHeight: 80, justifyContent: "center" },
  lastTime: { flex: 1, minWidth: 72, paddingLeft: 4, paddingBottom: 14 },
  lastTimeValue: { color: c.text, fontWeight: "600" },
  editor: { paddingHorizontal: 16, paddingTop: 8, paddingBottom: 16 },
  padWrap: { paddingTop: 8 },
}));
