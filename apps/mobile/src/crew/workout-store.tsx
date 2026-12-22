// Your running workout, known everywhere. Leaving the workout screen doesn't
// leave the workout: your body in the crew keeps lifting, and every other
// screen has a way straight back.
import { usePathname } from "expo-router";
import {
  createContext,
  type ReactNode,
  use,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useAppStore } from "@/data/app-store";
import { notify } from "@/settings/confirm";
import { cycleChangedRows } from "@/sync/sync-loop";
import { readActiveWorkout, type WorkoutView } from "@/workout/read-workout";
import { rest } from "./rest";

interface WorkoutStore {
  /** Undefined until the first read lands, null when you're not training. */
  view: WorkoutView | null | undefined;
  refresh(): Promise<void>;
}
const WorkoutContext = createContext<WorkoutStore>({
  view: undefined,
  refresh: async () => {},
});

export const useWorkout = () => use(WorkoutContext);

/** Whether this run of the app has shown the running workout yet. Home opens it once. */
export const sent = { toWorkout: false };

export function WorkoutProvider({ children }: { children: ReactNode }) {
  const app = useAppStore();
  const path = usePathname();
  const [view, setView] = useState<WorkoutView | null | undefined>(undefined);
  const ticket = useRef(0);
  const refresh = useCallback(() => {
    const mine = ++ticket.current;
    return app.store
      .read((db) => readActiveWorkout(db, app.ownerId))
      .then(
        (v) => {
          if (mine !== ticket.current) return;
          // Finished or discarded here or on another phone: nothing to rest for.
          if (v === null) rest.stop();
          setView(v);
        },
        (e: unknown) => notify("Couldn't load your workout", String(e)),
      );
  }, [app]);
  // Every move between screens re-reads: a routine, a copy or the picker may have changed it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the path is the trigger
  useEffect(() => {
    void refresh();
  }, [refresh, path]);
  useEffect(
    () =>
      app.sync.engine.subscribe((e) => {
        if (cycleChangedRows(e)) void refresh();
      }),
    [app, refresh],
  );
  const value = useMemo(() => ({ view, refresh }), [view, refresh]);
  return <WorkoutContext value={value}>{children}</WorkoutContext>;
}
