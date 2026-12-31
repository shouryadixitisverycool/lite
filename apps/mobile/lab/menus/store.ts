// A made-up workout for the menu experiments. It lives outside the versions, so flipping between them keeps it.
import { useSyncExternalStore } from "react";
import { countLabel } from "@/friends/stats";
import { Haptic } from "@/ui/haptic";
import { confirmAction } from "@/ui/question";

export function makeStore<T extends object>(first: T) {
  let state = first;
  const listeners = new Set<() => void>();
  const get = () => state;
  const set = (change: Partial<T>) => {
    state = { ...state, ...change };
    for (const listener of listeners) listener();
  };
  const use = () =>
    useSyncExternalStore((listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    }, get);
  return { get, set, use };
}

export interface MadeUpSet {
  kg: number;
  reps: number;
  done: boolean;
}
export interface Lift {
  id: string;
  name: string;
  about: string;
  sets: MadeUpSet[];
  /** Seconds. Null is the default rest, and 0 is off. */
  rest: number | null;
  /** The note that stays with the exercise, and the one for today. */
  always: string;
  today: string;
}

export const DEFAULT_REST = 90;

const lift = (
  id: string,
  name: string,
  about: string,
  kg: number,
  reps: number[],
  done: number,
): Lift => ({
  id,
  name,
  about,
  sets: reps.map((r, i) => ({ kg, reps: r, done: i < done })),
  rest: null,
  always: "",
  today: "",
});

const SPARE = [
  lift("press", "Leg Press", "Quads", 180, [12, 10, 10], 0),
  lift("lunge", "Walking Lunge", "Quads", 40, [12, 12], 0),
  lift("hip", "Hip Thrust", "Glutes", 100, [10, 10, 8], 0),
];

export const workout = makeStore({
  title: "Legs",
  /** Which exercise is open. */
  open: "rdl",
  lifts: [
    {
      ...lift("squat", "Barbell Squat", "Quads", 115, [6, 6, 5], 3),
      rest: 180,
    },
    lift("rdl", "Romanian Deadlift", "Hamstrings", 95, [8, 8, 8], 1),
    lift("curl", "Lying Leg Curls", "Hamstrings", 45, [12, 12], 0),
    lift("calf", "Standing Calf Raises", "Calves", 80, [15, 15, 12], 0),
    lift("plank", "Weighted Plank", "Abs", 10, [1, 1], 0),
  ],
  notes: "",
  isPrivate: false,
  friends: ["Jun", "Mira"],
});

const { get, set } = workout;

export const editLift = (id: string, change: Partial<Lift>) =>
  set({
    lifts: get().lifts.map((l) => (l.id === id ? { ...l, ...change } : l)),
  });

export function moveLift(id: string, to: number) {
  const lifts = [...get().lifts];
  const from = lifts.findIndex((l) => l.id === id);
  const [moved] = lifts.splice(from, 1);
  if (!moved || to < 0 || to > lifts.length) return;
  lifts.splice(to, 0, moved);
  set({ lifts });
}

const drop = (id: string) => {
  const lifts = get().lifts.filter((l) => l.id !== id);
  set({ lifts, open: lifts[0]?.id ?? "" });
};

/** As in the app: it asks only when you logged something. */
export async function removeLift(l: Lift): Promise<void> {
  const done = l.sets.filter((s) => s.done).length;
  const ok =
    done === 0 ||
    (await confirmAction({
      title: `Remove ${l.name}?`,
      message: `Its ${countLabel(done, "logged set")} will be deleted.`,
      confirm: "Remove",
      destructive: true,
    }));
  if (ok) drop(l.id);
}

/** The app opens its list of exercises. Here the next made-up one comes in. */
export function addLift(): void {
  const { lifts } = get();
  const next = SPARE.find((s) => !lifts.some((l) => l.id === s.id));
  if (!next) {
    Haptic.reject();
    return;
  }
  Haptic.confirm();
  set({ lifts: [...lifts, next], open: next.id });
}

export const countSets = (lifts: Lift[]) => {
  const all = lifts.flatMap((l) => l.sets);
  return { done: all.filter((s) => s.done).length, total: all.length };
};

const START = get();
export async function discard(): Promise<void> {
  const { done } = countSets(get().lifts);
  const ok = await confirmAction({
    title: "Discard workout?",
    ...(done > 0 && {
      message: `This deletes its ${countLabel(done, "logged set")} for good.`,
    }),
    confirm: "Discard",
    destructive: true,
  });
  // It starts over, so you can keep trying the menu.
  if (ok) set(START);
}
