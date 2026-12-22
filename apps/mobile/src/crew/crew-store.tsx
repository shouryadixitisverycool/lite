// Who is in the crew, what they look like, how warm they are. One read shared
// by every screen, from local rows only.
import {
  type FriendsOverview,
  type IncomingReaction,
  readFriendsOverview,
  readIncomingReactions,
  type Uuid,
} from "@lite/core";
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
import { beginFriendsRead, useHiddenFriends } from "@/friends/actions";
import { notify } from "@/settings/confirm";
import { castCrew, type Person } from "@/stage/people";
import { COLD, type Heat, readCrewHeat } from "./heat";
import { useWorkout } from "./workout-store";

/** "Training now" lapses and minutes pass, so re-read this often while open. */
const CLOCK_MS = 30_000;

export interface Crew {
  ready: boolean;
  me: Person;
  /** How a person looks. Someone who isn't a friend any more gets a neutral stand-in. */
  personOf(id: Uuid): Person;
  heatOf(id: Uuid): Heat;
  /** Friends in the server's order, without anyone just removed. */
  friends: FriendsOverview["friends"];
  overview: FriendsOverview | null;
  /** Friends' reactions to your records, newest first. */
  reactions: IncomingReaction[];
  /** Server time at the last read. */
  nowMs: number;
  refresh(): Promise<void>;
}
const CrewContext = createContext<Crew | null>(null);

export function useCrew(): Crew {
  const crew = use(CrewContext);
  if (!crew) throw new Error("useCrew outside CrewProvider");
  return crew;
}

interface Loaded {
  overview: FriendsOverview;
  reactions: IncomingReaction[];
  heat: Map<Uuid, Heat>;
  nowMs: number;
}

export function CrewProvider({ children }: { children: ReactNode }) {
  const app = useAppStore();
  const hidden = useHiddenFriends();
  const { view } = useWorkout();
  const [data, setData] = useState<Loaded | null>(null);
  const failing = useRef(false);
  const ticket = useRef(0);
  const refresh = useCallback(() => {
    const device = Date.now();
    const mine = ++ticket.current;
    const landed = beginFriendsRead(app.sync);
    return app.store
      .read(async (db) => {
        const overview = await readFriendsOverview(db, { nowMs: device });
        const nowMs = device + overview.serverClockOffsetMs;
        const live = overview.friends.flatMap((f) =>
          f.activity.kind === "training_now" ? [f.activity.workout.id] : [],
        );
        return {
          overview,
          nowMs,
          reactions: await readIncomingReactions(db, { ownerId: app.ownerId }),
          heat: await readCrewHeat(db, {
            nowMs,
            selfId: app.ownerId,
            liveWorkoutIds: new Set(live),
          }),
        };
      })
      .then(
        (read) => {
          if (mine !== ticket.current) return;
          failing.current = false;
          setData(read);
          landed();
        },
        (e: unknown) => {
          if (failing.current || mine !== ticket.current) return;
          failing.current = true;
          notify("Couldn't load your crew", String(e));
        },
      );
  }, [app]);
  // Your own sets change your own body, so a changed workout re-reads too.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the view is the trigger
  useEffect(() => {
    void refresh();
  }, [refresh, view]);
  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | null = null;
    const start = () => {
      timer ??= setInterval(() => void refresh(), CLOCK_MS);
    };
    const stop = () => {
      if (timer !== null) clearInterval(timer);
      timer = null;
    };
    if (AppState.currentState !== "background") start();
    const sub = AppState.addEventListener("change", (s) => {
      if (s !== "active") return stop();
      void refresh();
      start();
    });
    // Every cycle, not only ones with rows: a new friend counts no rows.
    const off = app.sync.engine.subscribe((e) => {
      if (e.type === "cycle_succeeded") void refresh();
    });
    return () => {
      stop();
      sub.remove();
      off();
    };
  }, [app, refresh]);

  const value = useMemo<Crew>(() => {
    const all = data?.overview.friends ?? [];
    // Colours come from everyone, hidden or not, so nobody changes colour when someone leaves.
    const cast = castCrew(
      app.ownerId,
      all.map((f) => f.owner.userId),
    );
    const me = cast.get(app.ownerId) as Person;
    return {
      ready: data !== null,
      me,
      personOf: (id) => cast.get(id) ?? (castCrew(id, []).get(id) as Person),
      heatOf: (id) => data?.heat.get(id) ?? COLD,
      friends: all.filter((f) => !hidden.has(f.owner.userId)),
      overview: data?.overview ?? null,
      reactions: (data?.reactions ?? []).filter(
        (r) => !hidden.has(r.reactorId),
      ),
      nowMs: data?.nowMs ?? Date.now(),
      refresh,
    };
  }, [app.ownerId, data, hidden, refresh]);
  return <CrewContext value={value}>{children}</CrewContext>;
}
