import {
  type ExerciseItem,
  type PrKind,
  resolveExercise,
  restSecondsAfter,
  type SetType,
  type SyncStoreTx,
  type Uuid,
} from "@lite/core";
import { usePathname, useRouter } from "expo-router";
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
import { AppState } from "react-native";
import { useAppStore } from "@/data/app-store";
import { writeLocal } from "@/data/write";
import { readExerciseCatalog } from "@/exercises/data";
import { countLabel } from "@/friends/stats";
import type { ReadFailure } from "@/friends/use-focused-read";
import { moveEntry } from "@/history/logic";
import { confirmAction, notify } from "@/settings/confirm";
import { type MuscleGroup, muscleGroup } from "@/space/muscles";
import { cycleChangedRows } from "@/sync/sync-loop";
import { Haptic } from "@/ui/haptic";
import { type Drafts, useDrafts } from "./components";
import { cleanNotes, workoutEdits } from "./edits";
import { hintFor, progress, setLabels, type WeightReps } from "./logic";
import {
  type EntryView,
  readActiveWorkout,
  type SetRow,
  type WorkoutView,
} from "./read-workout";
import { type RestTimer, startRest, useRestSignals } from "./rest";
import { WorkoutFinishedError } from "./set-actions";

const now = () => new Date().toISOString();

/** How long a new record stays up. */
const PR_MS = 6_000;

type Write = (fn: (tx: SyncStoreTx) => Promise<unknown>) => Promise<boolean>;

/** A set as the screen shows it: what's saved, with this moment's taps on top. */
export interface LiveSet extends SetRow {
  done: boolean;
  label: string;
  /** Last time's numbers for this set. */
  hint: WeightReps | null;
  /**
   * What logging it now would log: what's entered, else last time's, else the
   * set before it, for a set last time didn't have.
   */
  plan: WeightReps;
}

export interface LiveEntry extends Omit<EntryView, "sets"> {
  name: string;
  exercise: ExerciseItem | null;
  group: MuscleGroup;
  sets: LiveSet[];
}

export interface PrMoment {
  setId: Uuid;
  exerciseId: Uuid;
  kinds: PrKind[];
  seq: number;
}

export interface Session {
  view: WorkoutView;
  entries: LiveEntry[];
  /** Every set in order, for stepping and scrubbing. */
  flat: { set: LiveSet; entry: LiveEntry }[];
  /** The set in your hands. Null when the workout has none. */
  current: { set: LiveSet; entry: LiveEntry; index: number } | null;
  focus: (setId: Uuid) => void;
  done: number;
  total: number;
  volumeG: number;
  pr: PrMoment | null;
  clearPr: () => void;
  drafts: Drafts;
  complete: (setId: Uuid) => void;
  uncomplete: (setId: Uuid) => void;
  setWeight: (set: LiveSet, weightG: number) => void;
  setReps: (set: LiveSet, reps: number) => void;
  setType: (setId: Uuid, type: SetType) => void;
  addSet: (entryId: Uuid) => void;
  deleteSet: (set: LiveSet) => void;
  move: (entryId: Uuid, by: -1 | 1) => void;
  removeEntry: (entry: LiveEntry) => void;
  setRestLength: (entryId: Uuid, seconds: number | null) => void;
  saveTitle: (title: string) => Promise<boolean>;
  saveNotes: (text: string) => Promise<boolean>;
  saveEntryNotes: (entryId: Uuid, text: string) => Promise<boolean>;
  finish: () => void;
  discard: () => void;
}

interface Active {
  /** Undefined until the first read. Null when you're not training. */
  session: Session | null | undefined;
  /** Set while the first read keeps failing. */
  failure: ReadFailure | null;
  refresh: () => Promise<void>;
  start: () => Promise<void>;
  rest: RestTimer | null;
  setRest: (timer: RestTimer | null) => void;
}

const ActiveContext = createContext<Active | null>(null);

