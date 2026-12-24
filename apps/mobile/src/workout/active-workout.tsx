import {
  type RestDirection,
  type RestPhase,
  type RestTimer,
  restState,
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
import { notify } from "@/settings/confirm";
import { cycleChangedRows } from "@/sync/sync-loop";
import { Haptic } from "@/ui/haptic";
import {
  acknowledgeRestChange,
  cancelStartAlarm,
  hideRestNotification,
  onRestChange,
  readRestChange,
  setRestAlerts,
  setStartAlarm,
  showRestNotification,
} from "@/ui/rest-notification";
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
  loadRest,
  type SavedRest,
  saveRest,
} from "./saved-rest";
import { loadStopwatch, saveStopwatch } from "./saved-stopwatch";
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

interface ActiveWorkoutState {
  /** Undefined until the first read lands. */
  workout: RunningWorkout | null | undefined;
  refresh(): Promise<void>;
  /** The rest timer lives here, so it keeps counting while you're off the workout screen. */
  rest: RestTimer | null;
  /** The set that started `rest`. Null without a rest, or when a preset started it. */
  restSetId: Uuid | null;
  /** Starts, moves or ends (null) the rest of `workoutId`. Starts none while rests are off. `set` is the set that starts it. Without one, the rest keeps its set. */
  setRest(
    workoutId: Uuid,
    timer: RestTimer | null,
    set?: { id: Uuid; label?: string },
  ): void;
  /** Ends the rest if this set started it. */
  endRestOf(setId: Uuid): void;
  /** The rest this set started now belongs to another one, for when it's deleted. */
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

type SettingsChange = (current: RestSettings) => Partial<RestSettings>;

const Context = createContext<ActiveWorkoutState | null>(null);

/** Says a read failed. Otherwise a failed re-read after a save would show as "Couldn't save". */
export const notifyLoadError = (e: unknown) =>
  notify("Couldn't load your workout", String(e));

export function useActiveWorkout(): ActiveWorkoutState {
  const state = useContext(Context);
  if (!state) throw new Error("useActiveWorkout outside ActiveWorkoutProvider");
  return state;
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
  const [savedRest, setSavedRest] = useState<SavedRest | null>(null);
  // The same, before the next render: a set's save can end after the next set started its rest.
  const latestRest = useRef<SavedRest | null>(null);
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
      loadRest(Date.now(), readRestChange()).then(
        (r) => {
          latestRest.current ??= r;
          setSavedRest(latestRest.current);
        },
        () => {}, // Unreadable: no rest.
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
  }, []);
  const setRest = useCallback(
    (
      workoutId: Uuid,
      timer: RestTimer | null,
      set?: { id: Uuid; label?: string },
    ) => {
      // A rest of a workout that ended on another device can still be here.
      const last =
        latestRest.current?.workoutId === workoutId ? latestRest.current : null;
      // Checked here because a set's save can end after rests were turned off.
      const off = latestSettings.current?.on === false;
      const next =
        off || !timer
          ? null
          : {
              workoutId,
              setId: set?.id ?? last?.setId ?? null,
              timer,
              label: set?.label ?? last?.label,
            };
      latestRest.current = next;
      setSavedRest(next);
      // Failing only means a restart forgets this rest, not worth an alert mid-set.
      saveRest(next).catch(() => {});
    },
    [],
  );
  // Stop and "+1 min" on the notification, also from while the app was closed.
  useEffect(() => {
    if (!restLoaded) return;
    const apply = () => {
      const change = readRestChange();
      if (!change) return;
      const next = applyRestChange(latestRest.current, change);
      latestRest.current = next;
      setSavedRest(next);
      // Only once it's saved, or a restart in between would bring the old rest back.
      saveRest(next).then(
        () => acknowledgeRestChange(change),
        () => {},
      );
    };
    apply();
    return onRestChange(apply);
  }, [restLoaded]);
  const endRestOf = useCallback(
    (setId: Uuid) => {
      const current = latestRest.current;
      if (current?.setId === setId) setRest(current.workoutId, null);
    },
    [setRest],
  );
  const passRestOn = useCallback(
    (setId: Uuid, to: Uuid) => {
      const current = latestRest.current;
      if (current?.setId === setId)
        setRest(current.workoutId, current.timer, { id: to });
    },
    [setRest],
  );
  const setStopwatch = useCallback((next: Stopwatch | null) => {
    setSavedStopwatch(next);
    // Failing only means a restart forgets this time, not worth an alert mid-set.
    saveStopwatch(next).catch(() => {});
  }, []);
  const setRestDirection = useCallback((d: RestDirection) => {
    setSavedDirection(d);
    saveRestDirection(d).catch((e: unknown) =>
      notify("Couldn't save the rest timer setting", String(e)),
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
      if (!next.on && latestRest.current)
        setRest(latestRest.current.workoutId, null);
      saveRestSettings(next).catch((e: unknown) =>
        notify("Couldn't save the rest timer setting", String(e)),
      );
    },
    [setRest],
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
    if (!latestSettings.current?.on && latestRest.current)
      setRest(latestRest.current.workoutId, null);
  }, [restLoaded, setRest, changeSettings]);
  // Until they're read, the notification keeps the ones it has. Only on a change of these four, because it ends a ring.
  const { sound, vibration, longVibration, keepRinging } = restSettings;
  useEffect(() => {
    if (restLoaded)
      setRestAlerts({ sound, vibration, longVibration, keepRinging });
  }, [restLoaded, sound, vibration, longVibration, keepRinging]);

