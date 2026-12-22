import {
  type RestDirection,
  type RestPhase,
  type RestTimer,
  restState,
  type Uuid,
} from "@lite/core";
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
import { useAppStore } from "@/data/app-store";
import { notify } from "@/settings/confirm";
import { cycleChangedRows } from "@/sync/sync-loop";
import { Haptic } from "@/ui/haptic";
import {
  hideRestNotification,
  showRestNotification,
} from "@/ui/rest-notification";
import { readActiveWorkout } from "./read-workout";
import { loadRestDirection, saveRestDirection } from "./rest-direction";

/** What the app outside the workout screen needs to know about the open workout. */
export interface RunningWorkout {
  id: Uuid;
  title: string;
  startedAt: string;
}

interface ActiveWorkoutState {
  /** Undefined until the first read lands. */
  workout: RunningWorkout | null | undefined;
  refresh(): Promise<void>;
  /** The rest timer lives here, so it keeps counting while you're off the workout screen. */
  rest: RestTimer | null;
  setRest(timer: RestTimer | null): void;
  /** Which way every rest time counts, from Settings. */
  restDirection: RestDirection;
  setRestDirection(direction: RestDirection): void;
  /** True while the workout screen is on the stack, so the bar pops back to it instead of pushing a second one. */
  screenOnStack: { current: boolean };
}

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
  const { screenOnStack } = useActiveWorkout();
  return useCallback(
    () =>
      screenOnStack.current
        ? router.dismissTo("/workout")
        : router.push("/workout"),
    [router, screenOnStack],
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
  // shortcut: the rest timer lives in memory, so restarting the app drops it. Persist endsAt if that matters on a phone.
  const [rest, setRest] = useState<RestTimer | null>(null);
  // Null until read. A choice made before the read lands wins over it.
  const [savedDirection, setSavedDirection] = useState<RestDirection | null>(
    null,
  );
  const restDirection = savedDirection ?? "down";
  useEffect(() => {
    loadRestDirection().then(
      (d) => setSavedDirection((current) => current ?? d),
      () => {}, // Unreadable: it counts down, as by default.
    );
  }, []);
  const setRestDirection = useCallback((d: RestDirection) => {
    setSavedDirection(d);
    saveRestDirection(d).catch((e: unknown) =>
      notify("Couldn't save the rest timer setting", String(e)),
    );
  }, []);
  const screenOnStack = useRef(false);

  const refresh = useCallback(
    () =>
      app.store
        .read((db) => readActiveWorkout(db, app.ownerId))
        .then(
          (v) =>
            setWorkout(
              v && { id: v.id, title: v.title, startedAt: v.startedAt },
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
  const workoutId = workout?.id;
  useEffect(() => {
    if (workoutId) return () => setRest(null);
  }, [workoutId]);

  const value = useMemo(
    () => ({
      workout,
      refresh,
      rest,
      setRest,
      restDirection,
      setRestDirection,
      screenOnStack,
    }),
    [workout, refresh, rest, restDirection, setRestDirection],
  );
  return (
    <Context.Provider value={value}>
      {children}
      <RestAlerts timer={rest} direction={restDirection} />
    </Context.Provider>
  );
}

/**
 * Plays one haptic per phase change of the same timer and keeps the lock-screen
 * notification on the current phase, on any screen. A new or adjusted timer, or
 * a new direction, only reposts the notification. Its own element, so the
 * 250 ms tick re-renders nothing else.
 */
function RestAlerts({
  timer,
  direction,
}: {
  timer: RestTimer | null;
  direction: RestDirection;
}) {
  const [, tick] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    if (!timer) return;
    const id = setInterval(tick, 250);
    return () => clearInterval(id);
  }, [timer]);
  const phase = timer ? restState(timer, Date.now()).phase : undefined;

  const shown = useRef<{
    timer: RestTimer;
    phase: RestPhase;
    direction: RestDirection;
  } | null>(null);
  useEffect(() => {
    if (!timer || !phase) {
      if (shown.current) hideRestNotification();
      shown.current = null;
      return;
    }
    const prev = shown.current;
    const phaseChanged = prev?.timer === timer && prev.phase !== phase;
    if (prev?.timer === timer && !phaseChanged && prev.direction === direction)
      return;
    if (phaseChanged) Haptic.phase();
    shown.current = { timer, phase, direction };
    showRestNotification(timer, phase, direction);
  }, [timer, phase, direction]);
  // The timer lives in memory, so a notification still up at mount was left by a killed app.
  useEffect(() => {
    hideRestNotification();
    return hideRestNotification;
  }, []);
  return null;
}
