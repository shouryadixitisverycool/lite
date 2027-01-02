import {
  applySidePatch,
  type ExerciseItem,
  effectiveRestSecondsAfter,
  epley1RM,
  finishTime,
  formatWeight,
  gramsToUnit,
  lastLoggedSide,
  logSide,
  openSides,
  type PrKind,
  RepsMissingError,
  resolveExercise,
  restForEntry,
  type SetType,
  SideLoggedError,
  SideMissingError,
  type SideName,
  SideNotFoundError,
  type StoredWorkoutSet,
  type SyncStoreTx,
  setReps as setRepsOf,
  startRest,
  TimeMissingError,
  type Uuid,
  unitToGrams,
} from "@lite/core";
import { Stack, useNavigation, usePathname, useRouter } from "expo-router";
import {
  type ReactNode,
  type Ref,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
} from "react";
import {
  AccessibilityInfo,
  Animated,
  type GestureResponderEvent,
  Keyboard,
  KeyboardAvoidingView,
  type LayoutChangeEvent,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
  type ViewInstance,
} from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { justFinished } from "@/achievements/use-moment";
import { type AppStore, useAppStore } from "@/data/app-store";
import { exerciseSubtitle } from "@/exercises/logic";
import type { ExerciseCatalog } from "@/exercises/use-exercise-catalog";
import { setValueLabel } from "@/friends/logic";
import { countLabel, oneRmLabel } from "@/friends/stats";
import {
  clockTime,
  dayMonthLabel,
  type KnownSetType,
  nextSetType,
  prBannerTitle,
  restLabel,
  SET_TYPE_LABELS,
} from "@/history/logic";
import { useKit } from "@/iron/gym";
import { type Kit, nextLighter, rigFor } from "@/iron/load";
import { DoneAsRow, useDoneAs } from "@/routines/done-as-sheet";
import { confirmAction, notify } from "@/settings/confirm";
import { NOTHING_CHANGED, notifyFailure } from "@/settings/failure";
import { type SyncTrouble, syncTrouble } from "@/settings/logic";
import { useGlWorks } from "@/stage/gl-support";
import { cycleChangedRows } from "@/sync/sync-loop";
import { useAppearance } from "@/ui/appearance";
import { BottomSheet, SheetScroll } from "@/ui/bottom-sheet";
import { Button } from "@/ui/button";
import { Haptic } from "@/ui/haptic";
import { Icon } from "@/ui/icon";
import { IconButton } from "@/ui/icon-button";
import { useLargeText } from "@/ui/large-text";
import { ScreenNavigationBar } from "@/ui/navigation-bar";
import { NumberPad } from "@/ui/number-pad";
import { NumberStepper, type StepperHandle } from "@/ui/number-stepper";
import { useBeside, usePopover } from "@/ui/popover";
import { Pop, Pressable } from "@/ui/pressable";
import { Segmented } from "@/ui/segmented";
import { MAX_GRAMS, typedWeight } from "@/ui/stepper-controller";
import { type PadState, padPress } from "@/ui/stepper-logic";
import { tabForPath } from "@/ui/tab-paths";
import { fonts, Text, themedStyles, useColors } from "@/ui/theme";
import { useAndroidBack } from "@/ui/use-android-back";
import { useActiveWorkout, useStopwatchState } from "./active-workout";
import { Barbell } from "./barbell";
import { type Drafts, NotesInput, TitleInput, useDrafts } from "./components";
import {
  DeckArrow,
  DeckFrame,
  DeckStrip,
  type Fade,
  Grabber,
  useDeckDrawer,
} from "./deck-drawer";
import { cleanNotes, workoutEdits } from "./edits";
import {
  CHEVRON,
  DrawersEnd,
  EntryDrawer,
  HEAD_TOP,
  useEntryDrawers,
} from "./entry-drawers";
import { ExerciseMenu } from "./exercise-menu";
import { ABOVE, BELOW } from "./floating-bar";
import { HeaderStatus } from "./header-status";
import { isAssisted, MAX_HELP_G, signed, sizeAs, spokenSize } from "./help";
import { HelpPill } from "./help-pill";
import { type Lift, LiftStage, type StageHandle } from "./lift-stage";
import {
  endLiveReps,
  endLiveWeight,
  showLiveReps,
  showLiveWeight,
  useLiveReps,
  useLiveWeight,
} from "./live-numbers";
import {
  countDone,
  countLogged,
  deckTarget,
  dropTarget,
  type Focus,
  groupSets,
  type Hint,
  hintOn,
  hintReps,
  isDrop,
  isWarmup,
  type Lighter,
  lastFor,
  lastLogged,
  MAX_REPS,
  progress,
  setLabels,
  setNumber,
  shownWeightG,
  timeHint,
} from "./logic";
import { keepOrder } from "./order-logic";
import { OrderSheet } from "./order-sheet";
import {
  asSplit,
  bestSide,
  isDone,
  isHalfDone,
  isLogged,
  nextPart,
  onSide,
  type Part,
  parsePartKey,
  partKey,
  partsOf,
  sideToShow,
} from "./parts";
import { PrBanner } from "./pr-banner";
import { PrMark } from "./pr-mark";
import type { EntryView, SetRow, WorkoutView } from "./read-workout";
import { RepSlider } from "./rep-slider";
import { RestBar, type UndoButton } from "./rest-bar";
import { RestNowSheet } from "./rest-menu";
import { WorkoutFinishedError } from "./set-actions";
import { SetMenu, type SetMenuContent } from "./set-menu";
import { SetMark, typeActions } from "./set-type";
import { SideSwitch } from "./side-switch";
import { hasDoneAs } from "./sides-logic";
import { type StageView, useStageView } from "./stage-view";
import { StillGoing } from "./still-going-sheet";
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
import { type Help, useHelp } from "./use-help";
import { revealSet, useRevealAdded } from "./use-reveal-added";
import { WorkoutMenu } from "./workout-menu";
import { openFocus } from "./zen-logic";
import { ZenScreen } from "./zen-screen";
import { ZenSheet } from "./zen-sheet";
import { setZen, useQuietIsNew, useZen, useZenOn } from "./zen-store";

const now = () => new Date().toISOString();

/** The header's arrows, padding and gaps, and what its buttons and the widest usual status ("1 h 05", "12/24" and a lock) need at normal text size. */
const HEADER_ROOM = 176;
const HEADER_TEXT_ROOM = 230;

/** How long the PR banner stays before it tucks itself away. */
const PR_BANNER_MS = 6000;
/** A second tap this soon after a set saved belongs to the first one. */
const DOUBLE_TAP_MS = 500;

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

const SIDE_NAMES: Record<SideName, string> = { left: "Left", right: "Right" };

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
const ROOM_FOR_BOTH = 820;
/** How much of that is text, which grows with the phone's text size. */
const TEXT_ROOM = 150;
/** With large text and less height than this, the open deck would leave the sets no room. */
const ROOM_FOR_SETS = 740;
/** How much taller the header and the deck get when the text doubles. */
const SETS_TEXT_ROOM = 250;
/**
 * One digit or an empty "–" is narrower than a finger. A wider number would leave a gap before
 * the unit, so only the touch area is wider: over the deck's edge and the unit for the weight,
 * and over the "×" for the reps. The two meet between the unit and the "×".
 */
const WEIGHT_SLOP = { left: 16, right: 26 };
const REPS_SLOP = { left: 18, right: 12 };
/** With less height than this, the rest strip doesn't fit under an open deck. */
const ROOM_FOR_REST = 585;
/** How much taller all three get when the text doubles. */
const REST_TEXT_ROOM = 220;
/** What a sync warning adds to the header, for each step of text size. */
const WARNING = 50;
/** Under the last row of the list, or between it and an open deck. */
const LIST_END = 8;

/** "saving" is after it closes, until its number is stored. */
type PadPhase = "closed" | "open" | "saving";

/** The deck's number pad, for a check, Finish or another set that comes before its Done. */
interface PadHandle {
  /** Saves a typed number. False when it isn't one that can be saved, or the save failed. */
  save(): Promise<boolean>;
  /** Saves a valid number, drops any other, and closes the pad. */
  close(): void;
  /** Opens it for a number, which was tapped on the deck that's going away. */
  type(field: Field): void;
}

type Write = (fn: (tx: SyncStoreTx) => Promise<unknown>) => Promise<boolean>;

type SheetState =
  | { kind: "entry"; entryId: Uuid }
  /** All of them, opened from that one's menu. */
  | { kind: "order"; entryId: Uuid }
  | { kind: "set"; entryId: Uuid; setId: Uuid }
  | { kind: "addSet"; entryId: Uuid }
  | null;

