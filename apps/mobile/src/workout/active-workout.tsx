import {
  type RestDirection,
  type RestPhase,
  type RestTimer,
  restState,
  type SideName,
  type Uuid,
} from "@lite/core";
import { useKeepAwake } from "expo-keep-awake";
import { usePathname, useRouter } from "expo-router";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";
import { AppState } from "react-native";
import { useAppStore } from "@/data/app-store";
import { COME_BACK, notifyFailure, UNSAVED_SETTING } from "@/settings/failure";
import { cycleChangedRows } from "@/sync/sync-loop";
import { Haptic } from "@/ui/haptic";
import {
  acknowledgeRestChange,
  cancelStartAlarm,
  endRestAlerts,
  hideRestNotification,
  onRestChange,
  readRestChange,
  setRestAlerts,
  setStartAlarm,
  showRestNotification,
} from "@/ui/rest-notification";
import { isDone } from "./parts";
import { readActiveWorkout } from "./read-workout";
import { loadRestDirection, saveRestDirection } from "./rest-direction";
import {
  loadRestSettings,
  REST_SETTINGS,
  type RestSettings,
  saveRestSettings,
} from "./rest-settings";
import {
  applyRestChange,
  changeMain,
  endedRests,
  endRests,
  freshRests,
  loadRests,
  NO_RESTS,
  passRests,
  restsAfterLog,
  restsAfterUndo,
  type SavedRest,
  type SavedRests,
  saveRests,
  showSides,
  splitRests,
  staleAt,
  turnTo,
} from "./saved-rest";
import { loadStopwatch, saveStopwatch } from "./saved-stopwatch";
import { type Routines, readRoutinesToStart } from "./start-plan";
import {
  COUNTDOWN_S,
  type Stopwatch,
  type StopwatchState,
  stopwatchState,
} from "./stopwatch";
import { workoutScreen } from "./workout-on-stack";

/** What the app outside the workout screen needs to know about the open workout. */
export interface RunningWorkout {
  id: Uuid;
  title: string;
  startedAt: string;
  /** The sets not logged yet, so the stopwatch can tell when its set is gone. */
  openSetIds: ReadonlySet<Uuid>;
}

/** The set a rest is after. */
interface RestingSet {
  entryId: Uuid;
  id: Uuid;
  side: SideName | null;
  /** The side you logged, also when its drop comes next and nothing rests. */
  logged: SideName | null;
  /** The side you do next in this exercise, if that's one. */
  upNext: SideName | null;
  /** "Bench press, set 2", for the lock screen. */
  label: string;
}

/** What the last tap on a check logged, for Undo. */
export interface LastLog {
  workoutId: Uuid;
  entryId: Uuid;
  setId: Uuid;
  side: SideName | null;
}

/** With the rests it ended, and the side that was next then. */
interface Undoable extends LastLog {
  ended: readonly SavedRest[];
  upNext: SideName | null;
}

/** After a restart, the rest that still runs says what you logged last. */
function logOfRest({ rests }: SavedRests): Undoable | null {
  const r = rests.at(-1);
  return r?.setId && r.entryId
    ? {
        workoutId: r.workoutId,
        entryId: r.entryId,
        setId: r.setId,
        side: r.side,
        ended: [],
        upNext: null,
      }
    : null;
}

export interface OtherRest {
  entryId: Uuid | null;
  side: SideName;
  timer: RestTimer;
}

