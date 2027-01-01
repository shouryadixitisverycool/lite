import {
  EVEN_SET,
  LIBRARY_EXERCISES,
  type StoredExerciseEntry,
  type StoredWorkoutSet,
  type SyncStoreTx,
  type Uuid,
} from "@lite/core";

// Made-up friends and history, so the friends screens can be looked at
// without a server. Fixed ids, so seeding again replaces the rows.
const MIRA: Uuid = "00000000-0000-7000-8000-00000000f001";
const JUN: Uuid = "00000000-0000-7000-8000-00000000f002";
const NOA: Uuid = "00000000-0000-7000-8000-00000000f003";
/** Two more for the preview, so there's a crowd. */
const KAI: Uuid = "00000000-0000-7000-8000-00000000f006";
const INES: Uuid = "00000000-0000-7000-8000-00000000f007";
/** Jun's friend, not yours: a name on Jun's workouts and nothing else. */
const DEE: Uuid = "00000000-0000-7000-8000-00000000f005";
const ZERCHER: Uuid = "00000000-0000-7000-8000-00000000f004";
/** Friends a seed of your own workouts can react as. */
export const FAKE_FRIENDS = { mira: MIRA, jun: JUN, kai: KAI };
const id = (n: number): Uuid =>
  `00000000-0000-7000-8000-0f${n.toString(16).padStart(10, "0")}`;

const exercise = (name: string): Uuid => {
  const e = LIBRARY_EXERCISES.find((x) => x.name === name);
  if (!e) throw new Error(`exercise library has no ${name}`);
  return e.id;
};

/** One exercise: its sets as [kg, reps, rpe?, pr?, right?], a superset number and a note. A set with a `right` is split, and `kg` and `reps` are its left. */
interface SeedEntry {
  exerciseId: Uuid;
  sets: [number, number, (number | null)?, boolean?, [number, number]?][];
  superset?: number;
  notes?: string;
}

interface SeedWorkout {
  ownerId: Uuid;
  title: string;
  /** Minutes ago it started. */
  started: number;
  /** Minutes it lasted, or null while it's still going. */
  minutes: number | null;
  notes?: string;
  entries: SeedEntry[];
}

const DAY_MIN = 24 * 60;

