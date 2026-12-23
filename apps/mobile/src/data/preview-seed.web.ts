// Made-up training for the web preview: older history of your own and a few
// routines, so every zoom has something to show. Development only.
import {
  LIBRARY_EXERCISES,
  type RoutineExerciseTemplate,
  type SyncStoreTx,
  type Uuid,
} from "@lite/core";

const DAY = 86_400_000;
const id = (kind: string, n: number): Uuid =>
  `00000000-0000-7000-8000-${kind}${n.toString(16).padStart(10, "0")}`;
const ex = (name: string): Uuid => {
  const found = LIBRARY_EXERCISES.find((e) => e.name === name);
  if (!found) throw new Error(`exercise library has no ${name}`);
  return found.id;
};

const SPLIT: { title: string; lifts: [string, number, number, number][] }[] = [
  {
    title: "Push",
    lifts: [
      ["Barbell Bench Press - Medium Grip", 72, 6, 4],
      ["Standing Military Press", 42, 8, 3],
      ["Side Lateral Raise", 10, 14, 3],
      ["Triceps Pushdown", 30, 12, 3],
    ],
  },
  {
    title: "Pull",
    lifts: [
      ["Barbell Deadlift", 120, 5, 3],
      ["Bent Over Barbell Row", 62, 8, 4],
      ["Barbell Curl", 30, 10, 3],
    ],
  },
  {
    title: "Legs",
    lifts: [
      ["Barbell Squat", 95, 5, 5],
      ["Romanian Deadlift", 80, 8, 3],
      ["Standing Calf Raises", 60, 12, 3],
      ["Crunches", 0, 20, 2],
    ],
  },
];

const CROWD = [
  "Ari",
  "Bo",
  "Cleo",
  "Dov",
  "Esme",
  "Finn",
  "Gia",
  "Hugo",
  "Ines",
];

/** More friends than fit on the screen. The first has just opened a workout and logged nothing. */
export async function seedPreviewCrowd(
  tx: SyncStoreTx,
  nowMs: number,
  count: number,
): Promise<void> {
  const people = CROWD.slice(0, count).map((displayName, i) => ({
    userId: id("0d", i + 1),
    self: false,
    displayName,
    friendsSince: new Date(nowMs - (30 + i) * DAY).toISOString(),
  }));
  const { owners } = await tx.getMetadata();
  await tx.setMetadata({ owners: [...owners, ...people] });
  for (const [i, { userId }] of people.entries())
    await seedPreviewYears(tx, userId, nowMs, 0.3, {
      from: 1 + (i % 4),
      first: (i + 1) * 100_000,
    });
  const starter = people[0];
  if (!starter) return;
  const startedAt = new Date(nowMs - 4 * 60_000).toISOString();
  await tx.upsertWorkout({
    id: id("0d", 100),
    ownerId: starter.userId,
    updatedAt: startedAt,
    title: "Push",
    notes: null,
    startedAt,
    finishedAt: null,
    routineId: null,
    source: "app",
    syncError: false,
  });
}

/** Three or four sessions a week, going back from `from` days ago, getting stronger with the odd gap. */
export async function seedPreviewYears(
  tx: SyncStoreTx,
  ownerId: Uuid,
  nowMs: number,
  years: number,
  { from = 60, first = 0 }: { from?: number; first?: number } = {},
): Promise<void> {
  const to = Math.round(years * 365);
  let n = first;
  let k = 0;
  for (let back = from; back < to; ) {
    const day = SPLIT[k % SPLIT.length];
    if (!day) break;
    const started = nowMs - back * DAY - 3 * 3_600_000;
    const workoutId = id("0a", n++);
    const strength = 1 - (back / 365) * 0.16;
    await tx.upsertWorkout({
      id: workoutId,
      ownerId,
      updatedAt: new Date(started + 3_600_000).toISOString(),
      title: day.title,
      notes: null,
      startedAt: new Date(started).toISOString(),
      finishedAt: new Date(started + (52 + (k % 5) * 5) * 60_000).toISOString(),
      routineId: null,
      source: "app",
      syncError: false,
    });
    for (const [position, [name, kg, reps, sets]] of day.lifts.entries()) {
      // Life: short sessions, a knee that kept legs out for six weeks, a
      // block of extra pressing, and fewer sets back when it all started.
      const wave = Math.sin(back / 23) + Math.sin(back / 9.7);
      if (position > 1 && wave < -0.6) continue;
      if (day.title === "Legs" && back % 365 > 150 && back % 365 < 192)
        continue;
      const entryId = id("0b", n++);
      await tx.upsertEntry({
        id: entryId,
        ownerId,
        workoutId,
        exerciseId: ex(name),
        position,
        supersetGroup: null,
        restSeconds: null,
        notes: null,
        syncError: false,
      });
      const extra = day.title === "Push" && back % 365 > 230 ? 1 : 0;
      const count = Math.max(
        1,
        Math.round((sets + extra) * Math.max(0.55, 1 - back / 1800)),
      );
      for (let i = 0; i < count; i++) {
        const w = Math.max(
          0,
          Math.round((kg * strength + i * 2.5) / 2.5) * 2.5,
        );
        await tx.upsertSet({
          id: id("0c", n++),
          ownerId,
          workoutId,
          entryId,
          position: i,
          type: "normal",
          weightG: kg === 0 ? null : w * 1000,
          reps: Math.max(1, reps - (i > 1 ? i - 1 : 0)),
          durationS: null,
          distanceM: null,
          rpe: null,
          completedAt: new Date(started + (n % 50) * 60_000).toISOString(),
          prKinds:
            k % 13 === 0 && position === 0 && i === count - 1 ? ["oneRm"] : [],
          syncError: false,
        });
      }
    }
    k += 1;
    // A holiday now and then, so the ground line has breaks in it.
    back += k % 29 === 0 ? 17 : k % 3 === 0 ? 3 : 2;
  }
}

export async function seedPreviewRoutines(
  tx: SyncStoreTx,
  ownerId: Uuid,
): Promise<void> {
  const folderId = id("0d", 1);
  await tx.upsertRoutineFolder({
    id: folderId,
    ownerId,
    updatedAt: null,
    name: "Split",
    position: 0,
    syncError: false,
  });
  const template = ([name, kg, reps, sets]: [
    string,
    number,
    number,
    number,
  ]): RoutineExerciseTemplate => ({
    exerciseId: ex(name),
    supersetGroup: null,
    restSeconds: null,
    notes: null,
    sets: Array.from({ length: sets }, () => ({
      type: "normal" as const,
      weightG: kg === 0 ? null : kg * 1000,
      reps,
      durationS: null,
      distanceM: null,
    })),
  });
  const quick: [string, number, number, number][] = [
    ["Barbell Squat", 80, 5, 3],
    ["Barbell Bench Press - Medium Grip", 60, 8, 3],
  ];
  const all = [
    ...SPLIT.map((d) => ({ name: d.title, lifts: d.lifts, folderId })),
    { name: "Quick", lifts: quick, folderId: null },
  ];
  for (const [i, r] of all.entries())
    await tx.upsertRoutine({
      id: id("0e", i + 1),
      ownerId,
      updatedAt: null,
      name: r.name,
      folderId: r.folderId,
      position: i,
      notes: null,
      exercises: r.lifts.map(template),
      syncError: false,
    });
}