interface PrMoment {
  setId: Uuid;
  /** The side that set it, for a split set. */
  side: SideName | null;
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
  onHistoryInvalidated,
  catalog,
  onEnding,
  onLeave,
}: {
  view: WorkoutView;
  refresh: () => Promise<void>;
  /** Clears cached other-workout history before a sync-failure refresh runs. */
  onHistoryInvalidated?: () => void;
  catalog: Pick<ExerciseCatalog, "customById">;
  /** True while Finish or Discard saves, so the route doesn't leave too. False hands leaving back to the route. */
  onEnding: (ending: boolean) => void;
  /** Back to the screen underneath. The workout keeps running. */
  onLeave: () => void;
}) {
  const styles = useStyles();
  const c = useColors();
  const app = useAppStore();
  const kit = useKit(app.weightUnit);
  const router = useRouter();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  // On a tab path the docked tab bar sits under the deck and keeps clear of the home indicator.
  const docked = useAppearance().nav === "material";
  const onTab = tabForPath(usePathname()) !== null;
  const deckBottom = docked && onTab ? 0 : insets.bottom;
  const edits = workoutEdits(app);
  // The open exercise, and the set in it the user picked. Null until the first render.
  const [focus, renderFocus] = useState<Focus>(null);
  // The same, before the next render: a save can end right after you picked something else.
  const latestFocus = useRef(focus);
  useLayoutEffect(() => {
    latestFocus.current = focus;
  }, [focus]);
  const setFocus = (next: Focus | ((now: Focus) => Focus)) => {
    latestFocus.current =
      typeof next === "function" ? next(latestFocus.current) : next;
    renderFocus(latestFocus.current);
  };
  // The exercise you added last, once it had its chance to open.
  const [seenNew, setSeenNew] = useState<string | null>(null);
  // Without working 3D, the deck has its flat stepper and bar.
  const in3D = useGlWorks();
  const { width, height: windowHeight, fontScale } = useWindowDimensions();
  const largeText = useLargeText();
  const room = windowHeight - insets.top - insets.bottom;
  const roomForBoth =
    room >= ROOM_FOR_BOTH + TEXT_ROOM * Math.max(0, fontScale - 1);
  const stage = useRef<StageHandle>(null);
  // The deck's number pad covers the rest strip, which stays mounted under it.
  const [padPhase, setPadPhase] = useState<PadPhase>("closed");
  // The closed deck has its own, over its own numbers. While one deck turns into the other both are there.
  const [cardPhase, setCardPhase] = useState<PadPhase>("closed");
  const padOpen = padPhase === "open";
  const cardPadOpen = cardPhase === "open";
  const [restOpen, setRestOpen] = useState(false);
  const closeRest = useCallback(() => setRestOpen(false), []);
  const [confirming, setConfirming] = useState(false);
  // Holding Finish asks who can see this workout. A tap doesn't.
  const [askingPrivacy, setAskingPrivacy] = useState(false);
  // Who can see it, as picked on the finish sheet. Null leaves it as it is.
  const [pickedPrivate, setPickedPrivate] = useState<boolean | null>(null);
  const [sheet, setSheet] = useState<SheetState>(null);
  const menu = usePopover(largeText ? 0 : undefined);
  const setMenu = useBeside();
  // The set whose menu is open, as it was before you tried Drop.
  const beforeDrop = useRef<StoredWorkoutSet | null>(null);
  const closeSetMenu = () => {
    setMenu.close();
    setSheet(null);
  };
  const drafts = useDrafts();
  // Lasting notes aren't part of the workout, so discarding it still saves them.
  const lastingDrafts = useDrafts();
  const added = useRevealAdded();
  // Set synchronously, so a second Finish before the re-read can't push the summary twice.
  const finishing = useRef(false);
  /** When the last set was logged or unlogged, and which. Null after you did something else, as then a tap isn't a double tap's second. */
  const lastToggle = useRef<{
    atMs: number;
    entryId: Uuid;
    group: string;
  } | null>(null);
  /** Undo goes away when you use it, so a double tap's second would land on what comes there. */
  const [justUndid, setJustUndid] = useState(false);
  useEffect(() => {
    if (!justUndid) return;
    const timer = setTimeout(() => setJustUndid(false), DOUBLE_TAP_MS);
    return () => clearTimeout(timer);
  }, [justUndid]);
  /** The set you logged last, if you had closed the deck by hand before. */
  const closedBefore = useRef<string | null>(null);
  // Sets whose check is being written.
  const toggling = useRef(new Set<Uuid>());
  const addingDrop = useRef(false);
  // The routine's rest that a pick is saving, for this workout.
  const savingRest = useRef<{
    entryId: Uuid;
    seconds: number | null;
    done: Promise<unknown>;
  } | null>(null);
  // The order you dragged them into, until it's saved.
  const [newOrder, setNewOrder] = useState<readonly string[] | null>(null);
  const pad = useRef<PadHandle>(null);
  const cardPad = useRef<PadHandle>(null);
  const {
    rest,
    restSetId,
    restSide,
    otherRest,
    logRest,
    changeRest,
    clearRests,
    turnRestTo,
    showRestSides,
    endRestOf,
    undoRestOf,
    lastLog,
    passRestOn,
    restDirection,
    restSettings,
    setExerciseRest,
    stopwatch,
    setStopwatch,
  } = useActiveWorkout();
  const [pr, setPr] = useState<PrMoment | null>(null);
  /** The `seq` of the PR whose banner a finger is on. */
  const [heldPr, setHeldPr] = useState<number | null>(null);
  const prSeq = useRef(0);
  // The last set or side ticked here, as its `partKey`, so its check pops. One that another phone ticked doesn't.
  const [justTicked, setJustTicked] = useState<string | null>(null);
  const trouble = useSyncTrouble(
    app,
    view.unsynced,
    refresh,
    onHistoryInvalidated,
  );
  // The warning takes a few lines of the header.
  const forDeck = room - (trouble ? WARNING * fontScale : 0);
  const tight =
    largeText && forDeck < ROOM_FOR_SETS + SETS_TEXT_ROOM * (fontScale - 1);
  const roomForRest =
    !tight || forDeck >= ROOM_FOR_REST + REST_TEXT_ROOM * (fontScale - 1);
  useMinuteTick();
  const zen = useZenOn(view.id, view.entries);
  const zenStarted = useZen().started;
  const quietIsNew = useQuietIsNew();
  const [zenSheet, setZenSheet] = useState(false);

  useEffect(() => {
    // Zen has no banner. It waits until you leave.
    // Under a finger it waits too, and its time starts over once you let go.
    if (!pr || zen || heldPr === pr.seq) return;
    const t = setTimeout(() => setPr(null), PR_BANNER_MS);
    return () => clearTimeout(t);
  }, [pr, zen, heldPr]);
  // The moment ends for good once its set is unticked, deleted or loses the
  // PR, so a pull that re-completes it never brings the banner back.
  useEffect(() => {
    if (pr && !prStillDone(pr, view)) setPr(null);
  }, [pr, view]);
  // The pop too, so a pull that ticks the set again stays still.
  useEffect(() => {
    if (justTicked !== null && !isPartDone(view, justTicked))
      setJustTicked(null);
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
          // Another phone changed or logged the set since the screen drew.
          if (
            e instanceof SideLoggedError ||
            e instanceof SideMissingError ||
            e instanceof SideNotFoundError
          ) {
            Haptic.reject();
            void refresh().catch(() => {});
            return false;
          }
          notifyFailure("Couldn't save", e, NOTHING_CHANGED);
          return false;
        },
      );

  const p = progress(view.entries);
  const logged = p.total - p.toDrop;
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
  const pickRest = async (entry: EntryView, seconds: number | null) => {
    // A second pick can come before the first one is read back.
    const last = savingRest.current;
    const saving = last?.entryId === entry.id ? last : null;
    const routine = saving ? saving.seconds : entry.restSeconds;
    if (seconds === null || routine === null)
      setExerciseRest(entry.exerciseId, seconds);
    if (routine === null) {
      // The routine's rest shows until it's gone.
      await saving?.done;
      return;
    }
    const done = write((tx) =>
      edits.entryMeta(tx, entry.id, { restSeconds: seconds }),
    );
    const now = { entryId: entry.id, seconds, done };
    savingRest.current = now;
    await done;
    if (savingRest.current === now) savingRest.current = null;
  };
  const saveLastingNote = (entry: EntryView, text: string) =>
    write((tx) => edits.lastingNote(tx, entry.exerciseId, text));
  const saveNote = (entry: EntryView, text: string) =>
    write(async (tx) => {
      // Removed while its note was still being typed: nothing to save.
      if (!(await tx.getEntry(entry.id))) return;
      await edits.entryMeta(tx, entry.id, { notes: cleanNotes(text) });
    });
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
    renderFocus({ entryId: target.entryId, setId: null });
  // The deck's exercise, while you have its sets closed. Another one in the deck opens as usual.
  const [closedId, setClosedId] = useState<Uuid | null>(null);
  if (closedId !== null && closedId !== target.entryId) setClosedId(null);
  const openId = closedId === target.entryId ? null : target.entryId;
  const drawers = useEntryDrawers({
    openId,
    gone: zen,
    ids: view.entries.map((e) => e.id),
    listHeight: added.contentHeight,
    onSlide: added.contentWillBe,
  });
  // The side in the deck is the one whose rest you wait for.
  const { entryId: targetEntryId, side: targetSide } = target;
  useEffect(() => {
    if (targetEntryId && targetSide) turnRestTo(targetEntryId, targetSide);
  }, [targetEntryId, targetSide, turnRestTo]);
  // With all of its sets done it has no side, but it can still be split.
  const targetSplit =
    targetSide !== null ||
    (target.setId === null &&
      (view.entries
        .find((e) => e.id === targetEntryId)
        ?.sets.some((s) => s.side !== null) ??
        false));
  // Also after a set you log elsewhere in the list, which leaves the deck where it is.
  useEffect(() => {
    if (targetEntryId && (rest || otherRest)) showRestSides(targetSplit);
  }, [targetEntryId, targetSplit, rest, otherRest, showRestSides]);
  // One without sets makes way for the exercise you add.
  const newEntry = view.entries.find(added.isNew);
  if (newEntry && newEntry.id !== seenNew) {
    setSeenNew(newEntry.id);
    if (target.entryId && isEmpty(target.entryId))
      renderFocus({ entryId: newEntry.id, setId: null });
  }

  const discardNow = () => {
    // The title and note edits go with the workout.
    drafts.drop();
    onEnding(true);
    void write((tx) => edits.discard(tx, workoutId)).then((saved) => {
      if (saved) {
        clearRests();
        setStopwatch(null);
        setPr(null);
      }
      // Still here, so later edits save as usual.
      else drafts.keep();
      onEnding(false);
    });
  };
  const discard = () =>
    void confirmAction({
      title: "Discard workout?",
      ...(logged > 0 && {
        message: `This deletes its ${countLabel(logged, "logged set")} for good.`,
      }),
      confirm: "Discard",
      destructive: true,
    }).then((ok) => ok && discardNow());

  // The weights and reps being saved. A tick waits for them, or it would log the old number when one fails.
  const numberSaves = useRef(new Set<Promise<boolean>>());
  const failedSaves = useRef(0);
  const trackNumber = (save: Promise<boolean>) => {
    numberSaves.current.add(save);
    void save.then((saved) => {
      numberSaves.current.delete(save);
      if (!saved) failedSaves.current++;
    });
    return save;
  };
  const writeNumber: Write = (fn) => trackNumber(write(fn));
  // Saves plates still settling and a number still on the pad, and waits for numbers already being saved. False if any of them fails.
  const savePad = async () => {
    // Reps can settle by themselves while the weight below saves, and fail before it's done.
    const failed = failedSaves.current;
    return (
      (!stage.current || (await stage.current.save())) &&
      (!pad.current || (await pad.current.save())) &&
      (!cardPad.current || (await cardPad.current.save())) &&
      (await Promise.all(numberSaves.current)).every(Boolean) &&
      failedSaves.current === failed
    );
  };

  // Sets timed since the screen opened, with that time. A time from a routine or typed in is a plan, so it offers Start and not "Start again".
  const [timedSets, setTimedSets] = useState<ReadonlyMap<Uuid, number>>(
    new Map(),
  );
  const wasTimed = (set: SetRow) =>
    !!set.durationS && timedSets.get(set.id) === set.durationS;
  // The stop being saved, so a second tap waits for it instead of saving a later time.
  const stopping = useRef<Promise<boolean> | null>(null);
  /** Ends the stopwatch and keeps its time, or `instead`, on the set, unlogged. A countdown leaves nothing to keep. False if the save failed, and then it runs on. */
  const stopTiming = (instead?: number): Promise<boolean> => {
    if (stopping.current) return stopping.current;
    if (!timing || !timingEntry) return Promise.resolve(true);
    const { setId, targetS } = timing;
    const seconds = instead ?? stopwatchState(timing, Date.now()).seconds;
    const run = async () => {
      if (
        seconds > 0 &&
        !(await write((tx) => app.actions.setTime(tx, setId, seconds)))
      )
        return false;
      // Filled in from the plan, it's still the plan.
      if (seconds > 0 && instead !== targetS)
        setTimedSets((ids) => new Map(ids).set(setId, seconds));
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
    clearRests();
    const targetS = wasTimed(set) ? null : set.durationS || null;
    // Without a match last time, today's sets say how long it takes.
    const usualS = deckLastS ?? deckHintS;
    setStopwatch(
      startStopwatch(workoutId, set.id, Date.now(), targetS, usualS),
    );
  };
  /** Saves what the deck still holds, a typed number or a running time, before it moves on. */
  const settleDeck = async () => (await stopTiming()) && (await savePad());

  // Set by a tap on a set in the list, until the deck shows that set.
  const [opening, setOpening] = useState(false);
  const pick = async (next: Focus, inList = false) => {
    lastToggle.current = null;
    if (next?.setId !== timing?.setId && !(await settleDeck())) return;
    if (
      next?.entryId !== target.entryId ||
      next?.setId !== target.setId ||
      (next?.side && next.side !== target.side) ||
      (inList && deckClosed)
    )
      Haptic.tick();
    setFocus(next);
    setOpening(inList);
  };
  const leave = async () => {
    // The save can be slow. By then a second tap or another screen may have taken over.
    if ((await savePad()) && navigation.isFocused()) onLeave();
  };

  const openExercise = async (id: Uuid) => {
    // Changing how you do it there can change the set in the deck, so what you typed saves first.
    if (!(await savePad()) || !navigation.isFocused()) return;
    // Its page shows the note too.
    lastingDrafts.flush();
    router.push({ pathname: "/exercises/[id]", params: { id } });
  };

  const editDoneAs = async (id: Uuid) => {
    // The same as for its page: this can change the set in the deck.
    if (!(await savePad()) || !navigation.isFocused()) return;
    lastingDrafts.flush();
    router.push({ pathname: "/exercises/edit", params: { id } });
  };

  const openZen = async () => {
    // What you typed or loaded on this screen saves first. A running stopwatch runs on.
    if (!(await savePad())) return;
    drafts.flush();
    lastingDrafts.flush();
    if (zenStarted && !quietIsNew) setZen({ picked: { workoutId, on: true } });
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
      clearRests();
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
    if (logged === 0) {
      Haptic.tap();
      void confirmAction({
        title: "Discard workout?",
        message: "Nothing is logged yet, so there's nothing to finish.",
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

  const reorder = (ids: string[]) => {
    setNewOrder(ids);
    void write((tx) => edits.reorder(tx, workoutId, ids as Uuid[])).then(() =>
      // Unless you moved another one meanwhile.
      setNewOrder((now) => (now === ids ? null : now)),
    );
  };

  const addExercise = async () => {
    // The picker leads to the exercises' pages too, so this saves first like openExercise.
    if (!(await savePad()) || !navigation.isFocused()) return;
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

  /** The last log or undo, while another tap can still be the second of a double tap. */
  const justToggled = () => {
    const last = lastToggle.current;
    return last && Math.abs(Date.now() - last.atMs) < DOUBLE_TAP_MS
      ? last
      : null;
  };

  // Logs or unlogs a set, or one side of it. Logging starts its rest, may land a PR and moves the deck on.
  // False if it did neither.
  async function toggle(
    entry: EntryView,
    set: SetRow,
    side: SideName | null,
    from: "row" | "deck" | "named" = "row",
  ): Promise<boolean> {
    const group = groupOf(entry, set.id).group[0]?.id ?? set.id;
    // The second tap of a double tap would undo the set, or log the one the deck moved on to.
    // Rows are apart, so ticking them one after the other is never one. But after an exercise's last
    // set the next one's rows slide up under the finger. A screen reader's "Untick" always counts.
    const last = justToggled();
    if (
      last &&
      from !== "named" &&
      (from === "deck" || last.group === group || last.entryId !== entry.id)
    )
      return false;
    // One write per set at a time, so a quick second tap neither undoes the
    // set nor restarts the rest timer.
    if (toggling.current.has(set.id)) return false;
    toggling.current.add(set.id);
    try {
      // The weight on the bar and the number on the pad are what the user sees, so they're what gets logged.
      // Another set's number saves too, because the deck may move on from it.
      if (!(await savePad())) return false;
      // The countdown and 0:00 aren't a time, and logging the hint instead isn't what the deck shows.
      if (
        timing?.setId === set.id &&
        stopwatchState(timing, Date.now()).seconds === 0
      )
        return false;
      // Logging another set moves on too, and starts its rest. Unticking one doesn't.
      if (onSide(set, side).completedAt === null && !(await stopTiming()))
        return false;
      if (!(await toggleNow(entry, set, side))) return false;
      lastToggle.current = { atMs: Date.now(), entryId: entry.id, group };
      return true;
    } finally {
      toggling.current.delete(set.id);
    }
  }

  /** Takes back a set, or the side of it, and puts it in the deck again. */
  async function undo(entry: EntryView, set: SetRow, side: SideName | null) {
    // After the last set it shows up where the check was. And once it's done it can be about another set.
    if (justToggled()) return;
    // It may be the set being timed that holds the deck.
    if (toggling.current.size > 0 || !(await stopTiming())) return;
    if (!(await toggle(entry, set, side, "named"))) return;
    setJustUndid(true);
    setClosedId(null);
    setFocus({ entryId: entry.id, setId: set.id, side });
    // The button goes away, and a screen reader says nothing about the set it opened.
    AccessibilityInfo.announceForAccessibility(
      `${spokenSet(entry, set, side)} is open again`,
    );
  }

  /**
   * Ends the rest if a set or one of its drops started it. With one side of a set still to do, the
   * other one rests on, because that side comes before any drop.
   */
  function endGroupRest(group: readonly SetRow[]) {
    for (const s of group) if (!isHalfDone(s)) endRestOf(s.id);
  }

  async function toggleNow(
    entry: EntryView,
    set: SetRow,
    side: SideName | null,
  ): Promise<boolean> {
    if (onSide(set, side).completedAt !== null) {
      const saved = await write((tx) =>
        app.actions.uncompleteSet(tx, set.id, side),
      );
      // Its rest goes with it, also when one of its drops started it. The rest after a later set stays,
      // and so does the one of its other side.
      if (!saved) return false;
      Haptic.tick();
      endGroupRest(groupOf(entry, set.id).group.filter((s) => s.id !== set.id));
      undoRestOf(set.id, side);
      // Not if you opened it since.
      if (
        deckClosed &&
        closedBefore.current === partKey({ setId: set.id, side })
      )
        stageView.closeAgain();
      closedBefore.current = null;
      // Its exercise stays open, also when the deck moved on while this saved. A set you picked stays.
      setFocus((f) =>
        f && (f.setId || isEmpty(f.entryId))
          ? f
          : { entryId: entry.id, setId: null },
      );
      return true;
    }
    const at = now();
    const out: { earned: PrKind[] | null } = { earned: null };
    const saved = await write(async (tx) => {
      out.earned = await app.actions.completeSet(
        tx,
        set.id,
        at,
        lighterFor(exerciseOf(entry.exerciseId), app, kit),
        side,
      );
    });
    const { earned } = out;
    // Null: a second tap on a set that was already done. No haptic, no new rest.
    if (!saved || earned === null) return false;
    closedBefore.current = stageView.closedByHand
      ? partKey({ setId: set.id, side })
      : null;
    // One haptic: the PR one outranks "set done" (docs/UI.md, "Haptics").
    if (earned.length > 0) Haptic.success();
    else Haptic.confirm();
    setJustTicked(partKey({ setId: set.id, side }));
    // The sets as they are now. Which numbers it logged doesn't matter here.
    const after = entry.sets.map((x) =>
      x.id !== set.id
        ? x
        : side === null
          ? { ...x, completedAt: at }
          : applySidePatch(
              x,
              logSide(x, side, { ...onSide(x, side), completedAt: at }),
            ),
    );
    const types = after.map((x) => x.type);
    const { group } = groupOf({ ...entry, sets: after }, set.id);
    // Its other side is still to do. That comes before its drops, so this side rests now.
    const sideOpen = after.some((x) => x.id === set.id && !isDone(x));
    const s = effectiveRestSecondsAfter(
      entry,
      after,
      after.findIndex((x) => x.id === set.id),
      restSettings,
      { sideOpen },
    );
    // What you picked while this saved stays in the deck, and so does another
    // set of this exercise that you still have to log.
    const picked = latestFocus.current;
    const waiting = after.find(
      (x) => x.id === picked?.setId && x.id !== set.id && !isDone(x),
    );
    const n = setLabels(types)[after.indexOf(group[0] ?? set)] ?? "";
    logRest(workoutId, s === null ? null : startRest(Date.now(), s), {
      id: set.id,
      entryId: entry.id,
      // A drop comes next, without a rest on either side.
      side: sideOpen || group.every(isDone) ? side : null,
      logged: side,
      upNext: waiting
        ? sideToShow(after, waiting, picked?.side)
        : (nextPart(after)?.side ?? null),
      // Warm-ups and failure sets have a letter for a number.
      label: `${nameOf(entry.exerciseId)}${/^\d+$/.test(n) ? `, set ${n}` : ""}`,
    });
    if (earned.length > 0) {
      prSeq.current += 1;
      setPr({
        setId: set.id,
        side,
        exerciseId: entry.exerciseId,
        kinds: earned,
        seq: prSeq.current,
      });
    }
    // The deck moves on, first to what's still open in the set itself: its other side, then its drops.
    const open = sideOpen ? undefined : group.find((x) => !isDone(x));
    setFocus((f) =>
      f && (f === focus || f.setId === set.id) && !waiting
        ? { entryId: entry.id, setId: open?.id ?? null }
        : f,
    );
    return true;
  }

  /** You tapped the small rest, so its side is the one you do next. */
  const swapRests = () => {
    if (!otherRest) return;
    const { entryId, side } = otherRest;
    const set = view.entries
      .find((e) => e.id === entryId && e.id === target.entryId)
      ?.sets.find((x) => openSides(x).includes(side));
    if (entryId && set) void pick({ entryId, setId: set.id, side });
    // With nothing left on that side, or another exercise open, only the times swap.
    else if (entryId) turnRestTo(entryId, side);
  };

  const sheetEntry =
    sheet !== null
      ? view.entries.find((e) => e.id === sheet.entryId)
      : undefined;
  const sheetKind = sheetEntry && exerciseOf(sheetEntry.exerciseId)?.kind;
  const sheetDoneAs = useDoneAs(
    sheet?.kind === "entry" ? sheetEntry?.exerciseId : undefined,
  );
  const sheetIndex = sheetEntry ? view.entries.indexOf(sheetEntry) : -1;

  const deckEntry = view.entries.find((e) => e.id === target.entryId);
  const deckIndex =
    deckEntry?.sets.findIndex((s) => s.id === target.setId) ?? -1;
  const deckSet = deckEntry?.sets[deckIndex];
  /** Last time's seconds for the set in the deck. */
  const deckLastS =
    (deckEntry &&
      deckSet &&
      lastFor(deckIndex, deckEntry.lastTime, deckEntry.sets)?.durationS) ||
    null;
  const deckHintS =
    deckEntry && deckSet
      ? timeHint(deckIndex, deckEntry.lastTime, deckEntry.sets)
      : null;
  const deckKey = target.setId === null ? null : partKey(target);
  const deckHint =
    (deckEntry &&
      hintOn(
        target.side,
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
  const liftSide =
    target.side ??
    (liftEntry && liftSet ? sideToShow(liftEntry.sets, liftSet) : null);
  const liftNow = liftSet && onSide(liftSet, liftSide);
  const liftExercise = liftEntry ? exerciseOf(liftEntry.exerciseId) : null;
  const liftHint =
    liftEntry && liftSet
      ? hintOn(
          liftSide,
          liftEntry.sets.indexOf(liftSet),
          liftEntry.lastTime,
          liftEntry.sets,
          lighterFor(liftExercise, app, kit),
        )
      : null;
  const liftKey = liftNow
    ? partKey({ setId: liftNow.id, side: liftSide })
    : null;
  const saveFlipped = async (grams: number) => {
    if (!deckSet) return false;
    // Plates still settling would save over it.
    if (stage.current && !(await stage.current.save())) return false;
    const saved = await write((tx) =>
      app.actions.setWeight(tx, deckSet.id, grams, target.side),
    );
    // A step on the flat stepper just before still has the old sign.
    if (deckKey) endLiveWeight(deckKey, 0, false);
    return saved;
  };
  const help = useHelp({
    id: liftKey,
    kind: liftExercise?.kind ?? null,
    grams: liftNow?.weightG ?? liftHint?.weightG ?? null,
    save: (grams) => trackNumber(saveFlipped(grams)),
  });
  const lift: Lift | null =
    liftEntry && liftNow && liftKey && !isTimed(liftExercise)
      ? {
          entryId: liftEntry.id,
          setId: liftKey,
          done: liftNow.completedAt !== null,
          exerciseId: liftEntry.exerciseId,
          name: nameOf(liftEntry.exerciseId),
          equipment: liftExercise?.equipment ?? null,
          kind: liftExercise?.kind ?? null,
          help: help?.on ?? null,
          grams: liftNow.weightG ?? liftHint?.weightG ?? 0,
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
  // Without one, like with no exercise yet, there's only the rest strip.
  const hasDeck = deckSet !== undefined || (in3D && lift !== null);
  const stageView = useStageView({
    entryId: lift?.entryId ?? null,
    swaps: in3D && swaps,
    closes: hasDeck,
    closesItself: deckSet !== undefined && !deckTimed,
    tight,
    rest,
    restingHere: restingEntryId !== null && restingEntryId === lift?.entryId,
    busy: padPhase !== "closed" || cardPhase !== "closed",
  });
  const deckClosed = stageView.show === "closed";
  const deck = useDeckDrawer({
    open: !deckClosed,
    gone: zen,
    bottom: deckBottom,
    onOpen: (open) => stageView.setClosed(!open),
    onHold: stageView.dragScreen,
  });
  // On its way out, the deck still shows what it did. Once closed, it opens with the weight.
  const lastShow = useRef(stageView.show);
  useLayoutEffect(() => {
    if (stageView.show !== "closed") lastShow.current = stageView.show;
    else if (!deck.panel) lastShow.current = "weight";
  }, [stageView.show, deck.panel]);
  // A rest that ends brings "Muscles" back, and on the way the deck would jump by its height.
  const [canSwap, setCanSwap] = useState(stageView.canSwap);
  if (!deck.slide && canSwap !== stageView.canSwap)
    setCanSwap(stageView.canSwap);
  const { deckGrows } = added;
  const latestAdded = useRef(added);
  latestAdded.current = added;
  // Once the tapped set is in the deck, or a choice made for the last one could end at once.
  useLayoutEffect(() => {
    if (!opening) return;
    // The card's number pad goes first, and the deck then opens from the card's own height.
    if (cardPhase !== "closed") return cardPad.current?.close();
    setOpening(false);
    // You tapped to edit the set, so a deck about to close stays open too.
    if (deckClosed || stageView.closing) stageView.setClosed(false);
    if (!deckClosed) return;
    // It would cover the deck.
    if (Keyboard.isVisible()) Keyboard.dismiss();
    // You tapped its row, so it stays in view even if the card covered part of it.
    if (deckKey) latestAdded.current.showSet(deckKey);
  });
  // A closing deck gives the list room, so nothing goes out of view.
  useLayoutEffect(() => {
    if (!deckClosed || padPhase !== "closed" || cardPhase !== "closed")
      deckGrows();
  }, [deckClosed, padPhase, cardPhase, deckGrows]);
  const [panelHeight, setPanelHeight] = useState(0);
  const [cardHeight, setCardHeight] = useState(0);
  const [listBottom, setListBottom] = useState(0);
  /** How much of the open deck the keyboard leaves in sight. The list ends above both. */
  const aboveKeyboard = Math.max(
    0,
    panelHeight - Math.max(0, listBottom - (deck.keyboardTop ?? listBottom)),
  );
  /** What the list keeps free at its end, so its last row clears the deck. */
  const cardRoom =
    cardHeight > 0 ? ABOVE + cardHeight + BELOW + deckBottom : LIST_END;
  const listEnd = deck.docked
    ? LIST_END
    : deck.slide
      ? deck.slide.panel + LIST_END
      : deck.stands
        ? panelHeight + LIST_END
        : cardRoom;
  // A deck in your hand covers no more of the list until it's sure to open.
  const cover = (deckClosed ? Math.min(cardRoom, listEnd) : listEnd) - LIST_END;
  useLayoutEffect(() => {
    latestAdded.current.setCover(cover);
  }, [cover]);
  const nextRoom = deck.slide && deckClosed ? cardRoom : null;
  useLayoutEffect(() => {
    latestAdded.current.setRoom(listEnd, nextRoom);
  }, [listEnd, nextRoom]);
  const touchScreen = (e: GestureResponderEvent) =>
    stageView.touchScreen(e.nativeEvent.touches.length > 0);

  const addSet = async (entry: EntryView, type: SetType = "normal") => {
    lastToggle.current = null;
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
    lastToggle.current = null;
    setClosedId(null);
    try {
      if (!(await settleDeck())) return;
      Haptic.tap();
      const dropId = app.newId();
      if (!(await write((tx) => app.actions.addDrop(tx, set.id, dropId))))
        return;
      const { group } = groupOf(entry, set.id);
      endGroupRest(group);
      const open = group.find((s) => !isDone(s));
      setFocus({ entryId: entry.id, setId: open?.id ?? dropId });
    } finally {
      addingDrop.current = false;
    }
  };

  const changeType = async (entry: EntryView, setId: Uuid, type: SetType) => {
    const saved = await write(async (tx) => {
      // Read here, as the last pick may still be saving.
      const before = beforeDrop.current;
      const was = await edits.setType(
        tx,
        setId,
        type,
        before?.id === setId ? before : undefined,
      );
      if (was && was.type !== "drop" && type === "drop")
        beforeDrop.current = was;
    });
    if (!saved) return;
    if (type !== "drop") return;
    // It joins the set above. With anything open in the two, that set isn't over.
    const groups = groupSets(entry.sets);
    const at = groups.findIndex((g) => g[0]?.id === setId);
    const joined = groups.slice(Math.max(0, at - 1), at + 1).flat();
    if (joined.some((s) => !isDone(s))) endGroupRest(joined);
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
    lastGroup.every(isDone)
      ? (lastGroup[0] ?? null)
      : null;

  const deleteSet = (set: SetRow) => {
    const others = (
      view.entries.find((e) => e.sets.some((s) => s.id === set.id))?.sets ?? []
    ).filter((s) => s.id !== set.id);
    // Without this logged set the exercise is still a finished one you opened, so it stays open.
    const next =
      !isLogged(set) || others.some((s) => !isDone(s))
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
    if (!isLogged(set)) return go();
    // A logged set can hold PRs, and later ones recompute without it.
    void confirmAction({
      title: isDropOf(view, set) ? "Delete this drop?" : "Delete this set?",
      message: "It's logged. You can't undo this.",
      confirm: "Delete",
      destructive: true,
    }).then((ok) => ok && go());
  };

  const setMenuContent: SetMenuContent | null = (() => {
    if (!sheetEntry) return null;
    const name = nameOf(sheetEntry.exerciseId);
    if (sheet?.kind === "set")
      return contentFor({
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
        name,
        types: typeActions(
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
        remove: null,
      };
    }
    return null;
  })();

  const finishSheet = (
    <FinishSheet
      visible={confirming}
      title={view.title.trim() || "workout"}
      toDrop={p.toDrop}
      halfDone={p.halfDone}
      endsMs={leftRunningUntil(view, Date.now())}
      isPrivate={pickedPrivate ?? view.private}
      askPrivacy={askingPrivacy}
      onPrivate={setPickedPrivate}
      onFinish={finishNow}
      onCancel={() => setConfirming(false)}
    />
  );

  const stillGoing = timing && timingEntry && (
    <StillGoing
      stopwatch={timing}
      name={nameOf(timingEntry.exerciseId)}
      lastS={deckLastS}
      busy={
        confirming ||
        zenSheet ||
        (zen && quietIsNew) ||
        sheet !== null ||
        menu.spot !== null
      }
      vibration={restSettings.vibration}
      onKeepGoing={setStopwatch}
      onStop={() => void stopTiming()}
      onUse={(seconds) => void stopTiming(seconds)}
    />
  );

  const doneIn = (entryId: Uuid, setId: Uuid, side: SideName | null) => {
    const entry = view.entries.find((e) => e.id === entryId);
    const set = entry?.sets.find((s) => s.id === setId);
    if (!entry || !set) return null;
    // Split or joined since.
    const part = partsOf(set).includes(side)
      ? side
      : lastLoggedSide(asSplit(set));
    return onSide(set, part).completedAt === null
      ? null
      : { entry, set, side: part };
  };
  const justLogged =
    lastLog?.workoutId === workoutId
      ? doneIn(lastLog.entryId, lastLog.setId, lastLog.side)
      : null;
  // A logged set you opened, or else the last one you logged here.
  const undoable =
    (deckEntry &&
      deckSet &&
      doneIn(deckEntry.id, deckSet.id, deckTimed ? null : target.side)) ||
    justLogged;

  /** Over the whole screen: the deck can shrink too, and then the list is under your finger. */
  const tapCover = justUndid && (
    <View
      testID="tap-cover"
      collapsable={false}
      style={StyleSheet.absoluteFill}
    />
  );

  if (zen) {
    return (
      <>
        {/* A swipe back would leave the workout, not Zen. */}
        <Stack.Screen options={{ headerShown: false, gestureEnabled: false }} />
        <ZenScreen
          view={view}
          next={
            deckEntry && deckSet
              ? {
                  entry: deckEntry,
                  set: onSide(deckSet, target.side),
                  side: target.side,
                }
              : null
          }
          exercise={liftExercise}
          hint={deckHint}
          hintS={deckHintS}
          timedBefore={deckSet !== undefined && wasTimed(deckSet)}
          rest={rest}
          restDirection={restDirection}
          keepRinging={
            restSettings.keepRinging &&
            (restSettings.sound || restSettings.vibration)
          }
          stopwatch={timing}
          unit={app.weightUnit}
          help={help}
          kit={kit}
          onLog={() => {
            if (deckEntry && deckSet)
              void toggle(deckEntry, deckSet, target.side, "deck");
          }}
          onUndo={
            justLogged &&
            (() => void undo(justLogged.entry, justLogged.set, justLogged.side))
          }
          onRest={(timer) => changeRest(workoutId, timer)}
          onStart={() => deckSet && startTiming(deckSet)}
          onCancel={() => void stopTiming()}
          onWeight={async (grams) =>
            deckSet !== undefined &&
            writeNumber((tx) =>
              app.actions.setWeight(tx, deckSet.id, grams, target.side),
            )
          }
          onReps={async (reps) =>
            deckSet !== undefined &&
            writeNumber((tx) =>
              app.actions.setReps(tx, deckSet.id, reps, target.side),
            )
          }
          onFinish={() => void finish(false)}
          onLeave={() => setZen({ picked: { workoutId, on: false } })}
        />
        {finishSheet}
        {stillGoing}
        {/* This workout opened in Zen, without a tap on the button. Closing it counts, or it would come back each time. */}
        {quietIsNew && (
          <ZenSheet
            workoutId={workoutId}
            onClose={() => setZen({ started: true, quietSeen: true })}
          />
        )}
        {tapCover}
      </>
    );
  }

  const leaveButton = (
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
  );
  const titleField = (
    <TitleInput
      value={view.title}
      drafts={drafts}
      onCommit={(title) => write((tx) => edits.meta(tx, workoutId, { title }))}
    />
  );
  // With large text on a short phone, the number pad needs the warning's room.
  const showTrouble = !(tight && padOpen);
  const status = (
    <>
      <HeaderStatus
        elapsedMs={Math.max(0, Date.now() - startedMs)}
        done={p.done}
        total={p.total}
        isPrivate={view.private}
      />
      {trouble === "stopped" && view.unsynced > 0 && (
        <Text role="small">{view.unsynced} not synced yet</Text>
      )}
      {showTrouble && trouble === "unreachable" && (
        <Text role="small" style={styles.syncTrouble}>
          Can't reach your server
          {view.unsynced > 0 ? `, ${view.unsynced} not synced yet` : ""}
        </Text>
      )}
      {showTrouble && trouble === "rejected" && (
        <Pressable
          feedback="dim"
          onPress={() => router.push("/settings/account")}
          hitSlop={4}
          accessibilityRole="link"
          accessibilityLabel="Your server refused to sync. Check your account"
          accessibilityHint="Opens your account in Settings"
          style={styles.syncLink}
        >
          <Text role="small" style={styles.syncTrouble}>
            Your server refused to sync. Check your account
          </Text>
          <Icon name="chevron_right" size="small" color="error" />
        </Pressable>
      )}
    </>
  );
  const headerButtons = (
    <>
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
    </>
  );
  const menuButton = (
    <Pressable
      ref={menu.button}
      haptic="tap"
      onPress={menu.open}
      hitSlop={4}
      accessibilityRole="button"
      accessibilityLabel="Workout options"
      style={styles.menu}
    >
      <Icon name="more_horiz" color="muted" />
    </Pressable>
  );
  // On a narrow phone the line under the title is wider than the room beside the buttons.
  const statusBeside = width >= HEADER_ROOM + HEADER_TEXT_ROOM * fontScale;
  // Large text leaves the title no room beside the buttons, so they go under it.
  const header = largeText ? (
    <View style={styles.headerLarge}>
      <View ref={menu.row} collapsable={false} style={styles.headerTop}>
        {leaveButton}
        <View style={styles.grow}>{titleField}</View>
        {menuButton}
      </View>
      <View style={styles.headerUnder}>
        <View style={styles.headerStatus}>{status}</View>
        <View style={styles.headerButtons}>{headerButtons}</View>
      </View>
    </View>
  ) : (
    <View style={styles.header}>
      {/* Both lines, so the menu opens under the sets where they have their own. */}
      <View ref={menu.row} collapsable={false}>
        <View style={styles.headerTop}>
          {leaveButton}
          <View style={styles.grow}>
            {titleField}
            {statusBeside && status}
          </View>
          {headerButtons}
          {menuButton}
        </View>
        {!statusBeside && <View style={styles.headerBelow}>{status}</View>}
      </View>
    </View>
  );

  const undoButton = undoable && {
    spoken: `Undo ${lowerFirst(spokenSet(undoable.entry, undoable.set, undoable.side))}`,
    onPress: () => void undo(undoable.entry, undoable.set, undoable.side),
  };
  const undoPill = undoButton && <UndoPill {...undoButton} />;

  const restBar = (small: boolean, fade: Fade = null) => (
    <RestBar
      undo={small ? undoButton : null}
      off={noRest}
      small={small}
      fade={fade}
      timer={rest}
      side={restSide}
      other={otherRest}
      direction={restDirection}
      onChange={(timer) => changeRest(workoutId, timer)}
      onSwap={swapRests}
      onTime={() => setRestOpen(true)}
    />
  );
  // A timed set has its Start there, so the strip shows only while resting.
  const noRest =
    !restSettings.on ||
    (deckSet !== undefined && deckTimed && !rest && !otherRest);
  /** The set in the deck, for the open deck or the closed one. */
  const setDeck = (small: boolean) => {
    if (!deckEntry || !deckSet) return null;
    const own = small ? cardPad : pad;
    const onPadPhase = small ? setCardPhase : setPadPhase;
    // It's sliding away, so its number pad opens on the one that comes.
    const away =
      small === deckClosed
        ? null
        : (field: Field) => (small ? pad : cardPad).current?.type(field);
    if (deckTimed)
      return (
        <TimedDeck
          key={deckSet.id}
          ref={own}
          small={small}
          away={away}
          app={app}
          set={deckSet}
          hintS={deckHintS}
          lastS={deckLastS}
          stopwatch={timing}
          justTicked={deckSet.id === justTicked}
          timedBefore={wasTimed(deckSet)}
          write={write}
          onStart={() => startTiming(deckSet)}
          onStop={() => void stopTiming()}
          undo={undoPill}
          onToggle={() => void toggle(deckEntry, deckSet, null, "deck")}
          onPadPhase={onPadPhase}
        />
      );
    return (
      <Deck
        // By unit too, so a number typed in kg can't be saved as lb.
        key={`${deckKey} ${app.weightUnit}`}
        ref={own}
        small={small}
        away={away}
        app={app}
        entry={deckEntry}
        set={onSide(deckSet, target.side)}
        help={help}
        part={{ setId: deckSet.id, side: target.side }}
        sides={
          <SideSwitch
            set={deckSet}
            side={target.side}
            small={small}
            onPick={(side) =>
              void pick({ entryId: deckEntry.id, setId: deckSet.id, side })
            }
          />
        }
        hint={deckHint}
        in3D={in3D}
        view={{ ...stageView, canSwap }}
        equipment={exerciseOf(deckEntry.exerciseId)?.equipment ?? null}
        write={writeNumber}
        justTicked={deckKey === justTicked}
        undo={undoPill}
        onToggle={() => void toggle(deckEntry, deckSet, target.side, "deck")}
        onPadPhase={onPadPhase}
      />
    );
  };

  return (
    // The deck's drag needs a root of its own, and the app has none.
    <GestureHandlerRootView
      style={[styles.workout, { paddingTop: insets.top }]}
      onTouchStart={(e) =>
        stageView.touchScreen(true, e.nativeEvent.touches.length === 1)
      }
      onTouchEnd={touchScreen}
      onTouchCancel={touchScreen}
    >
      <Stack.Screen options={{ headerShown: false, gestureEnabled: true }} />
      {header}
      {/* Only the list makes room for the keyboard, which may cover the deck: a note needs the space more. */}
      <KeyboardAvoidingView
        style={styles.grow}
        behavior="padding"
        onLayout={({ nativeEvent: { layout } }) =>
          setListBottom(layout.y + layout.height)
        }
      >
        <ScrollView
          {...added.list}
          onScrollBeginDrag={() => stageView.dragScreen(true)}
          onScrollEndDrag={() => stageView.dragScreen(false)}
          contentContainerStyle={{
            paddingBottom: listEnd,
            minHeight: drawers.slide?.hold,
          }}
          keyboardShouldPersistTaps="handled"
        >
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
            const toggleOpen = () => {
              if (entry.id === target.entryId) {
                Haptic.tick();
                setClosedId(openId === entry.id ? entry.id : null);
              } else
                void pick({
                  entryId: entry.id,
                  setId: entry.sets.at(-1)?.id ?? null,
                  ...nextPart(entry.sets),
                });
            };
            const open = (head: Fade, onHead: (height: number) => void) => (
              <OpenEntry
                app={app}
                entry={entry}
                onRowLayout={added.onRowLayout}
                onValueLayout={added.onValueLayout}
                // One that slides shut has nothing to keep in view.
                showSet={drawers.flow === entry.id ? added.showSet : null}
                head={head}
                onHead={onHead}
                exercise={exercise}
                rest={restOf(entry)}
                deck={deckKey}
                stopwatch={timing}
                justTicked={justTicked}
                dropOn={dropOn?.id ?? null}
                onAddDrop={(set) => void addDrop(entry, set)}
                onClose={toggleOpen}
                onMenu={() => {
                  // The menu has the notes too.
                  drafts.flush();
                  lastingDrafts.flush();
                  setSheet({ kind: "entry", entryId: entry.id });
                }}
                onSetMenu={async (setId, button) => {
                  // Drop joins a set's sides, and the deck then forgets what you typed.
                  if (!(await savePad())) return;
                  beforeDrop.current = null;
                  setSheet({ kind: "set", entryId: entry.id, setId });
                  setMenu.open(button);
                }}
                onCycleType={(set) => {
                  Haptic.tick();
                  // Never into a drop, which would join the set above, or into a warm-up with drops.
                  let next = nextSetType(set.type);
                  if (next === "warmup" && hasDrops(entry, set))
                    next = nextSetType(next);
                  if (next === "drop") next = nextSetType(next);
                  void write((tx) => edits.setType(tx, set.id, next));
                }}
                drafts={drafts}
                lastingDrafts={lastingDrafts}
                onLastingNoteCommit={(text) => saveLastingNote(entry, text)}
                onNoteCommit={(text) => saveNote(entry, text)}
                onPick={(part) =>
                  void pick({ entryId: entry.id, ...part }, true)
                }
                onToggle={(set, side, from) =>
                  void toggle(entry, set, side, from)
                }
                onAddSet={() => void addSet(entry)}
                onAddMenu={(button) => {
                  setSheet({ kind: "addSet", entryId: entry.id });
                  setMenu.open(button);
                }}
              />
            );
            const closed = () => (
              <ClosedEntry
                app={app}
                entry={entry}
                exercise={exercise}
                onAddDrop={
                  dropOn && entry.sets.includes(dropOn)
                    ? () => void addDrop(entry, dropOn)
                    : null
                }
                onOpen={toggleOpen}
              />
            );
            return (
              <EntryDrawer
                key={entry.id}
                drawers={drawers}
                id={entry.id}
                open={open}
                closed={closed}
                onToggle={toggleOpen}
                onLayout={(e) => added.onEntryLayout(entry, e)}
              />
            );
          })}
          <DrawersEnd drawers={drawers} />
          {view.entries.length === 0 && (
            <View style={styles.addExercise}>
              <Button
                label="Add exercise"
                haptic="none"
                kind="plain"
                onPress={() => void addExercise()}
              />
            </View>
          )}
        </ScrollView>
        {deck.docked && <View style={{ height: aboveKeyboard }} />}
        {/* Over the list and not the header, so it never covers Finish. */}
        {pr && prStillDone(pr, view) && (
          <PrBanner
            key={pr.seq}
            title={prBannerTitle(pr.kinds)}
            name={nameOf(pr.exerciseId)}
            detail={prDetail(pr, view, app)}
            // Each only for its own PR: a banner on its way out may already have a next one.
            onHold={(held) =>
              setHeldPr((now) => (held ? pr.seq : now === pr.seq ? null : now))
            }
            onDismiss={() => setPr((now) => (now?.seq === pr.seq ? null : now))}
          />
        )}
      </KeyboardAvoidingView>
      {/* Under a floating deck it's the list that you see. */}
      <ScreenNavigationBar color={deckClosed ? c.background : c.surface} />
      <DeckFrame
        deck={deck}
        onPanelHeight={setPanelHeight}
        onCardHeight={setCardHeight}
        panel={
          <>
            {hasDeck && deck.panel && (
              <DeckStrip
                deck={deck}
                controls={!padOpen}
                marks={
                  deckEntry &&
                  deckSet && (
                    <SetMarks
                      entry={deckEntry}
                      setId={deckSet.id}
                      side={deckTimed ? null : target.side}
                    />
                  )
                }
              />
            )}
            {in3D && lift && (
              <LiftStage
                ref={stage}
                lift={lift}
                idle={!deckSet}
                unit={app.weightUnit}
                view={
                  deckClosed && deck.panel
                    ? { ...stageView, show: lastShow.current }
                    : stageView
                }
                restingEntryId={restingEntryId}
                isDone={(key) => isPartDone(view, key)}
                hidden={!deck.panel || (padOpen && !roomForBoth)}
                padBusy={padPhase !== "closed" || cardPhase !== "closed"}
                onClosePad={() => pad.current?.close()}
                onLive={showLiveWeight}
                onWeight={async (key, grams) => {
                  const { setId, side } = parsePartKey(key);
                  const saved = await write((tx) =>
                    app.actions.setWeight(tx, setId, grams, side),
                  );
                  endLiveWeight(key, grams, saved);
                  return saved;
                }}
              />
            )}
            {deck.panel &&
              (setDeck(false) ??
                (undoPill && (
                  <View style={styles.panelDone}>
                    <Text role="small">All sets done</Text>
                    {undoPill}
                  </View>
                )))}
          </>
        }
        rest={(fade) =>
          deck.panel && (
            <View
              style={
                (padOpen ||
                  noRest ||
                  // An open deck would push it off the bottom. Closing the deck brings it back.
                  (!roomForRest && deckSet && !deckTimed)) &&
                styles.hidden
              }
            >
              {restBar(false, fade)}
            </View>
          )
        }
        cardDrags={!cardPadOpen}
        cardRest={
          hasDeck &&
          deck.card &&
          !cardPadOpen &&
          (!noRest || undoButton !== null) &&
          restBar(true)
        }
        card={
          hasDeck &&
          deck.card && (
            <>
              {setDeck(true) ?? (
                <View style={styles.cardDone}>
                  <Text style={styles.strong} numberOfLines={1}>
                    {lift?.name}
                  </Text>
                  <Text role="small">All sets done</Text>
                </View>
              )}
              {/* The number pad closes first, or a slip would lose what you typed. */}
              {!cardPadOpen && (
                <>
                  <Grabber deck={deck} style={styles.cardGrabber} />
                  <DeckArrow deck={deck} />
                </>
              )}
            </>
          )
        }
      />
      <RestNowSheet
        open={restOpen}
        timer={rest}
        side={restSide}
        onChange={(timer) => changeRest(workoutId, timer)}
        onClose={closeRest}
      />

      {finishSheet}
      {stillGoing}
      {zenSheet && (
        <ZenSheet workoutId={workoutId} onClose={() => setZenSheet(false)} />
      )}
      <WorkoutMenu
        spot={menu.spot}
        notes={view.notes}
        noteField={{
          drafts,
          onCommit: (text) =>
            write((tx) =>
              edits.meta(tx, workoutId, { notes: cleanNotes(text) }),
            ),
        }}
        isPrivate={view.private}
        onPrivate={(isPrivate) =>
          void write((tx) => edits.setPrivate(tx, workoutId, isPrivate))
        }
        // An empty workout has its own button in the list.
        onAddExercise={
          view.entries.length > 0 ? () => void addExercise() : null
        }
        onDiscard={discard}
        onClose={menu.close}
      />
      <SetMenu
        spot={setMenu.spot}
        content={setMenuContent}
        onClose={closeSetMenu}
      />
      {sheet?.kind === "entry" && sheetEntry && (
        <ExerciseMenu
          key={sheetEntry.id}
          name={nameOf(sheetEntry.exerciseId)}
          // Where you dragged it to, also before that's saved.
          index={newOrder?.indexOf(sheetEntry.id) ?? sheetIndex}
          count={view.entries.length}
          rest={restOf(sheetEntry)}
          defaultRest={restSettings.defaultSeconds}
          onRest={(seconds) => pickRest(sheetEntry, seconds)}
          notes={{
            always: {
              value: sheetEntry.lastingNote ?? "",
              drafts: lastingDrafts,
              onCommit: (text) => saveLastingNote(sheetEntry, text),
            },
            today: {
              value: sheetEntry.notes ?? "",
              drafts,
              onCommit: (text) => saveNote(sheetEntry, text),
            },
          }}
          onDetails={() => void openExercise(sheetEntry.exerciseId)}
          doneAs={
            sheetKind &&
            hasDoneAs(sheetKind) && (
              <DoneAsRow
                doneAs={sheetDoneAs.doneAs}
                failed={sheetDoneAs.failed}
                kind={sheetKind}
                onPress={() => {
                  if (sheetDoneAs.failed) return sheetDoneAs.retry();
                  setSheet(null);
                  void editDoneAs(sheetEntry.exerciseId);
                }}
              />
            )
          }
          onOrder={() => setSheet({ kind: "order", entryId: sheetEntry.id })}
          onRemove={() => removeEntry(sheetEntry)}
          onClose={() => setSheet(null)}
        />
      )}
      {sheet?.kind === "order" && sheetEntry && (
        <OrderSheet
          visible
          items={(newOrder
            ? keepOrder(
                newOrder,
                view.entries.map((e) => e.id),
              )
            : view.entries.map((e) => e.id)
          ).flatMap((id) => {
            const e = view.entries.find((x) => x.id === id);
            if (!e) return [];
            const sets = groupSets(e.sets);
            return {
              key: e.id,
              name: nameOf(e.exerciseId),
              about: [
                `${countLogged(sets)} of ${countLabel(sets.length, "set")}`,
                e.lastingNote?.trim(),
                e.notes?.trim(),
              ]
                .filter(Boolean)
                .join(", "),
              superset: e.supersetGroup,
            };
          })}
          marked={sheetEntry.id}
          onOrder={reorder}
          onBack={() => setSheet({ kind: "entry", entryId: sheetEntry.id })}
          onClose={() => setSheet(null)}
        />
      )}
      {tapCover}
    </GestureHandlerRootView>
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
  onHistoryInvalidated?: () => void,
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
          onHistoryInvalidated?.();
          void refresh();
        } else if (e.type === "blocked") {
          setTrouble(syncTrouble({ status: "blocked", block: e.block }));
          onHistoryInvalidated?.();
          void refresh();
        } else if (e.type === "cycle_succeeded") {
          setTrouble(null);
          // WorkoutRoute already calls check() when cycleChangedRows(e) is true.
          if (waiting.current > 0 && !cycleChangedRows(e)) void refresh();
        }
      }),
    [app, refresh, onHistoryInvalidated],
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

/** When a workout left running will end if it's finished now: its last set. Null for one that ends now. */
function leftRunningUntil(view: WorkoutView, nowMs: number): number | null {
  const sets = view.entries.flatMap((e) => e.sets.map(asSplit));
  const tapped = new Date(nowMs).toISOString();
  const end = finishTime(view.startedAt, sets, tapped);
  return end === tapped ? null : Date.parse(end);
}

/** "at 11:05", or "on 5 Dec at 11:05" on another day. */
function endLabel(ms: number, nowMs: number): string {
  const at = `at ${clockTime(ms)}`;
  return new Date(ms).toDateString() === new Date(nowMs).toDateString()
    ? at
    : `on ${dayMonthLabel(ms, nowMs)} ${at}`;
}

/**
 * The bottom sheet Finish opens, with how many planned sets it drops, when a
 * workout left running ended and whether it is private. Holding Finish adds the
 * choice of who can see it. Tapping outside keeps going.
 */
function FinishSheet(props: {
  visible: boolean;
  title: string;
  toDrop: number;
  /** Split sets with one side done. */
  halfDone: number;
  /** The end of a workout that was left running, which is its last set. Null for one that ends now. */
  endsMs: number | null;
  isPrivate: boolean;
  askPrivacy: boolean;
  onPrivate(isPrivate: boolean): void;
  onFinish(): void;
  onCancel(): void;
}) {
  const styles = useStyles();
  const n = props.toDrop;
  const half = props.halfDone;
  return (
    <BottomSheet
      visible={props.visible}
      testID="finish-sheet"
      style={styles.sheet}
      closeLabel="Keep going"
      onClose={props.onCancel}
    >
      <SheetScroll
        style={styles.sheetScroll}
        keyboardShouldPersistTaps="handled"
      >
        <Text role="title">Finish {props.title}?</Text>
        {n > 0 && (
          <Text role="small" style={styles.sheetLine}>
            {n === 1
              ? "1 planned set wasn't done and will be dropped."
              : `${n} planned sets weren't done and will be dropped.`}
          </Text>
        )}
        {half > 0 && (
          <Text role="small" style={styles.sheetLine}>
            {half === 1
              ? "1 set has one side done. The other side will be dropped."
              : `${half} sets have one side done. Their other sides will be dropped.`}
          </Text>
        )}
        {props.endsMs !== null && (
          <Text role="small" style={styles.sheetLine}>
            {`It ends ${endLabel(props.endsMs, Date.now())}, when you logged your last set.`}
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
      </SheetScroll>
    </BottomSheet>
  );
}

function contentFor({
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
}): SetMenuContent | null {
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
    titled: group.length > 1,
    name,
    types: typeActions(number, (type) => onType(set.id, type), {
      current: set.type,
      // A drop needs a working set above it, and a weight to drop.
      drops: !timed && !!above && !isWarmup(above[0]),
      warmups: !hasDrops(entry, set),
    }),
    more:
      timed || isWarmup(head)
        ? null
        : { label: "Add drop", icon: "add", onPress: () => onAddDrop(set) },
    remove: {
      label:
        place > 0
          ? `Delete drop ${place}`
          : group.length > 1
            ? "Delete set, keep its drops"
            : "Delete set",
      onPress: () => onDelete(set),
    },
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
  return (
    isPartDone(view, partKey(pr)) &&
    view.entries.some((e) =>
      e.sets.some((s) => s.id === pr.setId && s.prKinds.length > 0),
    )
  );
}

/** Whether a set, or the side of it that this `partKey` names, is logged. */
function isPartDone(view: WorkoutView, key: string): boolean {
  const { setId, side } = parsePartKey(key);
  const set = view.entries.flatMap((e) => e.sets).find((s) => s.id === setId);
  return set !== undefined && onSide(set, side).completedAt !== null;
}

/** "Left, 80 kg × 5, Estimated max 93.5 kg". Empty when the set is gone. */
function prDetail(
  pr: PrMoment,
  view: WorkoutView,
  app: Pick<AppStore, "weightUnit">,
): string {
  const row = view.entries
    .flatMap((e) => e.sets)
    .find((s) => s.id === pr.setId);
  if (!row) return "";
  const set = onSide(row, pr.side);
  const value = setValueLabel(
    {
      weightG: set.weightG,
      reps: set.reps,
      durationS: set.durationS,
      distanceM: null,
    },
    app.weightUnit,
  );
  const estimatedMax =
    pr.kinds.includes("oneRm") && set.weightG && set.reps && set.reps > 1
      ? oneRmLabel(epley1RM(set.weightG, set.reps), app.weightUnit)
      : "";
  const side = pr.side && SIDE_NAMES[pr.side];
  return [side, value, estimatedMax].filter(Boolean).join(", ");
}

/** A set cell's number: logged reps, or the hint's in `faint`. */
const cellReps = (set: SetRow, side: SideName | null, hint: Hint | null) =>
  (isLogged(set) ? setRepsOf(set) : set.reps) ??
  hintReps(hint, onSide(set, side).weightG);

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
  onOpen(): void;
  /** Adds a drop to its last set. Null unless you just logged that one. */
  onAddDrop: (() => void) | null;
}) {
  const styles = useStyles();
  const large = useLargeText();
  const { entry, app } = props;
  const name = props.exercise?.name ?? "Unknown exercise";
  const timed = isTimed(props.exercise);
  const weightG = timed ? null : shownWeightG(entry.lastTime, entry.sets);
  const groups = groupSets(entry.sets);
  const kit = useKit(app.weightUnit);
  const lighter = lighterFor(props.exercise, app, kit);
  return (
    <View style={styles.closed}>
      <Pressable
        feedback="dim"
        onPress={props.onOpen}
        accessibilityRole="button"
        accessibilityLabel={`${name}, ${countDone(groups)} of ${countLabel(groups.length, "set")} logged`}
        accessibilityState={{ expanded: false }}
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
            const set = group.find(isLogged) ?? group[0];
            if (!set) return null;
            const i = entry.sets.indexOf(set);
            const side = partsOf(set)[0] ?? null;
            const done = countDone([group]) > 0;
            return (
              <View
                key={group[0]?.id}
                style={[
                  styles.cell,
                  timed && styles.cellWide,
                  large && styles.cellLarge,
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
                        side,
                        hintOn(side, i, entry.lastTime, entry.sets, lighter),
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
  onRowLayout(id: Uuid, e: LayoutChangeEvent): void;
  onValueLayout(id: Uuid, rowId: Uuid, e: LayoutChangeEvent): void;
  /** Null while it slides shut. */
  showSet: ((id: Uuid, above: Uuid | null) => () => void) | null;
  /** Its name and menu come in as the closed line goes. */
  head: Fade;
  /** How tall the line with its name is. */
  onHead(height: number): void;
  /** The set or side in the deck, as its `partKey`. */
  deck: string | null;
  /** The running stopwatch, for the row of its set. */
  stopwatch: Stopwatch | null;
  /** What the user just ticked, as its `partKey`. */
  justTicked: string | null;
  /** The set you logged last, while it can take another drop. */
  dropOn: Uuid | null;
  onAddDrop(set: SetRow): void;
  onClose(): void;
  onMenu(): void;
  /** Opens it beside `button`. */
  onSetMenu(setId: Uuid, button: ViewInstance | null): void;
  onCycleType(set: SetRow): void;
  drafts: Drafts;
  lastingDrafts: Drafts;
  onNoteCommit(text: string): Promise<boolean>;
  onLastingNoteCommit(text: string): Promise<boolean>;
  onPick(part: Part): void;
  /** `from` is "named" when a screen reader picked "Log" or "Untick". */
  onToggle(set: SetRow, side: SideName | null, from?: "named"): void;
  onAddSet(): void;
  /** Opens the types beside `button`, to add a set of another one. */
  onAddMenu(button: ViewInstance | null): void;
}) {
  const styles = useStyles();
  const caret = useRef<ViewInstance>(null);
  const { entry, deck, showSet } = props;
  // The exercise that just closed keeps its drop button in view.
  const above = entry.sets.some((s) => s.id === props.dropOn)
    ? null
    : props.dropOn;
  // As the deck moves on, its set comes into view above it.
  useEffect(
    () => (deck && showSet ? showSet(deck, above) : undefined),
    [deck, above, showSet],
  );
  const kit = useKit(props.app.weightUnit);
  const lighter = lighterFor(props.exercise, props.app, kit);
  const labels = setLabels(entry.sets.map((s) => s.type));
  const timed = isTimed(props.exercise);
  const assisted = isAssisted(props.exercise?.kind);
  const name = props.exercise?.name ?? "Unknown exercise";
  const subtitle = [
    props.exercise ? exerciseSubtitle(props.exercise) : "",
    // Its rows show help as a plain number.
    assisted ? "help" : "",
    props.rest !== null ? `rest ${restLabel(props.rest).toLowerCase()}` : "",
  ]
    .filter(Boolean)
    .join(", ");
  return (
    <View style={styles.open}>
      <Animated.View
        onLayout={(e) => props.onHead(e.nativeEvent.layout.height)}
        style={[styles.openHead, props.head && { opacity: props.head }]}
      >
        <Pressable
          feedback="dim"
          onPress={props.onClose}
          accessibilityRole="button"
          accessibilityLabel={name}
          accessibilityState={{ expanded: true }}
          style={styles.grow}
        >
          <Text role="heading">{name}</Text>
          {subtitle.length > 0 && <Text role="small">{subtitle}</Text>}
        </Pressable>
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
      </Animated.View>
      {entry.lastingNote !== null && (
        <View style={styles.notes}>
          <NotesInput
            value={entry.lastingNote}
            placeholder="Shows every time, like seat height"
            label={`${name} note`}
            drafts={props.lastingDrafts}
            onCommit={props.onLastingNoteCommit}
          />
        </View>
      )}
      {entry.notes !== null && (
        <View style={styles.notes}>
          <Text role="small">This workout only</Text>
          <NotesInput
            value={entry.notes}
            placeholder="How did it go?"
            label={`${name} note for this workout`}
            drafts={props.drafts}
            onCommit={props.onNoteCommit}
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
            assisted={assisted}
            siblings={entry.sets}
            members={group.flatMap((set, place) => {
              const i = first + place;
              return partsOf(set).map((side) => ({
                set: onSide(set, side),
                part: { setId: set.id, side },
                place,
                hint: hintOn(side, i, entry.lastTime, entry.sets, lighter),
                timed: timed
                  ? {
                      hintS: timeHint(i, entry.lastTime, entry.sets),
                      stopwatch:
                        props.stopwatch?.setId === set.id
                          ? props.stopwatch
                          : null,
                    }
                  : null,
              }));
            })}
            sets={group}
            label={labels[first] ?? ""}
            deck={deck}
            justTicked={props.justTicked}
            onLayout={(e) => props.onRowLayout(head.id, e)}
            onValueLayout={(key, e) => props.onValueLayout(key, head.id, e)}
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
            props.onAddMenu(caret.current);
          }}
        />
        <View ref={caret} collapsable={false}>
          <IconButton
            icon="keyboard_arrow_down"
            label={
              timed
                ? "Add a warm-up or failure set"
                : "Add a warm-up, drop or failure set"
            }
            onPress={() => props.onAddMenu(caret.current)}
          />
        </View>
      </View>
    </View>
  );
}

/** One value in a row: a set, one side of it, or one of its drops. */
interface Member {
  /** With this side's numbers and time. */
  set: SetRow;
  part: Part;
  /** 0 for the set itself, or which drop it is. */
  place: number;
  hint: Hint | null;
  /** For a timed set: its hint, and the stopwatch while it runs on this set. */
  timed: { hintS: number | null; stopwatch: Stopwatch | null } | null;
}

/** One set with its sides and drops, under one number and one check. */
function SetRowView(props: {
  app: AppStore;
  /** Every set of the exercise, which say which side is next. */
  siblings: readonly SetRow[];
  /** The set, then its drops. */
  sets: readonly SetRow[];
  /** A weight here can be help. */
  assisted: boolean;
  /** The same, one for each side. */
  members: Member[];
  label: string;
  deck: string | null;
  justTicked: string | null;
  onLayout(e: LayoutChangeEvent): void;
  onValueLayout(key: string, e: LayoutChangeEvent): void;
  onMenu(setId: Uuid, button: ViewInstance | null): void;
  onCycleType(set: SetRow): void;
  onPick(part: Part): void;
  /** `from` is "named" when a screen reader picked "Log" or "Untick". */
  onToggle(set: SetRow, side: SideName | null, from?: "named"): void;
  /** Null when this isn't the set you just logged. */
  onAddDrop: (() => void) | null;
}) {
  const styles = useStyles();
  const { app, members, sets, label, assisted } = props;
  const number = useRef<ViewInstance>(null);
  const inDeck = members.findIndex((m) => partKey(m.part) === props.deck);
  const deckPart = members[inDeck]?.part;
  const open = sets.findIndex((s) => !isDone(s));
  const done = open < 0;
  // The number and the check are for one of them: the open one, and the next to log or the last logged.
  const mine = members[inDeck]?.place ?? 0;
  const next = done ? sets.length - 1 : open;
  const mySet = sets[mine];
  const nextSet = sets[next];
  if (!mySet || !nextSet) return null;
  // The side in the deck goes first, while it's still to do.
  const deckSide =
    deckPart?.setId === nextSet.id &&
    onSide(nextSet, deckPart.side).completedAt === null
      ? deckPart.side
      : null;
  const nextSide = sideToShow(props.siblings, nextSet, deckSide);
  const typeName = SET_TYPE_LABELS[mySet.type as KnownSetType] ?? "Set";
  const spoken = (place: number, side: SideName | null) =>
    `${memberName(label, place)}${side ? `, ${side}` : ""}`;
  return (
    <View style={styles.setRow} onLayout={props.onLayout}>
      {/* Over the row, so selecting a set moves nothing in it. */}
      {inDeck >= 0 && <View pointerEvents="none" style={styles.inDeck} />}
      <Pressable
        ref={number}
        haptic="tap"
        onPress={() => props.onMenu(mySet.id, number.current)}
        // A drop has nothing to cycle to that keeps it in its set.
        onLongPress={() =>
          mine > 0
            ? props.onMenu(mySet.id, number.current)
            : props.onCycleType(mySet)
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
      <View style={styles.values}>
        {members.map((m, i) => (
          <SetValue
            key={partKey(m.part)}
            app={app}
            assisted={assisted}
            member={m}
            name={spoken(m.place, m.part.side)}
            isDrop={m.place > 0}
            isLast={i === members.length - 1}
            // With more than one, a line under the open one says which it is.
            marked={members.length > 1 && i === inDeck}
            // The one check can't say which of them are logged.
            shared={members.length > 1}
            waits={
              m.set.completedAt === null &&
              members.some((o) => o.set.completedAt !== null)
            }
            // Of two sides, the logged one has a check until both are.
            ticked={
              m.part.side !== null &&
              m.set.completedAt !== null &&
              members.some(
                (o) =>
                  o.part.setId === m.part.setId && o.set.completedAt === null,
              )
            }
            best={
              m.part.side === null ||
              m.part.side === bestSide(sets[m.place] ?? m.set)
            }
            onLayout={(e) => props.onValueLayout(partKey(m.part), e)}
            onPick={() => props.onPick(m.part)}
            onToggle={
              m.part.side
                ? () => {
                    const set = sets[m.place];
                    if (set) props.onToggle(set, m.part.side, "named");
                  }
                : null
            }
            onMenu={() => {
              Haptic.tap();
              props.onMenu(m.set.id, number.current);
            }}
          />
        ))}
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
      <Pop
        when={done && members.some((m) => partKey(m.part) === props.justTicked)}
      >
        <Pressable
          style={styles.check}
          onPress={() => props.onToggle(nextSet, nextSide)}
          accessibilityRole="checkbox"
          accessibilityState={{ checked: done }}
          accessibilityLabel={`${spoken(next, nextSide)} done`}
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

/** The weight and reps of a set, one side of it or a drop. A tap opens it in the deck, holding it opens its menu. */
function SetValue(props: {
  app: AppStore;
  assisted: boolean;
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
  /** Logged, with the other side still open. */
  ticked: boolean;
  /** Not the lesser of two sides, so a record shows here. */
  best: boolean;
  onLayout(e: LayoutChangeEvent): void;
  onPick(): void;
  /** Logs or unticks one side, which the row's check can't choose. Null for an even set. */
  onToggle: (() => void) | null;
  onMenu(): void;
}) {
  const styles = useStyles();
  /** Where the finger landed. Null for a press without one, as from a screen reader. */
  const from = useRef<{ pageX: number; pageY: number } | null>(null);
  const { app, assisted, onToggle } = props;
  const { set, part, hint, timed } = props.member;
  const running = useStopwatchState(timed?.stopwatch ?? null);
  const weightG = useLiveWeight(partKey(part)) ?? set.weightG;
  const ownReps = useLiveReps(partKey(part)) ?? set.reps;
  const done = set.completedAt !== null;
  const own = timed
    ? running !== null || !!set.durationS
    : weightG !== null || ownReps !== null;
  const seconds = running?.seconds ?? (set.durationS || timed?.hintS || 0);
  const shownG = weightG ?? hint?.weightG ?? null;
  const reps = ownReps ?? hintReps(hint, weightG);
  const value = timed
    ? timeLabel(seconds)
    : valueText(shownG, reps, app, assisted);
  const spoken = timed
    ? spokenTime(seconds)
    : spokenValue(shownG, reps, app, assisted);
  // The grey says it to everyone else.
  const preset =
    !own && !done && (timed ? seconds > 0 : shownG !== null || reps !== null);
  /** With one number filled in, the other one can still be the hint's. */
  const half =
    timed || !own || done
      ? null
      : weightG === null && shownG !== null
        ? "weight"
        : ownReps === null && reps !== null
          ? "reps"
          : null;
  const [size, count] = value.split(TIMES);
  const pr = done && props.best && set.prKinds.length > 0;
  return (
    <Pressable
      feedback="dim"
      style={[styles.setValue, props.isLast && styles.lastValue]}
      onLayout={props.onLayout}
      onPressIn={(e) => {
        from.current = e.nativeEvent;
      }}
      onPressOut={() => {
        // The press comes just after, or never, when a scroll took the finger.
        const at = from.current;
        setTimeout(() => {
          if (from.current === at) from.current = null;
        });
      }}
      onPress={({ nativeEvent: to }) => {
        // A drag the list doesn't take, like a sideways one, still ends as a press.
        const at = from.current;
        if (at && Math.hypot(to.pageX - at.pageX, to.pageY - at.pageY) > DRAG)
          return;
        props.onPick();
      }}
      onLongPress={props.onMenu}
      accessibilityRole="button"
      accessibilityLabel={`${props.name}, ${spoken}${preset ? ", preset" : half ? `, ${half} preset` : ""}${props.shared && done ? ", logged" : ""}${pr ? ", new best" : ""}`}
      accessibilityHint={`Opens the controls for this ${props.isDrop ? "drop" : part.side ? "side" : "set"} below`}
      accessibilityActions={
        onToggle
          ? [
              {
                name: "toggle",
                label: `${done ? "Untick" : "Log"} the ${part.side} side`,
              },
            ]
          : undefined
      }
      onAccessibilityAction={
        onToggle
          ? (e) => {
              if (e.nativeEvent.actionName === "toggle") onToggle();
            }
          : undefined
      }
    >
      {props.isDrop && <Icon name="arrow_downward" size="small" />}
      {part.side && (
        <Text role="small" style={styles.sideLetter}>
          {SIDE_NAMES[part.side][0]}
        </Text>
      )}
      <View style={[styles.underline, props.marked && styles.underlined]}>
        <Text role="value" style={(!own || props.waits) && styles.faintValue}>
          {half ? (
            <>
              <Text
                role="value"
                style={(half === "weight" || props.waits) && styles.faintValue}
              >
                {size}
              </Text>
              {TIMES}
              <Text
                role="value"
                style={(half === "reps" || props.waits) && styles.faintValue}
              >
                {count}
              </Text>
            </>
          ) : (
            value
          )}
        </Text>
      </View>
      {props.ticked && <Icon name="check" size="caret" />}
      {pr && (
        <View style={styles.record}>
          <PrMark />
        </View>
      )}
    </Pressable>
  );
}

/** A finger that moves further than this on a row isn't tapping it. */
const DRAG = 16;

/** Between the weight and the reps. Non-breaking spaces keep them on one line. */
const TIMES = "\u00a0×\u00a0";

/**
 * "80 × 8", with dashes for a field nobody filled. On an assisted exercise the plain number is
 * help, which its subtitle says, and "+5 × 8" is added weight.
 */
function valueText(
  weightG: number | null,
  reps: number | null,
  app: AppStore,
  assisted: boolean,
) {
  const size =
    weightG === null
      ? "–"
      : gramsToUnit(assisted ? Math.abs(weightG) : weightG, app.weightUnit);
  const plus = assisted && (weightG ?? 0) > 0 ? "+" : "";
  return `${plus}${size}${TIMES}${reps ?? "–"}`;
}

/** The same for a screen reader, which hears "35 kilograms of help × 8". */
const spokenValue: typeof valueText = (weightG, reps, app, assisted) => {
  if (!assisted || !weightG) return valueText(weightG, reps, app, assisted);
  const size = gramsToUnit(Math.abs(weightG), app.weightUnit);
  return `${spokenSize(size, app.weightUnit, weightG < 0)} × ${reps ?? "–"}`;
};

/**
 * The deck's number pad: the draft, its save, and the handle the screen uses
 * before it moves on. The caller says which drafts are valid and saves one.
 */
function useDeckPad(o: {
  ref: Ref<PadHandle>;
  /** What the pad types, for the alert. */
  what: "number" | "time";
  valid(draft: string): boolean;
  /** A tap on a value of the deck that this one replaces. */
  type(field: Field): void;
  /** The draft puts the weight on last time's. */
  reachesLastTime?(draft: string): boolean;
  save(draft: string): Promise<boolean>;
  /** Saves what was changed without the pad and hasn't settled. False if it couldn't. */
  settle?(): Promise<boolean>;
  onPadPhase(phase: PadPhase): void;
  /** What was typed can't be saved, or didn't save, so the stored number is back. */
  onDrop?(): void;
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
    void save.then((saved) => {
      if (!saved) o.onDrop?.();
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
    else if (typed) o.onDrop?.();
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
    if (!typed) return saving.current ?? o.settle?.() ?? true;
    if (draftValid) return confirmPad();
    cantSave();
    return false;
  }
  useImperativeHandle(o.ref, () => ({
    save: savePad,
    close: closePad,
    type: o.type,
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
    isSaving,
  };
}

/** One mark per set of the exercise on top of the deck, with a short one for each drop. */
function SetMarks({ entry, setId, side }: { entry: EntryView } & Part) {
  const styles = useStyles();
  const groups = groupSets(entry.sets);
  const index = groups.findIndex((g) => g.some((s) => s.id === setId));
  const { place } = groupOf(entry, setId);
  return (
    <View
      style={styles.marks}
      accessible
      accessibilityLabel={`Set ${index + 1} of ${groups.length}${place > 0 ? `, drop ${place}` : ""}${side ? `, ${side}` : ""}`}
    >
      {groups.map((group) => (
        <View key={group[0]?.id} style={styles.markGroup}>
          {group.map((s, i) => (
            <View
              key={s.id}
              style={[
                styles.mark,
                i > 0 && styles.markDrop,
                s.id === setId ? styles.markHere : isDone(s) && styles.markDone,
              ]}
            />
          ))}
        </View>
      ))}
    </View>
  );
}

function BigCheck(props: {
  /** The side it logs. Null for an even set. */
  side: SideName | null;
  small: boolean;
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
        accessibilityLabel={
          props.side ? `${SIDE_NAMES[props.side]} side done` : "This set done"
        }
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

/** Above the open deck's check. The closed deck has an icon in its rest strip (`RestBar`). */
function UndoPill(props: UndoButton) {
  const styles = useStyles();
  return (
    <Pressable
      // The set's own haptic says that it worked.
      haptic="none"
      onPress={props.onPress}
      hitSlop={{ top: 10, bottom: 6 }}
      accessibilityRole="button"
      accessibilityLabel={props.spoken}
      style={[styles.swap, styles.undo]}
    >
      <Icon name="undo" size="small" color="text" />
      <Text style={styles.swapText} maxFontSizeMultiplier={1.3}>
        Undo
      </Text>
    </Pressable>
  );
}

/** "Set 2, drop 1, left", for a screen reader. */
function spokenSet(entry: EntryView, set: SetRow, side: SideName | null) {
  const { group, place } = groupOf(entry, set.id);
  const types = entry.sets.map((s) => s.type);
  const label = setLabels(types)[entry.sets.indexOf(group[0] ?? set)] ?? "";
  return `${memberName(label, place)}${side ? `, ${side}` : ""}`;
}

const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

type Field = "weight" | "reps";

/**
 * The pinned deck: the set being done, big. With the 3D weight above it, a tap
 * on a number opens the number pad in place of the reps and the rest strip.
 * Without 3D it also has the flat bar and an editor for the selected number: the
 * first tap on a number selects it, the second opens the pad.
 */
function Deck(props: {
  ref: Ref<PadHandle>;
  /** The closed one: a row with the numbers and the check. */
  small: boolean;
  /** Set while it slides away. Its numbers open the pad there. */
  away: ((field: Field) => void) | null;
  app: AppStore;
  entry: EntryView;
  /** The set, with the numbers and the time of the side in the deck. */
  set: SetRow;
  /** Whether its weight is help. Null for an exercise nothing can help with. */
  help: Help | null;
  part: Part;
  /** Switches sides. */
  sides: ReactNode;
  /** Takes back the last log. Null when there's nothing to take back. */
  undo: ReactNode;
  hint: Hint | null;
  in3D: boolean;
  view: StageView;
  equipment: string | null;
  write: Write;
  justTicked: boolean;
  onToggle(): void;
  /** Tells the screen to hide the rest strip while the pad is open. */
  onPadPhase(phase: PadPhase): void;
}) {
  const styles = useStyles();
  const { app, set, small, help, part, hint, write, in3D, view } = props;
  const { letGo } = view;
  // The next set gets a deck of its own.
  useEffect(() => (small ? undefined : letGo), [small, letGo]);
  const ofSide = part.side ? `${SIDE_NAMES[part.side]} side, ` : "";
  /** The closed deck has no room for a side's letter beside the numbers and the check. */
  const narrow = useWindowDimensions().width < 370;
  // Without a slider for each, a number only has the pad.
  const direct = in3D || small;
  const unit = app.weightUnit;
  const [field, setField] = useState<Field>("weight");
  const storedG = set.weightG ?? hint?.weightG ?? null;
  const key = partKey(part);
  const liveG = useLiveWeight(key);
  const weightG = liveG ?? storedG;
  // The check saves the weight on screen first, so the hint's reps go by that one too.
  const lastReps = hintReps(hint, weightG);
  const storedReps = set.reps ?? lastReps;
  const reps = useLiveReps(key) ?? storedReps;
  // Bumped to remount a slider after a failed save. Each keeps a moving number of its own.
  const [stepper, setStepper] = useState(0);
  const [repSlider, setRepSlider] = useState(0);
  const savingReps = useRef(0);
  const stepperRef = useRef<StepperHandle>(null);
  const stepSave = useRef<Promise<boolean> | null>(null);
  const done = set.completedAt !== null;
  /** Help shows its size, and the pill beside it says that it's help. */
  const sizeG = weightG === null || !help ? weightG : Math.abs(weightG);
  const shownWeight = sizeG === null ? null : gramsToUnit(sizeG, unit);
  const asStored = (grams: number) => signed(grams, help?.on ?? false);

  const press = (f: Field) => {
    if (props.away) return props.away(f);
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
    isSaving,
  } = useDeckPad({
    ref: props.ref,
    what: "number",
    valid: (text) =>
      text !== "." &&
      (field === "weight"
        ? Number(text) <= gramsToUnit(help?.on ? MAX_HELP_G : MAX_GRAMS, unit)
        : Number.isInteger(Number(text)) && Number(text) <= MAX_REPS),
    reachesLastTime: (text) =>
      field === "weight" && typed(text)?.confirm === true,
    save: saveDraft,
    type: press,
    settle: async () => {
      stepSave.current = null;
      stepperRef.current?.flush();
      return stepSave.current ?? true;
    },
    onPadPhase: props.onPadPhase,
    onDrop: () => {
      endLiveWeight(key, 0, false);
      help?.reset();
    },
  });

  async function setWeight(grams: number) {
    const saved = await write((tx) =>
      app.actions.setWeight(tx, set.id, grams, part.side),
    );
    if (!saved) setStepper((n) => n + 1);
    return saved;
  }
  async function setReps(n: number) {
    savingReps.current++;
    const saved = await write((tx) =>
      app.actions.setReps(tx, set.id, n, part.side),
    );
    savingReps.current--;
    if (!saved) setRepSlider((k) => k + 1);
    return saved;
  }

  const draftGrams = (text: string) =>
    asStored(unitToGrams(Number(text), unit));
  const typed = (text: string) =>
    typedWeight(draftGrams(text), storedG, hint?.weightG ?? null, unit);

  async function saveDraft(text: string) {
    if (field === "reps") return setReps(Number(text));
    const next = typed(text);
    const saved = next ? await setWeight(next.grams) : true;
    endLiveWeight(key, draftGrams(text), saved);
    return saved;
  }

  const shown = (f: Field, value: number | null) =>
    pad && field === f
      ? pad.draft || "0"
      : value === null
        ? "–"
        : String(value);

  const typing = pad !== null && !pad.fresh && field === "weight";
  // An empty pad reads 0. A number that can't be saved leaves the picture on the saved weight.
  const typedG =
    typing && (draftValid || pad.draft === "") ? draftGrams(pad.draft) : null;
  // The last weight typed or dragged here, which mustn't outlive this deck.
  const lastLive = useRef<number | null>(null);
  useEffect(() => {
    if (!typing) return;
    lastLive.current = typedG;
    showLiveWeight(key, typedG);
  }, [typing, typedG, key]);
  useEffect(
    () => () => {
      if (lastLive.current !== null) endLiveWeight(key, lastLive.current, true);
    },
    [key],
  );
  // A sync can save the same weight mid-drag, and then letting go saves nothing.
  useEffect(() => {
    if (storedG !== null) endLiveWeight(key, storedG, true);
  }, [key, storedG]);
  useEffect(() => {
    if (storedReps !== null) endLiveReps(key, storedReps, true);
  }, [key, storedReps]);
  // Reps still moving mustn't outlive this deck either, or a slider whose save failed. The closed deck never moves them.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `repSlider` counts those sliders.
  useEffect(
    () => (small ? undefined : () => endLiveReps(key, 0, false)),
    [small, key, repSlider],
  );
  const helps =
    help?.on === true && (typing ? Number(pad.draft) : shownWeight) !== 0;
  const spokenWeight =
    helps && (typing || shownWeight !== null)
      ? spokenSize(shown("weight", shownWeight), unit, true)
      : `${shown("weight", shownWeight)} ${unit}`;
  // With both always editable, a number stands out only while you type it.
  const selected = direct && !pad ? null : field;

  return (
    <View>
      {!small && (
        <View style={styles.controls}>
          {!pad && props.undo}
          {props.sides}
          {!pad && view.canSwap && (
            <Pressable
              haptic="tick"
              onPress={view.swap}
              hitSlop={{ top: 10, bottom: 6, right: 16 }}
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
        </View>
      )}
      <View
        style={[
          styles.readout,
          small && styles.readoutSmall,
          small && pad && styles.readoutAlone,
          small && part.side && narrow && styles.wraps,
        ]}
      >
        <Pressable
          feedback="dim"
          onPress={() => press("weight")}
          accessibilityRole="button"
          accessibilityLabel={`${ofSide}Weight ${spokenWeight}`}
          accessibilityHint={
            direct || field === "weight"
              ? "Opens the number pad"
              : "Edits the weight"
          }
          hitSlop={WEIGHT_SLOP}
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
        {help ? (
          <View style={!small && styles.pill}>
            <HelpPill
              on={help.on}
              none={!helps}
              unit={unit}
              // A number you're typing saves with it, on Done.
              onFlip={() => {
                // The weight shown is still the one from before.
                if (!isSaving) help.flip(typing ? null : weightG);
              }}
            />
          </View>
        ) : (
          <View pointerEvents="none">
            <Text style={[styles.unit, small && styles.unitSmall]}>{unit}</Text>
          </View>
        )}
        <Text style={[styles.times, small && styles.timesSmall]}>×</Text>
        <Pressable
          feedback="dim"
          onPress={() => press("reps")}
          accessibilityRole="button"
          accessibilityLabel={`${ofSide}Reps ${shown("reps", reps)}`}
          accessibilityHint={
            direct || field === "reps"
              ? "Opens the number pad"
              : "Edits the reps"
          }
          hitSlop={REPS_SLOP}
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
        <View style={styles.beside}>
          {small && props.sides}
          <BigCheck
            side={part.side}
            small={small}
            done={done}
            justTicked={props.justTicked}
            disabled={checkOff}
            onToggle={props.onToggle}
          />
        </View>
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
              ref={stepperRef}
              valueGrams={help ? Math.abs(storedG ?? 0) : (storedG ?? 0)}
              equipment={props.equipment}
              help={help?.on === true}
              unit={unit}
              lastTimeGrams={
                help
                  ? sizeAs(hint?.weightG ?? null, help.on)
                  : (hint?.weightG ?? null)
              }
              onChange={(g) => {
                const grams = asStored(g);
                lastLive.current = grams === (storedG ?? 0) ? null : grams;
                showLiveWeight(key, lastLive.current);
              }}
              onOpenPad={() => press("weight")}
              onCommit={(g) => {
                const grams = asStored(g);
                stepSave.current = setWeight(grams).then((saved) => {
                  endLiveWeight(key, grams, saved);
                  return saved;
                });
              }}
            />
          ) : (
            <RepSlider
              key={repSlider}
              ref={stepperRef}
              reps={reps}
              saved={storedReps}
              lastTime={lastReps}
              onChange={(n) =>
                showLiveReps(
                  key,
                  // The stored reps are about to change while a save runs.
                  n === storedReps && savingReps.current === 0 ? null : n,
                )
              }
              onOpenPad={() => press("reps")}
              onCommit={(n) => {
                stepSave.current = setReps(n).then((saved) => {
                  endLiveReps(key, n, saved);
                  return saved;
                });
              }}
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
  /** The closed one: a row with the time, its button and the check. */
  small: boolean;
  /** Set while it slides away. Its time opens the pad there. */
  away: ((field: Field) => void) | null;
  app: AppStore;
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
  undo: ReactNode;
  onStart(): void;
  /** Keeps the time, or cancels the countdown. */
  onStop(): void;
  onToggle(): void;
  onPadPhase(phase: PadPhase): void;
}) {
  const styles = useStyles();
  const { app, set, small, hintS, lastS, write } = props;
  const running = useStopwatchState(props.stopwatch);
  const counting = running !== null && running.countdown !== null;
  const targetS = props.stopwatch?.targetS ?? null;
  const done = set.completedAt !== null;
  const own = set.durationS || null;
  const stored = own ?? hintS;
  const { pad, setPad, draftValid, checkOff, donePad, closePad, padHaptic } =
    useDeckPad({
      ref: props.ref,
      what: "time",
      valid: (digits) => {
        const seconds = digitsToSeconds(digits);
        return seconds > 0 && seconds <= MAX_TIME_S;
      },
      save: (digits) =>
        write((tx) => app.actions.setTime(tx, set.id, digitsToSeconds(digits))),
      type: () => pressTime(),
      onPadPhase: props.onPadPhase,
    });

  const pressTime = () => {
    if (props.away) return props.away("reps");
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

  // The check has to fit beside it.
  const inCard = small ? { compact: true, maxFontSizeMultiplier: 1.3 } : {};
  // A logged set keeps its time. Unticking it brings Start back.
  const button = done ? null : counting ? (
    <Button
      label="Cancel"
      {...inCard}
      accessibilityLabel="Cancel the stopwatch"
      onPress={props.onStop}
    />
  ) : running ? (
    <Button label="Stop" kind="primary" {...inCard} onPress={props.onStop} />
  ) : props.timedBefore ? (
    <Button label="Start again" {...inCard} onPress={props.onStart} />
  ) : (
    <Button label="Start" kind="primary" {...inCard} onPress={props.onStart} />
  );

  return (
    <View>
      {!small && !pad && props.undo && (
        <View style={styles.controls}>{props.undo}</View>
      )}
      <View
        style={[
          styles.readout,
          small && styles.readoutSmall,
          small && pad && styles.readoutAlone,
          // On a narrow phone, or with large text, the button and the check go under the time.
          small && styles.wraps,
        ]}
      >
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
          style={[
            styles.field,
            styles.timeField,
            small && styles.fieldSmall,
            pad && styles.fieldOn,
          ]}
        >
          <Text
            role="readout"
            style={[
              styles.readoutText,
              small && styles.readoutTextSmall,
              !pad && !running && own === null && styles.faintText,
            ]}
            numberOfLines={1}
            adjustsFontSizeToFit
          >
            {shown}
          </Text>
        </Pressable>
        {!small && (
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
        )}
        <View style={small && styles.beside}>
          {small && !pad && button}
          <BigCheck
            side={null}
            small={small}
            done={done}
            justTicked={props.justTicked}
            // The countdown and 0:00 aren't a time to log.
            disabled={checkOff || running?.seconds === 0}
            onToggle={props.onToggle}
          />
        </View>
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
        !small &&
        button && (
          <View style={[styles.editor, styles.timedButton]}>{button}</View>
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
  header: { paddingHorizontal: 4, paddingTop: 12, paddingBottom: 16 },
  // The gap keeps Finish out of the menu's round corner, which starts where the title's row ends.
  headerLarge: {
    paddingHorizontal: 4,
    paddingTop: 4,
    paddingBottom: 8,
    gap: 8,
  },
  headerTop: { flexDirection: "row", alignItems: "center", gap: 4 },
  // Under the title's first letter, past the arrow.
  headerBelow: { paddingTop: 4, paddingLeft: 48, paddingRight: 12 },
  // The buttons share the line with the sets while both fit.
  headerUnder: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "flex-end",
    columnGap: 8,
    rowGap: 4,
    paddingLeft: 12,
    paddingRight: 12,
  },
  headerStatus: { flexGrow: 1, maxWidth: "100%" },
  headerButtons: { flexDirection: "row", alignItems: "center", gap: 4 },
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
  notes: { paddingHorizontal: 16, paddingBottom: 8 },
  empty: { gap: 6, paddingHorizontal: 16, paddingVertical: 24 },
  // Under an exercise is its drawer's line, and at its right the chevron.
  closed: {
    flexDirection: "row",
    alignItems: "center",
    paddingBottom: 1,
    paddingRight: CHEVRON + 4,
  },
  closedMain: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingLeft: 16,
    paddingRight: 4,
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
  // A logged set is accent, like all training (docs/LOOK.md).
  cellDone: { backgroundColor: c.accent },
  cellTodo: dark
    ? { backgroundColor: c.secondary }
    : { borderWidth: 1.5, borderColor: c.line },
  // A time is wider than a rep count.
  cellWide: { width: "auto", minWidth: 36, paddingHorizontal: 6 },
  cellLarge: {
    width: "auto",
    height: "auto",
    minWidth: 36,
    minHeight: 36,
    paddingHorizontal: 6,
  },
  cellText: { fontSize: 16, fontWeight: "600" },
  faintText: { color: c.faint },
  onDone: { color: c.onAccent },
  open: { paddingBottom: 9 },
  openHead: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingLeft: 16,
    paddingRight: CHEVRON + 4,
    paddingTop: HEAD_TOP,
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
  // More drops than fit go on the next line.
  values: { flex: 1, minWidth: 0, flexDirection: "row", flexWrap: "wrap" },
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
  sideLetter: { paddingRight: 3 },
  lastValue: { flexGrow: 1, paddingRight: 0 },
  underline: { borderBottomWidth: 2, borderColor: "transparent" },
  underlined: { borderColor: c.primary },
  record: { marginLeft: 5 },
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
  sheetLine: { marginTop: 8 },
  sheetPrivacy: { marginTop: 18, gap: 8 },
  sheetPrivate: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    marginTop: 8,
  },
  sheetButtons: { marginTop: 24, gap: 4 },
  // Large text makes a sheet taller than the screen, so it scrolls.
  sheet: { maxHeight: "90%" },
  sheetScroll: { flexGrow: 0 },
  marks: { flexDirection: "row", flexWrap: "wrap", gap: 4 },
  // They reach over the numbers, whose row starts beside them.
  controls: {
    zIndex: 1,
    marginBottom: -12,
    marginRight: 16,
    alignSelf: "flex-end",
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 8,
    pointerEvents: "box-none",
  },
  swap: {
    minHeight: 32,
    paddingHorizontal: 12,
    borderRadius: 8,
    justifyContent: "center",
    backgroundColor: c.secondary,
  },
  undo: { flexDirection: "row", alignItems: "center", gap: 4 },
  panelDone: {
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    paddingHorizontal: 16,
    paddingVertical: 8,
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
    paddingBottom: 6,
    borderBottomWidth: 3,
    borderColor: "transparent",
  },
  fieldOn: { borderColor: c.primary },
  // The countdown is one digit, and "Get ready" beside it stays put.
  timeField: { minWidth: 48 },
  readoutText: { lineHeight: 84 },
  unit: { fontSize: 18, color: c.muted, paddingBottom: 14 },
  pill: { paddingBottom: 10 },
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
  // Clear of the grabber above it and the arrow at its right.
  readoutSmall: {
    alignItems: "center",
    paddingTop: 14,
    paddingBottom: 8,
    paddingRight: 48,
    minHeight: 0,
  },
  // The number pad takes the place of both.
  readoutAlone: { paddingTop: 8, paddingRight: 16 },
  cardGrabber: { height: 14 },
  cardDone: {
    paddingLeft: 16,
    paddingRight: 48,
    paddingTop: 16,
    paddingBottom: 12,
  },
  wraps: { flexWrap: "wrap" },
  beside: {
    marginLeft: "auto",
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  fieldSmall: {
    minHeight: 48,
    justifyContent: "center",
    paddingBottom: 0,
  },
  readoutTextSmall: { fontSize: 44, lineHeight: 48 },
  unitSmall: { paddingBottom: 0 },
  timesSmall: { fontSize: 20, paddingBottom: 0 },
  smallCheck: { width: 48, height: 48, marginBottom: 0 },
  // As tall as a primary button in `editor`, so the deck keeps still when a secondary one takes its place.
  timedButton: { minHeight: 80, justifyContent: "center" },
  lastTime: { flex: 1, minWidth: 72, paddingLeft: 4, paddingBottom: 14 },
  lastTimeValue: { color: c.text, fontWeight: "600" },
  editor: { paddingHorizontal: 16, paddingTop: 8, paddingBottom: 16 },
  padWrap: { paddingTop: 8 },
}));
