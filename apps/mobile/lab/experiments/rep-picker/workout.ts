// One running workout with every case the reps picker has to handle. Made up, like the rest of the lab's data.
import {
  EVEN_SET,
  LIBRARY_EXERCISES,
  type StoredWorkoutSet,
  type SyncStoreTx,
  type Uuid,
} from "@lite/core";

const id = (n: number): Uuid =>
  `00000000-0000-7000-8000-0b${n.toString(16).padStart(10, "0")}`;

type Set = Partial<
  Pick<StoredWorkoutSet, "type" | "side" | "weightG" | "reps">
> & { done?: true };

const LIFTS: [name: string, sets: Set[]][] = [
  // The preset is 60 × 8, from the set before.
  [
    "Barbell Bench Press - Medium Grip",
    [{ weightG: 60_000, reps: 8, done: true }, {}, {}, {}],
  ],
  // Never done before, so there's no preset.
  ["Barbell Shrug", [{}, {}]],
  // Left and right.
  [
    "One-Arm Dumbbell Row",
    [
      { side: "left", weightG: 24_000, reps: 10 },
      { side: "left", weightG: 24_000, reps: 10 },
    ],
  ],
  [
    "Triceps Pushdown",
    [{ weightG: 32_500, reps: 12, done: true }, { type: "drop" }, {}],
  ],
  // A time has no reps, so its deck stays as it is.
  ["Plank", [{}, {}]],
];

export default async function seedWorkout(
  tx: SyncStoreTx,
  ownerId: Uuid,
  nowMs: number,
): Promise<void> {
  let next = 1;
  const own = { ownerId, syncError: false };
  const startedMs = nowMs - 12 * 60_000;
  const updatedAt = new Date(startedMs).toISOString();
  const workoutId = id(next++);
  await tx.upsertWorkout({
    ...own,
    id: workoutId,
    updatedAt,
    title: "Push and pull",
    notes: null,
    startedAt: updatedAt,
    finishedAt: null,
    routineId: null,
    source: "app",
    private: false,
  });
  for (const [position, [name, sets]] of LIFTS.entries()) {
    const exercise = LIBRARY_EXERCISES.find((e) => e.name === name);
    if (!exercise) throw new Error(`exercise library has no ${name}`);
    const entryId = id(next++);
    await tx.upsertEntry({
      ...own,
      id: entryId,
      workoutId,
      exerciseId: exercise.id,
      position,
      supersetGroup: null,
      restSeconds: 120,
      notes: null,
      sides: null,
    });
    for (const [i, { done, ...set }] of sets.entries())
      await tx.upsertSet({
        ...own,
        ...EVEN_SET,
        id: id(next++),
        workoutId,
        entryId,
        position: i,
        type: "normal",
        weightG: null,
        reps: null,
        durationS: null,
        distanceM: null,
        rpe: null,
        // Long enough ago that no rest runs. The first lift is the latest, so the workout opens on it.
        completedAt: done
          ? new Date(
              startedMs + (LIFTS.length - position) * 60_000,
            ).toISOString()
          : null,
        prKinds: [],
        ...set,
        ...(set.side && { otherWeightG: set.weightG, otherReps: set.reps }),
      });
  }
}
