import {
  type Achievement,
  readAchievements,
  readIncomingActivity,
  readRoutine,
  readRoutines,
  readSelfHome,
  readSelfWorkoutDetail,
  type SqlDatabase,
} from "@lite/core";
import { usePathname, useRouter } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAppStore } from "@/data/app-store";
import { readExerciseCatalog } from "@/exercises/data";
import { useSelfRead } from "@/history/use-self-read";
import { useActiveWorkout } from "@/workout/active-workout";
import { readActiveWorkout } from "@/workout/read-workout";
import { doneLifts, type LiftView, plannedLifts, runningLifts } from "./lifts";
import { planOf, readFinished } from "./plan";

/** Something to train, training now, or trained today. */
export interface Session {
  kind: "running" | "today" | "done" | "next";
  /** The workout's id, or the routine's for one that hasn't started. */
  id: string;
  name: string;
  lifts: LiftView[];
  /** The next planned day, 1 for Monday. */
  weekday: number | null;
  startedMs: number | null;
}

const RECENT_READ = 10;

/** Everything Home needs for its first frame. `extra` reads more in the same go. */
export function useHome<T>(extra: (db: SqlDatabase, nowMs: number) => T) {
  const app = useAppStore();
  const router = useRouter();
  const pathname = usePathname();
  const { workout } = useActiveWorkout();
  const { ownerId } = app;

  // As the route does now: at launch, a workout that runs opens by itself.
  const launched = useRef(false);
  useEffect(() => {
    if (workout === undefined || launched.current) return;
    launched.current = true;
    if (workout && pathname === "/") router.push("/workout");
  }, [workout, router, pathname]);

  const runningId = workout?.id;
  // biome-ignore lint/correctness/useExhaustiveDependencies: a workout that starts or ends means a new read
  const read = useCallback(
    async (db: SqlDatabase, nowMs: number) => {
      const home = await readSelfHome(db, {
        ownerId,
        nowMs,
        // The whole of this month, and Monday when that was in the last one.
        calendarDays: 38,
        recentWorkoutsLimit: RECENT_READ,
      });
      const serverNow = nowMs + home.serverClockOffsetMs;
      const list = await readRoutines(db, { ownerId });
      const plan = planOf(list, await readFinished(db, ownerId), nowMs);
      const { custom } = await readExerciseCatalog(db, ownerId);
      const customs = new Map(custom.map((e) => [e.id, e]));
      const sessions: Session[] = [];

      const running = await readActiveWorkout(db, ownerId);
      const day = new Date(serverNow).toDateString();
      const recent = home.recentWorkouts.filter((w) => w.totalSets > 0);
      if (running)
        sessions.push({
          kind: "running",
          id: running.id,
          name: running.title,
          lifts: runningLifts(running, customs),
          weekday: null,
          startedMs: Date.parse(running.startedAt),
        });
      else {
        const planned = async (id: string) => {
          const r = await readRoutine(db, { ownerId, routineId: id });
          return r ? plannedLifts(r, customs) : [];
        };
        for (const r of plan.today)
          sessions.push({
            kind: "today",
            id: r.id,
            name: r.name,
            lifts: await planned(r.id),
            weekday: null,
            startedMs: null,
          });
        for (const w of recent) {
          if (new Date(w.startedAt).toDateString() !== day) continue;
          const detail = await readSelfWorkoutDetail(db, {
            ownerId,
            workoutId: w.id,
          });
          if (detail)
            sessions.push({
              kind: "done",
              id: w.id,
              name: w.title.trim() || "Workout",
              lifts: doneLifts(detail, customs),
              weekday: null,
              startedMs: Date.parse(w.startedAt),
            });
        }
        if (sessions.length === 0 && plan.next)
          sessions.push({
            kind: "next",
            id: plan.next.routine.id,
            name: plan.next.routine.name,
            lifts: await planned(plan.next.routine.id),
            weekday: plan.next.day,
            startedMs: null,
          });
      }
      return {
        home,
        recent,
        sessions,
        list,
        next: plan.next,
        customs,
        incoming: await readIncomingActivity(db, { ownerId }),
        friends:
          (
            await db.get<{ n: number }>(
              "SELECT COUNT(*) AS n FROM owners WHERE self = 0",
            )
          )?.n ?? 0,
        extra: await extra(db, nowMs),
      };
    },
    [ownerId, runningId, extra],
  );
  const { data, failure, nowMs, refresh } = useSelfRead(
    read,
    "Couldn't load home",
    { failsOnPage: true },
  );
  const serverNow = nowMs + (data?.home.serverClockOffsetMs ?? 0);
  useEffect(() => {
    if (!nowMs) return;
    const midnight = new Date(serverNow).setHours(24, 0, 0, 0);
    const t = setTimeout(refresh, midnight - serverNow);
    return () => clearTimeout(t);
  }, [nowMs, serverNow, refresh]);
  return {
    data: workout === undefined ? undefined : data,
    failure,
    serverNow,
    running: !!workout,
  };
}

export type HomeData = NonNullable<ReturnType<typeof useHome<unknown>>["data"]>;

const READ_AFTER_MS = 500;

/**
 * Your achievements, read after Home has drawn since they go through your whole
 * history. Null until then, and before the first sync is done.
 */
export function useLateAchievements(
  readKey: unknown,
): readonly Achievement[] | null {
  const { store, ownerId } = useAppStore();
  const [list, setList] = useState<readonly Achievement[] | null>(null);
  useEffect(() => {
    if (!readKey) return;
    let current = true;
    const t = setTimeout(() => {
      store
        .read(async (db) => {
          const meta = await db.get<{ done: number }>(
            "SELECT first_sync_done AS done FROM sync_meta WHERE id = 1",
          );
          return meta?.done === 1
            ? readAchievements(db, { ownerId, nowMs: Date.now() })
            : null;
        })
        .then(
          (l) => current && setList(l),
          () => {},
        );
    }, READ_AFTER_MS);
    return () => {
      current = false;
      clearTimeout(t);
    };
  }, [store, ownerId, readKey]);
  return list;
}

/** The latest one reached, across all of them, with its tier. */
export function useLatestReached(list: readonly Achievement[] | null) {
  return useMemo(
    () =>
      (list ?? [])
        .flatMap((a) => {
          const tier = a.tiers.findLast((t) => t.earned !== null);
          return tier?.earned ? [{ a, tier, at: tier.earned.earnedAt }] : [];
        })
        .sort((x, y) => Date.parse(y.at) - Date.parse(x.at)),
    [list],
  );
}
