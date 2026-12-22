import { libraryExerciseId } from "../protocol/ids.ts";
import { DEFAULT_REACTION_EMOJI } from "../protocol/reactions.ts";
import type { PullOwner, SetType, Sides, Uuid } from "../protocol/types.ts";
import {
  createLocalWriter,
  type LocalWriter,
  type SyncStoreTx,
} from "../sync/store.ts";
import type { SqlDatabase } from "./driver.ts";
import { SqliteSyncStore } from "./sqlite-store.ts";

// Test support, not exported from the package: made-up training history for
// the achievement, recap and boost tests.

export const SAM: Uuid = "0193c8a1-0000-7000-8000-000000000001";
export const RIA: Uuid = "0193c8a1-0000-7000-8000-000000000002";
export const DEV: Uuid = "0193c8a1-0000-7000-8000-000000000003";

export const BENCH = libraryExerciseId("Barbell_Bench_Press_-_Medium_Grip");
export const SQUAT = libraryExerciseId("Barbell_Squat");
export const DEADLIFT = libraryExerciseId("Barbell_Deadlift");
export const PRESS = libraryExerciseId("Standing_Military_Press");
export const PULL_UP = libraryExerciseId("Pullups");
export const CURL = libraryExerciseId("Barbell_Curl");

export const OWNERS: PullOwner[] = [
  { userId: SAM, self: true, displayName: "Sam", friendsSince: null },
  {
    userId: RIA,
    self: false,
    displayName: "Ria",
    friendsSince: "2025-01-01T00:00:00.000Z",
  },
  {
    userId: DEV,
    self: false,
    displayName: "Dev",
    friendsSince: "2025-01-01T00:00:00.000Z",
  },
];

export interface TestSet {
  g?: number;
  reps?: number;
  m?: number;
  type?: SetType;
  pr?: boolean;
  /** Left unticked. */
  planned?: boolean;
}

export interface TestWorkout {
  owner?: Uuid;
  at: string;
  /** Defaults to 60. `null` leaves the workout open. */
  minutes?: number | null;
  private?: boolean;
  exercises?:
    | ReadonlyArray<readonly [exerciseId: Uuid, sets: TestSet[], sides?: Sides]>
    | undefined;
}

/** 20 kg for 5, on an exercise no strength achievement counts. */
const PLAIN: NonNullable<TestWorkout["exercises"]> = [
  [CURL, [{ g: 20_000, reps: 5 }]],
];

export async function openTrainingStore(
  db: SqlDatabase,
  owners: PullOwner[] = OWNERS,
) {
  const store = await SqliteSyncStore.open(db);
  let seq = 0;
  const nextId = (): Uuid =>
    `0193c8a1-9000-7000-8000-${String(++seq).padStart(12, "0")}`;
  const writerFor = (ownerId: Uuid): LocalWriter =>
    createLocalWriter({ ownerId, generateId: nextId });

  const setMeta = (meta: Parameters<SyncStoreTx["setMetadata"]>[0]) =>
    store.transaction((tx) => tx.setMetadata(meta));
  await setMeta({ cursor: "c", firstSyncDone: true, owners });

  async function addIn(tx: SyncStoreTx, workout: TestWorkout) {
    const { owner = SAM, at, minutes = 60, exercises = PLAIN } = workout;
    const writer = writerFor(owner);
    const id = nextId();
    const startedMs = Date.parse(at);
    const setIds: Uuid[] = [];
    await writer.createWorkout(tx, id, {
      title: "Workout",
      private: workout.private ?? false,
      startedAt: new Date(startedMs).toISOString(),
      finishedAt:
        minutes === null
          ? null
          : new Date(startedMs + minutes * 60_000).toISOString(),
    });
    for (const [position, [exerciseId, sets, sides]] of exercises.entries()) {
      const entryId = nextId();
      await writer.createEntry(tx, entryId, {
        workoutId: id,
        exerciseId,
        position,
        sides: sides ?? null,
      });
      for (const [i, set] of sets.entries()) {
        const setId = nextId();
        setIds.push(setId);
        await writer.createSet(tx, setId, {
          workoutId: id,
          entryId,
          position: i,
          type: set.type ?? "normal",
          weightG: set.g ?? null,
          reps: set.reps ?? null,
          distanceM: set.m ?? null,
          completedAt: set.planned
            ? null
            : new Date(startedMs + (i + 1) * 60_000).toISOString(),
          prKinds: set.pr ? ["weight"] : [],
        });
      }
    }
    return { id, setIds };
  }

  return {
    store,
    writerFor,
    nextId,
    setMeta,
    add: (workout: TestWorkout) =>
      store.transaction((tx) => addIn(tx, workout)),
    /** Several at once, for long histories. */
    addAll: (workouts: readonly TestWorkout[]) =>
      store.transaction(async (tx) => {
        const added: Awaited<ReturnType<typeof addIn>>[] = [];
        for (const workout of workouts) added.push(await addIn(tx, workout));
        return added;
      }),
    react: (options: {
      from: Uuid;
      to: Uuid;
      workout: { id: Uuid; setIds: Uuid[] };
      at: string;
      removed?: boolean;
      /** To the workout itself instead of its first set. */
      whole?: boolean;
    }) =>
      store.transaction((tx) =>
        tx.upsertReaction({
          id: nextId(),
          ownerId: options.from,
          targetOwnerId: options.to,
          updatedAt: options.at,
          workoutId: options.workout.id,
          setId: options.whole ? null : (options.workout.setIds[0] as Uuid),
          emoji: DEFAULT_REACTION_EMOJI,
          removed: options.removed ?? false,
          syncError: false,
        }),
      ),
  };
}
