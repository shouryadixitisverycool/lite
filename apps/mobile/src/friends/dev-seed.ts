import {
  getLibraryExercise,
  libraryExerciseId,
  type StoredExerciseEntry,
  type StoredWorkoutSet,
  type SyncStoreTx,
  type Uuid,
} from "@lite/core";

// Made-up friends, so the friends screen can be looked at without a server. Fixed ids, so seeding again replaces the rows.
const MIRA: Uuid = "00000000-0000-7000-8000-00000000f001";
const JUN: Uuid = "00000000-0000-7000-8000-00000000f002";
const id = (n: number): Uuid =>
  `00000000-0000-7000-8000-00000000f${n.toString(16).padStart(3, "0")}`;

/** Dev only. Writes the rows a pull would bring, without outbox ops. */
export async function seedFakeFriends(
  tx: SyncStoreTx,
  selfId: Uuid,
  nowMs: number,
): Promise<void> {
  const ago = (min: number) => new Date(nowMs - min * 60_000).toISOString();
  // free-exercise-db ids. Library ids never change (docs/sync/data-model.md).
  const [squat, bench, row] = [
    "Barbell_Squat",
    "Barbell_Bench_Press_-_Medium_Grip",
    "Bent_Over_Barbell_Row",
  ].map((source) => getLibraryExercise(libraryExerciseId(source)));
  if (!squat || !bench || !row) throw new Error("exercise library changed");

  // Keeps the owners a pull brought. The next pull drops the fake ones again, since the server doesn't list them.
  const fake = [
    { userId: MIRA, self: false, displayName: "Mira", friendsSince: null },
    { userId: JUN, self: false, displayName: "Jun", friendsSince: null },
  ];
  const { owners } = await tx.getMetadata();
  const real = owners.filter((o) => o.userId !== MIRA && o.userId !== JUN);
  await tx.setMetadata({
    owners: [
      ...(real.length > 0
        ? real
        : [
            {
              userId: selfId,
              self: true,
              displayName: "You",
              friendsSince: null,
            },
          ]),
      ...fake,
    ],
  });

  // workout: [ownerId, startedMin ago, finishedMin ago | null, entries of [exerciseId, sets of [kg, reps, doneMin ago, pr?]]]
  const workouts: [
    Uuid,
    number,
    number | null,
    [Uuid, [number, number, number, boolean?][]][],
  ][] = [
    // Mira is training now: two squat sets done.
    [
      MIRA,
      20,
      null,
      [
        [
          squat.id,
          [
            [80, 5, 12],
            [80, 5, 8],
          ],
        ],
      ],
    ],
    // Jun finished yesterday-ish with a bench PR, and trained three days ago.
    [
      JUN,
      26 * 60,
      25 * 60,
      [
        [
          bench.id,
          [
            [60, 8, 1540],
            [62.5, 6, 1535],
            [65, 5, 1530, true],
          ],
        ],
        [
          row.id,
          [
            [50, 10, 1520],
            [50, 10, 1515],
          ],
        ],
      ],
    ],
    [JUN, 74 * 60, 73 * 60, [[squat.id, [[90, 5, 4400]]]]],
  ];

  let n = 0x10;
  for (const [ownerId, started, finished, entries] of workouts) {
    const workoutId = id(n++);
    await tx.upsertWorkout({
      id: workoutId,
      ownerId,
      updatedAt: ago(finished ?? 2),
      title: "Workout",
      notes: null,
      startedAt: ago(started),
      finishedAt: finished === null ? null : ago(finished),
      routineId: null,
      source: "app",
      syncError: false,
    });
    for (const [position, [exerciseId, sets]] of entries.entries()) {
      const entry: StoredExerciseEntry = {
        id: id(n++),
        ownerId,
        workoutId,
        exerciseId,
        position,
        supersetGroup: null,
        restSeconds: null,
        notes: null,
        syncError: false,
      };
      await tx.upsertEntry(entry);
      for (const [i, [kg, reps, done, pr]] of sets.entries()) {
        const set: StoredWorkoutSet = {
          id: id(n++),
          ownerId,
          workoutId,
          entryId: entry.id,
          position: i,
          type: "normal",
          weightG: kg * 1000,
          reps,
          durationS: null,
          distanceM: null,
          rpe: null,
          completedAt: ago(done),
          prKinds: pr ? ["weight"] : [],
          syncError: false,
        };
        await tx.upsertSet(set);
      }
    }
  }
}