interface ActiveWorkoutState {
  /** Undefined until the first read lands. */
  workout: RunningWorkout | null | undefined;
  /**
   * What the start button picks from, read together with `workout` so the two
   * never disagree. It keeps its last value while a workout runs. Null when it
   * couldn't be read.
   */
  routines: Routines | null;
  refresh(): Promise<void>;
  /** The rest timer lives here, so it keeps counting while you're off the workout screen. With a rest on each side, it's the one of the side you do next. */
  rest: RestTimer | null;
  /** The set that started `rest`. Null without a rest, or when a preset started it. */
  restSetId: Uuid | null;
  /** The side that rests in `rest`. Null for an even set. */
  restSide: SideName | null;
  /** The side you don't do next, while it rests. It can rest alone, after your first set on one side. */
  otherRest: OtherRest | null;
  /** Ends the rests you had and starts one, after a set you logged. Starts none without a timer or while rests are off. */
  logRest(workoutId: Uuid, timer: RestTimer | null, set: RestingSet): void;
  /** What Undo takes back. Null once it has, so a second tap can't take back an older set. */
  lastLog: LastLog | null;
  /** Moves or ends (null) `rest`, or starts one when nothing rests. */
  changeRest(workoutId: Uuid, timer: RestTimer | null): void;
  /** Ends every rest. */
  clearRests(): void;
  /** You turned to this side of an exercise, so its rest is the one you wait for. */
  turnRestTo(entryId: Uuid, side: SideName): void;
  /** The deck has a split set, or one that isn't. Then two rests show as one, the one that ends last. */
  showRestSides(split: boolean): void;
  /** Ends the rests this set started, or only the one of a side. */
  endRestOf(setId: Uuid, side?: SideName | null): void;
  /** You unticked this set, or one side of it. Like `endRestOf`, and if it was your last log, the rests it ended come back. */
  undoRestOf(setId: Uuid, side: SideName | null): void;
  /** The rests this set started now belong to another one, for when it's deleted. */
  passRestOn(setId: Uuid, to: Uuid): void;
  /** The timed set being timed, if any. It runs on while you're off the workout screen too. */
  stopwatch: Stopwatch | null;
  /** Starts the stopwatch, or ends it (null). The one that ran before it ends without saving its time. */
  setStopwatch(stopwatch: Stopwatch | null): void;
  /** Which way every rest time counts, from Settings. */
  restDirection: RestDirection;
  setRestDirection(direction: RestDirection): void;
  restSettings: RestSettings;
  /** Changes these settings only. Turning rests off ends the running one. */
  setRestSettings(change: Partial<RestSettings>): void;
  /** Remembers the rest of an exercise for every workout, or forgets it (null). */
  setExerciseRest(exerciseId: Uuid, seconds: number | null): void;
}

const REST_SIDES = [null, "left", "right"] as const;

/** What Stop and "+1 min" did on each side's notification. */
const readRestChanges = () =>
  REST_SIDES.map(readRestChange).filter((c) => c !== null);

type RestsChange = (now: SavedRests) => SavedRests;
type SettingsChange = (current: RestSettings) => Partial<RestSettings>;

const Context = createContext<ActiveWorkoutState | null>(null);
const RefreshContext = createContext<(() => Promise<void>) | null>(null);

/** Says a read failed. Otherwise a failed re-read after a save would show as "Couldn't save". */
export const notifyLoadError = (e: unknown) =>
  notifyFailure("Couldn't load your workout", e, COME_BACK);

export function useActiveWorkout(): ActiveWorkoutState {
  const state = useContext(Context);
  if (!state) throw new Error("useActiveWorkout outside ActiveWorkoutProvider");
  return state;
}

/** Only its `refresh`, which never changes, for a screen that needn't draw again with every logged set. */
export function useRefreshActiveWorkout(): () => Promise<void> {
  const refresh = useContext(RefreshContext);
  if (!refresh)
    throw new Error("useRefreshActiveWorkout outside ActiveWorkoutProvider");
  return refresh;
}

/** Opens the workout screen: pops back to it when it's on the stack, pushes it otherwise (spec call 94). */
export function useOpenWorkout(): () => void {
  const router = useRouter();
  return useCallback(
    () =>
      workoutScreen.onStack
        ? router.dismissTo("/workout")
        : router.push("/workout"),
    [router],
  );
}

/**
 * Tracks the open workout and its rest timer for the whole app. It re-reads on
 * every navigation and every sync cycle that changed rows, so the in-progress
 * bar and home's Start follow a workout started, renamed or finished anywhere.
 */