/**
 * The open workout and its rest timer. Mounted above the router, so both keep
 * going while you look at anything else.
 */
export function ActiveWorkoutProvider({ children }: { children: ReactNode }) {
  const app = useAppStore();
  const [view, setView] = useState<WorkoutView | null | undefined>(undefined);
  const [customRows, setCustomRows] = useState<
    Awaited<ReturnType<typeof readExerciseCatalog>>["custom"]
  >([]);
  const [rest, setRest] = useState<RestTimer | null>(null);
  const [failure, setFailure] = useState<ReadFailure | null>(null);
  const landed = useRef(false);
  const starting = useRef(false);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  useRestSignals(rest);

  const refresh = useCallback(
    () =>
      app.store
        .read(async (db) => ({
          view: await readActiveWorkout(db, app.ownerId),
          // With the workout, so a custom exercise never flashes as unknown.
          custom: (await readExerciseCatalog(db, app.ownerId)).custom,
        }))
        .then(
          (r) => {
            if (!live.current) return;
            landed.current = true;
            setFailure(null);
            setCustomRows(r.custom);
            setView(r.view);
          },
          (e: unknown) => {
            if (!live.current) return;
            const title = "Couldn't load your workout";
            // With nothing on screen yet, the page itself says so and offers another try.
            if (landed.current) notify(title, String(e));
            else setFailure({ title, detail: String(e) });
          },
        ),
    [app],
  );
  useEffect(() => {
    void refresh();
    const unsubscribe = app.sync.engine.subscribe((e) => {
      // The write path already re-read its own change.
      if (cycleChangedRows(e)) void refresh();
    });
    const sub = AppState.addEventListener("change", (s) => {
      if (s === "active") void refresh();
    });
    return () => {
      unsubscribe();
      sub.remove();
    };
  }, [app, refresh]);

  const start = useCallback(async () => {
    // A second tap before the re-read must not start a second write.
    if (starting.current) return;
    starting.current = true;
    try {
      await writeLocal(app, (tx) =>
        app.actions.startWorkout(tx, app.ownerId, app.newId(), now()),
      );
      Haptic.land();
      await refresh();
    } catch (e) {
      notify("Couldn't start workout", String(e));
    } finally {
      starting.current = false;
    }
  }, [app, refresh]);

  const session = useSession(view ?? null, customRows, refresh, setRest);
  const value = useMemo(
    () => ({
      session: view === undefined ? undefined : session,
      failure,
      refresh,
      start,
      rest,
      setRest,
    }),
    [view, session, failure, refresh, start, rest],
  );
  return <ActiveContext value={value}>{children}</ActiveContext>;
}

export function useActive(): Active {
  const v = use(ActiveContext);
  if (!v) throw new Error("useActive outside ActiveWorkoutProvider");
  return v;
}

interface Pending {
  done?: boolean;
  weightG?: number;
  reps?: number;
}

function withPlans(
  entry: EntryView,
  labels: readonly string[],
  pending: ReadonlyMap<Uuid, Pending>,
): LiveSet[] {
  const out: LiveSet[] = [];
  for (const [i, s] of entry.sets.entries()) {
    const p = pending.get(s.id);
    const hint = hintFor(i, entry.lastTime);
    const weightG = p?.weightG ?? s.weightG;
    const reps = p?.reps ?? s.reps;
    const before = out[i - 1];
    // A warm-up's weight isn't a plan for a working set.
    const carry = before?.type === s.type ? before.plan : null;
    out.push({
      ...s,
      weightG,
      reps,
      done: p?.done ?? s.completedAt !== null,
      label: labels[i] ?? "",
      hint,
      plan: {
        weightG: weightG ?? hint?.weightG ?? carry?.weightG ?? null,
        reps: reps ?? hint?.reps ?? carry?.reps ?? null,
      },
    });
  }
  return out;
}

