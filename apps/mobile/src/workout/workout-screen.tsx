import {
  applySidePatch,
  type ExerciseItem,
  effectiveRestSecondsAfter,
  epley1RM,
  formatWeight,
  gramsToUnit,
  hasTwoSides,
  lastLoggedSide,
  logSide,
  openSides,
  type PrKind,
  RepsMissingError,
  resolveEffectiveSides,
  resolveExercise,
  restForEntry,
  SetStaysEvenError,
  type SetType,
  type SideChoice,
  SideLoggedError,
  SideMissingError,
  type SideName,
  SideNotFoundError,
  type Sides,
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
  Animated,
  type GestureResponderEvent,
  KeyboardAvoidingView,
  type LayoutChangeEvent,
  ScrollView,
  useWindowDimensions,
  View,
} from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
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
import { NOTHING_CHANGED, notifyFailure } from "@/settings/failure";
import { type SyncTrouble, syncTrouble } from "@/settings/logic";
import { useGlWorks } from "@/stage/gl-support";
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
import { Pop, Pressable } from "@/ui/pressable";
import { MAX_GRAMS, typedWeight } from "@/ui/stepper-controller";
import { type PadState, padPress } from "@/ui/stepper-logic";
import { tabForPath } from "@/ui/tab-paths";
import { fonts, Text, themedStyles, useColors } from "@/ui/theme";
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
import {
  DeckArrow,
  DeckFrame,
  DeckStrip,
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
import { saveFirstSplit, wasFirstSplit } from "./first-splits";
import { ABOVE, BELOW } from "./floating-bar";
import { isAssisted, MAX_HELP_G, signed, sizeAs, spokenSize } from "./help";
import { HelpPill } from "./help-pill";
import { type Lift, LiftStage, type StageHandle } from "./lift-stage";
import { endLiveWeight, showLiveWeight, useLiveWeight } from "./live-weight";
import {
  countDone,
  countLogged,
  deckTarget,
  dropTarget,
  type Focus,
  groupSets,
  hintOn,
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
import { PrMark } from "./pr-mark";
import type { EntryView, SetRow, WorkoutView } from "./read-workout";
import { RepStrip } from "./rep-strip";
import { RestBar, RestPresets } from "./rest-bar";
import { RestSheet, restActions } from "./rest-sheet";
import { WorkoutFinishedError } from "./set-actions";
import { SetMark, typeActions } from "./set-type";
import { SideSwitch } from "./side-switch";
import { SidesPill, SidesSheet } from "./sides";
import { countsSides, exampleSet } from "./sides-logic";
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
import { openFocus } from "./zen-logic";
import { ZenScreen } from "./zen-screen";
import { ZenSheet } from "./zen-sheet";
import { setZen, useQuietIsNew, useZen, useZenOn } from "./zen-store";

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

/** Its sets can be split into a left and a right side. */
const canSplit = (exercise: ExerciseItem | null) => countsSides(exercise?.kind);

/** Both hands hold one of these, so its split is in the set's sheet and not in the deck. */
const TWO_HANDED: readonly (string | null | undefined)[] = [
  "barbell",
  "ez_bar",
];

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
  const { height: windowHeight, fontScale } = useWindowDimensions();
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
  const [presetsOpen, setPresetsOpen] = useState(false);
  const closePresets = useCallback(() => setPresetsOpen(false), []);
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
  // The last set or side ticked here, as its `partKey`, so its check pops. One that another phone ticked doesn't.
  const [justTicked, setJustTicked] = useState<string | null>(null);
  const trouble = useSyncTrouble(app, view.unsynced, refresh);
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
          // Another phone split, joined or logged the set since the screen drew.
          if (
            e instanceof SideLoggedError ||
            e instanceof SideMissingError ||
            e instanceof SideNotFoundError ||
            e instanceof SetStaysEvenError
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
  // Its exercise closed, so opening it again doesn't bring the keyboard up.
  if (noteFor && noteFor.entryId !== openId && drawers.flow === openId)
    if (!drawers.slide) setNoteFor(null);
  // The side in the deck is the one whose rest you wait for.
  const { entryId: targetEntryId, side: targetSide } = target;
  useEffect(() => {
    if (targetEntryId && targetSide) turnRestTo(targetEntryId, targetSide);
  }, [targetEntryId, targetSide, turnRestTo]);
  // One without sets makes way for the exercise you add.
  const newEntry = view.entries.find(added.isNew);
  if (newEntry && newEntry.id !== seenNew) {
    setSeenNew(newEntry.id);
    if (target.entryId && isEmpty(target.entryId))
      renderFocus({ entryId: newEntry.id, setId: null });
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

  // Plates still settling and a number still on the pad, saved before the deck moves on. False if they can't be.
  const savePad = async () =>
    (!stage.current || (await stage.current.save())) &&
    (!pad.current || (await pad.current.save())) &&
    (!cardPad.current || cardPad.current.save());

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

  const pick = async (next: Focus) => {
    if (next?.setId !== timing?.setId && !(await settleDeck())) return;
    if (
      next?.setId !== target.setId ||
      (next?.side && next.side !== target.side)
    )
      Haptic.tick();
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
    // You picked it now, so joining its sets leaves it.
    saveFirstSplit(workoutId, entry.id, false).catch(() => {});
    return write((tx) => edits.setSides(tx, entry.id, sides));
  };
  /** Splits a set, joins it, or leaves it one side. */
  const chooseSides = async (
    entry: EntryView,
    set: SetRow,
    choice: SideChoice,
  ) => {
    if (!(await settleDeck())) return;
    const out = { turned: false };
    const backToOne =
      choice === "even" && (await wasFirstSplit(workoutId, entry.id));
    const saved = await write(async (tx) => {
      out.turned = await edits.chooseSides(tx, set.id, choice, backToOne);
    });
    if (!saved) return;
    Haptic.tick();
    // Failing only means that joining leaves it at ×2.
    if (out.turned) saveFirstSplit(workoutId, entry.id, true).catch(() => {});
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

  // Logs or unlogs a set, or one side of it. Logging starts its rest, may land a PR and moves the deck on.
  async function toggle(entry: EntryView, set: SetRow, side: SideName | null) {
    // One write per set at a time, so a quick second tap neither undoes the
    // set nor restarts the rest timer.
    if (toggling.current.has(set.id)) return;
    toggling.current.add(set.id);
    try {
      // The weight on the bar and the number on the pad are what the user sees, so they're what gets logged.
      // Another set's number saves too, because the deck may move on from it.
      if (!(await savePad())) return;
      // The countdown and 0:00 aren't a time, and logging the hint instead isn't what the deck shows.
      if (
        timing?.setId === set.id &&
        stopwatchState(timing, Date.now()).seconds === 0
      )
        return;
      // Logging another set moves on too, and starts its rest. Unticking one doesn't.
      if (onSide(set, side).completedAt === null && !(await stopTiming()))
        return;
      await toggleNow(entry, set, side);
    } finally {
      toggling.current.delete(set.id);
    }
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
  ) {
    if (onSide(set, side).completedAt !== null) {
      const saved = await write((tx) =>
        app.actions.uncompleteSet(tx, set.id, side),
      );
      // Its rest goes with it, also when one of its drops started it. The rest after a later set stays,
      // and so does the one of its other side.
      if (!saved) return;
      Haptic.tick();
      endGroupRest(groupOf(entry, set.id).group.filter((s) => s.id !== set.id));
      endRestOf(set.id, side);
      // Its exercise stays open, also when the deck moved on while this saved. A set you picked stays.
      setFocus((f) =>
        f && (f.setId || isEmpty(f.entryId))
          ? f
          : { entryId: entry.id, setId: null },
      );
      return;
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
    if (!saved || earned === null) return;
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
    sheet && sheet.kind !== "workout"
      ? view.entries.find((e) => e.id === sheet.entryId)
      : undefined;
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
  const help = useHelp({
    id: liftKey,
    kind: liftExercise?.kind ?? null,
    grams: liftNow?.weightG ?? liftHint?.weightG ?? null,
    save: async (grams) => {
      if (!deckSet) return false;
      // Plates still settling would save over it.
      if (stage.current && !(await stage.current.save())) return false;
      return write((tx) =>
        app.actions.setWeight(tx, deckSet.id, grams, target.side),
      );
    },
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
  const { deckGrows } = added;
  const latestAdded = useRef(added);
  latestAdded.current = added;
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
    if (!(await write((tx) => edits.setType(tx, setId, type)))) return;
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

  const content: SheetContent | null = (() => {
    if (sheet?.kind === "workout")
      return {
        title: view.title.trim() || "Workout",
        subtitle: `${p.done} of ${countLabel(p.total, "set")} done`,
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
          onDetails: () => {
            // Its page shows the note too.
            lastingDrafts.flush();
            router.push({
              pathname: "/exercises/[id]",
              params: { id: sheetEntry.exerciseId },
            });
          },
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
        splits: canSplit(exerciseOf(sheetEntry.exerciseId)),
        onSides: (set, choice) => void chooseSides(sheetEntry, set, choice),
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
      halfDone={p.halfDone}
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
      busy={confirming || zenSheet || (zen && quietIsNew) || sheet !== null}
      vibration={restSettings.vibration}
      onKeepGoing={setStopwatch}
      onStop={() => void stopTiming()}
      onUse={(seconds) => void stopTiming(seconds)}
    />
  );

  if (zen) {
    const undo = async () => {
      const last = lastLogged(view.entries);
      if (!last) return;
      const side = lastLoggedSide(asSplit(last.set));
      await toggle(last.entry, last.set, side);
      // Back to that set and side, also when the deck had moved on to its drop.
      setFocus({ entryId: last.entry.id, setId: last.set.id, side });
    };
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
              void toggle(deckEntry, deckSet, target.side);
          }}
          onUndo={() => void undo()}
          onRest={(timer) => changeRest(workoutId, timer)}
          onStart={() => deckSet && startTiming(deckSet)}
          onCancel={() => void stopTiming()}
          onWeight={async (grams) =>
            deckSet !== undefined &&
            write((tx) =>
              app.actions.setWeight(tx, deckSet.id, grams, target.side),
            )
          }
          onReps={async (reps) =>
            deckSet !== undefined &&
            write((tx) =>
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
      <Text role="small">
        {elapsed}, {p.done} of {countLabel(p.total, "set")}
        {view.private ? ", private" : ""}
        {notSynced}
      </Text>
      {showTrouble && trouble === "unreachable" && (
        <Text role="small" style={styles.syncTrouble}>
          Can't reach your server
          {view.unsynced > 0 ? `, ${view.unsynced} not synced yet` : ""}
        </Text>
      )}
      {showTrouble && trouble === "rejected" && (
        <Pressable
          feedback="dim"
          onPress={() =>
            router.push({ pathname: "/settings", params: { errors: "1" } })
          }
          hitSlop={4}
          accessibilityRole="link"
          accessibilityLabel="Your server refused to sync. Check Sync in Settings"
          accessibilityHint="Opens Settings"
          style={styles.syncLink}
        >
          <Text role="small" style={styles.syncTrouble}>
            Your server refused to sync. Check Sync in Settings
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
      haptic="tap"
      onPress={() => setSheet({ kind: "workout" })}
      hitSlop={4}
      accessibilityRole="button"
      accessibilityLabel="Workout options"
      style={styles.menu}
    >
      <Icon name="more_horiz" color="muted" />
    </Pressable>
  );
  // Large text leaves the title no room beside the buttons, so they go under it.
  const header = largeText ? (
    <View style={styles.headerLarge}>
      <View style={styles.headerTop}>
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
      {leaveButton}
      <View style={styles.grow}>
        {titleField}
        {status}
      </View>
      {headerButtons}
      {menuButton}
    </View>
  );

  const restBar = (
    <RestBar
      timer={rest}
      side={restSide}
      other={otherRest}
      direction={restDirection}
      onChange={(timer) => changeRest(workoutId, timer)}
      onSwap={swapRests}
      onPresets={() => setPresetsOpen(true)}
    />
  );
  // A timed set has its Start there, so the strip shows only while resting.
  const noRest =
    !restSettings.on || (deckSet && deckTimed && !rest && !otherRest);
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
          onToggle={() => void toggle(deckEntry, deckSet, null)}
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
            splits={
              !isLogged(deckSet) &&
              deckSet.type !== "drop" &&
              canSplit(liftExercise) &&
              !TWO_HANDED.includes(liftExercise?.equipment)
            }
            onPick={(side) =>
              void pick({ entryId: deckEntry.id, setId: deckSet.id, side })
            }
            onChoose={(choice) => void chooseSides(deckEntry, deckSet, choice)}
          />
        }
        hint={deckHint}
        in3D={in3D}
        view={stageView}
        equipment={exerciseOf(deckEntry.exerciseId)?.equipment ?? null}
        write={write}
        justTicked={deckKey === justTicked}
        onToggle={() => void toggle(deckEntry, deckSet, target.side)}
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
          {(view.notes !== null || notesFocus > 0) && (
            <View style={styles.notes}>
              <NotesInput
                value={view.notes ?? ""}
                placeholder="Notes for this workout"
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
                sides={sidesOf(entry)}
                onSides={() => setSheet({ kind: "sides", entryId: entry.id })}
                onSwitchSides={() =>
                  setSides(entry, sidesOf(entry) === 2 ? 1 : 2)
                }
                deck={deckKey}
                stopwatch={timing}
                justTicked={justTicked}
                dropOn={dropOn?.id ?? null}
                onAddDrop={(set) => void addDrop(entry, set)}
                onClose={toggleOpen}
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
                onPick={(part) => void pick({ entryId: entry.id, ...part })}
                onToggle={(set, side) => void toggle(entry, set, side)}
                onAddSet={() => void addSet(entry)}
                onAddMenu={() =>
                  setSheet({ kind: "addSet", entryId: entry.id })
                }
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
                onPress={addExercise}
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
            onDismiss={() => setPr(null)}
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
            {deck.panel && setDeck(false)}
          </>
        }
        rest={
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
              {restBar}
            </View>
          )
        }
        cardDrags={!cardPadOpen}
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
              {!cardPadOpen && !noRest && restBar}
            </>
          )
        }
      />
      <RestPresets
        open={presetsOpen}
        timer={rest}
        side={restSide}
        onChange={(timer) => changeRest(workoutId, timer)}
        onClose={closePresets}
      />

      {finishSheet}
      {stillGoing}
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
                  ...sheetEntry.sets.filter(isLogged),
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
  /** Split sets with one side done. */
  halfDone: number;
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

/** The note that stays with the exercise, or the one for this workout only. */
type NoteKind = "lasting" | "workout";

/** What you do with it in this workout, apart from what changes the exercise. */
function entryActions(o: {
  entry: EntryView;
  index: number;
  count: number;
  name: string;
  rest: string;
  onMove: (direction: -1 | 1) => void;
  onDetails: () => void;
  onNote: (kind: NoteKind) => void;
  onRest: () => void;
  onRemove: () => void;
}): SheetAction[] {
  const now = "This workout";
  const always = "Exercise";
  return [
    { label: "Exercise details", haptic: "none", onPress: o.onDetails },
    {
      section: now,
      label: o.entry.notes
        ? "Edit note for this workout"
        : "Add note for this workout",
      onPress: () => o.onNote("workout"),
    },
    {
      section: now,
      label: "Rest timer",
      hint: o.rest,
      onPress: o.onRest,
    },
    {
      section: always,
      label: o.entry.lastingNote ? "Edit exercise note" : "Add exercise note",
      onPress: () => o.onNote("lasting"),
    },
    {
      section: always,
      label: "Move up",
      disabled: o.index <= 0,
      accessibilityLabel: `Move ${o.name} up`,
      onPress: () => o.onMove(-1),
    },
    {
      section: always,
      label: "Move down",
      disabled: o.index < 0 || o.index >= o.count - 1,
      accessibilityLabel: `Move ${o.name} down`,
      onPress: () => o.onMove(1),
    },
    {
      section: always,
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
  splits,
  onSides,
  onType,
  onAddDrop,
  onDelete,
}: {
  entry: EntryView;
  setId: Uuid;
  name: string;
  timed: boolean;
  /** The exercise can have a left and a right side. */
  splits: boolean;
  onSides: (set: SetRow, choice: SideChoice) => void;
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
      ...(splits && set.type !== "drop" ? sideChoices(set) : []).map(
        ([label, choice]) => ({
          label,
          // The save plays its own.
          haptic: "none" as const,
          onPress: () => onSides(set, choice),
        }),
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

/** What else a set's sides can be. Nothing here takes away a side that's logged. */
function sideChoices(set: SetRow): [string, SideChoice][] {
  if (set.side === null) return [["Split left and right", "both"]];
  const open = openSides(set);
  const join: [string, SideChoice][] = isLogged(set)
    ? []
    : [["Join left and right", "even"]];
  if (!hasTwoSides(set)) return [["Left and right", "both"], ...join];
  return [
    ...join,
    ...(open.includes("right")
      ? [["Left only", "leftOnly"] as [string, SideChoice]]
      : []),
    ...(open.includes("left")
      ? [["Right only", "rightOnly"] as [string, SideChoice]]
      : []),
  ];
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
const cellReps = (set: SetRow, hint: WeightReps | null) =>
  (isLogged(set) ? setRepsOf(set) : set.reps) ?? hint?.reps ?? null;

/** The same for a timed set. */
const cellTime = (set: SetRow, hintS: number | null) => {
  const seconds = set.durationS || hintS;
  return seconds === null ? null : timeLabel(seconds);
};

/** How much of something to show. Null is all of it. */
type Fade = Animated.AnimatedInterpolation<number> | null;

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
                        hintOn(
                          partsOf(set)[0] ?? null,
                          i,
                          entry.lastTime,
                          entry.sets,
                          lighter,
                        ),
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
  onPick(part: Part): void;
  onToggle(set: SetRow, side: SideName | null): void;
  onAddSet(): void;
  /** Opens the types, to add a set of another one. */
  onAddMenu(): void;
}) {
  const styles = useStyles();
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
  const when =
    entry.lastTimeAtMs !== null
      ? lastTimeLabel(entry.lastTimeAtMs, Date.now())
      : null;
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
      </Animated.View>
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
            last={lastGroupFor(first, entry.lastTime, entry.sets)}
            when={when}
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

/** One value in a row: a set, one side of it, or one of its drops. */
interface Member {
  /** With this side's numbers and time. */
  set: SetRow;
  part: Part;
  /** 0 for the set itself, or which drop it is. */
  place: number;
  hint: WeightReps | null;
  /** For a timed set: its hint, and the stopwatch while it runs on this set. */
  timed: { hintS: number | null; stopwatch: Stopwatch | null } | null;
}

/** What a set was last time, "L 20 × 8, R 18 × 7" with sides, or null for a time nobody kept. */
const lastText = (
  last: EntryView["lastTime"][number],
  timed: boolean,
  app: AppStore,
  assisted: boolean,
  /** `spokenValue` for a screen reader. */
  say = valueText,
) =>
  timed
    ? last.durationS
      ? timeLabel(last.durationS)
      : null
    : partsOf(last)
        .map((side) => {
          const { weightG, reps } = onSide(last, side);
          const value = say(weightG, reps, app, assisted);
          return side ? `${SIDE_NAMES[side][0]}\u00a0${value}` : value;
        })
        .join(", ");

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
  /** The same set last time, then its drops. */
  last: EntryView["lastTime"];
  /** When last time was ("Sat"). */
  when: string | null;
  deck: string | null;
  justTicked: string | null;
  onLayout(e: LayoutChangeEvent): void;
  onValueLayout(key: string, e: LayoutChangeEvent): void;
  onMenu(setId: Uuid): void;
  onCycleType(set: SetRow): void;
  onPick(part: Part): void;
  onToggle(set: SetRow, side: SideName | null): void;
  /** Null when this isn't the set you just logged. */
  onAddDrop: (() => void) | null;
}) {
  const styles = useStyles();
  const { app, members, sets, label, last, assisted } = props;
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
  const timed = members[0]?.timed !== null;
  const lastTimes = (say?: typeof valueText) =>
    last
      .map((l) => lastText(l, timed, app, assisted, say))
      .filter(Boolean)
      .join(", ");
  const lastLine = lastTimes();
  const sided = (s: { side: string | null }) => s.side !== null;
  // Drops and sides, now or last time, put last time on a line of its own.
  const withDrops = sets.length > 1 || last.length > 1;
  const ownLine = withDrops || sets.some(sided) || last.some(sided);
  // Planned sides that are the same as last time would say it twice.
  const differs =
    withDrops ||
    members.some(
      ({ set, part, hint }) =>
        set.completedAt !== null ||
        set.weightG !== null ||
        set.reps !== null ||
        !last[0] ||
        valueText(hint?.weightG ?? null, hint?.reps ?? null, app, assisted) !==
          valueText(
            onSide(last[0], part.side).weightG,
            onSide(last[0], part.side).reps,
            app,
            assisted,
          ),
    );
  const showLine = ownLine && differs && lastLine !== "" && props.when !== null;
  const spoken = (place: number, side: SideName | null) =>
    `${memberName(label, place)}${side ? `, ${side}` : ""}`;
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
              overLast={showLine}
              last={ownLine ? null : (last[0] ?? null)}
              when={props.when}
              onLayout={(e) => props.onValueLayout(partKey(m.part), e)}
              onPick={() => props.onPick(m.part)}
              onToggle={
                m.part.side
                  ? () => {
                      const set = sets[m.place];
                      if (set) props.onToggle(set, m.part.side);
                    }
                  : null
              }
              onMenu={() => {
                Haptic.tap();
                props.onMenu(m.set.id);
              }}
            />
          ))}
        </View>
        {showLine && (
          <View style={styles.lastLine}>
            <Text
              role="small"
              accessibilityLabel={`${props.when} ${lastTimes(spokenValue)}`}
            >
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

/** The weight and reps of a set, one side of it or a drop. A tap opens it in the deck, holding it opens its sheet. */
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
  /** Last time's line is under it. */
  overLast: boolean;
  /** Last time's, shown beside it. */
  last: EntryView["lastTime"][number] | null;
  when: string | null;
  onLayout(e: LayoutChangeEvent): void;
  onPick(): void;
  /** Logs or unticks one side, which the row's check can't choose. Null for an even set. */
  onToggle: (() => void) | null;
  onMenu(): void;
}) {
  const styles = useStyles();
  const { app, assisted, last, onToggle } = props;
  const { set, part, hint, timed } = props.member;
  const running = useStopwatchState(timed?.stopwatch ?? null);
  const weightG = useLiveWeight(partKey(part)) ?? set.weightG;
  const done = set.completedAt !== null;
  const own = timed
    ? running !== null || !!set.durationS
    : weightG !== null || set.reps !== null;
  const seconds = running?.seconds ?? (set.durationS || timed?.hintS || 0);
  const shownG = weightG ?? hint?.weightG ?? null;
  const reps = set.reps ?? hint?.reps ?? null;
  const value = timed
    ? timeLabel(seconds)
    : valueText(shownG, reps, app, assisted);
  const spoken = timed
    ? spokenTime(seconds)
    : spokenValue(shownG, reps, app, assisted);
  const before = last && lastText(last, timed !== null, app, assisted);
  // A planned row whose hint equals last time would say it twice (spec call 13).
  const showLast =
    before !== null && props.when !== null && (done || own || before !== value);
  const pr = done && props.best && set.prKinds.length > 0;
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
      accessibilityLabel={`${props.name}, ${spoken}${props.shared && done ? ", logged" : ""}${pr ? ", new best" : ""}`}
      accessibilityHint={`Opens this ${props.isDrop ? "drop" : part.side ? "side" : "set"} below`}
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
          {value}
        </Text>
      </View>
      {props.ticked && <Icon name="check" size="caret" />}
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

/**
 * "80 × 8", with dashes for a field nobody filled. Non-breaking spaces keep it on one line. On an
 * assisted exercise the plain number is help, which its subtitle says, and "+5 × 8" is added weight.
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
  return `${plus}${size}\u00a0×\u00a0${reps ?? "–"}`;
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
  /** Switches sides, or splits the set. */
  sides: ReactNode;
  hint: WeightReps | null;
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
  const key = partKey(part);
  const liveG = useLiveWeight(key);
  const weightG = liveG ?? live ?? storedG;
  // Bumped to remount the stepper, which keeps a dragged weight of its own.
  const [stepper, setStepper] = useState(0);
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
    if (!saved) {
      setLive(null);
      setStepper((n) => n + 1);
    }
    return saved;
  }
  const setReps = (n: number) =>
    write((tx) => app.actions.setReps(tx, set.id, n, part.side));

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
  const lastTyped = useRef<number | null>(null);
  useEffect(() => {
    if (!typing) return;
    lastTyped.current = typedG;
    showLiveWeight(key, typedG);
  }, [typing, typedG, key]);
  useEffect(
    () => () => {
      if (lastTyped.current !== null)
        endLiveWeight(key, lastTyped.current, true);
    },
    [key],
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
          // "5 reps" is one of the choices below it.
          accessibilityLabel={
            ofSide +
            (in3D
              ? `Reps ${shown("reps", reps)}`
              : `${shown("reps", reps)} ${shown("reps", reps) === "1" ? "rep" : "reps"}`)
          }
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
              onChange={(g) => setLive(asStored(g))}
              onOpenPad={() => press("weight")}
              onCommit={(g) => {
                stepSave.current = setWeight(asStored(g));
              }}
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

  // A logged set keeps its time. Unticking it brings Start back.
  const button = done ? null : counting ? (
    <Button
      label="Cancel"
      compact={small}
      accessibilityLabel="Cancel the stopwatch"
      onPress={props.onStop}
    />
  ) : running ? (
    <Button
      label="Stop"
      kind="primary"
      compact={small}
      onPress={props.onStop}
    />
  ) : props.timedBefore ? (
    <Button label="Start again" compact={small} onPress={props.onStart} />
  ) : (
    <Button
      label="Start"
      kind="primary"
      compact={small}
      onPress={props.onStart}
    />
  );

  return (
    <View>
      <View
        style={[
          styles.readout,
          small && styles.readoutSmall,
          small && pad && styles.readoutAlone,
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
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingLeft: 4,
    paddingRight: 4,
    paddingTop: 12,
    paddingBottom: 16,
  },
  headerLarge: { paddingHorizontal: 4, paddingTop: 4, paddingBottom: 8 },
  headerTop: { flexDirection: "row", alignItems: "center", gap: 4 },
  // The buttons share the line with the sets while both fit.
  headerUnder: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "flex-end",
    columnGap: 8,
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
  // A logged set is accent, like all training (docs/UI.md, "Accent and ink").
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
  sideLetter: { paddingRight: 3 },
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