export function ActiveWorkoutProvider({ children }: { children: ReactNode }) {
  const app = useAppStore();
  const pathname = usePathname();
  const [workout, setWorkout] = useState<RunningWorkout | null | undefined>(
    undefined,
  );
  const [routines, setRoutines] = useState<Routines | null>(null);
  const [savedRests, setSavedRests] = useState(NO_RESTS);
  // The same, before the next render: a set's save can end after the next set started its rest.
  const latestRests = useRef(NO_RESTS);
  // Undefined until this run of the app logs something or reads a rest. The ref has a change before the next render.
  const [lastLog, setLastLog] = useState<Undoable | null | undefined>(
    undefined,
  );
  const latestLog = useRef<Undoable | null | undefined>(undefined);
  const changeLog = useCallback((next: Undoable | null | undefined) => {
    latestLog.current = next;
    setLastLog(next);
  }, []);
  /** Changes the rests Undo would bring back, as the ones that run change. */
  const changeEnded = useCallback(
    (change: RestsChange) => {
      const log = latestLog.current;
      if (!log || log.ended.length === 0) return;
      const { rests } = change({ rests: log.ended, upNext: null });
      changeLog({ ...log, ended: rests });
    },
    [changeLog],
  );
  /**
   * Changes from before the read landed, to go on top of what it finds. They save together with it,
   * so a rest it hasn't read yet stays on disk. Null once it has.
   */
  const earlyRests = useRef<RestsChange[] | null>([]);
  // Null until read. A choice made before the read lands wins over it.
  const [savedDirection, setSavedDirection] = useState<RestDirection | null>(
    null,
  );
  const restDirection = savedDirection ?? "down";
  // Null until read, as for the direction. The ref has a change before the next render.
  const [savedSettings, setSavedSettings] = useState<RestSettings | null>(null);
  const latestSettings = useRef<RestSettings | null>(null);
  /** Changes from before the read landed, to go on top of what it finds. */
  const earlySettings = useRef<SettingsChange[]>([]);
  const restSettings = savedSettings ?? REST_SETTINGS;
  const [restLoaded, setRestLoaded] = useState(false);
  // Undefined until read. A Start or Stop before the read lands wins over it.
  const [savedStopwatch, setSavedStopwatch] = useState<
    Stopwatch | null | undefined
  >(undefined);
  useEffect(() => {
    void Promise.all([
      loadRestSettings().catch(() => REST_SETTINGS),
      loadRestDirection().then(
        (d) => setSavedDirection((current) => current ?? d),
        () => {}, // Unreadable: it counts down, as by default.
      ),
      loadRests(Date.now(), readRestChanges()).then(
        (r) => {
          const early = earlyRests.current ?? [];
          earlyRests.current = null;
          latestRests.current = early.reduce((now, change) => change(now), r);
          setSavedRests(latestRests.current);
          if (latestLog.current === undefined)
            changeLog(logOfRest(latestRests.current));
          if (early.length > 0) saveRests(latestRests.current).catch(() => {});
        },
        () => {
          // Unreadable: only the rests from since then.
          const early = earlyRests.current ?? [];
          earlyRests.current = null;
          if (early.length > 0) saveRests(latestRests.current).catch(() => {});
        },
      ),
    ]).then(([settings]) => {
      // Last, so a change from Settings always finds the saved rest it may have to end.
      latestSettings.current = settings;
      setSavedSettings(settings);
      setRestLoaded(true);
    });
    loadStopwatch().then(
      (s) =>
        setSavedStopwatch((current) => (current === undefined ? s : current)),
      () => {}, // Unreadable: no stopwatch.
    );
  }, [changeLog]);
  const changeRests = useCallback((change: RestsChange) => {
    const now = latestRests.current;
    earlyRests.current?.push(change);
    // Checked here because a set's save can end after rests were turned off.
    const next = latestSettings.current?.on === false ? NO_RESTS : change(now);
    if (next === now) return Promise.resolve();
    latestRests.current = next;
    setSavedRests(next);
    return earlyRests.current ? Promise.resolve() : saveRests(next);
  }, []);
  // Failing only means a restart forgets this rest, not worth an alert mid-set.
  const updateRests = useCallback(
    (change: RestsChange) => void changeRests(change).catch(() => {}),
    [changeRests],
  );
  const logRest = useCallback(
    (
      workoutId: Uuid,
      timer: RestTimer | null,
      { id: setId, upNext, logged, ...set }: RestingSet,
    ) => {
      // Before a drop there's no new rest to end the other side's alert.
      endRestAlerts();
      const before = latestRests.current;
      const after = (now: SavedRests) =>
        restsAfterLog(now, { ...set, workoutId, setId, timer }, upNext);
      changeLog({
        workoutId,
        entryId: set.entryId,
        setId,
        side: logged,
        ended: endedRests(before, after(before)),
        upNext: before.upNext,
      });
      updateRests(after);
    },
    [updateRests, changeLog],
  );
  const changeRest = useCallback(
    (workoutId: Uuid, timer: RestTimer | null) =>
      updateRests((now) =>
        changeMain(
          // Rests of a workout that ended on another device can still be here.
          now.rests.every((r) => r.workoutId === workoutId) ? now : NO_RESTS,
          workoutId,
          timer,
        ),
      ),
    [updateRests],
  );
  const clearRests = useCallback(() => {
    updateRests(() => NO_RESTS);
    changeEnded(() => NO_RESTS);
  }, [updateRests, changeEnded]);
  const turnRestTo = useCallback(
    (entryId: Uuid, side: SideName) =>
      updateRests((now) => turnTo(now, entryId, side)),
    [updateRests],
  );
  const showRestSides = useCallback(
    (split: boolean) => updateRests((now) => showSides(now, split, Date.now())),
    [updateRests],
  );
  // Skip, Done and "+1 min" on a notification, also from while the app was closed.
  useEffect(() => {
    if (!restLoaded) return;
    const apply = () => {
      const changes = readRestChanges();
      if (changes.length === 0) return;
      // Only once they're saved, or a restart in between would bring the old rests back. Always a
      // new object, because the read at the start already has the change and saved nothing.
      changeRests((now) => ({ ...changes.reduce(applyRestChange, now) })).then(
        () => changes.forEach(acknowledgeRestChange),
        () => {},
      );
    };
    apply();
    return onRestChange(apply);
  }, [restLoaded, changeRests]);
  const endRestOf = useCallback(
    (setId: Uuid, side?: SideName | null) => {
      const end = (now: SavedRests) => endRests(now, setId, Date.now(), side);
      updateRests(end);
      changeEnded(end);
    },
    [updateRests, changeEnded],
  );
  const undoRestOf = useCallback(
    (setId: Uuid, side: SideName | null) => {
      const log = latestLog.current;
      if (log?.setId !== setId || (side !== null && side !== log.side))
        return endRestOf(setId, side);
      changeLog(null);
      updateRests((now) => restsAfterUndo(now, { ...log, side }, Date.now()));
    },
    [updateRests, endRestOf, changeLog],
  );
  const passRestOn = useCallback(
    (setId: Uuid, to: Uuid) => {
      const pass = (now: SavedRests) => passRests(now, setId, to);
      updateRests(pass);
      changeEnded(pass);
    },
    [updateRests, changeEnded],
  );
  const setStopwatch = useCallback((next: Stopwatch | null) => {
    setSavedStopwatch(next);
    // Failing only means a restart forgets this time, not worth an alert mid-set.
    saveStopwatch(next).catch(() => {});
  }, []);
  const setRestDirection = useCallback((d: RestDirection) => {
    setSavedDirection(d);
    saveRestDirection(d).catch((e: unknown) =>
      notifyFailure("Couldn't save the rest timer setting", e, UNSAVED_SETTING),
    );
  }, []);

  const changeSettings = useCallback(
    (change: SettingsChange) => {
      if (!latestSettings.current) {
        earlySettings.current.push(change);
        return;
      }
      const next = {
        ...latestSettings.current,
        ...change(latestSettings.current),
      };
      latestSettings.current = next;
      setSavedSettings(next);
      if (!next.on) clearRests();
      saveRestSettings(next).catch((e: unknown) =>
        notifyFailure(
          "Couldn't save the rest timer setting",
          e,
          UNSAVED_SETTING,
        ),
      );
    },
    [clearRests],
  );
  const setRestSettings = useCallback(
    (change: Partial<RestSettings>) => changeSettings(() => change),
    [changeSettings],
  );
  const setExerciseRest = useCallback(
    (exerciseId: Uuid, seconds: number | null) =>
      changeSettings(({ exercises }) => {
        const { [exerciseId]: _, ...others } = exercises;
        return {
          exercises:
            seconds === null ? others : { ...others, [exerciseId]: seconds },
        };
      }),
    [changeSettings],
  );
  useEffect(() => {
    if (!restLoaded) return;
    for (const change of earlySettings.current.splice(0))
      changeSettings(change);
    // A set logged before the read landed started one, though rests are off.
    if (!latestSettings.current?.on) clearRests();
  }, [restLoaded, clearRests, changeSettings]);
  // Until they're read, the notification keeps the ones it has. Only on a change of these four, because it ends a ring.
  const { sound, vibration, longVibration, keepRinging } = restSettings;
  useEffect(() => {
    if (restLoaded)
      setRestAlerts({ sound, vibration, longVibration, keepRinging });
  }, [restLoaded, sound, vibration, longVibration, keepRinging]);

  const refresh = useCallback(
    () =>
      app.store
        .read(async (db) => {
          const v = await readActiveWorkout(db, app.ownerId);
          // Nothing starts while one runs, and this runs after every logged set.
          if (v) return { v, routines: null };
          const routines = await readRoutinesToStart(db, app.ownerId).catch(
            (e: unknown) => {
              console.warn("Couldn't load the routines to start", e);
              return null;
            },
          );
          return { v, routines };
        })
        .then(({ v, routines }) => {
          if (routines) setRoutines(routines);
          setWorkout(
            v && {
              id: v.id,
              title: v.title,
              startedAt: v.startedAt,
              openSetIds: new Set(
                v.entries.flatMap((e) =>
                  e.sets.filter((s) => !isDone(s)).map((s) => s.id),
                ),
              ),
            },
          );
        }, notifyLoadError),
    [app],
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: pathname is the trigger, not an input.
  useEffect(() => {
    void refresh();
  }, [refresh, pathname]);
  useEffect(
    () =>
      app.sync.engine.subscribe((e) => {
        if (cycleChangedRows(e)) void refresh();
      }),
    [app, refresh],
  );
  // A workout that ended, here or on another device, takes its rests with it,
  // even when the same sync brought the next one.
  const rests =
    savedRests.rests[0]?.workoutId === workout?.id ? savedRests : NO_RESTS;
  // You walked off. A sleeping phone stops the timer's clock too, so it's checked again when you come back.
  const nextStaleAt = Math.min(...rests.rests.map(staleAt));
  useEffect(() => {
    if (nextStaleAt === Number.POSITIVE_INFINITY) return;
    let id: ReturnType<typeof setTimeout> | undefined;
    const check = () => {
      clearTimeout(id);
      const left = nextStaleAt - Date.now();
      if (left > 0) id = setTimeout(check, left);
      else updateRests((now) => freshRests(now, Date.now()));
    };
    check();
    const sub = AppState.addEventListener("change", check);
    return () => {
      clearTimeout(id);
      sub.remove();
    };
  }, [nextStaleAt, updateRests]);
  const { main, other } = useMemo(() => splitRests(rests), [rests]);
  const rest = main?.timer ?? null;
  const restSetId = main?.setId ?? null;
  // Alone it needs no letter.
  const restSide = rests.single ? null : (main?.side ?? null);
  const otherRest = useMemo(
    () =>
      other?.side
        ? { entryId: other.entryId, side: other.side, timer: other.timer }
        : null,
    [other],
  );
  const stopwatch =
    savedStopwatch && savedStopwatch.workoutId === workout?.id
      ? savedStopwatch
      : null;
  // Another device logged or deleted the set. The workout screen does this itself from its own, newer read.
  useEffect(() => {
    if (workoutScreen.onStack || !stopwatch || !workout) return;
    if (!workout.openSetIds.has(stopwatch.setId)) setStopwatch(null);
  }, [workout, stopwatch, setStopwatch]);

  const value = useMemo(
    () => ({
      workout,
      routines,
      refresh,
      rest,
      restSetId,
      restSide,
      otherRest,
      logRest,
      lastLog: lastLog ?? null,
      changeRest,
      clearRests,
      turnRestTo,
      showRestSides,
      endRestOf,
      undoRestOf,
      passRestOn,
      stopwatch,
      setStopwatch,
      restDirection,
      setRestDirection,
      restSettings,
      setRestSettings,
      setExerciseRest,
    }),
    [
      workout,
      routines,
      refresh,
      rest,
      restSetId,
      restSide,
      otherRest,
      logRest,
      lastLog,
      changeRest,
      clearRests,
      turnRestTo,
      showRestSides,
      endRestOf,
      undoRestOf,
      passRestOn,
      stopwatch,
      setStopwatch,
      restDirection,
      setRestDirection,
      restSettings,
      setRestSettings,
      setExerciseRest,
    ],
  );
  return (
    <Context.Provider value={value}>
      <RefreshContext.Provider value={refresh}>
        {children}
      </RefreshContext.Provider>
      {/* Until both are read, a rest from before a restart keeps its alarm. */}
      {restLoaded &&
        workout !== undefined &&
        REST_SIDES.map((side) => {
          // The hidden rest has no notification and no alarm, so it can't alert while lite is closed either.
          const mine = rests.single
            ? side === null
              ? main
              : null
            : rests.rests.find((r) => r.side === side);
          return (
            <RestAlerts
              key={side ?? "even"}
              side={side}
              timer={mine?.timer ?? null}
              direction={restDirection}
              label={mine?.label ?? ""}
              haptics={restSettings.vibration}
              keepScreenOn={restSettings.keepScreenOn}
            />
          );
        })}
      <StopwatchAlerts
        stopwatch={stopwatch}
        targetHaptic={restSettings.vibration}
      />
    </Context.Provider>
  );
}

/** The stopwatch's countdown or time, re-read every 250 ms while there is one. */
export function useStopwatchState(
  stopwatch: Stopwatch | null,
): StopwatchState | null {
  const [, tick] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    if (!stopwatch) return;
    const id = setInterval(tick, 250);
    return () => clearInterval(id);
  }, [stopwatch]);
  return stopwatch && stopwatchState(stopwatch, Date.now());
}