/** Dev only. Writes the rows a pull would bring, without outbox ops. */
export async function seedFakeFriends(
  tx: SyncStoreTx,
  selfId: Uuid,
  nowMs: number,
  crowd = false,
  /** False when the caller brings your own workouts. */
  withYours = true,
): Promise<void> {
  const ago = (min: number) => new Date(nowMs - min * 60_000).toISOString();
  const squat = exercise("Barbell Squat");
  const bench = exercise("Barbell Bench Press - Medium Grip");
  const row = exercise("Bent Over Barbell Row");
  const deadlift = exercise("Barbell Deadlift");
  const press = exercise("Standing Military Press");
  const raise = exercise("Side Lateral Raise");
  const pushdown = exercise("Triceps Pushdown");
  const curl = exercise("Barbell Curl");
  const rdl = exercise("Romanian Deadlift");
  const dbCurl = exercise("Dumbbell Bicep Curl");

  // Keeps the owners a pull brought. The next pull drops the fake ones again, since the server doesn't list them.
  const fake = [
    {
      userId: MIRA,
      self: false,
      displayName: "Mira",
      friendsSince: ago(200 * DAY_MIN),
    },
    {
      userId: JUN,
      self: false,
      displayName: "Jun",
      friendsSince: ago(120 * DAY_MIN),
    },
    {
      userId: NOA,
      self: false,
      displayName: "Noa",
      friendsSince: ago(2 * DAY_MIN),
      invited: true,
    },
    ...(crowd
      ? [
          {
            userId: KAI,
            self: false,
            displayName: "Kai",
            friendsSince: ago(60 * DAY_MIN),
          },
          {
            userId: INES,
            self: false,
            displayName: "Ines",
            friendsSince: ago(30 * DAY_MIN),
          },
        ]
      : []),
  ];
  const { owners } = await tx.getMetadata();
  const real = owners.filter((o) => !fake.some((f) => f.userId === o.userId));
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
  await tx.upsertCustomExercise({
    id: ZERCHER,
    ownerId: JUN,
    updatedAt: ago(90 * DAY_MIN),
    name: "Zercher carry",
    kind: "weightReps",
    equipment: "barbell",
    primaryMuscles: ["abdominals", "quadriceps"],
    secondaryMuscles: [],
    archived: false,
    sides: 1,
    syncError: false,
  });

  const workouts: SeedWorkout[] = [
    // Mira is training now, with a PR already.
    {
      ownerId: MIRA,
      title: "Leg day",
      started: 24,
      minutes: null,
      entries: [
        {
          exerciseId: squat,
          sets: [
            [60, 8],
            [80, 5, 7],
            [90, 5, 8.5, true],
          ],
        },
        { exerciseId: rdl, sets: [[70, 8, 7]] },
      ],
    },
    // Jun finished yesterday: notes, a superset, RPE and a custom exercise.
    {
      ownerId: JUN,
      title: "Push",
      started: DAY_MIN + 60,
      minutes: 68,
      notes: "Felt strong. Paused every bench rep on the last two sets.",
      entries: [
        {
          exerciseId: bench,
          notes: "2 s pause on the chest",
          sets: [
            [60, 8, 6],
            [80, 5, 7.5],
            [85, 5, 8.5],
            [87.5, 4, 9, true],
          ],
        },
        {
          exerciseId: press,
          superset: 1,
          sets: [
            [40, 8, 7],
            [42.5, 6, 8],
          ],
        },
        {
          exerciseId: raise,
          superset: 1,
          sets: [
            [10, 15],
            [10, 12],
          ],
        },
        {
          exerciseId: pushdown,
          sets: [
            [30, 12],
            [30, 10],
          ],
        },
        { exerciseId: ZERCHER, sets: [[60, 1]] },
      ],
    },
  ];

  // Older history: Jun three times a week for 15 weeks, Mira twice a week,
  // you twice a week for 8 weeks. Weights creep up so PRs land now and then.
  const program: [Uuid, string, Uuid[]][] = [
    [JUN, "Pull", [deadlift, row, curl]],
    [JUN, "Legs", [squat, rdl]],
    [JUN, "Push", [bench, press, pushdown]],
  ];
  for (let i = 0; i < 44; i++) {
    const day = 3 + i * 2 + Math.floor(i / 3);
    const [ownerId, title, ids] = program[i % 3] as (typeof program)[number];
    // A missed week, so the calendar has a gap and the streak restarts.
    if (day > 40 && day < 48) continue;
    workouts.push({
      ownerId,
      title,
      started: day * DAY_MIN + 18 * 60,
      minutes: 55 + (i % 4) * 5,
      entries: ids.map((exerciseId, k) => {
        const base = [100, 70, 30][k] ?? 40;
        const kg = base - Math.floor(i / 3) * 1.25;
        return {
          exerciseId,
          sets: [
            [kg, 8],
            [kg + 5, 6],
            [kg + 7.5, 5, 8, k === 0 && i % 9 === 0],
          ],
        };
      }),
    });
  }
  for (let i = 0; i < 26; i++) {
    workouts.push({
      ownerId: MIRA,
      title: i % 2 === 0 ? "Full body A" : "Full body B",
      started: (2 + i * 3.5) * DAY_MIN + 7 * 60,
      minutes: 50,
      entries: [
        {
          exerciseId: i % 2 === 0 ? squat : deadlift,
          sets: [
            [70 - i, 5],
            [75 - i, 5],
          ],
        },
        {
          exerciseId: i % 2 === 0 ? bench : press,
          sets: [
            [45 - i / 2, 8],
            [47.5 - i / 2, 6],
          ],
        },
        { exerciseId: row, sets: [[50, 10]] },
      ],
    });
  }
  for (let i = 0; withYours && i < 16; i++) {
    workouts.push({
      ownerId: selfId,
      title: i % 2 === 0 ? "Upper" : "Lower",
      started: (2 + i * 3.5) * DAY_MIN + 19 * 60,
      minutes: 62,
      entries:
        i % 2 === 0
          ? [
              {
                exerciseId: bench,
                sets: [
                  [70 - i, 8],
                  [80 - i, 5, 8, i === 0],
                ],
              },
              {
                exerciseId: row,
                sets: [
                  [60, 10],
                  [65, 8],
                ],
              },
              // The latest one has split sets.
              ...(i === 0
                ? [
                    {
                      exerciseId: dbCurl,
                      sets: [
                        [12.5, 12],
                        [15, 10, 7, false, [15, 8]],
                        [17.5, 8, 9, true, [15, 9]],
                      ] satisfies SeedEntry["sets"],
                    },
                  ]
                : []),
            ]
          : [
              {
                exerciseId: squat,
                sets: [
                  [90 - i, 5],
                  [100 - i, 5, 8.5, i === 1],
                ],
              },
              { exerciseId: deadlift, sets: [[120 - i, 5, 8, i === 3]] },
            ],
    });
  }

  if (crowd)
    workouts.push(
      {
        ownerId: KAI,
        title: "Shoulders",
        started: 17,
        minutes: null,
        entries: [
          {
            exerciseId: exercise("Dumbbell Shoulder Press"),
            sets: [
              [18, 12],
              [22, 10, 7],
              [24, 8, 8],
            ],
          },
        ],
      },
      {
        ownerId: INES,
        title: "Pull",
        started: 5 * 60,
        minutes: 52,
        entries: [
          {
            exerciseId: row,
            sets: [
              [40, 10],
              [45, 10],
              [50, 8, 8],
              [50, 8, 9],
            ],
          },
          {
            exerciseId: exercise("Wide-Grip Lat Pulldown"),
            sets: [
              [40, 12],
              [45, 10],
              [45, 10],
            ],
          },
          {
            exerciseId: dbCurl,
            sets: [
              [8, 12, 7, false, [7, 12]],
              [9, 10, 8, true, [8, 9]],
            ],
          },
        ],
      },
    );

  let n = 0x10;
  const prSets: { ownerId: Uuid; workoutId: Uuid; setId: Uuid }[] = [];
  for (const w of workouts) {
    const workoutId = id(n++);
    const finished = w.minutes === null ? null : w.started - w.minutes;
    await tx.upsertWorkout({
      id: workoutId,
      ownerId: w.ownerId,
      updatedAt: ago(finished ?? 2),
      title: w.title,
      notes: w.notes ?? null,
      startedAt: ago(w.started),
      finishedAt: finished === null ? null : ago(finished),
      routineId: null,
      source: "app",
      private: false,
      syncError: false,
    });
    let minute = w.started - 4;
    for (const [position, e] of w.entries.entries()) {
      const entry: StoredExerciseEntry = {
        id: id(n++),
        ownerId: w.ownerId,
        workoutId,
        exerciseId: e.exerciseId,
        position,
        supersetGroup: e.superset ?? null,
        restSeconds: null,
        notes: e.notes ?? null,
        sides: null,
        syncError: false,
      };
      await tx.upsertEntry(entry);
      for (const [i, [kg, reps, rpe, pr, right]] of e.sets.entries()) {
        minute -= 3;
        const set: StoredWorkoutSet = {
          id: id(n++),
          ownerId: w.ownerId,
          workoutId,
          entryId: entry.id,
          position: i,
          type: "normal",
          weightG: Math.round(kg * 1000),
          reps,
          durationS: null,
          distanceM: null,
          rpe: rpe ?? null,
          completedAt: ago(Math.max(1, minute)),
          ...(right
            ? {
                side: "left" as const,
                otherWeightG: Math.round(right[0] * 1000),
                otherReps: right[1],
                otherCompletedAt: ago(Math.max(1, minute - 1)),
              }
            : EVEN_SET),
          prKinds: pr ? ["weight"] : [],
          syncError: false,
        };
        await tx.upsertSet(set);
        if (pr) prSets.push({ ownerId: w.ownerId, workoutId, setId: set.id });
      }
    }
  }

  // Reactions to your PRs, to one of your whole workouts and to Jun's latest.
  await tx.upsertPeople([{ userId: DEE, displayName: "Dee" }]);
  const mine = prSets.filter((p) => p.ownerId === selfId);
  const juns = prSets.find((p) => p.ownerId === JUN);
  const seeds: [Uuid, (typeof prSets)[number] | undefined, string, "set"?][] = [
    [JUN, mine[0], "👏", "set"],
    [MIRA, mine[0], "🔥", "set"],
    [MIRA, mine[1], "👏", "set"],
    [JUN, mine[2], "💪", "set"],
    [MIRA, mine[0], "💪"],
    [MIRA, juns, "🔥"],
    [DEE, juns, "👏"],
    [DEE, juns, "🤯", "set"],
  ];
  for (const [k, [ownerId, target, emoji, on]] of seeds.entries()) {
    if (!target) continue;
    await tx.upsertReaction({
      id: id(0xff000 + k),
      ownerId,
      targetOwnerId: target.ownerId,
      updatedAt: ago(30 + k * 90),
      workoutId: target.workoutId,
      setId: on === "set" ? target.setId : null,
      emoji,
      removed: false,
      syncError: false,
    });
  }

  // Comments on the same workouts. Some are new to you.
  const comments: [
    Uuid,
    (typeof prSets)[number] | undefined,
    string,
    number,
  ][] = [
    [JUN, mine[0], "80 at last. Dinner is on you.", 5],
    [selfId, mine[0], "Only if you spot me on 85.", 3],
    [MIRA, mine[2], "Straps or no straps?", 26 * 60],
    [selfId, juns, "Those moved fast.", 140],
    [MIRA, juns, "That last set looked easy.", 130],
    [JUN, juns, "Slept ten hours. That is the whole program.", 70],
    [DEE, juns, "Teach me.", 40],
  ];
  for (const [k, [ownerId, target, text, min]] of comments.entries()) {
    if (!target) continue;
    await tx.upsertComment({
      id: id(0xfe000 + k),
      ownerId,
      targetOwnerId: target.ownerId,
      workoutId: target.workoutId,
      text,
      createdAt: ago(min),
      syncError: false,
    });
  }
  await tx.setMetadata({ activitySeenMs: nowMs - 45 * 60_000 });
}
