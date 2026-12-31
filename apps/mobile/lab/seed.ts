// Made-up training for the `data` switch. Writes the rows a pull would bring, like dev-seed.ts.
import {
  createLocalWriter,
  EVEN_SET,
  LIBRARY_EXERCISES,
  recomputeAllPrs,
  type SyncStoreTx,
  type Uuid,
  type Weekday,
} from "@lite/core";
import { FAKE_FRIENDS, seedFakeFriends } from "@/friends/dev-seed";
import { REST_SETTINGS, saveRestSettings } from "@/workout/rest-settings";

const id = (n: number): Uuid =>
  `00000000-0000-7000-8000-0a${n.toString(16).padStart(10, "0")}`;
const routineId = (n: number): Uuid => id(0xff0000 + n);

const exerciseId = (name: string): Uuid => {
  const found = LIBRARY_EXERCISES.find((e) => e.name === name);
  if (!found) throw new Error(`exercise library has no ${name}`);
  return found.id;
};

/** An exercise with the kg you lift now, the kg you add in a month, and the reps of each set. A plank has seconds for reps. */
type Lift = [
  name: string,
  kg: number,
  perMonth: number,
  reps: number[],
  more?: { superset?: number; note?: string },
];

interface Plan {
  name: string;
  minutes: number;
  lifts: Lift[];
}

const PUSH: Plan = {
  name: "Push",
  minutes: 64,
  lifts: [
    ["Barbell Bench Press - Medium Grip", 82.5, 1.6, [8, 8, 6, 6]],
    ["Standing Military Press", 50, 1, [8, 8, 7]],
    ["Incline Dumbbell Press", 28, 0.8, [10, 10, 9]],
    ["Side Lateral Raise", 12, 0.3, [15, 14, 12]],
    ["Triceps Pushdown", 32.5, 0.8, [12, 12, 10]],
  ],
};
const PULL: Plan = {
  name: "Pull",
  minutes: 58,
  lifts: [
    ["Barbell Deadlift", 145, 2.5, [5, 5, 4]],
    ["Bent Over Barbell Row", 72.5, 1.4, [8, 8, 8]],
    ["Wide-Grip Lat Pulldown", 65, 1.2, [10, 10, 9]],
    ["Face Pull", 25, 0.5, [15, 15]],
    ["Barbell Curl", 35, 0.7, [10, 9, 8]],
  ],
};
const LEGS: Plan = {
  name: "Legs",
  minutes: 71,
  lifts: [
    ["Barbell Squat", 115, 2.2, [6, 6, 5, 5]],
    ["Romanian Deadlift", 95, 1.8, [8, 8, 8]],
    ["Leg Press", 180, 4, [12, 10, 10]],
    ["Lying Leg Curls", 45, 0.9, [12, 12]],
    ["Standing Calf Raises", 80, 1.5, [15, 15, 12]],
  ],
};
const CORE: Plan = {
  name: "Core",
  minutes: 14,
  lifts: [["Plank", 0, 0, [75, 60, 60]]],
};
/** A long one, with a superset and an exercise that's in there twice. */
const ARMS: Plan = {
  name: "Arms",
  minutes: 55,
  lifts: [
    ["Close-Grip Barbell Bench Press", 60, 0.9, [10, 10, 8]],
    ["Barbell Curl", 35, 0.7, [10, 9, 8], { superset: 1 }],
    ["Triceps Pushdown", 32.5, 0.8, [12, 12, 10], { superset: 1 }],
    ["Concentration Curls", 14, 0.3, [10, 10, 10]],
    ["Concentration Curls", 14, 0.3, [10, 10, 10], { note: "Left" }],
    ["Cable Rope Overhead Triceps Extension", 20, 0.5, [12, 12]],
    ["Hammer Curls", 16, 0.4, [12, 10]],
    ["Reverse Barbell Curl", 20, 0.3, [15, 15]],
    ["Cable Wrist Curl", 25, 0.3, [20, 20]],
  ],
};
const PLANS = [PUSH, PULL, LEGS, CORE, ARMS];

const DAY = 24 * 60 * 60_000;
const at = (dayMs: number, hour: number, minute: number) =>
  new Date(dayMs).setHours(hour, minute, 0, 0);
const iso = (ms: number) => new Date(ms).toISOString();
/** Monday is 1, as in a routine's weekdays. */
const weekdayOf = (ms: number) => (new Date(ms).getDay() || 7) as Weekday;
const roundTo = (kg: number, step: number) => Math.round(kg / step) * step;

let next = 1;