  const refresh = useCallback(
    () =>
      app.store
        .read((db) => readActiveWorkout(db, app.ownerId))
        .then(
          (v) =>
            setWorkout(
              v && {
                id: v.id,
                title: v.title,
                startedAt: v.startedAt,
                openSetIds: new Set(
                  v.entries.flatMap((e) =>
                    e.sets
                      .filter((s) => s.completedAt === null)
                      .map((s) => s.id),
                  ),
                ),
              },
            ),
          notifyLoadError,
        ),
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
  // A workout that ended, here or on another device, takes its rest with it,
  // even when the same sync brought the next one.
  const rest =
    savedRest && savedRest.workoutId === workout?.id ? savedRest.timer : null;
  const restSetId = rest ? (savedRest?.setId ?? null) : null;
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
      refresh,
      rest,
      restSetId,
      setRest,
      endRestOf,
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
      refresh,
      rest,
      restSetId,
      setRest,
      endRestOf,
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
      {children}
      {/* Until both are read, a rest from before a restart keeps its alarm. */}
      {restLoaded && workout !== undefined && (
        <RestAlerts
          timer={rest}
          direction={restDirection}
          label={savedRest?.label ?? ""}
          haptics={restSettings.vibration}
          keepScreenOn={restSettings.keepScreenOn}
        />
      )}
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
 * Keeps the lock-screen notification and its alarm on this timer, on any screen,
 * and plays one haptic per phase change while the app is in front. When it isn't,
 * the alarm alerts instead. A new or adjusted timer, or a new direction, only
 * moves the notification and the alarm. Its own element, so the 250 ms tick
 * re-renders nothing else.
 *
 * Unmounting leaves both alone, because closing the app mustn't end the rest.
 * Signing out ends it in AppStoreProvider.
 */
function RestAlerts({
  timer,
  direction,
  label,
  haptics,
  keepScreenOn,
}: {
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
  const phase = timer ? restState(timer, Date.now()).phase : undefined;

  const inFrontSince = useInFrontSince();

  // Undefined until the first run, which also clears what an ended rest left on the lock screen.
  const shown = useRef<
    | { timer: RestTimer; phase: RestPhase; direction: RestDirection }
    | null
    | undefined
  >(undefined);
  useEffect(() => {
    if (!timer || !phase) {
      if (shown.current !== null) hideRestNotification();
      shown.current = null;
      return;
    }
    const prev = shown.current;
    const phaseChanged = prev?.timer === timer && prev.phase !== phase;
    if (prev?.timer === timer && !phaseChanged && prev.direction === direction)
      return;
    // Something else re-rendered this in the background. The alarm announces the phase, maybe late.
    if (phaseChanged && inFrontSince.current === Number.POSITIVE_INFINITY)
      return;
    const changedAt =
      phase === "ready" ? timer.endsAt : timer.endsAt + timer.readyMs;
    const began = phaseChanged && changedAt >= inFrontSince.current;
    shown.current = { timer, phase, direction };
    const vibrates = showRestNotification(timer, direction, label, began);
    if (began && haptics && !vibrates) Haptic.phase();
  }, [timer, phase, direction, label, haptics, inFrontSince]);
  // Coming back ends an alert that still rings, and sets the alarm again in case it may be exact now.
  useEffect(() => {
    if (!timer) return;
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active")
        showRestNotification(timer, direction, label, false);
    });
    return () => sub.remove();
  }, [timer, direction, label]);
  // Over has no end, so there the screen may turn off.
  return keepScreenOn && phase && phase !== "over" ? <ScreenOn /> : null;
}

/** Keeps the screen on while it's mounted. */
function ScreenOn() {
  // Browsers without a wake lock can't release one either.
  useKeepAwake("rest", { suppressDeactivateWarnings: true });
  return null;
}