/** When the app last came to the front. An alert due before that came from its alarm. */
function useInFrontSince() {
  const inFrontSince = useRef(Number.POSITIVE_INFINITY);
  useEffect(() => {
    const track = (s: typeof AppState.currentState) => {
      inFrontSince.current =
        s === "active" ? Date.now() : Number.POSITIVE_INFINITY;
    };
    track(AppState.currentState);
    const sub = AppState.addEventListener("change", track);
    return () => sub.remove();
  }, []);
  return inFrontSince;
}

/**
 * Ticks through the countdown and vibrates once when it ends, on any screen. Android pauses the
 * timer in the background, so there the alarm vibrates and a late timer says nothing.
 * The tap on Start is the first second's haptic, so the ticks begin a second later.
 * With `targetHaptic`, it vibrates once more when the time reaches the set's planned one.
 */
function StopwatchAlerts({
  stopwatch,
  targetHaptic,
}: {
  stopwatch: Stopwatch | null;
  targetHaptic: boolean;
}) {
  const inFrontSince = useInFrontSince();
  useEffect(() => {
    if (!stopwatch) return;
    const { startedAt, targetS } = stopwatch;
    const ids: ReturnType<typeof setTimeout>[] = [];
    const targetAt =
      targetHaptic && targetS !== null ? startedAt + targetS * 1000 : 0;
    const setTargetAlarm = () => {
      if (targetAt > Date.now()) setStartAlarm(targetAt);
    };
    if (targetAt > Date.now())
      ids.push(
        setTimeout(() => {
          if (targetAt >= inFrontSince.current) Haptic.start();
        }, targetAt - Date.now()),
      );
    for (let left = 0; left < COUNTDOWN_S; left++) {
      const at = startedAt - left * 1000;
      if (at <= Date.now()) break;
      ids.push(
        setTimeout(() => {
          if (at < inFrontSince.current) return;
          if (left === 0) Haptic.start();
          else Haptic.tick();
        }, at - Date.now()),
      );
    }
    // shortcut: there is one alarm, so the target's is set once the start's went off. Locked during
    // the countdown, JS is paused and never sets it. A second one needs a change in StartAlarm.kt.
    if (startedAt > Date.now()) {
      setStartAlarm(startedAt);
      ids.push(setTimeout(setTargetAlarm, startedAt + 1000 - Date.now()));
    } else setTargetAlarm();
    return () => {
      for (const id of ids) clearTimeout(id);
      cancelStartAlarm();
    };
  }, [stopwatch, targetHaptic, inFrontSince]);
  return null;
}