/** One workout and its sets. With no `finishedMs` it runs, and only the first `done` sets are logged. */
async function addWorkout(
  tx: SyncStoreTx,
  ownerId: Uuid,
  plan: Plan,
  startedMs: number,
  finishedMs: number | null,
  monthsAgo: number,
  done = Number.POSITIVE_INFINITY,
): Promise<Uuid> {
  const workoutId = id(next++);
  const updatedAt = iso(finishedMs ?? startedMs);
  const own = { ownerId, syncError: false };
  await tx.upsertWorkout({
    ...own,
    id: workoutId,
    updatedAt,
    title: plan.name,
    notes: null,
    startedAt: iso(startedMs),
    finishedAt: finishedMs === null ? null : iso(finishedMs),
    routineId: routineId(PLANS.findIndex((p) => p.name === plan.name)),
    source: "app",
    private: false,
  });
  let logged = 0;
  for (const [
    position,
    [name, kg, perMonth, reps, more],
  ] of plan.lifts.entries()) {
    const entryId = id(next++);
    await tx.upsertEntry({
      ...own,
      id: entryId,
      workoutId,
      exerciseId: exerciseId(name),
      position,
      supersetGroup: more?.superset ?? null,
      restSeconds: 120,
      notes: more?.note ?? null,
      sides: null,
    });
    // An easier week every fourth one, so not every workout is a record.
    const easy = Math.floor(startedMs / (7 * DAY)) % 4 === 0 ? 0.9 : 1;
    const step = kg < 30 ? 1 : 2.5;
    const now = roundTo(
      Math.max(kg * 0.45, kg - perMonth * monthsAgo) * easy,
      step,
    );
    for (const [i, count] of reps.entries()) {
      const isDone = logged++ < done;
      const timed = kg === 0;
      await tx.upsertSet({
        ...own,
        ...EVEN_SET,
        id: id(next++),
        workoutId,
        entryId,
        position: i,
        type: "normal",
        weightG: timed || !isDone ? null : Math.round(now * 1000),
        reps: timed || !isDone ? null : count,
        durationS: timed && isDone ? count : null,
        distanceM: null,
        rpe: isDone && !timed && i === reps.length - 1 ? 8.5 : null,
        completedAt: isDone ? iso(startedMs + logged * 3 * 60_000) : null,
        prKinds: [],
      });
    }
  }
  return workoutId;
}

async function addRoutines(
  tx: SyncStoreTx,
  ownerId: Uuid,
  nowMs: number,
  days: Map<Plan, Weekday[]>,
): Promise<void> {
  const updatedAt = iso(nowMs - 30 * DAY);
  const folderId = id(0xfe0000);
  await tx.upsertRoutineFolder({
    id: folderId,
    ownerId,
    updatedAt,
    name: "Push, pull, legs",
    position: 0,
    syncError: false,
  });
  await tx.upsertRoutineFolder({
    id: id(0xfe0001),
    ownerId,
    updatedAt,
    name: "Short days",
    position: 1,
    syncError: false,
  });
  for (const [position, plan] of PLANS.entries())
    await tx.upsertRoutine({
      id: routineId(position),
      ownerId,
      updatedAt,
      name: plan.name,
      folderId: plan === CORE || plan === ARMS ? null : folderId,
      position,
      weekdays: [...(days.get(plan) ?? [])].sort((a, b) => a - b),
      rightSides: [],
      notes: null,
      exercises: plan.lifts.map(([name, kg, , reps, more]) => ({
        exerciseId: exerciseId(name),
        supersetGroup: more?.superset ?? null,
        restSeconds: null,
        notes: more?.note ?? null,
        sets: reps.map((count) => ({
          type: "normal" as const,
          weightG: kg ? kg * 1000 : null,
          reps: kg ? count : null,
          durationS: kg ? null : count,
          distanceM: null,
        })),
      })),
      syncError: false,
    });
}