/** Everything you can do to the open workout. Taps show at once and the save follows. */
function useSession(
  view: WorkoutView | null,
  custom: Parameters<typeof resolveExercise>[1] & object,
  refresh: () => Promise<void>,
  setRest: (timer: RestTimer | null) => void,
): Session | null {
  const app = useAppStore();
  const router = useRouter();
  const path = useRef("");
  path.current = usePathname();
  const edits = useMemo(() => workoutEdits(app), [app]);
  const drafts = useDrafts();
  const [pending, setPending] = useState<ReadonlyMap<Uuid, Pending>>(new Map());
  const [focused, setFocused] = useState<Uuid | null>(null);
  const [pr, setPr] = useState<PrMoment | null>(null);
  const prSeq = useRef(0);
  const finishing = useRef<Uuid | null>(null);
  const busy = useRef(new Set<Uuid>());
  const saving = useRef(new Map<Uuid, number>());

  /** Shows `p` until the last save on this set lands, then the saved row takes over. */
  const patch = useCallback((id: Uuid, p: Pending | null) => {
    const left = (saving.current.get(id) ?? 0) + (p === null ? -1 : 1);
    saving.current.set(id, left);
    if (p === null && left > 0) return;
    setPending((m) => {
      const next = new Map(m);
      if (p === null) next.delete(id);
      else next.set(id, { ...next.get(id), ...p });
      return next;
    });
  }, []);

  // One store transaction, then sync, then a re-read. False if the save failed.
  const write: Write = useCallback(
    (fn) =>
      app.store
        .transaction(fn)
        .then(() => app.sync.trigger("local_write"))
        .then(refresh)
        .then(
          () => true,
          (e: unknown) => {
            // A tap queued behind Finish. The finish already re-read the screen.
            if (e instanceof WorkoutFinishedError) return false;
            notify("Couldn't save", String(e));
            return false;
          },
        ),
    [app, refresh],
  );

  const entries = useMemo<LiveEntry[]>(
    () =>
      (view?.entries ?? []).map((e) => {
        const exercise = resolveExercise(e.exerciseId, custom);
        const labels = setLabels(e.sets.map((s) => s.type));
        return {
          ...e,
          exercise,
          name: exercise?.name ?? "Unknown exercise",
          group: muscleGroup(exercise?.primaryMuscles),
          sets: withPlans(e, labels, pending),
        };
      }),
    [view, custom, pending],
  );

  // The PR moment ends for good once its set is undone or loses the record,
  // so a pull that completes it again never celebrates twice.
  useEffect(() => {
    if (!pr) return;
    const row = view?.entries
      .flatMap((e) => e.sets)
      .find((s) => s.id === pr.setId);
    if (!row || row.completedAt === null || row.prKinds.length === 0)
      setPr(null);
  }, [pr, view]);

  // Discarding drops unsaved text. The fields unmount after the workout is
  // gone, so saving starts again with the next workout, not before.
  const openId = view?.id;
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the workout changes
  useEffect(() => drafts.keep(), [openId, drafts]);

  // A rest belongs to its workout, also when another device ends that workout.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the workout changes
  useEffect(() => setRest(null), [openId, setRest]);
  // The set the running rest came from.
  const restFor = useRef<Uuid | null>(null);

  // An exercise added after the last set: on to it, off the finished one.
  const seen = useRef<{ id: Uuid; entries: Set<Uuid> } | null>(null);
  useEffect(() => {
    const before = seen.current;
    seen.current = view && {
      id: view.id,
      entries: new Set(view.entries.map((e) => e.id)),
    };
    if (!view || before?.id !== view.id) return;
    if (view.entries.every((e) => before.entries.has(e.id))) return;
    setFocused((f) => {
      const row = view.entries.flatMap((e) => e.sets).find((s) => s.id === f);
      return row?.completedAt ? null : f;
    });
  }, [view]);

  // Then it gets out of the way of the next set.
  useEffect(() => {
    if (!pr) return;
    const t = setTimeout(() => setPr(null), PR_MS);
    return () => clearTimeout(t);
  }, [pr]);

  return useMemo<Session | null>(() => {
    if (!view) return null;
    const workoutId = view.id;
    const flat = entries.flatMap((entry) =>
      entry.sets.map((set) => ({ set, entry })),
    );
    const firstOpen = flat.findIndex((f) => !f.set.done);
    const at = flat.findIndex((f) => f.set.id === focused);
    const index = at >= 0 ? at : firstOpen >= 0 ? firstOpen : flat.length - 1;
    const here = flat[index];
    const p = progress(view.entries);
    const doneCount = flat.filter((f) => f.set.done).length;

    const goOn = (setId: Uuid) => {
      const i = flat.findIndex((f) => f.set.id === setId);
      const after = flat.findIndex((f, n) => n > i && !f.set.done);
      const wrap = flat.findIndex((f, n) => n !== i && !f.set.done);
      const next = flat[after >= 0 ? after : wrap];
      setFocused(next ? next.set.id : setId);
    };

    const discardNow = () => {
      // The title and note edits go with the workout.
      drafts.drop();
      void write((tx) => edits.discard(tx, workoutId)).then((saved) => {
        // Still here, so later edits save as usual.
        if (!saved) return drafts.keep();
        setRest(null);
        setPr(null);
        setFocused(null);
      });
    };

    return {
      view,
      entries,
      flat,
      current: here ? { ...here, index } : null,
      focus: setFocused,
      done: doneCount,
      total: flat.length,
      volumeG: flat.reduce(
        (sum, { set: s }) =>
          s.done && (s.weightG ?? 0) > 0 && (s.reps ?? 0) > 0
            ? sum + (s.weightG ?? 0) * (s.reps ?? 0)
            : sum,
        0,
      ),
      pr,
      clearPr: () => setPr(null),
      drafts,

      complete(setId) {
        const found = flat.find((f) => f.set.id === setId);
        // One write per set at a time, so a quick second throw neither undoes
        // the set nor restarts the rest.
        if (!found || found.set.done || busy.current.has(setId)) return;
        busy.current.add(setId);
        const { set, entry } = found;
        Haptic.toss();
        // On screen now. Saving, the record check and sync all come after.
        patch(setId, {
          done: true,
          ...(set.plan.weightG !== null && { weightG: set.plan.weightG }),
          ...(set.plan.reps !== null && { reps: set.plan.reps }),
        });
        goOn(setId);
        const seconds = restSecondsAfter(
          entry.sets.map((s) => s.type),
          entry.sets.findIndex((s) => s.id === setId),
          entry.restSeconds,
        );
        setRest(seconds === null ? null : startRest(Date.now(), seconds));
        restFor.current = setId;
        const out: { earned: PrKind[] | null } = { earned: null };
        void write(async (tx) => {
          // Core fills last time's numbers itself. Ones carried from the set
          // before are only this screen's idea, so they're written first.
          const { plan, hint } = set;
          if (
            set.weightG === null &&
            hint?.weightG == null &&
            plan.weightG !== null
          )
            await app.actions.setWeight(tx, setId, plan.weightG);
          if (set.reps === null && hint?.reps == null && plan.reps !== null)
            await app.actions.addReps(tx, setId, plan.reps, 0);
          out.earned = await app.actions.completeSet(tx, setId, now());
        }).then((saved) => {
          busy.current.delete(setId);
          patch(setId, null);
          if (!saved) {
            Haptic.wall();
            setRest(null);
            setFocused(setId);
            return;
          }
          if (!out.earned?.length) return;
          Haptic.success();
          prSeq.current += 1;
          setPr({
            setId,
            exerciseId: entry.exerciseId,
            kinds: out.earned,
            seq: prSeq.current,
          });
        });
      },

      uncomplete(setId) {
        if (busy.current.has(setId)) return;
        busy.current.add(setId);
        Haptic.lift();
        patch(setId, { done: false });
        setFocused(setId);
        // Its rest goes with it. A rest from an earlier set keeps counting.
        if (restFor.current === setId) setRest(null);
        void write((tx) => app.actions.uncompleteSet(tx, setId)).then(() => {
          busy.current.delete(setId);
          patch(setId, null);
        });
      },

      setWeight(set, weightG) {
        if (weightG === set.weightG) return;
        patch(set.id, { weightG });
        void write((tx) => app.actions.setWeight(tx, set.id, weightG)).then(
          () => patch(set.id, null),
        );
      },

      setReps(set, reps) {
        const base = set.reps ?? 0;
        if (reps === set.reps) return;
        patch(set.id, { reps });
        void write((tx) =>
          app.actions.addReps(tx, set.id, reps - base, base),
        ).then(() => patch(set.id, null));
      },

      setType: (setId, type) =>
        void write((tx) => edits.setType(tx, setId, type)),

      addSet(entryId) {
        const id = app.newId();
        Haptic.lift();
        void write((tx) => app.actions.addSet(tx, entryId, id)).then(
          (ok) => ok && setFocused(id),
        );
      },

      deleteSet(set) {
        void write((tx) => edits.deleteSet(tx, set.id)).then((ok) => {
          if (ok) setFocused((f) => (f === set.id ? null : f));
        });
      },

      move(entryId, by) {
        const next = moveEntry(
          view.entries.map((e) => e.id),
          entryId,
          by,
        );
        if (!next) return Haptic.wall();
        Haptic.click();
        void write((tx) => edits.reorder(tx, workoutId, next));
      },

      removeEntry: (entry) =>
        void write((tx) => edits.removeEntry(tx, entry.id)),

      setRestLength: (entryId, restSeconds) =>
        void write((tx) => edits.entryMeta(tx, entryId, { restSeconds })),

      saveTitle: (title) => write((tx) => edits.meta(tx, workoutId, { title })),
      saveNotes: (text) =>
        write((tx) => edits.meta(tx, workoutId, { notes: cleanNotes(text) })),
      saveEntryNotes: (entryId, text) =>
        write(async (tx) => {
          // Removed while its note was still being typed: nothing to save.
          if (!(await tx.getEntry(entryId))) return;
          await edits.entryMeta(tx, entryId, { notes: cleanNotes(text) });
        }),

      finish() {
        const go = () => {
          // Set synchronously, so a second Finish before the re-read can't push the summary twice.
          if (finishing.current === workoutId) return;
          finishing.current = workoutId;
          // A title or note typed with the keyboard still up saves first.
          drafts.flush();
          void write((tx) =>
            app.actions.finishWorkout(tx, workoutId, now()),
          ).then((saved) => {
            if (!saved) {
              finishing.current = null;
              return;
            }
            setRest(null);
            setPr(null);
            setFocused(null);
            Haptic.land();
            // You went somewhere else while it saved. Don't cover that.
            if (path.current !== "/") return;
            router.push({
              pathname: "/history/[id]",
              params: { id: workoutId, fresh: "1" },
            });
          });
        };
        if (p.done === 0 && doneCount === 0) {
          void confirmAction({
            title: "Nothing logged",
            message: "Discard this workout?",
            confirm: "Discard",
            destructive: true,
          }).then((ok) => ok && discardNow());
          return;
        }
        const drop = flat.length - doneCount;
        if (drop === 0) return go();
        void confirmAction({
          title: `Finish and drop ${countLabel(drop, "set")}?`,
          message: "",
          confirm: "Finish",
        }).then((ok) => ok && go());
      },
      discard: discardNow,
    };
  }, [
    view,
    entries,
    focused,
    pr,
    drafts,
    app,
    edits,
    write,
    patch,
    router,
    setRest,
  ]);
}