/**
 * One for each side, and one for an even set.
 *
 * Keeps the lock-screen notification and its alarm on this timer, on any screen.
 * They alert once when the rest ends, in front or not. A platform without them
 * plays a haptic while the app is in front. A new or adjusted timer, or a new
 * direction, only moves the notification and the alarm. Its own element, so the
 * 250 ms tick re-renders nothing else.
 *
 * Unmounting leaves both alone, because closing the app mustn't end the rest.
 * Signing out ends it in AppStoreProvider.
 */
function RestAlerts({
  side,
  timer,
  direction,
  label,
  haptics,
  keepScreenOn,
}: {
  side: SideName | null;
  timer: RestTimer | null;
  direction: RestDirection;
  label: string;
  haptics: boolean;
  keepScreenOn: boolean;
}) {
  const [, tick] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    if (!timer) return;
    const id = setInterval(tick, 250);
    return () => clearInterval(id);
  }, [timer]);
  const now = Date.now();
  const phase = timer ? restState(timer, now).phase : undefined;

  const inFrontSince = useInFrontSince();

  // Undefined until the first run, which also clears what an ended rest left on the lock screen.
  const shown = useRef<
    | { timer: RestTimer; phase: RestPhase; direction: RestDirection }
    | null
    | undefined
  >(undefined);
  useEffect(() => {
    if (!timer || !phase) {
      if (shown.current !== null) hideRestNotification(side);
      shown.current = null;
      return;
    }
    const prev = shown.current;
    const isOver =
      prev?.timer === timer && prev.phase === "resting" && phase === "over";
    if (prev?.timer === timer && !isOver && prev.direction === direction)
      return;
    // Something else re-rendered this in the background. The alarm announces the end, maybe late.
    if (isOver && inFrontSince.current === Number.POSITIVE_INFINITY) return;
    const ended = isOver && timer.endsAt >= inFrontSince.current;
    shown.current = { timer, phase, direction };
    const handled = showRestNotification(timer, direction, label, ended, side);
    if (ended && haptics && !handled) Haptic.phase();
  }, [timer, phase, direction, label, haptics, inFrontSince, side]);
  // Coming back ends an alert that still rings, and sets the alarm again in case it may be exact now.
  useEffect(() => {
    if (!timer) return;
    const sub = AppState.addEventListener("change", (state) => {
      if (state !== "active") return;
      // The next tick would find a rest that ended meanwhile, and show it again on top of this alert.
      const { phase } = restState(timer, Date.now());
      shown.current = { timer, phase, direction };
      showRestNotification(timer, direction, label, false, side);
    });
    return () => sub.remove();
  }, [timer, direction, label, side]);
  // For as long again once it's over. Then you walked off, so the screen may turn off.
  return keepScreenOn && timer && now < timer.endsAt + timer.readyMs ? (
    <ScreenOn tag={side ?? "rest"} />
  ) : null;
}

/** Keeps the screen on while it's mounted. */
function ScreenOn({ tag }: { tag: string }) {
  // Browsers without a wake lock can't release one either.
  useKeepAwake(tag, { suppressDeactivateWarnings: true });
  return null;
}