/** What friends left on your last workouts, some of it since you last looked. */
async function addCheers(
  tx: SyncStoreTx,
  ownerId: Uuid,
  nowMs: number,
  workouts: Uuid[],
): Promise<void> {
  const [jun, mira, kai] = [
    FAKE_FRIENDS.jun,
    FAKE_FRIENDS.mira,
    FAKE_FRIENDS.kai,
  ];
  const [last, before] = workouts.slice(-2).reverse();
  if (!last || !before) return;
  const record = (await tx.listSetsByWorkout(before)).find(
    (s) => s.prKinds.length > 0,
  );
  const reactions: [Uuid, Uuid, string, Uuid | null, number][] = [
    [jun, last, "👏", null, 12],
    [mira, last, "🔥", null, 25],
    [kai, before, "💪", null, 20 * 60],
    [mira, before, "🤯", record?.id ?? null, 21 * 60],
  ];
  for (const [i, [from, workoutId, emoji, setId, min]] of reactions.entries())
    await tx.upsertReaction({
      id: id(0xfd0000 + i),
      ownerId: from,
      targetOwnerId: ownerId,
      updatedAt: iso(nowMs - min * 60_000),
      workoutId,
      setId,
      emoji,
      removed: false,
      syncError: false,
    });
  const comments: [Uuid, Uuid, string, number][] = [
    [jun, last, "Save some plates for the rest of us.", 9],
    [mira, before, "That last set moved fast.", 22 * 60],
  ];
  for (const [i, [from, workoutId, text, min]] of comments.entries())
    await tx.upsertComment({
      id: id(0xfc0000 + i),
      ownerId: from,
      targetOwnerId: ownerId,
      workoutId,
      text,
      createdAt: iso(nowMs - min * 60_000),
      syncError: false,
    });
}

/** The values of the `data` switch are in scripts/lab/switches.mjs. */
export async function seedCase(
  tx: SyncStoreTx,
  ownerId: Uuid,
  nowMs: number,
  data: string,
): Promise<void> {
  if (data === "new") return;
  next = 1;
  await seedFakeFriends(tx, ownerId, nowMs, true, false);

  // Three days a week around today, so today has what the case says.
  const today = weekdayOf(nowMs);
  const day = (offset: number) =>
    (((today - 1 + offset + 7) % 7) + 1) as Weekday;
  const days = new Map<Plan, Weekday[]>([
    [PUSH, [day(2)]],
    [PULL, [day(-2)]],
    [LEGS, data === "rest" ? [day(-1)] : [day(0)]],
    [CORE, data === "two" ? [day(0), day(2)] : [day(2)]],
  ]);
  await addRoutines(tx, ownerId, nowMs, days);
  await saveRestSettings({
    ...REST_SETTINGS,
    exercises: {
      [exerciseId("Barbell Squat")]: 180,
      [exerciseId("Barbell Deadlift")]: 240,
      [exerciseId("Side Lateral Raise")]: 60,
    },
  }).catch(() => {}); // Only one tab at a time can write them.

  const daysBack = data === "lots" ? 540 : 154;
  const workouts: Uuid[] = [];
  for (let back = daysBack; back >= 1; back--) {
    // Ten days off, three months ago, so the streak you're on isn't your longest.
    if (back > 90 && back < 101) continue;
    const dayMs = new Date(nowMs).setDate(new Date(nowMs).getDate() - back);
    for (const [plan, on] of days) {
      if (!on.includes(weekdayOf(dayMs))) continue;
      // Now and then you miss Core.
      if (plan === CORE && back % 3 === 0) continue;
      const startedMs = at(dayMs, plan === CORE ? 20 : 18, (back * 7) % 40);
      workouts.push(
        await addWorkout(
          tx,
          ownerId,
          plan,
          startedMs,
          startedMs + (plan.minutes + (back % 9)) * 60_000,
          back / 30,
        ),
      );
    }
  }
  if (data === "done") {
    const finishedMs = nowMs - 35 * 60_000;
    workouts.push(
      await addWorkout(
        tx,
        ownerId,
        LEGS,
        finishedMs - LEGS.minutes * 60_000,
        finishedMs,
        -1,
      ),
    );
  }

  // Core finds the records, with the rules the app uses. Nothing here is waiting to sync.
  const writer = createLocalWriter({ ownerId, generateId: () => id(next++) });
  await recomputeAllPrs(tx, writer, ownerId);
  await tx.deleteOutboxByOpIds((await tx.listOutbox()).map((op) => op.opId));
  await addCheers(tx, ownerId, nowMs, workouts);
}

/** Legs with a superset, and an exercise that's in there twice. */
const LEGS_TODAY: Plan = {
  ...LEGS,
  lifts: [
    ...LEGS.lifts.map(
      (lift): Lift =>
        lift[0] === "Leg Press" || lift[0] === "Lying Leg Curls"
          ? [lift[0], lift[1], lift[2], lift[3], { superset: 1 }]
          : lift,
    ),
    ["Single-Leg Leg Extension", 25, 0.4, [12, 12]],
    ["Single-Leg Leg Extension", 25, 0.4, [12, 12], { note: "Left" }],
  ],
};

/** The workout of the `running` case, 24 minutes in. */
export async function seedRunningWorkout(
  tx: SyncStoreTx,
  ownerId: Uuid,
  nowMs: number,
): Promise<void> {
  await addWorkout(tx, ownerId, LEGS_TODAY, nowMs - 24 * 60_000, null, 0, 5);
}
