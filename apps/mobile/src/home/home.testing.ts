// Routines and workouts for Home's tests.
import {
  createLocalWriter,
  LIBRARY_EXERCISES,
  type RoutineSetTemplate,
  type SetType,
  type SqlDatabase,
  SqliteSyncStore,
  type Uuid,
  type Weekday,
} from "@lite/core";

export const ME: Uuid = "0193c8a1-0000-7000-8000-000000000001";

const exercise = (name: string): Uuid => {
  const e = LIBRARY_EXERCISES.find((x) => x.name === name);
  if (!e) throw new Error(`no exercise ${name}`);
  return e.id;
};
export const BENCH = exercise("Barbell Bench Press - Medium Grip");
export const CURL = exercise("Barbell Curl");
export const PLANK = exercise("Plank");
export const PUSHUPS = exercise("Pushups");

let n = 100;
const id = (): Uuid =>
  `0193c8a1-0000-7000-8000-${String(++n).padStart(12, "0")}`;

export type SetLike = Partial<Omit<RoutineSetTemplate, "type">> & {
  type?: SetType;
  done?: boolean;
};
const template = ({ done: _, ...s }: SetLike): RoutineSetTemplate => ({
  type: "normal",
  weightG: null,
  reps: null,
  durationS: null,
  distanceM: null,
  ...s,
});
export const kg = (
  weight: number,
  reps: number,
  more: SetLike = {},
): SetLike => ({
  weightG: weight * 1000,
  reps,
  ...more,
});

/** An empty phone to put routines and workouts on. `nowMs` is the time they count from. */
export async function homeFixture(db: SqlDatabase, nowMs: number) {
  const store = await SqliteSyncStore.open(db);
  const writer = createLocalWriter({ ownerId: ME, generateId: id });
  const run = store.transaction.bind(store);
  const at = (hour: number) => new Date(nowMs + hour * 3_600_000).toISOString();
  let position = 0;
  return {
    store,
    routine: (
      name: string,
      weekdays: Weekday[],
      exercises: [Uuid, SetLike[]][],
      rightSides: Parameters<typeof writer.createRoutine>[2]["rightSides"] = [],
    ) =>
      run(async (tx) => {
        const routineId = id();
        await writer.createRoutine(tx, routineId, {
          name,
          position: position++,
          weekdays,
          rightSides,
          exercises: exercises.map(([exerciseId, sets]) => ({
            exerciseId,
            supersetGroup: null,
            restSeconds: null,
            notes: null,
            sets: sets.map(template),
          })),
        });
        return routineId;
      }),
    /** Hours from now. Without an end it still runs. A set that isn't done has `done: false`. */
    workout: (
      title: string,
      [start, end]: [number, number?],
      exercises: [Uuid, SetLike[]][],
      routineId: Uuid | null = null,
    ) =>
      run(async (tx) => {
        const workoutId = id();
        await writer.createWorkout(tx, workoutId, {
          title,
          startedAt: at(start),
          routineId,
        });
        for (const [p, [exerciseId, sets]] of exercises.entries()) {
          const entryId = id();
          await writer.createEntry(tx, entryId, {
            workoutId,
            exerciseId,
            position: p,
          });
          for (const [i, { done = true, ...s }] of sets.entries())
            await writer.createSet(tx, id(), {
              workoutId,
              entryId,
              position: i,
              ...s,
              completedAt: done ? at(start) : null,
            });
        }
        if (end !== undefined)
          await writer.patchWorkout(tx, workoutId, { finishedAt: at(end) });
        return workoutId;
      }),
  };
}
